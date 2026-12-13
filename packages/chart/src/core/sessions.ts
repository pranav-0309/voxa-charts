// Session levels for the honest chart: the previous UTC day's high/low/close
// and the current UTC day's open, straight from the primary buffer. No DOM
// here, ever: this file must port to Dart as-is.

import type { Bar } from "./types.ts";

const DAY = 86_400;

export interface SessionLevels {
  prevHigh: number | null;
  prevLow: number | null;
  prevClose: number | null;
  dayOpen: number | null;
}

/**
 * Days are UTC and anchored on `now`, so a feed that died just after midnight
 * still labels the bar-filled day as "previous". Missing days stay null and
 * the caller skips them.
 */
export function sessionLevels(bars: Bar[], now: number): SessionLevels {
  const dayStart = Math.floor(now / DAY) * DAY;
  const prevStart = dayStart - DAY;
  const out: SessionLevels = { prevHigh: null, prevLow: null, prevClose: null, dayOpen: null };
  for (const b of bars) {
    if (b.t >= prevStart && b.t < dayStart) {
      out.prevHigh = out.prevHigh === null ? b.h : Math.max(out.prevHigh, b.h);
      out.prevLow = out.prevLow === null ? b.l : Math.min(out.prevLow, b.l);
      out.prevClose = b.c; // ascending input: the last previous-day bar wins
    } else if (b.t >= dayStart && out.dayOpen === null) {
      out.dayOpen = b.o;
    }
  }
  return out;
}
