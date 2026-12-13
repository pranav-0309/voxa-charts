import type { Bar } from "./types.ts";

export type SessionName = "Asia" | "London" | "NY";

// shortcut: fixed UTC windows, no DST. Crypto is 24/7 and FX is near-closed on
// weekends; swap in IANA session rules if equity hours must be exact.
const WINDOWS: Record<SessionName, { openHour: number; closeHour: number }> = {
  Asia: { openHour: 0, closeHour: 9 },
  London: { openHour: 7, closeHour: 16 },
  NY: { openHour: 13, closeHour: 20 },
};

export interface SessionStats {
  name: SessionName;
  active: boolean;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  bars: number;
}

const DAY = 86_400;

/** Today's OHLC per session, computed server-side so the agent never does tz math. */
export function sessionsFor(
  bars: Bar[],
  nowSec: number,
  window: Record<SessionName, { openHour: number; closeHour: number }> = WINDOWS,
): SessionStats[] {
  const dayStart = Math.floor(nowSec / DAY) * DAY;
  return (Object.keys(window) as SessionName[]).map((name) => {
    const { openHour, closeHour } = window[name];
    const from = dayStart + openHour * 3600;
    const to = dayStart + closeHour * 3600;
    const slice = bars.filter((b) => b.t >= from && b.t < to);
    const first = slice[0];
    const last = slice[slice.length - 1];
    return {
      name,
      active: nowSec >= from && nowSec < to,
      open: first?.o ?? null,
      high: slice.length ? Math.max(...slice.map((b) => b.h)) : null,
      low: slice.length ? Math.min(...slice.map((b) => b.l)) : null,
      close: last?.c ?? null,
      bars: slice.length,
    };
  });
}
