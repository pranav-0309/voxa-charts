// buildFrame — the projection. Turns raw bars, a viewport and price scales into
// one plain Frame of pre-projected pixels; the renderer never sees a price.
// Candle o/h/l/c leave here as pixel y values. Pure: no DOM, no canvas, no
// imports outside core/.

import { resolveTheme } from "./colors.ts";
import { anchorBar, anchoredPct, estimateBeta, excessPct, resolveAnchor } from "./compare.ts";
import type {
  AxisLabel,
  CandleFrame,
  CrosshairFrame,
  Frame,
  FrameInput,
  LegendItem,
  OverlayFrame,
  PaneFrame,
  PriceRange,
  Rect,
  SeriesFrame,
} from "./frame-types.ts";
import { formatPrice, niceTicks, priceBounds, priceScale, type PriceScale } from "./scale.ts";
import { detectGaps } from "./series.ts";
import { sessionLevels } from "./sessions.ts";
import { formatAnchor, timeLabels } from "./timeaxis.ts";
import { TIMEFRAME_SECONDS, type Bar, type IndicatorSpec } from "./types.ts";
import { indexOfTime, startIndex } from "./viewport.ts";

const PAD_X = 8;
const PAD_TOP = 8;
const PAD_BOTTOM = 22;
const SUB_GAP = 8;
const SUB_HEADER = 18;
// shortcut: 4 sub-panes is where the vertical split stops being readable; extras are dropped
const MAX_SUB_PANES = 4;
const PRICE_SHARE = 0.68;
const CHAR_PX = 6.5; // rough 10px sans-serif advance for the gutter estimate
const MIN_GUTTER = 56;
const MAX_GUTTER = 96;
const COMPARE_GUTTER = 64;
const DAY = 86_400;

/**
 * A color input that needs blending (zone fills) must arrive as rgba(): accepts
 * #rgb/#rgba/#rrggbb/#rrggbbaa and rgb()/rgba() strings, combining each input's
 * own alpha with `alpha`. Anything else passes through unchanged.
 */
function hexToRgba(value: string, alpha: number): string {
  let m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim());
  if (m) {
    let hex = m[1]!.toLowerCase();
    if (hex.length <= 4) hex = [...hex].map((c) => c + c).join(""); // shorthand doubles each digit
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return `rgba(${r}, ${g}, ${b}, ${Math.round(a * alpha * 1000) / 1000})`;
  }
  m = /^rgba?\(([^()]+)\)$/i.exec(value.trim());
  if (m) {
    const nums = m[1]!.trim().split(/[\s,/]+/);
    if (nums.length === 3 || nums.length === 4) {
      const a = nums.length === 4 ? Number(nums[3]) : 1;
      const rgb = nums.slice(0, 3).map((c) => Number(c));
      // integers 0-255 per channel, alpha 0-1; percentage/other units pass through
      const ok =
        rgb.every((c) => Number.isInteger(c) && c >= 0 && c <= 255) &&
        Number.isFinite(a) && a >= 0 && a <= 1;
      if (ok) {
        const [r, g, b] = rgb as [number, number, number];
        return `rgba(${r}, ${g}, ${b}, ${Math.round(a * alpha * 1000) / 1000})`;
      }
    }
  }
  return value;
}

function indicatorLabel(spec: IndicatorSpec): string {
  switch (spec.kind) {
    case "sma":
      return `SMA ${spec.period ?? 20}`;
    case "ema":
      return `EMA ${spec.period ?? 20}`;
    case "rsi":
      return `RSI ${spec.period ?? 14}`;
    case "atr":
      return `ATR ${spec.period ?? 14}`;
    case "macd":
      return `MACD ${spec.fast ?? 12} ${spec.slow ?? 26} ${spec.signal ?? 9}`;
    case "bb":
      return `BB ${spec.period ?? 20} ${spec.stdDev ?? 2}`;
    case "vwap":
      return "VWAP";
  }
}

/** Defaults from the indicator contract: rsi/macd/atr live in a sub-pane. */
function paneOf(spec: IndicatorSpec): "price" | "sub" {
  return spec.pane ?? (spec.kind === "rsi" || spec.kind === "macd" || spec.kind === "atr" ? "sub" : "price");
}

/** Inclusive buffer indices of every bar whose cell touches the view (one partial per edge). */
function visibleRange(startIdx: number, barsInView: number, count: number): { lo: number; hi: number } {
  return {
    lo: Math.max(0, Math.floor(startIdx)),
    hi: Math.min(count - 1, Math.ceil(startIdx + barsInView) - 1),
  };
}

