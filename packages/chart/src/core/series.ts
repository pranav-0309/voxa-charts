// Series-level truth — where the buffer says what it is missing. No DOM here,
// ever: this file must port to Dart as-is.

import type { Bar } from "./types.ts";

/** A hole in the buffer: `count` bars are missing between `fromT` and `toT`. */
export interface Gap {
  fromT: number;
  toT: number;
  count: number;
}

/**
 * Every consecutive pair further apart than 1.5 steps is a gap. The missing
 * bars are counted and shown, never invented.
 */
export function detectGaps(bars: Bar[], step: number): Gap[] {
  const gaps: Gap[] = [];
  for (let i = 1; i < bars.length; i++) {
    const delta = bars[i]!.t - bars[i - 1]!.t;
    if (delta > step * 1.5) {
      gaps.push({ fromT: bars[i - 1]!.t, toT: bars[i]!.t, count: Math.round(delta / step) - 1 });
    }
  }
  return gaps;
}
