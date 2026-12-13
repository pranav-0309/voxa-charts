import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import WebSocket from "ws";

// index.ts boots everything at import, so it runs as a child process.
const root = path.resolve(import.meta.dirname, "../../../..");
const PORT = 38777;
const base = `http://127.0.0.1:${PORT}`;

const child: ChildProcess = spawn(
  process.execPath,
  [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), "packages/harness/src/server/index.ts"],
  {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(PORT),
      TWELVEDATA_API_KEY: "",
      API_KEY: "testkey",
      SYMBOLS: "BTC/USD,ETH/USD,EUR/USD",
    },
    stdio: "ignore",
  },
);

const waitForServer = async () => {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail("server did not start");
};

const loginCookie = async () => {
  const res = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ user: "demo", password: "demo1234" }),
  });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get("set-cookie")!;
  assert.match(setCookie, /httponly/i, "session cookie must be httpOnly");
  assert.match(setCookie, /samesite=lax/i);
  return setCookie.split(";")[0]!;
};

test("unknown /api routes and body errors end as JSON, bad limits are rejected", async () => {
  await waitForServer();

  const missing = await fetch(`${base}/api/nope`);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("content-type")?.startsWith("application/json"), true);
  assert.deepEqual(await missing.json(), { ok: false, error: "not found" });

  const page = await fetch(`${base}/api/history?symbol=X&tf=1d&limit=-5`, {
    headers: { cookie: await loginCookie() },
  });
  assert.equal(page.status, 400);
  assert.deepEqual(await page.json(), { ok: false, error: "limit must be a positive integer" });

  const float = await fetch(`${base}/api/history?symbol=X&tf=1d&limit=1.5`, {
    headers: { cookie: await loginCookie() },
  });
  assert.equal(float.status, 400);

  const badTf = await fetch(`${base}/api/history?symbol=X&tf=1D`, {
    headers: { cookie: await loginCookie() },
  });
  assert.equal(badTf.status, 400, "unknown timeframes are rejected, never coerced");

  const bad = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{oops",
  });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).ok, false);

  // The mounted /api/agent guard still answers before the 404 falls through.
  const noKey = await fetch(`${base}/api/agent/anything`);
  assert.equal(noKey.status, 401);
  const withKey = await fetch(`${base}/api/agent/anything`, {
    headers: { "x-api-key": "testkey" },
  });
  assert.equal(withKey.status, 404, "no agent routes exist yet; answer stays JSON");
});

test("the /ws upgrade is session-gated", async () => {
  await waitForServer();

  const denied = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  await new Promise((resolve, reject) => {
    denied.on("open", () => reject(new Error("unauthenticated upgrade must be rejected")));
    denied.on("error", resolve); // destroyed socket before the handshake
  });

  const cookie = await loginCookie();
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie } });
  const hello = await new Promise((resolve, reject) => {
    ws.on("error", reject);
    ws.on("message", (raw) => resolve(JSON.parse(String(raw))));
  });
  assert.equal((hello as { t: string }).t, "hello", "an authenticated upgrade connects and greets");
  ws.close();
});

test("malformed websocket frames do not crash the server", async () => {
  await waitForServer();
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: await loginCookie() } });
  await new Promise((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("error", reject);
  });
  ws.send('{"t":"shot"}'); // no png
  ws.send("not json");
  ws.close();

  const health = await fetch(`${base}/api/health`);
  assert.equal(health.ok, true, "server survived the malformed frames");
});

test("/api/op and /api/chaos are session-gated and validated", async () => {
  await waitForServer();

  const opBody = JSON.stringify({
    kind: "indicator.add",
    indicator: { symbol: "BTC/USD", pane: "rsi", formula: "rsi(14)" },
  });
  const anonOp = await fetch(`${base}/api/op`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: opBody,
  });
  assert.equal(anonOp.status, 401);

  const cookie = await loginCookie();
  const applied = await fetch(`${base}/api/op`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: opBody,
  });
  assert.equal(applied.status, 200);
  const envelope = (await applied.json()) as { kind: string; rev: number };
  assert.equal(envelope.kind, "indicator.add");
  assert.ok(envelope.rev >= 1, "the envelope carries the new revision");

  const state = (await (await fetch(`${base}/api/state`, { headers: { cookie } })).json()) as {
    indicators: { formula: string }[];
  };
  assert.equal(
    state.indicators.some((i) => i.formula === "rsi(14)"),
    true,
    "the op landed in /api/state",
  );

  const badKind = await fetch(`${base}/api/op`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ kind: "nope" }),
  });
  assert.equal(badKind.status, 400);

  const badShape = await fetch(`${base}/api/op`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ kind: "draw.add", symbol: "BTC/USD" }),
  });
  assert.equal(badShape.status, 400, "missing minimum shape is rejected");

  const anonChaos = await fetch(`${base}/api/chaos`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "stall" }),
  });
  assert.equal(anonChaos.status, 401);

  const chaos = await fetch(`${base}/api/chaos`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ kind: "stall" }),
  });
  assert.equal(chaos.status, 200);
  assert.deepEqual(await chaos.json(), { ok: true, kind: "stall" });

  // Leave the pump running for any later test.
  const resume = await fetch(`${base}/api/chaos`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ kind: "resume" }),
  });
  assert.equal(resume.status, 200);

  const badChaos = await fetch(`${base}/api/chaos`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ kind: "explode" }),
  });
  assert.equal(badChaos.status, 400);

  const badTf = await fetch(`${base}/api/chaos`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ kind: "drop", tf: "1D" }),
  });
  assert.equal(badTf.status, 400, "chaos rejects an unknown timeframe");

  const scaled = await fetch(`${base}/api/chaos`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ kind: "reset", tf: "1h" }),
  });
  assert.equal(scaled.status, 200, "and accepts a known one");
});

test("/api/symbols is session-gated and lists the configured symbols", async () => {
  await waitForServer();

  const anon = await fetch(`${base}/api/symbols`);
  assert.equal(anon.status, 401);

  const res = await fetch(`${base}/api/symbols`, { headers: { cookie: await loginCookie() } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { symbols: ["BTC/USD", "ETH/USD", "EUR/USD"] });
});

test("stops the spawned server", async () => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
  }
  assert.equal(child.exitCode !== null || child.signalCode !== null, true);
});