/** One pane's scale plus its y-axis labels; `fmt` relabels ticks (compare %). */
function buildPane(
  rect: Rect,
  values: number[],
  log: boolean,
  fmt: (p: number) => string = formatPrice,
  fixed?: PriceRange,
): { scale: PriceScale; axisY: AxisLabel[] } {
  const scale = priceScale(values, rect, log, undefined, fixed);
  return { scale, axisY: scale.ticks.map((t) => ({ pos: t.y, label: fmt(t.p) })) };
}

/** Percent axis label: one decimal, and a near-zero value reads as exactly 0. */
function pctLabel(p: number): string {
  return (Math.abs(p) < 0.05 ? 0 : p).toFixed(1) + "%";
}

/** Y gutter from the FULL buffer's price range: the widest formatted tick, held constant while values tick. */
export function priceGutter(bars: Bar[]): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const b of bars) {
    lo = Math.min(lo, b.l, b.o, b.c);
    hi = Math.max(hi, b.h, b.o, b.c);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return MIN_GUTTER;
  // 10x the full-buffer range (one digit of headroom) sizes for labels past the
  // next digit group, so a crossing (99,999 -> 100,000) never resizes the gutter
  const span = hi - lo;
  let width = 0;
  for (const p of niceTicks(lo - 4.5 * span, hi + 4.5 * span, 5)) {
    width = Math.max(width, formatPrice(p).length * CHAR_PX + 12);
  }
  return Math.min(Math.max(width, MIN_GUTTER), MAX_GUTTER);
}

