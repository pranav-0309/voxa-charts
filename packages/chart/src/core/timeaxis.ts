// Time axis labels: pick a label step whose pixel spacing fits, then place
// labels on round UTC boundaries so they never jitter while panning. Pure: no DOM.

import type { Rect } from "./frame-types.ts";
import type { Bar } from "./types.ts";
import { indexOfTime, startIndex, viewOf, type Viewport } from "./viewport.ts";

const STEP_LADDER = [
  1, 2, 5, 10, 15, 30, 60, 300, 900, 1800, 3600, 14_400, 21_600, 43_200, 86_400, 604_800,
];

const LARGEST_STEP = 604_800;

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** Smallest ladder step whose label spacing `barWidth * step / secondsPerBar` fits. */
export function chooseStep(secondsPerBar: number, barWidth: number, minLabelPx = 80): number {
  if (!(secondsPerBar > 0) || !(barWidth > 0)) return LARGEST_STEP;
  const minPx = minLabelPx > 0 ? minLabelPx : 80;
  for (const s of STEP_LADDER) {
    if ((barWidth * s) / secondsPerBar >= minPx) return s;
  }
  return LARGEST_STEP;
}

export function timeLabels(
  vp: Viewport,
  bars: Bar[],
  step: number, // seconds per bar (contract name); the label step is chosen below
  plot: Rect,
  minLabelPx = 80,
): { x: number; label: string }[] {
  if (bars.length === 0 || !(vp.barsInView > 0) || !(plot.w > 0)) return [];
  const minPx = minLabelPx > 0 ? minLabelPx : 80;
  const barWidth = plot.w / vp.barsInView;
  const labelStep = chooseStep(step, barWidth, minPx);
  const { from, to } = viewOf(vp, step);
  const startIdx = startIndex(vp, bars, step);
  const out: { x: number; label: string }[] = [];
  // Multiples of labelStep are UTC round boundaries (unix time is UTC-based).
  for (let t = Math.ceil(from / labelStep) * labelStep; t <= to; t += labelStep) {
    const x = plot.x + (indexOfTime(bars, t, step) - startIdx) * barWidth;
    // Greedy thin: the ladder's largest step can still be tighter than minPx.
    if (out.length > 0 && x - out[out.length - 1]!.x < minPx) continue;
    out.push({ x, label: formatTime(t, labelStep) });
  }
  return out;
}

/** The axis' day-and-year label ("Mar 3 '26"); also used by the compare anchor line. */
export function formatAnchor(t: number): string {
  const d = new Date(t * 1000);
  // Always carry the year: a scroll-back view can sit in any year, and "Nov 25"
  // alone cannot tell 2024 from 2026.
  const yy = String(d.getUTCFullYear() % 100).padStart(2, "0");
  return `${MONTHS[d.getUTCMonth()]!} ${d.getUTCDate()} '${yy}`;
}

function formatTime(t: number, labelStep: number): string {
  const d = new Date(t * 1000);
  if (labelStep < 86_400) {
    const midnight = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0;
    // Intraday labels are times, except at UTC midnight: a date there is what
    // tells a multi-day 1m/1h view which day it is looking at.
    if (!midnight) {
      return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
    }
  }
  return formatAnchor(t);
}
