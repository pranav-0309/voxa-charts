// Server-side state model. Everything the chart, the agent and the socket
// agree on. Bar/Timeframe are public library types, imported from voxa-charts.
// The timeframe constants live in the library too, but the harness keeps its
// own runtime copy: tsx does not apply tsconfig "paths" at runtime without a
// flag, so only type imports may cross the package boundary before a build.

import type { Bar, Timeframe } from "voxa-charts";

export type { Bar, Timeframe } from "voxa-charts";

export const TIMEFRAMES: readonly Timeframe[] = ["1m", "5m", "15m", "1h", "1d"];

export const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "1d": 86_400,
};

/** Price + time. Never pixels: drawings must survive zoom, tf switch and resize. */
export interface Point {
  t: number;
  p: number;
}

export type DrawingType = "hline" | "zone" | "marker" | "trendline" | "label";

export interface DrawingStyle {
  color?: string;
  fill?: string;
  width?: number;
  dash?: "solid" | "dashed";
}

export interface Evidence {
  /** Bars the drawing was derived from, so "why is this here" is answerable. */
  from?: number;
  to?: number;
  note?: string;
  source?: "agent" | "user" | "session" | "fvg";
}

interface DrawingBase {
  id: string;
  symbol: string;
  key?: string;
  label?: string;
  style?: DrawingStyle;
  createdBy: "agent" | "user";
  createdAt: number;
  rev: number;
  evidence?: Evidence;
}

export interface HLine extends DrawingBase {
  type: "hline";
  price: number;
}

export interface Zone extends DrawingBase {
  type: "zone";
  from: Point;
  to: Point;
}

export interface Marker extends DrawingBase {
  type: "marker";
  t: number;
  p: number;
  side: "buy" | "sell" | "info";
}

export interface Trendline extends DrawingBase {
  type: "trendline";
  from: Point;
  to: Point;
}

export interface Label extends DrawingBase {
  type: "label";
  t: number;
  p: number;
  text: string;
}

export type Drawing = HLine | Zone | Marker | Trendline | Label;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** What an agent or user submits; the server assigns id, rev, createdAt, createdBy. */
export type DrawingInput = DistributiveOmit<
  Drawing,
  "id" | "rev" | "createdAt" | "createdBy" | "symbol"
>;

export type Pane = "price" | "rsi" | "macd";

export interface Indicator {
  id: string;
  symbol: string;
  pane: Pane;
  /** Serialized grammar expression, e.g. "rsi(14)" or "ema(20) - ema(50)". */
  formula: string;
  display?: { color?: string; width?: number; histogram?: boolean };
  rev: number;
}

export type IndicatorInput = Omit<Indicator, "id" | "rev">;

export interface ChartState {
  rev: number;
  primary: string;
  timeframe: Timeframe;
  /** Unix seconds, matching the library's setView({ from, to }); never indices. */
  visible: { from: number; to: number } | null;
  drawings: Drawing[];
  indicators: Indicator[];
}

// --- ops ---------------------------------------------------------------------

export type ChartOp =
  | { kind: "draw.add"; symbol: string; items: DrawingInput[] }
  | { kind: "draw.remove"; symbol: string; ids: string[] | "all" }
  | { kind: "indicator.add"; indicator: IndicatorInput }
  | { kind: "indicator.remove"; ids: string[] | "all" }
  | { kind: "view.set"; from: number; to: number; timeframe?: Timeframe }
  | { kind: "tf.set"; timeframe: Timeframe }
  | { kind: "symbol.set"; primary?: string }
  | { kind: "chart.clear" };

/** Server-applied op. `rev` is the revision the state has *after* this op. */
export interface OpEnvelope {
  kind: ChartOp["kind"];
  op: ChartOp;
  rev: number;
}

// --- one socket, two flows ---------------------------------------------------

export type ServerMessage =
  | { t: "hello"; state: ChartState }
  | { t: "tick"; symbol: string; price: number; bar: Bar; ts: number; rev: number }
  | { t: "op"; rev: number; op: ChartOp }
  | { t: "error"; code: string; message: string };

export type ClientMessage =
  | { t: "ack"; reqId: string }
  | { t: "shot"; reqId: string; png: string };