/** Index of the bar with open time `t`, or -1. Bars are ascending. */
function indexOfT(bars: Bar[], t: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const bt = bars[mid]!.t;
    if (bt === t) return mid;
    if (bt < t) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** A hole of >= 30h crossing a UTC Saturday or Sunday is the weekend, not a broken feed. */
function weekendGap(fromT: number, toT: number): boolean {
  if (toT - fromT < 30 * 3600) return false;
  for (let d = Math.floor(fromT / DAY); d <= Math.floor(toT / DAY); d++) {
    const dow = (d + 4) % 7; // day 0 (1970-01-01) was a Thursday; 0 = Sunday
    if (dow === 0 || dow === 6) return true;
  }
  return false;
}

export function buildFrame(input: FrameInput): Frame {
  const colors = resolveTheme(input.theme);
  const step = TIMEFRAME_SECONDS[input.timeframe];
  const bars = input.bars;
  const n = bars.length;
  const vp = input.viewport;
  const compare = input.comparisons.length > 0;

  // --- layout ---------------------------------------------------------------
  const heldGutter = input.gutterPx;
  const gutter = compare
    ? COMPARE_GUTTER
    : typeof heldGutter === "number" && Number.isFinite(heldGutter) && heldGutter > 0
      ? heldGutter
      : priceGutter(bars);
  const totalH = Math.max(input.h - PAD_TOP - PAD_BOTTOM, 0);
  const subs = input.indicators.filter((it) => paneOf(it.spec) === "sub").slice(0, MAX_SUB_PANES);
  const priceInds = input.indicators.filter((it) => paneOf(it.spec) === "price");
  const priceH = subs.length === 0 ? totalH : totalH * PRICE_SHARE;
  const plot: Rect = {
    x: PAD_X,
    y: PAD_TOP,
    w: Math.max(input.w - PAD_X - gutter, 0),
    h: priceH,
  };
  const barW = vp.barsInView > 0 ? plot.w / vp.barsInView : 0;

  const startIdx = startIndex(vp, bars, step);
  const { lo, hi } = visibleRange(startIdx, vp.barsInView, n);
  const xOf = (i: number): number => plot.x + (i - startIdx) * barW;
  const xOfT = (t: number): number => plot.x + (indexOfTime(bars, t, step) - startIdx) * barW;

  // One anchor for the primary and every comparison. A pinned timestamp survives
  // pans, zooms and timeframe switches; direct core use without one anchors to
  // this frame's left edge (the API always stores a concrete timestamp).
  const compareMode = compare ? (input.compareMode ?? "percent") : "percent";
  const pinnedT =
    compare && typeof input.compareAnchorT === "number" && Number.isFinite(input.compareAnchorT)
      ? input.compareAnchorT
      : null;
  const anchor = compare
    ? resolveAnchor(bars, pinnedT ?? (lo <= hi ? bars[lo]!.t : (bars[0]?.t ?? 0)))
    : null;
  const primaryP0 = anchor?.bar.c ?? (lo <= hi ? bars[lo]!.c : 1);
  const pct = (p: number): number => anchoredPct(p, primaryP0);

  // Each comparison rebases off its own value at the anchor (nearest bar at or
  // before it), never off the scroll position. Beta mode plots the move beyond
  // the primary's co-movement; the beta window ends at the anchor.
  const comps = compare
    ? input.comparisons.map((comp) => {
        const at = anchor === null ? undefined : anchorBar(comp.bars, anchor.bar.t);
        const base = at?.c ?? comp.bars[0]?.c ?? 1;
        const beta =
          anchor !== null && compareMode === "beta"
            ? estimateBeta(bars, comp.bars, anchor.bar.t)
            : undefined;
        const betaUsed = beta ?? 1;
        const project = (bar: Bar): number => {
          const s = anchoredPct(bar.c, base);
          if (compareMode !== "beta") return s;
          const i = indexOfT(bars, bar.t);
          return i < 0 ? Number.NaN : excessPct(s, pct(bars[i]!.c), betaUsed);
        };
        const visible = comp.bars.filter((b) => xOfT(b.t) > plot.x - barW && xOfT(b.t) < plot.x + plot.w);
        const note =
          anchor !== null && at !== undefined && anchor.bar.t < comp.bars[0]!.t
            ? "anchor before data"
            : undefined;
        return { comp, project, beta, note, visible };
      })
    : [];

  // --- price pane scale + raw price -> pixel y -------------------------------
  const scaleValues: number[] = [];
  if (compare) {
    for (let i = lo; i <= hi; i++) {
      const b = bars[i]!;
      scaleValues.push(pct(b.o), pct(b.h), pct(b.l), pct(b.c));
    }
    for (const it of priceInds) {
      for (let i = lo; i <= hi; i++) {
        const v = it.values[i];
        if (v != null && Number.isFinite(v)) scaleValues.push(pct(v));
      }
    }
    for (const { project, visible } of comps) {
      for (const b of visible) {
        const v = project(b);
        if (Number.isFinite(v)) scaleValues.push(v);
      }
    }
  } else {
    for (let i = lo; i <= hi; i++) {
      const b = bars[i]!;
      scaleValues.push(b.o, b.h, b.l, b.c);
    }
    for (const it of priceInds) {
      for (let i = lo; i <= hi; i++) {
        const v = it.values[i];
        if (v != null && Number.isFinite(v)) scaleValues.push(v);
      }
    }
  }
  // log only when every value that hits yOf is positive and finite; else linear
  const useLog = input.logScale && !compare && scaleValues.every((v) => v > 0 && Number.isFinite(v));
  // natural bounds are the easing target; yRange (if any) only changes the displayed domain
  const bounds = priceBounds(scaleValues, useLog);
  const price = buildPane(plot, scaleValues, bounds.log, compare ? pctLabel : formatPrice, input.yRange);
  const toY = compare ? (p: number): number => price.scale.yOf(pct(p)) : (p: number): number => price.scale.yOf(p);

  // --- candles ---------------------------------------------------------------
  const candles: CandleFrame[] = [];
  const cw = Math.max(1, barW * 0.7);
  for (let i = lo; i <= hi; i++) {
    const b = bars[i]!;
    const o = toY(b.o);
    const h = toY(b.h);
    const l = toY(b.l);
    const c = toY(b.c);
    if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
    candles.push({ x: xOf(i), w: cw, o, h, l, c, up: b.c >= b.o });
  }

  // --- series: comparisons, price indicators, then sub-pane indicators -------
  const compSeries: SeriesFrame[] = [];
  for (const [ci, { comp, project, visible }] of comps.entries()) {
    const points = visible
      .map((b) => ({ x: xOfT(b.t), y: price.scale.yOf(project(b)) }))
      .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
    const lastBar = visible[visible.length - 1];
    compSeries.push({
      pane: 0,
      kind: "line",
      points,
      color: comp.color ?? colors.palette[1 + ci] ?? colors.text,
      width: 2,
      label: comp.symbol,
      last: lastBar?.c,
      changePct: lastBar === undefined ? undefined : project(lastBar),
    });
  }
  const series: SeriesFrame[] = [...compSeries];
  priceInds.forEach((it, j) => {
    const points: { x: number; y: number }[] = [];
    let last: number | undefined;
    for (let i = lo; i <= hi; i++) {
      const v = it.values[i];
      if (v == null || !Number.isFinite(v)) continue;
      const y = toY(v);
      if (!Number.isFinite(y)) continue;
      points.push({ x: xOf(i), y });
      last = v;
    }
    series.push({
      pane: 0,
      kind: "line",
      points,
      color: it.spec.color ?? colors.palette[4 + j] ?? colors.text,
      width: 2,
      label: indicatorLabel(it.spec),
      last,
    });
  });

  const panes: PaneFrame[] = [{ rect: plot, kind: "price", axisY: [] }];
  const rest = totalH - priceH;
  subs.forEach((it, j) => {
    // each sub-pane share pays its own 8px gap and 18px header row
    const slot = rest / subs.length;
    const rect: Rect = {
      x: plot.x,
      y: PAD_TOP + priceH + j * slot + SUB_GAP + SUB_HEADER,
      w: plot.w,
      h: Math.max(slot - SUB_GAP - SUB_HEADER, 1),
    };
    const values: number[] = [];
    for (let i = lo; i <= hi; i++) {
      const v = it.values[i];
      if (v != null && Number.isFinite(v)) values.push(v);
    }
    const sub = buildPane(rect, values, false);
    panes.push({ rect, kind: "indicator", label: indicatorLabel(it.spec), axisY: sub.axisY });
    const points: { x: number; y: number }[] = [];
    let last: number | undefined;
    for (let i = lo; i <= hi; i++) {
      const v = it.values[i];
      if (v == null || !Number.isFinite(v)) continue;
      const y = sub.scale.yOf(v);
      if (!Number.isFinite(y)) continue;
      points.push({ x: xOf(i), y });
      last = v;
    }
    series.push({
      pane: 1 + j,
      kind: "line",
      points,
      color: it.spec.color ?? colors.palette[4 + priceInds.length + j] ?? colors.text,
      width: 2,
      label: indicatorLabel(it.spec),
      last,
    });
  });

  // --- axes ------------------------------------------------------------------
  const axisY0: AxisLabel[] = compare
    ? price.scale.ticks.map((t) => ({ pos: t.y, label: pctLabel(t.p) }))
    : price.scale.ticks.map((t) => ({ pos: t.y, label: t.label }));
  panes[0]!.axisY = axisY0;
  const axisX: AxisLabel[] = timeLabels(vp, bars, step, plot).map((l) => ({ pos: l.x, label: l.label }));

  // --- overlays: gaps, staleness, revisions, sessions, drawings --------------
  const overlays: OverlayFrame[] = [];
  for (const g of detectGaps(bars, step)) {
    const iNext = indexOfT(bars, g.toT);
    if (iNext < lo || iNext > hi) continue; // the jump is only interesting when its next bar shows
    const gw = Math.min(barW, 10);
    // index-based x packs the cells tight, so the band is centred on the cell boundary
    overlays.push({
      kind: "gap",
      rect: { x: xOf(iNext) - gw / 2, y: plot.y, w: gw, h: plot.h },
      count: g.count,
      loud: input.timeframe !== "1d" && !weekendGap(g.fromT, g.toT),
    });
  }
  if (n > 0 && input.now - bars[n - 1]!.t > 2 * step) {
    overlays.push({ kind: "stale", rect: { x: plot.x + plot.w - 16, y: plot.y, w: 16, h: plot.h } });
  }
  for (const f of input.flash) {
    if (f.untilMs <= input.nowMs) continue;
    const i = indexOfT(bars, f.t);
    if (i < lo || i > hi) continue;
    overlays.push({ kind: "flash", rect: { x: xOf(i), y: plot.y, w: barW, h: plot.h } });
  }
  const lastT = n > 0 ? bars[n - 1]!.t : 0;
  if (input.sessions && input.timeframe !== "1d" && n > 0 && lastT - bars[0]!.t >= 2 * DAY) {
    const s = sessionLevels(bars, input.now);
    const rows: [number | null, string, "solid" | "dashed"][] = [
      [s.prevHigh, "PDH", "dashed"],
      [s.prevLow, "PDL", "dashed"],
      [s.prevClose, "PDC", "dashed"],
      [s.dayOpen, "Day open", "solid"],
    ];
    for (const [v, label, dash] of rows) {
      if (v == null) continue;
      const y = toY(v);
      if (!Number.isFinite(y) || y < plot.y || y > plot.y + plot.h) continue;
      overlays.push({ kind: "session", y, color: colors.session, label, dash });
    }
  }
  if (anchor !== null) {
    // The pinned bar can sit up to half a cell left of the edge when the left
    // edge lands between bars; clamp it into the plot instead of dropping it.
    const x = xOfT(anchor.bar.t);
    if (x >= plot.x - barW && x <= plot.x + plot.w + barW / 2) {
      overlays.push({
        kind: "vline",
        x: Math.min(Math.max(x, plot.x), plot.x + plot.w),
        color: colors.textMuted,
        label: `since ${formatAnchor(anchor.bar.t)}`,
      });
    }
  }
  for (const d of input.drawings) {
    if (d.type === "hline") {
      const y = toY(d.price);
      if (!Number.isFinite(y) || y < plot.y || y > plot.y + plot.h) continue;
      overlays.push({
        kind: "hline",
        y,
        color: d.color ?? colors.textMuted,
        width: d.width ?? 1,
        dash: d.dash ?? "dashed",
        label: d.label,
      });
    } else if (d.type === "zone") {
      const x1 = xOfT(d.from.t);
      const x2 = xOfT(d.to.t);
      const y1 = toY(d.from.p);
      const y2 = toY(d.to.p);
      if (!Number.isFinite(x1) || !Number.isFinite(x2) || !Number.isFinite(y1) || !Number.isFinite(y2)) continue;
      const cx = Math.max(Math.min(x1, x2), plot.x);
      const cy = Math.max(Math.min(y1, y2), plot.y);
      const cx2 = Math.min(Math.max(x1, x2), plot.x + plot.w);
      const cy2 = Math.min(Math.max(y1, y2), plot.y + plot.h);
      if (cx2 <= cx || cy2 <= cy) continue; // degenerate or fully outside after clamping
      overlays.push({
        kind: "zone",
        rect: { x: cx, y: cy, w: cx2 - cx, h: cy2 - cy },
        fill: d.fill ?? hexToRgba(d.color ?? colors.session, 0.12),
        stroke: d.color ?? colors.session,
        label: d.label,
        dash: d.dash,
      });
    } else {
      const x = xOfT(d.t);
      const y = toY(d.p);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < plot.x || x > plot.x + plot.w || y < plot.y || y > plot.y + plot.h) continue;
      const color =
        d.color ??
        (d.side === "buy" ? colors.markerBuy : d.side === "sell" ? colors.markerSell : colors.markerInfo);
      overlays.push({ kind: "marker", x, y, side: d.side, color, label: d.label });
    }
  }

  // --- legend ----------------------------------------------------------------
  const lastPrimary = lo <= hi ? bars[hi]!.c : undefined;
  const legend: LegendItem[] = [
    {
      symbol: input.symbol,
      color: colors.palette[0] ?? colors.text,
      last: lastPrimary,
      changePct: compare && lastPrimary !== undefined ? pct(lastPrimary) : undefined,
      primary: true,
      note: anchor?.beforeData === true ? "anchor before data" : undefined,
    },
  ];
  for (const [ci, s] of compSeries.entries()) {
    if (legend.length >= 4) break;
    const meta = comps[ci]!;
    legend.push({
      symbol: s.label!,
      color: s.color,
      last: s.last,
      changePct: s.changePct,
      primary: false,
      beta: meta.beta,
      note: meta.note,
    });
  }

  // --- crosshair: clamp to the plot, snap x to the nearest bar ----------------
  let crosshair: CrosshairFrame | null = null;
  const ch = input.crosshair;
  if (ch !== null && n > 0 && barW > 0) {
    const cx = Math.min(Math.max(ch.x, plot.x), plot.x + plot.w);
    const cy = Math.min(Math.max(ch.y, plot.y), plot.y + plot.h);
    const i = Math.min(Math.max(Math.round((cx - plot.x) / barW + startIdx), 0), n - 1);
    crosshair = {
      x: Math.min(Math.max(xOf(i), plot.x), plot.x + plot.w),
      y: cy,
      t: bars[i]!.t,
      p: price.scale.pOf(cy),
    };
  }

  return {
    w: input.w,
    h: input.h,
    dpr: input.dpr,
    colors,
    plot,
    panes,
    candles,
    series,
    overlays,
    priceRange: { min: bounds.min, max: bounds.max },
    axisY: axisY0,
    axisX,
    legend,
    crosshair,
  };
}
