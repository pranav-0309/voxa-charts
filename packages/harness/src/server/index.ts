import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import type { NextFunction, Request, Response } from "express";
import express from "express";
import { WebSocket, WebSocketServer } from "ws";
import type { ChartOp, ClientMessage, ServerMessage, Timeframe } from "./types.ts";
import { TIMEFRAMES } from "./types.ts";
import {
  COOKIE,
  checkCredentials,
  cookieValue,
  issueSession,
  readSession,
  requireAgentKey,
  requireSession,
} from "./auth.ts";
import { BarStore } from "./bars.ts";
import { ChartStore } from "./chartStore.ts";
import type { ChaosKind } from "./chaos.ts";
import { CHAOS_KINDS, createChaos } from "./chaos.ts";
import { env } from "./env.ts";
import { fetchTimeSeries, seedSymbol } from "./feed.ts";
import { startLive } from "./live.ts";
import { seedReplay } from "./replay.ts";
import { sessionsFor } from "./sessions.ts";
import type { Tick } from "./ticker.ts";
import { startTicker } from "./ticker.ts";

const app = express();
app.use(express.json({ limit: "1mb" }));

const store = new ChartStore();
const bars = new BarStore();
// Replay mode rewinds its clock on "drop"; live mode degrades to suppression.
const chaos = createChaos(env.twelveDataKey ? "live" : "replay");
const server = createServer(app);
const wss = new WebSocketServer({ noServer: true });

// One socket carries ticks and state ops: "no reload" is a transport decision.
// Express middleware never runs on upgrades, so the session is checked here.
server.on("upgrade", (req, socket, head) => {
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  if (pathname !== "/ws") return socket.destroy();
  if (!readSession(cookieValue(req, COOKIE))) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});

function broadcast(message: ServerMessage): void {
  const data = JSON.stringify(message);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(data);
  }
}

// Compact ops, never snapshots: a full state push would fight the tick stream.
store.subscribe(({ op, rev }) => broadcast({ t: "op", rev, op }));

wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ t: "hello", state: store.snapshot() } satisfies ServerMessage));

  ws.on("message", (raw) => {
    let message: ClientMessage;
    try {
      message = JSON.parse(String(raw)) as ClientMessage;
    } catch {
      ws.send(JSON.stringify({ t: "error", code: "BAD_JSON", message: "unparseable frame" }));
      return;
    }
    if (message.t === "ack") console.debug(`[ws] ack ${message.reqId}`);
    if (message.t === "shot" && typeof message.png === "string") {
      // png is guarded: a malformed frame must not throw in the socket handler.
      console.info(`[ws] screenshot ${message.reqId} ${message.png.length} base64 chars`);
    }
  });
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    uptime: Math.round(process.uptime()),
    rev: store.rev,
    wsClients: wss.clients.size,
    feed: env.twelveDataKey ? "key-present" : "replay",
  });
});

app.post("/api/login", (req, res) => {
  const { user, password } = req.body as { user?: string; password?: string };
  if (!user || !password || !checkCredentials(user, password)) {
    res.status(401).json({ ok: false, error: "bad credentials" });
    return;
  }
  res.cookie(COOKIE, issueSession(user), {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProd,
    maxAge: 12 * 3600 * 1000,
    path: "/",
  });
  res.json({ ok: true, user });
});

app.post("/api/logout", (_req, res) => {
  res.clearCookie(COOKIE, { path: "/" });
  res.json({ ok: true });
});

app.get("/api/state", requireSession, (_req, res) => res.json(store.snapshot()));

app.get("/api/symbols", requireSession, (_req, res) => res.json({ symbols: env.symbols }));

app.use("/api/agent", requireAgentKey);

const UNKNOWN_TF = { ok: false, error: `tf must be one of ${TIMEFRAMES.join(", ")}` };

/** Twelve Data interval names for on-demand history pages. */
const UPSTREAM_INTERVAL: Record<Timeframe, string> = {
  "1m": "1min",
  "5m": "5min",
  "15m": "15min",
  "1h": "1h",
  "1d": "1day",
};

app.get("/api/history", requireSession, async (req, res) => {
  const symbol = String(req.query.symbol ?? store.primary);
  const tf = req.query.tf ?? "1d";
  if (!TIMEFRAMES.includes(tf as Timeframe)) {
    return res.status(400).json(UNKNOWN_TF);
  }
  const before = req.query.before === undefined ? undefined : Number(req.query.before);
  const limit = req.query.limit === undefined ? 1000 : Number(req.query.limit);
  if (before !== undefined && !Number.isFinite(before)) {
    return res.status(400).json({ ok: false, error: "before must be a unix timestamp" });
  }
  if (!Number.isInteger(limit) || limit < 1) {
    return res.status(400).json({ ok: false, error: "limit must be a positive integer" });
  }
  const timeframe = tf as Timeframe;
  const page = bars.history(symbol, timeframe, before, limit);
  let out = page.bars;
  let hasMore = page.hasMore;
  // A `before` page that runs into the seeded window pages the provider directly:
  // the in-memory store stays recent (MAX_BARS) while the client scrolls back.
  const pageSize = Math.min(limit, 5000);
  if (before !== undefined && env.twelveDataKey && out.length < pageSize) {
    try {
      const older = await fetchTimeSeries(env.twelveDataKey, symbol, UPSTREAM_INTERVAL[timeframe], pageSize, before);
      const olderOnly = older.filter((b) => b.t < (out[0]?.t ?? before));
      out = [...olderOnly, ...out].slice(-pageSize);
      hasMore = older.length >= pageSize;
    } catch (error) {
      return res.status(502).json({ ok: false, error: `history: ${(error as Error).message}` });
    }
  }
  res.json({ symbol, tf, bars: out, hasMore });
});

