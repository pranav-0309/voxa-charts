// Update pipeline — one canonical bar shape and one function that folds an
// update into an ascending bar array in place. No DOM here, ever: this file
// must port to Dart as-is.

import type { Bar, Update } from "./types.ts";

/** Millisecond timestamps (> 1e12) collapse to rounded seconds; seconds pass. */
export function normalizeTime(t: number): number {
  return t > 1e12 ? Math.round(t / 1000) : t;
}

const BAR_SHAPE = "bar shape: expected { t, o, h, l, c, v? }";
const UPDATE_SHAPE = "update shape: expected a tick { t, price, volume? } or a bar { t, o, h, l, c, v? }";

const barErr = (why: string): Error => new Error(`${BAR_SHAPE}: ${why}`);

const num = (v: unknown, name: string): number => {
  if (typeof v !== "number" || !Number.isFinite(v)) throw barErr(`${name} must be a finite number`);
  return v;
};

/** Validates one bar at the trust boundary and returns a clean copy. */
export function validateBar(input: unknown): Bar {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw barErr("not an object");
  }
  const r = input as Record<string, unknown>;
  if ("price" in r) throw barErr("got a tick { t, price }, not a bar");
  const t = normalizeTime(num(r.t, "t"));
  const o = num(r.o, "o");
  const h = num(r.h, "h");
  const l = num(r.l, "l");
  const c = num(r.c, "c");
  if (l > h) throw barErr("l > h");
  if (o < l || o > h) throw barErr("o outside [l, h]");
  if (c < l || c > h) throw barErr("c outside [l, h]");
  const bar: Bar = { t, o, h, l, c };
  if (typeof r.v === "number" && Number.isFinite(r.v)) bar.v = r.v;
  return bar;
}

export type UpdateKind = "tick" | "new" | "duplicate" | "corrected" | "out-of-order" | "dropped" | "gap";

export interface ApplyResult {
  kind: UpdateKind;
  /** Bar index touched (insertion index when pushed); -1 when dropped. */
  index: number;
  revision: boolean;
}

/** Binary search for the bar with open time `t`; -1 when the buffer has none. */
function indexOf(bars: Bar[], t: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const mt = bars[mid]!.t;
    if (mt === t) return mid;
    if (mt < t) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/**
 * Applies one update to the ascending buffer in place. A tick buckets onto the
 * step lattice anchored at the open bar; a bar carries its own open time.
 */
export function applyUpdate(bars: Bar[], update: Update, step: number): ApplyResult {
  const hasPrice = "price" in update;
  const hasOhlc = "o" in update || "h" in update || "l" in update || "c" in update;
  if (hasPrice === hasOhlc) throw new Error(`${UPDATE_SHAPE}: got both or neither`);

  const open = bars[bars.length - 1];
  let t: number;
  let make: (t: number) => Bar;
  let merge: (target: Bar) => void;
  let same: (target: Bar) => boolean;

  if ("price" in update) {
    const { price } = update;
    if (!Number.isFinite(price) || !Number.isFinite(update.t)) {
      throw new Error(`${UPDATE_SHAPE}: t and price must be finite numbers`);
    }
    const vol = typeof update.volume === "number" && Number.isFinite(update.volume) ? update.volume : undefined;
    const nt = normalizeTime(update.t);
    // Lattice slots run `step` off the open bar, so mid-interval ticks bucket
    // and a series that starts off the wall-clock grid keeps its phase.
    t = open === undefined ? nt : open.t + Math.floor((nt - open.t) / step) * step;
    make = (tt) => {
      const b: Bar = { t: tt, o: price, h: price, l: price, c: price };
      if (vol !== undefined) b.v = vol;
      return b;
    };
    merge = (target) => {
      target.h = Math.max(target.h, price);
      target.l = Math.min(target.l, price);
      target.c = price;
      if (vol !== undefined) target.v = (target.v ?? 0) + vol;
    };
    // A resend is a duplicate only when applying it would change nothing at all.
    same = (target) => price === target.c && price <= target.h && price >= target.l && (vol ?? 0) === 0;
  } else {
    const bar = validateBar(update);
    t = bar.t;
    make = () => bar;
    merge = (target) => {
      target.o = bar.o;
      target.h = bar.h;
      target.l = bar.l;
      target.c = bar.c;
      if (bar.v !== undefined) target.v = bar.v;
      else delete target.v;
    };
    same = (target) =>
      bar.o === target.o && bar.h === target.h && bar.l === target.l && bar.c === target.c &&
      (bar.v ?? 0) === (target.v ?? 0);
  }

  if (open === undefined) {
    bars.push(make(t));
    return { kind: "new", index: 0, revision: false };
  }
  if (t === open.t) {
    const index = bars.length - 1;
    if (same(open)) return { kind: "duplicate", index, revision: false };
    merge(open);
    return { kind: hasPrice ? "tick" : "corrected", index, revision: false };
  }
  if (t < open.t) {
    const found = indexOf(bars, t);
    if (found < 0) return { kind: "dropped", index: -1, revision: false };
    merge(bars[found]!);
    return { kind: "out-of-order", index: found, revision: true };
  }
  // shortcut: a sub-step closed bar appends instead of merging into the open
  // bar; upgrade if a feed sends bars with mid-interval open times.
  bars.push(make(t));
  return { kind: t - open.t > step * 1.5 ? "gap" : "new", index: bars.length - 1, revision: false };
}
