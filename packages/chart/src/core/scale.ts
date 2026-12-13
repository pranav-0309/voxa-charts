// Price -> pixel mapping for one pane. `yOf`/`pOf` are one affine transform in
// (optionally log) price space. Pure: no DOM.

import type { PriceRange, Rect } from "./frame-types.ts";

export interface PriceScale {
  /** Displayed price bounds of the pane (untransformed). */
  min: number;
  max: number;
  yOf(p: number): number;
  pOf(y: number): number;
  ticks: { p: number; y: number; label: string }[];
}

/** Natural padded bounds of `values` (untransformed); `log` is the transform actually used. */
export function priceBounds(values: number[], log: boolean, pad = 0.05): PriceRange & { log: boolean } {
  const finite = values.filter(Number.isFinite);
  let useLog = log;
  let used = finite;
  if (log) {
    const positive = finite.filter((v) => v > 0);
    if (positive.length >= 2) used = positive;
    else useLog = false; // a log range needs at least 2 positive values
  }
  const t = (p: number) => (useLog ? Math.log(p) : p);
  const un = (x: number) => (useLog ? Math.exp(x) : x);

  // Transformed-space bounds. Empty input stays 1..2 so nothing divides by zero
  // (that path always has useLog false, since 0 positives fall back to linear).
  let lo = 1;
  let hi = 2;
  if (used.length > 0) {
    lo = Infinity;
    hi = -Infinity;
    for (const v of used) {
      const x = t(v);
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
    const p = (hi - lo) * pad; // pad both ends
    lo -= p;
    hi += p;
    if (lo === hi) {
      const e = Math.max(1, Math.abs(lo) * 0.01); // flat range: give the pane height
      lo -= e;
      hi += e;
    }
  }
  return { min: un(lo), max: un(hi), log: useLog };
}

export function priceScale(values: number[], rect: Rect, log: boolean, pad = 0.05, fixed?: PriceRange): PriceScale {
  const natural = priceBounds(values, log, pad);
  const useLog = natural.log;
  const t = (p: number) => (useLog ? Math.log(p) : p);
  const un = (x: number) => (useLog ? Math.exp(x) : x);
  // a usable fixed range IS the displayed domain (the API's eased range), unpadded
  const shown: PriceRange =
    fixed !== undefined && Number.isFinite(fixed.min) && Number.isFinite(fixed.max) && fixed.max > fixed.min
      ? fixed
      : natural;
  const lo = t(shown.min);
  const hi = t(shown.max);
  const span = hi - lo;
  const yOf = (p: number) => rect.y + ((hi - t(p)) / span) * rect.h;
  const pOf = (y: number) => un(hi - ((y - rect.y) / rect.h) * span);
  const ticks = niceTicks(shown.min, shown.max, 5).map((p) => ({ p, y: yOf(p), label: formatPrice(p) }));
  return { min: shown.min, max: shown.max, yOf, pOf, ticks };
}

/**
 * One easing step from `prev` toward `target`, or `null` inside the deadband:
 * a settled range must not snap to the target, or the ticks re-jitter forever.
 */
export function nextRange(prev: PriceRange, target: PriceRange, k = 0.22, epsilon = 0.001): PriceRange | null {
  if (![prev.min, prev.max, target.min, target.max].every(Number.isFinite)) return null;
  const tol = Math.max(Math.abs(target.max - target.min), 1e-9) * epsilon;
  if (Math.abs(target.min - prev.min) <= tol && Math.abs(target.max - prev.max) <= tol) return null;
  return {
    min: prev.min + (target.min - prev.min) * k,
    max: prev.max + (target.max - prev.max) * k,
  };
}

/**
 * Deterministic, locale-free price label: 2 decimals at |p| >= 1, 4 at >= 0.01,
 * 6 below; trailing zeros past the 2nd decimal are trimmed ("0.5000" -> "0.50")
 * and integer digits are grouped in threes ("1234.5" -> "1,234.50").
 */
export function formatPrice(p: number): string {
  if (!Number.isFinite(p)) return String(p);
  const a = Math.abs(p);
  const fixed = p.toFixed(a >= 1 ? 2 : a >= 0.01 ? 4 : 6);
  const dot = fixed.indexOf(".");
  let frac = fixed.slice(dot + 1).replace(/0+$/, "");
  while (frac.length < 2) frac += "0";
  const neg = p < 0;
  const int = fixed.slice(neg ? 1 : 0, dot).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + int + "." + frac;
}

/** Classic 1/2/5*10^n step; `count` is the rough number of intervals. */
export function niceTicks(min: number, max: number, count: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || !(count >= 1) || !(max > min)) return [];
  const raw = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  // 1e-6 slack: a bound that lands on a step must not be cut by float noise.
  const kLo = Math.ceil(min / step - 1e-6);
  const kHi = Math.floor(max / step + 1e-6);
  const out: number[] = [];
  for (let k = kLo; k <= kHi; k++) out.push(k * step + 0); // +0 so ceil's -0 never leaks into a tick
  return out;
}
