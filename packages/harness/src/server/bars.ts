import type { Bar, Timeframe } from "./types.ts";
import { TIMEFRAMES, TIMEFRAME_SECONDS } from "./types.ts";

export const MAX_BARS = 20_000;

/** Buckets ascending 1m (or any finer) bars up to `tf`. Replaces the open bar too. */
export function aggregate(source: Bar[], tf: Timeframe): Bar[] {
  const step = TIMEFRAME_SECONDS[tf];
  const out: Bar[] = [];
  for (const bar of source) {
    const t = Math.floor(bar.t / step) * step;
    const last = out[out.length - 1];
    if (last && t === last.t) {
      last.h = Math.max(last.h, bar.h);
      last.l = Math.min(last.l, bar.l);
      last.c = bar.c;
      last.v = (last.v ?? 0) + (bar.v ?? 0);
    } else if (last && t < last.t) {
      continue; // out-of-order input cannot rewrite history
    } else {
      out.push({ t, o: bar.o, h: bar.h, l: bar.l, c: bar.c, v: bar.v });
    }
  }
  return out;
}

const sortDedupe = (bars: Bar[]): Bar[] => {
  const byTime = new Map(bars.map((b) => [b.t, b]));
  return [...byTime.values()].sort((a, b) => a.t - b.t).slice(-MAX_BARS);
};

/** Live upserts grow the arrays too; the seed cap must hold for them as well. */
const capSeries = (series: Bar[]): void => {
  if (series.length > MAX_BARS) series.splice(0, series.length - MAX_BARS);
};

/** One sorted array per (symbol, timeframe). The renderer's native shape. */
export class BarStore {
  private series = new Map<string, Map<Timeframe, Bar[]>>();

  seed(symbol: string, tf: Timeframe, bars: Bar[]): void {
    const perSymbol = this.series.get(symbol) ?? new Map<Timeframe, Bar[]>();
    perSymbol.set(tf, sortDedupe(bars));
    this.series.set(symbol, perSymbol);
  }

  get(symbol: string, tf: Timeframe): Bar[] {
    return this.series.get(symbol)?.get(tf) ?? [];
  }

  has(symbol: string, tf: Timeframe): boolean {
    return this.get(symbol, tf).length > 0;
  }

  /** Time-cursor paging: the bars immediately before `before`, oldest first. */
  history(
    symbol: string,
    tf: Timeframe,
    before?: number,
    limit = 1000,
  ): { bars: Bar[]; hasMore: boolean } {
    const bars = this.get(symbol, tf);
    let end = bars.length;
    if (before != null) {
      const firstAtOrAfter = bars.findIndex((b) => b.t >= before);
      if (firstAtOrAfter !== -1) end = firstAtOrAfter;
    }
    const capped = Math.min(limit, 5000);
    const start = Math.max(0, end - capped);
    return { bars: bars.slice(start, end), hasMore: start > 0 };
  }

  /**
   * Applies a tick-bucketed 1m bar. Last bar only: an update, never a setData,
   * and coarser series get a last-bar touch rather than a re-aggregate.
   */
  upsert(symbol: string, bar: Bar): void {
    const perSymbol = this.series.get(symbol);
    const one = perSymbol?.get("1m");
    if (!perSymbol || !one) return;

    const last = one[one.length - 1];
    if (last && bar.t < last.t) return; // late tick, already closed
    const deltaV = (bar.v ?? 0) - (last && last.t === bar.t ? (last.v ?? 0) : 0);
    if (last && last.t === bar.t) one[one.length - 1] = { ...bar };
    else one.push({ ...bar });
    capSeries(one);

    for (const tf of TIMEFRAMES.slice(1)) {
      const series = perSymbol.get(tf);
      if (!series?.length) continue;
      const bucketT = Math.floor(bar.t / TIMEFRAME_SECONDS[tf]) * TIMEFRAME_SECONDS[tf];
      const open = series[series.length - 1];
      if (open && open.t === bucketT) {
        open.h = Math.max(open.h, bar.h);
        open.l = Math.min(open.l, bar.l);
        open.c = bar.c;
        open.v = (open.v ?? 0) + deltaV;
      } else if (open && bucketT > open.t) {
        series.push({ t: bucketT, o: bar.o, h: bar.h, l: bar.l, c: bar.c, v: bar.v });
        capSeries(series);
      }
    }
  }
}
