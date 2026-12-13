// Anchored, risk-adjusted comparison math. The anchor is an absolute unix
// timestamp, so panning, zooming and a timeframe switch never move the question.
// Beta is estimated on a fixed trailing window ending at the anchor; it is a
// descriptive transform, not a prediction. Pure: no DOM, no state.

import type { Bar } from "./types.ts";

const MIN_PAIRS = 20;
const LOOKBACK = 120;

/** Index of the last bar with `t <= anchorT`, or -1. Bars are ascending. */
function lastAtOrBefore(bars: readonly Bar[], anchorT: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t <= anchorT) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Index of the bar whose open time is exactly `t`, or -1. Bars are ascending. */
function exactIndex(bars: readonly Bar[], t: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const bt = bars[mid]!.t;
    if (bt === t) return mid;
    if (bt < t) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/**
 * The bar the anchor resolves to: the last bar at or before `anchorT`, clamped
 * into the buffer. An anchor before the data resolves to the first bar.
 */
export function anchorBar(bars: readonly Bar[], anchorT: number): Bar | undefined {
  if (bars.length === 0) return undefined;
  const i = lastAtOrBefore(bars, anchorT);
  return bars[i >= 0 ? i : 0];
}

/** Same resolution, plus whether the pinned time predates the buffer. */
export function resolveAnchor(
  bars: readonly Bar[],
  anchorT: number,
): { bar: Bar; beforeData: boolean } | null {
  const bar = anchorBar(bars, anchorT);
  if (bar === undefined) return null;
  return { bar, beforeData: anchorT < bars[0]!.t };
}

/** `(p / p0 - 1) * 100`; a zero or non-finite base falls back to 1. */
export function anchoredPct(p: number, p0: number): number {
  const base = Number.isFinite(p0) && p0 !== 0 ? p0 : 1;
  return (p / base - 1) * 100;
}

/** Return net of what the primary's usual co-movement predicted. */
export function excessPct(comparisonPct: number, primaryPct: number, beta: number): number {
  return comparisonPct - beta * primaryPct;
}

/**
 * Beta of the comparison regressed on the primary: cov / var of simple returns
 * over the last `lookback` aligned bars ending at the anchor. Alignment is on
 * exact `t`. `null` when fewer than 20 pairs or the primary is flat — callers
 * fall back to beta 1 and say so.
 */
export function estimateBeta(
  primary: readonly Bar[],
  comparison: readonly Bar[],
  anchorT: number,
  lookback = LOOKBACK,
): number | null {
  const end = lastAtOrBefore(primary, anchorT);
  if (end < 0) return null;
  const from = Math.max(0, end - lookback);
  const aligned: { p: number; s: number }[] = [];
  for (let i = from; i <= end; i++) {
    const bar = primary[i]!;
    const j = exactIndex(comparison, bar.t);
    if (j >= 0) aligned.push({ p: bar.c, s: comparison[j]!.c });
  }
  const pairs = aligned.length - 1;
  if (pairs < MIN_PAIRS) return null;

  const rp: number[] = [];
  const rs: number[] = [];
  for (let i = 1; i < aligned.length; i++) {
    const a = aligned[i - 1]!;
    const b = aligned[i]!;
    // a non-positive close is a bad print; no beta beats a wrong one
    if (!(a.p > 0 && b.p > 0 && a.s > 0 && b.s > 0)) return null;
    rp.push(b.p / a.p - 1);
    rs.push(b.s / a.s - 1);
  }
  const meanP = rp.reduce((sum, v) => sum + v, 0) / rp.length;
  const meanS = rs.reduce((sum, v) => sum + v, 0) / rs.length;
  let cov = 0;
  let varP = 0;
  for (let i = 0; i < rp.length; i++) {
    const dx = rp[i]! - meanP;
    cov += dx * (rs[i]! - meanS);
    varP += dx * dx;
  }
  return varP > 1e-18 ? cov / varP : null;
}
