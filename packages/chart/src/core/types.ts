// Public chart types — the shapes consumers feed in and read out.
// Types plus the two timeframe constants; all computation lives in the other
// core modules. No DOM here, ever: this file must port to Dart as-is.

import type { ThemeColors, ThemeName } from "./colors.ts";

export type Timeframe = "1m" | "5m" | "15m" | "1h" | "1d";

export const TIMEFRAMES: readonly Timeframe[] = ["1m", "5m", "15m", "1h", "1d"];

export const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "1d": 86_400,
};

/** Unix seconds, UTC. `t` is the bar's open time. */
export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v?: number;
}

/**
 * One update, two shapes: a tick carries `price`, a closed bar carries
 * `o/h/l/c`. Discriminated on shape at the boundary; anything else throws.
 */
export type Update =
  | { t: number; price: number; volume?: number }
  | { t: number; o: number; h: number; l: number; c: number; v?: number };

/** Visible range in unix seconds, never logical indices. */
export interface View {
  from: number;
  to: number;
}

/** The honesty channel: what the chart saw and what it had to correct. */
export interface Stats {
  barsInView: number;
  fps: number;
  lastUpdateLagMs: number;
  duplicates: number;
  outOfOrder: number;
  gaps: number;
  revisions: number;
}

export interface ChartOptions {
  timeframe?: Timeframe;
  symbol?: string;
  /** A theme name or a partial palette, resolved over `THEMES.dark`. */
  theme?: ThemeName | Partial<ThemeColors>;
  touch?: boolean;
  logScale?: boolean;
  sessions?: boolean;
}

/**
 * Price and time coordinates, never pixels, so drawings survive zoom,
 * resize and a timeframe switch. Only these three kinds exist, on purpose.
 */
export type Drawing =
  | {
      type: "hline";
      id?: string;
      price: number;
      label?: string;
      color?: string;
      width?: number;
      dash?: "solid" | "dashed";
    }
  | {
      type: "zone";
      id?: string;
      from: { t: number; p: number };
      to: { t: number; p: number };
      label?: string;
      color?: string;
      fill?: string;
      dash?: "solid" | "dashed";
    }
  | {
      type: "marker";
      id?: string;
      t: number;
      p: number;
      side: "buy" | "sell" | "info";
      label?: string;
      color?: string;
    };

export type IndicatorKind = "sma" | "ema" | "rsi" | "atr" | "macd" | "bb" | "vwap";

export interface IndicatorSpec {
  kind: IndicatorKind;
  period?: number;
  fast?: number;
  slow?: number;
  signal?: number;
  stdDev?: number;
  field?: "macd" | "signal" | "hist" | "upper" | "middle" | "lower";
  pane?: "price" | "sub";
  color?: string;
}

/** A rebased line series. Max 3, set (not streamed), own bars, any source. */
export interface ComparisonInput {
  symbol: string;
  bars: Bar[];
  color?: string;
}

/** Raw percent, or percent minus the part the primary's co-movement explains. */
export type CompareMode = "percent" | "beta";

/** Chart-level compare state shared by the primary and every comparison line. */
export interface CompareOptions {
  mode?: CompareMode;
  /** Unix seconds. `null` re-pins to the current left edge; omitted keeps the anchor. */
  anchorT?: number | null;
}

export interface SeriesInput {
  symbol: string;
  timeframe: Timeframe;
  bars: Bar[];
}
