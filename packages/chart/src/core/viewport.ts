// Viewport math in bar-time units: the view is `{ anchorT, barsInView }`, where
// `anchorT` is the left edge as a unix-seconds bar open time and `barsInView`
// is the view width in bars (fractional allowed). Pure: no DOM, no mutation.

import type { Bar, View } from "./types.ts";

export interface Viewport {
  /** Left edge of the view, unix seconds. */
  anchorT: number;
  /** View width in bars; fractional so zoom stays smooth. */
  barsInView: number;
}

/** Right pad at fit, in bar steps past the last bar's open time. */
const FIT_RIGHT_PAD = 2;

export function fitViewport(bars: Bar[], step: number, barsInView = 120): Viewport {
  const last = bars[bars.length - 1];
  if (last === undefined) return { anchorT: 0, barsInView: 1 };
  const n = Math.min(Math.max(barsInView, 1), bars.length);
  const anchorT = bars[bars.length - n]!.t;
  // Window runs from the first shown bar's open to lastT + FIT_RIGHT_PAD steps,
  // i.e. (n - 1) + FIT_RIGHT_PAD bar widths.
  return { anchorT, barsInView: n - 1 + FIT_RIGHT_PAD };
}

/**
 * `barsInView` clamps to `[1, max(barCount, 1)]`. With `firstT` (bars[0].t) the
 * anchor also clamps to the scrollable window around the buffer
 * `[firstT, firstT + (barCount - 1) * step]`: at most one screen of blank left
 * of the first bar, never past the last bar. `firstT` is a trailing extension —
 * the frozen `barCount`/`step` pair alone cannot locate the buffer in time, so
 * without it only `barsInView` can clamp.
 */
export function clampViewport(vp: Viewport, barCount: number, step: number, firstT?: number): Viewport {
  const barsInView = Math.min(Math.max(vp.barsInView, 1), Math.max(barCount, 1));
  let anchorT = vp.anchorT;
  if (firstT !== undefined && barCount > 0) {
    const lastT = firstT + (barCount - 1) * step;
    anchorT = Math.min(Math.max(anchorT, firstT - barsInView * step), lastT);
  }
  return { anchorT, barsInView };
}

export function viewOf(vp: Viewport, step: number): View {
  return { from: vp.anchorT, to: vp.anchorT + vp.barsInView * step };
}

export function viewportFromView(view: View, step: number, barCount: number, firstT?: number): Viewport {
  return clampViewport(
    { anchorT: view.from, barsInView: (view.to - view.from) / step },
    barCount,
    step,
    firstT,
  );
}

/**
 * Zoom around `anchorT` (the time under the cursor): the cursor's fractional
 * position `f` in the view must keep showing the same time, so
 * `newAnchorT = cursorT - f * newBarsInView * step` (zoom in = factor < 1).
 */
export function zoomViewport(
  vp: Viewport,
  factor: number,
  anchorT: number,
  barCount: number,
  step: number,
  firstT?: number,
): Viewport {
  const barsInView = Math.min(Math.max(vp.barsInView * factor, 1), Math.max(barCount, 1));
  const f = (anchorT - vp.anchorT) / step / vp.barsInView;
  return clampViewport({ anchorT: anchorT - f * barsInView * step, barsInView }, barCount, step, firstT);
}

/** `deltaT > 0` is a drag to the right, which moves the view left. */
export function panViewport(
  vp: Viewport,
  deltaT: number,
  barCount: number,
  step: number,
  firstT?: number,
): Viewport {
  return clampViewport({ anchorT: vp.anchorT - deltaT, barsInView: vp.barsInView }, barCount, step, firstT);
}

/**
 * Fractional array position of time `t`. Cells are index-packed like the
 * candles, so between bars we interpolate within the straddling cell and holes
 * compress away exactly like the packed cells; only before the first and after
 * the last bar does time run at `step` slope. Empty buffer -> 0.
 */
export function indexOfTime(bars: Bar[], t: number, step: number): number {
  const n = bars.length;
  if (n === 0) return 0;
  const first = bars[0]!.t;
  const last = bars[n - 1]!.t;
  if (t <= first) return (t - first) / step;
  if (t >= last) return n - 1 + (t - last) / step;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t <= t) lo = mid;
    else hi = mid;
  }
  return lo + (t - bars[lo]!.t) / (bars[lo + 1]!.t - bars[lo]!.t);
}

/** Fractional index of the view's left edge in the buffer. */
export function startIndex(vp: Viewport, bars: Bar[], step: number): number {
  return indexOfTime(bars, vp.anchorT, step);
}
