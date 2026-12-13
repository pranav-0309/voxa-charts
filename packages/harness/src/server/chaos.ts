// Chaos controller: the demo panel's "make the feed lie" state machine. The
// pump consumes one-shot flags per iteration, so tests can step it without timers.

import type { Timeframe } from "./types.ts";
import { TIMEFRAME_SECONDS } from "./types.ts";

export type ChaosKind = "duplicate" | "out-of-order" | "drop" | "stall" | "resume" | "reset";

export const CHAOS_KINDS: readonly ChaosKind[] = [
  "duplicate",
  "out-of-order",
  "drop",
  "stall",
  "resume",
  "reset",
];

export interface ChaosIteration {
  stalled: boolean;
  duplicate: boolean;
  outOfOrder: boolean;
  /** Timeframe the chaos was requested for: out-of-order targets its series. */
  tf: Timeframe;
}

export interface ChaosController {
  command(kind: ChaosKind, tf?: Timeframe): void;
  /** The live pump has no iterations; it checks stall and suppression per event. */
  stalled(): boolean;
  /** Consumes the one-shot flags. While stalled nothing is consumed or advanced. */
  beginIteration(): ChaosIteration;
  /** Replay clock offset in seconds, added to now() when bucketing bars.
   *  `reset` never rewinds it: the tape stays at its current time. */
  offset(): number;
  /** Live-mode drop fallback: consumes one pending suppression. */
  suppressNext(): boolean;
}

export function createChaos(mode: "replay" | "live" = "replay"): ChaosController {
  let stalled = false;
  let duplicate = false;
  let outOfOrder = false;
  let tf: Timeframe = "1m";
  let pendingDrop = 0;
  let clockOffset = 0;
  let suppressions = 0;

  return {
    command(kind, requested = "1m") {
      tf = requested;
      switch (kind) {
        case "duplicate":
          duplicate = true;
          break;
        case "out-of-order":
          outOfOrder = true;
          break;
        case "drop":
          // tf-scaled: 4 steps of the requested timeframe leave exactly 3 bars
          // missing between neighbours (detectGaps counts round(Δ/step) − 1).
          // shortcut: a live feed cannot rewind its clock, so drop degrades to
          // suppressing the next 3 chart ticks; unverified without a Twelve Data key.
          if (mode === "live") suppressions = 3;
          else pendingDrop = 4 * TIMEFRAME_SECONDS[requested];
          break;
        case "stall":
          stalled = true;
          break;
        case "resume":
          stalled = false;
          break;
        case "reset":
          // Clear chaos and resume, never rewind: the tape keeps its (possibly
          // future-shifted) clock or the store would reject every later tick.
          stalled = false;
          duplicate = false;
          outOfOrder = false;
          pendingDrop = 0;
          suppressions = 0;
          break;
      }
    },
    stalled: () => stalled,
    beginIteration() {
      if (stalled) return { stalled: true, duplicate: false, outOfOrder: false, tf };
      clockOffset += pendingDrop;
      pendingDrop = 0;
      const plan = { stalled: false, duplicate, outOfOrder, tf };
      duplicate = false;
      outOfOrder = false;
      return plan;
    },
    offset: () => clockOffset,
    suppressNext() {
      if (suppressions <= 0) return false;
      suppressions -= 1;
      return true;
    },
  };
}
