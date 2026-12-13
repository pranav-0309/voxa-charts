// App state plus the server-shape -> library-shape mapping. Wire drawings only
// map for hline/zone/marker (the three the library draws) and indicator formula
// strings only map for the simple forms; anything else is ignored on purpose.

import type { Bar, CompareMode, Drawing, IndicatorSpec, Timeframe } from "voxa-charts";
import type { WireDrawing } from "./api.ts";

export interface Comparison {
  symbol: string;
  bars: Bar[];
}

export interface AppState {
  symbols: string[];
  primary: string;
  timeframe: Timeframe;
  sessions: boolean;
  feed: "live" | "replay";
  comparisons: Comparison[];
  compareMode: CompareMode;
  /** Pinned compare anchor in unix seconds; null until the chart resolves one. */
  compareAnchorT: number | null;
  indicators: IndicatorSpec[];
  drawings: Drawing[];
  bars: Bar[];
}

export function createState(): AppState {
  return {
    symbols: [],
    primary: "BTC/USD",
    timeframe: "1m",
    sessions: false,
    feed: "replay",
    comparisons: [],
    compareMode: "percent",
    compareAnchorT: null,
    indicators: [],
    drawings: [],
    bars: [],
  };
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Map a wire drawing to the library's Drawing; null for anything unmapped. */
export function mapDrawing(wire: WireDrawing): Drawing | null {
  const style = wire.style ?? {};
  if (wire.type === "hline" && finite(wire.price)) {
    return {
      type: "hline",
      id: wire.id,
      price: wire.price,
      label: wire.label,
      color: style.color,
      width: style.width,
      dash: style.dash,
    };
  }
  if (wire.type === "zone") {
    const from = wire.from;
    const to = wire.to;
    if (!from || !to) return null;
    if (!finite(from.t) || !finite(from.p) || !finite(to.t) || !finite(to.p)) return null;
    return {
      type: "zone",
      id: wire.id,
      from: { t: from.t, p: from.p },
      to: { t: to.t, p: to.p },
      label: wire.label,
      color: style.color,
      fill: style.fill,
      dash: style.dash,
    };
  }
  if (wire.type === "marker" && finite(wire.t) && finite(wire.p)) {
    return {
      type: "marker",
      id: wire.id,
      t: wire.t,
      p: wire.p,
      side: wire.side ?? "info",
      label: wire.label,
      color: style.color,
    };
  }
  return null;
}

/**
 * Map a formula like "sma(20)", "macd(12,26,9)", "bb(20,2)" or "vwap" to an
 * IndicatorSpec. Unknown forms and bad arguments return null (ignored).
 */
export function parseFormula(formula: string): IndicatorSpec | null {
  const match = /^([a-z]+)(?:\(([^()]*)\))?$/i.exec(formula.trim().toLowerCase());
  if (match === null) return null;
  const args = (match[2] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .map((s) => Number(s));
  if (args.some((n) => !Number.isFinite(n) || n <= 0)) return null;
  const arg = (index: number, fallback: number): number => args[index] ?? fallback;
  switch (match[1]) {
    case "sma":
      return { kind: "sma", period: arg(0, 20) };
    case "ema":
      return { kind: "ema", period: arg(0, 20) };
    case "rsi":
      return { kind: "rsi", period: arg(0, 14) };
    case "atr":
      return { kind: "atr", period: arg(0, 14) };
    case "macd":
      return { kind: "macd", fast: arg(0, 12), slow: arg(1, 26), signal: arg(2, 9) };
    case "bb":
      return { kind: "bb", period: arg(0, 20), stdDev: arg(1, 2) };
    case "vwap":
      return { kind: "vwap" };
    default:
      return null;
  }
}

export function indicatorLabel(spec: IndicatorSpec): string {
  switch (spec.kind) {
    case "macd":
      return `MACD ${spec.fast ?? 12}/${spec.slow ?? 26}/${spec.signal ?? 9}`;
    case "bb":
      return `BB ${spec.period ?? 20}/${spec.stdDev ?? 2}`;
    case "vwap":
      return "VWAP";
    default:
      return `${spec.kind.toUpperCase()} ${spec.period ?? 20}`;
  }
}
