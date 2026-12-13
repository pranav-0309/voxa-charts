import type { Bar, Timeframe } from "./types.ts";
import { TIMEFRAME_SECONDS } from "./types.ts";
import { aggregate, type BarStore } from "./bars.ts";

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};

/** Labelled replay data, only used when no feed key is configured. */
export function replaySeries(symbol: string, tf: Timeframe, count: number, endSec = Math.floor(Date.now() / 1000)): Bar[] {
  const step = TIMEFRAME_SECONDS[tf];
  const last = Math.floor(endSec / step) * step;
  const seed = [...symbol].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7) ^ step;
  const random = mulberry32(seed);
  const vol = 0.002 + (step / 86_400) * 0.05;

  let price = symbol.startsWith("BTC") ? 92_000 : symbol.startsWith("EUR") ? 1.084 : 214;
  const bars: Bar[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const open = price;
    const close = open * (1 + (random() - 0.5) * vol * 2);
    const wick = open * vol * random();
    bars.push({
      t: last - i * step,
      o: open,
      h: Math.max(open, close) + wick,
      l: Math.min(open, close) - wick,
      c: close,
      v: Math.round(10 + random() * 90),
    });
    price = close;
  }
  return bars;
}

export function seedReplay(store: BarStore, symbols: string[]): void {
  for (const symbol of symbols) {
    const minute = replaySeries(symbol, "1m", 5000);
    store.seed(symbol, "1m", minute);
    store.seed(symbol, "5m", aggregate(minute, "5m"));
    store.seed(symbol, "15m", aggregate(minute, "15m"));
    store.seed(symbol, "1h", aggregate(minute, "1h"));
    const daily = replaySeries(symbol, "1d", 5000);
    // Anchor both ends to the same level so the ladder doesn't jump on tf switch.
    const scale = minute.at(-1)!.c / daily.at(-1)!.c;
    store.seed(
      symbol,
      "1d",
      daily.map((b) => ({ ...b, o: b.o * scale, h: b.h * scale, l: b.l * scale, c: b.c * scale })),
    );
  }
}