app.get("/api/sessions", requireSession, (req, res) => {
  const symbol = String(req.query.symbol ?? store.primary);
  const now = req.query.now === undefined ? Math.floor(Date.now() / 1000) : Number(req.query.now);
  if (!Number.isFinite(now)) {
    return res.status(400).json({ ok: false, error: "now must be a unix timestamp" });
  }
  res.json({ symbol, now, sessions: sessionsFor(bars.get(symbol, "1m"), now) });
});

const OP_KINDS = [
  "draw.add",
  "draw.remove",
  "indicator.add",
  "indicator.remove",
  "view.set",
  "tf.set",
  "symbol.set",
  "chart.clear",
] as const;

const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isIds = (v: unknown) => v === "all" || (Array.isArray(v) && v.every(isStr));

/** Minimum per-kind shape; anything deeper is the store's throw, answered as 400. */
function opError(body: unknown): string | null {
  const op = body as (Record<string, unknown> & { kind?: unknown }) | null;
  if (!op || typeof op !== "object" || Array.isArray(op)) return "body must be a ChartOp";
  switch (op.kind) {
    case "draw.add":
      return isStr(op.symbol) && Array.isArray(op.items)
        ? null
        : "draw.add needs { symbol, items }";
    case "draw.remove":
      return isStr(op.symbol) && isIds(op.ids) ? null : "draw.remove needs { symbol, ids }";
    case "indicator.add": {
      const indicator = op.indicator as { formula?: unknown } | undefined;
      return indicator && typeof indicator === "object" && isStr(indicator.formula)
        ? null
        : "indicator.add needs { indicator: { formula } }";
    }
    case "indicator.remove":
      return isIds(op.ids) ? null : "indicator.remove needs { ids }";
    case "view.set":
      return isNum(op.from) && isNum(op.to) ? null : "view.set needs numeric { from, to }";
    case "tf.set":
      return TIMEFRAMES.includes(op.timeframe as Timeframe) ? null : UNKNOWN_TF.error;
    case "symbol.set":
      return op.primary === undefined || isStr(op.primary)
        ? null
        : "symbol.set primary must be a string";
    case "chart.clear":
      return null;
    default:
      return `kind must be one of ${OP_KINDS.join(", ")}`;
  }
}

app.post("/api/op", requireSession, (req, res) => {
  const error = opError(req.body);
  if (error) return res.status(400).json({ ok: false, error });
  try {
    res.json(store.apply(req.body as ChartOp));
  } catch (error) {
    res.status(400).json({ ok: false, error: (error as Error).message });
  }
});

app.post("/api/chaos", requireSession, (req, res) => {
  const body = req.body as { kind?: unknown; tf?: unknown } | undefined;
  const kind = body?.kind;
  if (typeof kind !== "string" || !CHAOS_KINDS.includes(kind as ChaosKind)) {
    return res.status(400).json({ ok: false, error: `kind must be one of ${CHAOS_KINDS.join(", ")}` });
  }
  const tf = body?.tf ?? "1m";
  if (!TIMEFRAMES.includes(tf as Timeframe)) {
    return res.status(400).json(UNKNOWN_TF);
  }
  chaos.command(kind as ChaosKind, tf as Timeframe);
  res.json({ ok: true, kind });
});

// Unknown /api routes must end as JSON, never fall through to the SPA fallback.
app.use("/api", (_req, res) => {
  res.status(404).json({ ok: false, error: "not found" });
});

const uiDist = path.resolve(import.meta.dirname, "../../dist/ui");
if (existsSync(uiDist)) {
  app.use(express.static(uiDist));
  app.get(/.*/, (_req, res) => res.sendFile(path.join(uiDist, "index.html")));
} else {
  const log = env.isProd ? console.warn : console.info;
  log(`[server] no built UI at ${uiDist}, run pnpm build`);
}

if (!env.twelveDataKey) {
  // Labelled replay: proves the pipeline while the feed key is absent.
  seedReplay(bars, env.symbols);
  console.warn("[seed] TWELVEDATA_API_KEY unset: labelled replay data, not live");
}

const onTick = ({ symbol, price, bar, ts }: Tick) => {
  broadcast({ t: "tick", symbol, price, bar, ts, rev: store.rev });
};

const pump: { stop(): void } = env.twelveDataKey
  ? startLive({ bars, symbols: env.symbols, apiKey: env.twelveDataKey, onTick, chaos })
  : startTicker({ bars, symbols: env.symbols, onTick, chaos });

server.listen(env.port, () => {
  console.info(`[server] http://localhost:${env.port}  ws://localhost:${env.port}/ws`);
  if (!env.twelveDataKey) return;
  for (const symbol of env.symbols) {
    seedSymbol(bars, env.twelveDataKey, symbol)
      .then(({ daily, minute }) => console.info(`[seed] ${symbol} ${daily}d/${minute}m`))
      .catch((error: unknown) => console.warn(`[seed] ${symbol} failed: ${(error as Error).message}`));
  }
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.info(`[server] ${signal}, closing`);
    pump.stop();
    for (const client of wss.clients) client.close(1001, "shutdown");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}

// Body parse failures and handler throws end as JSON, never the default HTML error page.
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const raw = (error as { status?: unknown } | undefined)?.status;
  const status = typeof raw === "number" && raw >= 400 ? raw : 500;
  if (status >= 500) console.error("[server]", error);
  res.status(status).json({
    ok: false,
    error: status < 500 && error instanceof Error ? error.message : "internal error",
  });
});
