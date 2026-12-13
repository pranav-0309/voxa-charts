// Replay pump: one synthetic tick per second per symbol, derived from the last
// 1m close and bucketed into bars. The chaos controller decides when the stream
// lies (duplicate / out-of-order / drop / stall) so the client's honesty path is
// demonstrable without a feed key.

import type { BarStore } from "./bars.ts";
import type { ChaosController } from "./chaos.ts";
import { createChaos } from "./chaos.ts";
import type { Bar } from "./types.ts";
import { TIMEFRAME_SECONDS } from "./types.ts";

export { CHAOS_KINDS, createChaos } from "./chaos.ts";
export type { ChaosController, ChaosIteration, ChaosKind } from "./chaos.ts";

const STEP = TIMEFRAME_SECONDS["1m"];
const OUT_OF_ORDER_BARS = 5;

export interface Tick {
  symbol: string;
  price: number;
  bar: Bar;
  /** Unix seconds: the time this tick is for (the replay clock reading). */
  ts: number;
}

export interface TickerDeps {
  bars: BarStore;
  symbols: string[];
  onTick: (tick: Tick) => void;
  chaos?: ChaosController;
  now?: () => number;
  random?: () => number;
  /** 0 = manual stepping (tests drive pumpOnce, no timers). Default 1000. */
  intervalMs?: number;
}

export interface Ticker {
  stop(): void;
  pumpOnce(): void;
}

/** Tick merge rule: same bucket folds in, a new bucket opens a bar. */
export function tickBar(last: Bar | undefined, t: number, price: number): Bar {
  if (last && last.t === t) {
    return {
      t,
      o: last.o,
      h: Math.max(last.h, price),
      l: Math.min(last.l, price),
      c: price,
      v: last.v,
    };
  }
  return { t, o: price, h: price, l: price, c: price, v: 0 };
}

export function startTicker(deps: TickerDeps): Ticker {
  const chaos = deps.chaos ?? createChaos();
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const random = deps.random ?? Math.random;
  const lastTick = new Map<string, Tick>();

  const emit = (tick: Tick) => {
    if (chaos.suppressNext()) return; // live-mode drop fallback, see chaos.ts
    deps.onTick(tick);
  };

  const pumpOnce = () => {
    const plan = chaos.beginIteration();
    if (plan.stalled) return;
    const ts = now() + chaos.offset();
    const t = Math.floor(ts / STEP) * STEP;

    for (const symbol of deps.symbols) {
      const series = deps.bars.get(symbol, "1m");
      const open = series[series.length - 1];
      if (!open) continue;

      const prev = lastTick.get(symbol);
      if (plan.duplicate && prev) {
        // Resend the previous message twice: value-identical to the client's
        // open bar, so its duplicate counter moves and nothing else does.
        emit(prev);
        emit(prev);
        continue;
      }

      const price = open.c * (1 + (random() - 0.5) * 0.001);
      const bar = tickBar(open, t, price);
      deps.bars.upsert(symbol, bar);
      const tick: Tick = { symbol, price, bar, ts };
      lastTick.set(symbol, tick);
      emit(tick);

      if (plan.outOfOrder) {
        // tf-scaled: the correction is for a real bar OUT_OF_ORDER_BARS positions
        // back on the requested timeframe's series, so the client revises an older
        // chart bar on any tf (the store's upsert never sees this late tick).
        const lateSeries = deps.bars.get(symbol, plan.tf);
        const source = lateSeries[Math.max(0, lateSeries.length - 1 - OUT_OF_ORDER_BARS)];
        if (source !== undefined && lateSeries.length > 1) {
          const latePrice = source.c * 1.0001;
          const lateBar: Bar = {
            ...source,
            h: Math.max(source.h, latePrice),
            l: Math.min(source.l, latePrice),
            c: latePrice,
          };
          emit({ symbol, price: latePrice, bar: lateBar, ts: source.t });
        }
      }
    }
  };

  const timer = deps.intervalMs === 0 ? undefined : setInterval(pumpOnce, deps.intervalMs ?? 1000);
  return {
    pumpOnce,
    stop: () => {
      if (timer) clearInterval(timer);
    },
  };
}
