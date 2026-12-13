// Live pump: Twelve Data price socket -> 1m bucketing -> onTick fanout.
// shortcut: the Twelve Data realtime socket needs a Pro+ entitlement and is
// unverified without an API key here; reconnect backoff is capped at 30s.

import { WebSocket } from "ws";
import type { BarStore } from "./bars.ts";
import type { ChaosController } from "./chaos.ts";
import type { Tick } from "./ticker.ts";
import { tickBar } from "./ticker.ts";
import { TIMEFRAME_SECONDS } from "./types.ts";

const STEP = TIMEFRAME_SECONDS["1m"];

export interface LiveDeps {
  bars: BarStore;
  symbols: string[];
  apiKey: string;
  onTick: (tick: Tick) => void;
  chaos: ChaosController;
  now?: () => number;
}

interface PriceMessage {
  event?: string;
  symbol?: string;
  price?: number;
  timestamp?: number;
}

export function startLive(deps: LiveDeps): { stop(): void } {
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  let stopped = false;
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;

  const connect = () => {
    if (stopped) return;
    const ws = new WebSocket(
      `wss://ws.twelvedata.com/v1/quotes/price?apikey=${encodeURIComponent(deps.apiKey)}`,
    );
    socket = ws;

    ws.on("open", () => {
      attempt = 0;
      ws.send(JSON.stringify({ action: "subscribe", params: { symbols: deps.symbols.join(",") } }));
    });

    ws.on("message", (raw) => {
      let msg: PriceMessage;
      try {
        msg = JSON.parse(String(raw)) as PriceMessage;
      } catch {
        return;
      }
      if (msg.event !== "price" || typeof msg.symbol !== "string" || typeof msg.price !== "number") {
        return;
      }
      if (deps.chaos.stalled()) return;
      // Twelve Data timestamps are unix seconds; tolerate ms like the library boundary.
      const at = typeof msg.timestamp === "number" && msg.timestamp > 0 ? msg.timestamp : now();
      const seconds = at > 1e12 ? Math.floor(at / 1000) : Math.floor(at);
      const t = Math.floor(seconds / STEP) * STEP;
      const series = deps.bars.get(msg.symbol, "1m");
      const bar = tickBar(series[series.length - 1], t, msg.price);
      deps.bars.upsert(msg.symbol, bar);
      if (deps.chaos.suppressNext()) return;
      deps.onTick({ symbol: msg.symbol, price: msg.price, bar, ts: now() });
    });

    ws.on("error", (error) => console.warn(`[live] ${error.message}`));
    ws.on("close", () => {
      if (stopped) return;
      attempt += 1;
      const delay = Math.min(1000 * 2 ** (attempt - 1), 30_000);
      console.warn(`[live] socket closed, reconnecting in ${delay}ms`);
      timer = setTimeout(connect, delay);
    });
  };

  connect();
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      socket?.close();
    },
  };
}
