// Frame types — the port boundary. The core emits one plain object of
// pre-projected screen coordinates; the renderer draws it and owns nothing.
// Types only here; `buildFrame` lives in core/frame.ts (core-frame agent).

import type { ThemeColors, ThemeName } from "./colors.ts";
import type {
  Bar,
  CompareMode,
  ComparisonInput,
  Drawing,
  IndicatorSpec,
  Stats,
  Timeframe,
} from "./types.ts";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A price-pane domain: prices, or percent values in compare mode. */
export interface PriceRange {
  min: number;
  max: number;
}

/** `pos` is a pixel y for axisY, a pixel x for axisX. */
export interface AxisLabel {
  pos: number;
  label: string;
}

export interface PaneFrame {
  rect: Rect;
  kind: "price" | "indicator";
  label?: string;
  axisY: AxisLabel[];
}

export interface CandleFrame {
  x: number;
  w: number;
  o: number;
  h: number;
  l: number;
  c: number;
  up: boolean;
}

export interface SeriesFrame {
  /** index into Frame.panes */
  pane: number;
  kind: "line" | "histogram";
  points: { x: number; y: number }[];
  color: string;
  width: number;
  label?: string;
  last?: number;
  changePct?: number;
}

export type OverlayFrame =
  | { kind: "gap"; rect: Rect; count: number; loud: boolean }
  | { kind: "stale"; rect: Rect }
  | { kind: "flash"; rect: Rect }
  | { kind: "hline"; y: number; color: string; width: number; dash: "solid" | "dashed"; label?: string }
  | { kind: "zone"; rect: Rect; fill: string; stroke?: string; label?: string; dash?: "solid" | "dashed" }
  | { kind: "marker"; x: number; y: number; side: "buy" | "sell" | "info"; color: string; label?: string }
  | { kind: "session"; y: number; color: string; label: string; dash: "solid" | "dashed" }
  | { kind: "vline"; x: number; color: string; label?: string };

export interface LegendItem {
  symbol: string;
  color: string;
  last?: number;
  changePct?: number;
  primary: boolean;
  /** Beta estimate for a beta-mode comparison; `null` means not enough overlap. */
  beta?: number | null;
  /** Short disclosure, e.g. `anchor before data`. */
  note?: string;
}

export interface CrosshairFrame {
  x: number;
  y: number;
  t: number;
  p: number;
}

export interface Frame {
  w: number;
  h: number;
  dpr: number;
  colors: ThemeColors;
  plot: Rect;
  /** panes[0] is the price pane */
  panes: PaneFrame[];
  candles: CandleFrame[];
  /** comparisons + price indicators + sub-pane indicators */
  series: SeriesFrame[];
  overlays: OverlayFrame[];
  /**
   * Natural (padded) domain of the price pane for this frame's data: the value
   * the API eases the displayed range toward. Prices, or percent in compare mode.
   */
  priceRange: PriceRange;
  /** price pane labels, duplicated for convenience */
  axisY: AxisLabel[];
  axisX: AxisLabel[];
  legend: LegendItem[];
  crosshair: CrosshairFrame | null;
}

/** Input to `buildFrame` (core/frame.ts). */
export interface FrameInput {
  w: number;
  h: number;
  dpr: number;
  theme: ThemeName;
  symbol: string;                // primary symbol, for the legend
  timeframe: Timeframe;
  /** primary, ascending */
  bars: Bar[];
  /**
   * Inlined instead of importing `Viewport`: core-geometry owns core/viewport.ts
   * and its `Viewport` is structurally identical to this shape.
   */
  viewport: { anchorT: number; barsInView: number };
  /** max 3, already set aside by the API */
  comparisons: ComparisonInput[];
  /** Percent (default) or beta-adjusted comparison lines. */
  compareMode?: CompareMode;
  /**
   * Pinned compare anchor, unix seconds. The API stores a concrete timestamp;
   * when the core is used directly without one, the frame anchors to the left
   * edge for that frame only.
   */
  compareAnchorT?: number | null;
  indicators: { spec: IndicatorSpec; values: (number | null)[] }[];
  drawings: Drawing[];
  crosshair: { x: number; y: number } | null;
  stats: Stats;
  /** unix seconds */
  now: number;
  /** Date.now(), for revision flashes */
  nowMs: number;
  flash: { t: number; untilMs: number }[];
  logScale: boolean;
  sessions: boolean;
  /** Held Y gutter in px; the API latches it so ticks never resize the plot. */
  gutterPx?: number;
  /**
   * Displayed price-pane domain. The API eases this toward the frame's natural
   * range so ticks glide instead of jumping; omit it to autoscale exactly.
   */
  yRange?: PriceRange;
}
