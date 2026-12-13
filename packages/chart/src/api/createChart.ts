// createChart — the public API: one object wiring core (frame), render
// (canvas) and platform (input, size, RAF). All mutable chart state lives
// here; core stays pure and render stays stateless.

import { resolveTheme, type ThemeColors, type ThemeName } from "../core/colors.ts";
import { buildFrame, priceGutter } from "../core/frame.ts";
import type { FrameInput, PriceRange, Rect } from "../core/frame-types.ts";
import { createIndicator, type IndicatorInstance } from "../core/indicators.ts";
import { nextRange } from "../core/scale.ts";
import { detectGaps } from "../core/series.ts";
import {
  TIMEFRAME_SECONDS,
  type Bar,
  type ChartOptions,
  type CompareMode,
  type CompareOptions,
  type ComparisonInput,
  type Drawing,
  type IndicatorKind,
  type IndicatorSpec,
  type SeriesInput,
  type Stats,
  type Timeframe,
  type Update,
  type View,
} from "../core/types.ts";
import { applyUpdate, normalizeTime, validateBar } from "../core/update.ts";
import {
  clampViewport,
  fitViewport,
  panViewport,
  startIndex,
  viewOf,
  viewportFromView,
  zoomViewport,
  type Viewport,
} from "../core/viewport.ts";
import { drawFrame } from "../render/canvas.ts";
import { attachInput, createScheduler, observeSize, type InputHost } from "../platform/index.ts";

export interface Chart {
  setSeries(input: SeriesInput): void;
  prependHistory(bars: Bar[]): void;
  addComparison(input: ComparisonInput): void;
  removeComparison(symbol: string): void;
  setCompare(options: CompareOptions): void;
  getCompare(): { mode: CompareMode; anchorT: number | null };
  pushUpdate(update: Update, symbol?: string): void;
  setDrawings(items: Drawing[]): void;
  setIndicators(items: IndicatorSpec[]): void;
  setSessions(enabled: boolean): void;
  setView(view: View): void;
  getView(): View;
  resize(): void;
  toPNG(): string;
  on(type: "needHistory", cb: (view: View) => void): () => void;
  on(
    type: "crosshair",
    cb: (bar: { t: number; o: number; h: number; l: number; c: number } | null) => void,
  ): () => void;
  readonly stats: Stats;
  destroy(): void;
}

const FLASH_MS = 600;
// A timeframe switch keeps the moment at the right edge, but a coarse timeframe
// must not open on one or two candles: widen to at least this many bars so the
// trend is visible without a manual zoom-out.
const MIN_SWITCH_BARS = 60;
// Live growth guard: a chart left open for weeks must not grow without bound.
// Historical loads are not trimmed; only live-appended bars are, and only when
// the view is not looking at the bars that would be dropped.
const MAX_LIVE_BARS = 20_000;
const INDICATOR_KINDS: readonly IndicatorKind[] = ["sma", "ema", "rsi", "atr", "macd", "bb", "vwap"];
const DRAWING_ERROR = "drawings: expected hline | zone | marker with finite price/time coordinates";

type AnyListener = (arg: any) => void;

/** Validate + normalize a bar list: clean copies, ascending, one bar per t (last wins). */
function normalizeBars(input: readonly unknown[]): Bar[] {
  const bars = input.map((b) => validateBar(b));
  bars.sort((a, b) => a.t - b.t);
  const out: Bar[] = [];
  for (const b of bars) {
    const last = out[out.length - 1];
    if (last !== undefined && last.t === b.t) out[out.length - 1] = b;
    else out.push(b);
  }
  return out;
}

const finite = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v);

/** Trust boundary for drawings: known kind, finite coordinates, defensive copies. */
function copyDrawing(item: Drawing): Drawing {
  const bad = (): never => {
    throw new Error(DRAWING_ERROR);
  };
  if (item === null || typeof item !== "object") return bad();
  if (item.type === "hline") {
    return finite(item.price) ? { ...item } : bad();
  }
  if (item.type === "zone") {
    const ok =
      finite(item.from?.t) && finite(item.from?.p) && finite(item.to?.t) && finite(item.to?.p);
    return ok ? { ...item, from: { ...item.from }, to: { ...item.to } } : bad();
  }
  if (item.type === "marker") {
    return finite(item.t) && finite(item.p) ? { ...item } : bad();
  }
  return bad();
}

/** CSS size of the container (client sizes fall back to the bounding rect) plus dpr. */
function measure(el: HTMLElement): { w: number; h: number; dpr: number } {
  const r = el.getBoundingClientRect();
  return {
    w: el.clientWidth || r.width,
    h: el.clientHeight || r.height,
    dpr: el.ownerDocument.defaultView?.devicePixelRatio ?? 1,
  };
}

export function createChart(container: HTMLElement, options: ChartOptions = {}): Chart {
  if (container === null || typeof container !== "object" || typeof container.appendChild !== "function") {
    throw new Error("voxa-charts: container needs a non-zero height");
  }
  const size0 = measure(container);
  if (!(size0.h > 0)) throw new Error("voxa-charts: container needs a non-zero height");

  const canvas = container.ownerDocument.createElement("canvas");
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.touchAction = "none";
  canvas.width = Math.round(size0.w * size0.dpr);
  canvas.height = Math.round(size0.h * size0.dpr);
  let ctx: CanvasRenderingContext2D | null = canvas.getContext("2d");
  if (ctx === null) throw new Error("voxa-charts: canvas 2d context unavailable (jsdom/Node?)");
  container.appendChild(canvas);

  const themeName: ThemeName = typeof options.theme === "string" ? options.theme : "dark";
  const colors: ThemeColors = resolveTheme(options.theme);
  const logScale = options.logScale ?? false;
  let sessions = options.sessions ?? false;

  let symbol = options.symbol ?? "BTC/USD";
  let timeframe: Timeframe = options.timeframe ?? "1m";
  let step = TIMEFRAME_SECONDS[timeframe];
  let bars: Bar[] = [];
  let viewport: Viewport = fitViewport(bars, step);
  // The wall-clock span the user last chose (seconds), independent of the
  // display clamp: a 2h window showing as 1 bar on 1d must come back as 2h
  // (~121 bars) on 1m, so a clamp never becomes the new desired span.
  let desiredSpan = 0;
  let comparisons: ComparisonInput[] = [];
  // Compare state is chart-level: one pinned anchor (absolute unix seconds) and
  // one mode shared by the primary and up to three comparison lines.
  let compareMode: CompareMode = "percent";
  let compareAnchorT: number | null = null;
  let drawings: Drawing[] = [];
  let indicators: { spec: IndicatorSpec; instance: IndicatorInstance }[] = [];
  let crosshairPos: { x: number; y: number } | null = null;
  let size = size0;
  let dirty = true;
  let destroyed = false;
  // Eased price scale: glides toward each frame's natural range so a live tick
  // never jumps the pane; null snaps to natural on the next draw.
  let yAnim: PriceRange | null = null;
  // Auto-follow: while the view rides the right edge, appends carry it along.
  let following = true;

  // Y gutter latch: measured per symbol and held so ticking prices never
  // resize the plot; a same-symbol reconnect or history prepend may only
  // widen it, and only a symbol change re-measures from scratch.
  let gutterPx: number | undefined;
  let gutterSymbol: string | null = null;

  // Honesty counters are cumulative for the chart's lifetime. Lag is measured
  // from receive time, not the bar's open time: ~0 while updates arrive and
  // growing only while the feed is silent.
  let duplicates = 0;
  let outOfOrder = 0;
  let revisions = 0;
  let lastUpdateAtMs = Date.now();
  // Bars appended by live pushes since the last explicit load. The cap uses this
  // so one tick after a 25k-bar setSeries cannot delete thousands of history.
  let liveAppended = 0;
  const comparisonLiveAppended = new Map<string, number>();
  const frameTimes: number[] = [];

  // Revision flashes: one 600ms window per bar t; a second revision to the
  // same bar restarts its window and its redraw timer instead of stacking.
  let flashes: { t: number; untilMs: number }[] = [];
  const flashTimers = new Map<number, ReturnType<typeof setTimeout>>();

  // Staleness repaint: frames draw only when dirty, so a dead feed needs one
  // timer to repaint itself stale. Armed to staleness onset (last bar + 2
  // steps); fires once and re-arms only on the next draw or state change.
  let staleTimer: ReturnType<typeof setTimeout> | null = null;

  const needHistoryListeners = new Set<AnyListener>();
  const crosshairListeners = new Set<AnyListener>();
  let needHistoryFired = false;

  // Plot geometry comes from the frame; cached from the last draw so pointer
  // moves never rebuild a frame per event (one frame of lag is invisible).
  let plotRect: Rect | null = null;

  const firstT = (): number | undefined => (bars.length > 0 ? bars[0]!.t : undefined);
  const clamped = (): Viewport => clampViewport(viewport, bars.length, step, firstT());
  const leftEdgeT = (): number => viewOf(clamped(), step).from;

  const atRightEdge = (): boolean => {
    if (bars.length === 0) return true;
    const vp = clamped();
    return startIndex(vp, bars, step) + vp.barsInView - 1 >= bars.length - 1 - 0.5;
  };

  /** Trim live-grown bars, but never delete a bar the current viewport still shows. */
  function capLiveBars(): void {
    const excess = bars.length - MAX_LIVE_BARS;
    if (excess <= 0 || liveAppended <= 0) return;
    // Only prune as many bars as live pushes added since the load, so one tick
    // after a large setSeries cannot delete thousands of historical bars.
    const drop = Math.min(liveAppended, excess);
    const boundary = bars[drop]!.t;
    const vp = clamped();
    if (vp.anchorT < boundary) return; // the view still starts at bars that would be dropped
    bars = bars.slice(drop);
    liveAppended -= drop;
    flashes = flashes.filter((f) => f.t >= boundary);
  }

  function capComparison(comp: ComparisonInput): void {
    const live = comparisonLiveAppended.get(comp.symbol) ?? 0;
    const excess = comp.bars.length - MAX_LIVE_BARS;
    if (excess <= 0 || live <= 0) return;
    const drop = Math.min(live, excess);
    const boundary = comp.bars[drop]!.t;
    if (clamped().anchorT < boundary) return;
    comp.bars = comp.bars.slice(drop);
    comparisonLiveAppended.set(comp.symbol, live - drop);
  }

  function snapshotStats(): Stats {
    const nowMs = Date.now();
    while (frameTimes.length > 0 && frameTimes[0]! <= nowMs - 1000) frameTimes.shift();
    return {
      barsInView: clamped().barsInView,
      fps: frameTimes.length,
      lastUpdateLagMs: Date.now() - lastUpdateAtMs,
      duplicates,
      outOfOrder,
      gaps: detectGaps(bars, step).length,
      revisions,
    };
  }

  function frameInput(): FrameInput {
    const nowMs = Date.now();
    const input: FrameInput = {
      w: size.w,
      h: size.h,
      dpr: size.dpr,
      theme: themeName,
      symbol,
      timeframe,
      bars,
      viewport: clamped(),
      comparisons,
      compareMode,
      compareAnchorT,
      indicators: indicators.map(({ spec, instance }) => ({ spec, values: instance.values(bars) })),
      drawings,
      crosshair: crosshairPos,
      stats: snapshotStats(),
      now: nowMs / 1000,
      nowMs,
      flash: flashes.filter((f) => f.untilMs > nowMs),
      logScale,
      sessions,
      gutterPx,
      yRange: yAnim ?? undefined,
    };
    return input;
  }

  function draw(): void {
    if (destroyed || !dirty || ctx === null) return;
    dirty = false;
    const frame = buildFrame(frameInput());
    plotRect = frame.plot;
    drawFrame(ctx, frame);
    const target = frame.priceRange;
    if (yAnim === null) {
      yAnim = target; // first frame / after a snap: exact
    } else {
      const next = nextRange(yAnim, target);
      if (next !== null) {
        // still outside the deadband: keep gliding
        yAnim = next;
        dirty = true;
        scheduler.schedule();
      }
      // null = settled: KEEP yAnim. Assigning target here would re-introduce the jump.
    }
    const nowMs = Date.now();
    frameTimes.push(nowMs);
    while (frameTimes.length > 0 && frameTimes[0]! <= nowMs - 1000) frameTimes.shift();
    armStaleTimer();
  }

  function requestDraw(): void {
    dirty = true;
    if (!destroyed) scheduler.schedule();
    armStaleTimer();
  }

  // Every draw or state change re-arms (clear + arm is cheap); when the
  // staleness threshold is already past, arming declines and the loop ends.
  function armStaleTimer(): void {
    if (staleTimer !== null) {
      clearTimeout(staleTimer);
      staleTimer = null;
    }
    const last = bars[bars.length - 1];
    if (last === undefined) return;
    const inMs = (last.t + 2 * step) * 1000 - Date.now();
    if (inMs <= 0) return; // already stale: nothing schedules a repaint's birth
    staleTimer = setTimeout(() => {
      staleTimer = null;
      dirty = true;
      if (!destroyed) scheduler.schedule(); // exactly one frame; draw() re-arms or declines
    }, inMs + 50);
  }

  function applySize(w: number, h: number, dpr: number): void {
    if (w === size.w && h === size.h && dpr === size.dpr) return; // canvas.width/height assignment clears it for nothing
    size = { w, h, dpr };
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    requestDraw();
  }

  function currentPlot(): Rect {
    if (plotRect === null) plotRect = buildFrame(frameInput()).plot;
    return plotRect;
  }

  function checkNeedHistory(): void {
    const first = bars[0];
    if (first === undefined) return;
    const vp = clamped();
    const view = viewOf(vp, step);
    // Prefetch two screens ahead of the wall: the host's page then lands while
    // the user is still panning, instead of stalling them at the edge.
    if (view.from <= first.t + vp.barsInView * step * 2) {
      if (!needHistoryFired) {
        needHistoryFired = true;
        for (const cb of needHistoryListeners) cb(view);
      }
    } else {
      needHistoryFired = false;
    }
  }

  function snappedBar(x: number): Bar | null {
    const first = bars[0];
    if (first === undefined) return null;
    const plot = currentPlot();
    const vp = clamped();
    const barW = plot.w / vp.barsInView;
    const idx = Math.round(startIndex(vp, bars, step) + (x - plot.x) / barW);
    return bars[Math.min(Math.max(idx, 0), bars.length - 1)] ?? null;
  }

  function emitCrosshair(bar: Bar | null): void {
    const payload = bar === null ? null : { t: bar.t, o: bar.o, h: bar.h, l: bar.l, c: bar.c };
    for (const cb of crosshairListeners) cb(payload);
  }

  function addFlash(t: number): void {
    const prev = flashTimers.get(t);
    if (prev !== undefined) clearTimeout(prev);
    flashes = [...flashes.filter((f) => f.t !== t), { t, untilMs: Date.now() + FLASH_MS }];
    flashTimers.set(
      t,
      setTimeout(() => {
        flashTimers.delete(t);
        flashes = flashes.filter((f) => f.t !== t && f.untilMs > Date.now());
        requestDraw();
      }, FLASH_MS),
    );
  }

  function on(type: "needHistory", cb: (view: View) => void): () => void;
  function on(type: "crosshair", cb: (bar: Bar | null) => void): () => void;
  function on(type: "needHistory" | "crosshair", cb: AnyListener): () => void {
    if (destroyed) return () => {};
    const set = type === "needHistory" ? needHistoryListeners : crosshairListeners;
    set.add(cb);
    return () => {
      set.delete(cb);
    };
  }

  const host: InputHost = {
    pan(dxPx: number): void {
      const plot = currentPlot();
      const vp = clamped();
      // drag right (dxPx > 0) reveals older bars: the view moves left in time
      const deltaT = plot.w > 0 ? (dxPx / plot.w) * (vp.barsInView * step) : 0;
      viewport = panViewport(vp, deltaT, bars.length, step, firstT());
      yAnim = null;
      following = atRightEdge();
      // a gesture at a coarse tf adopts its displayed span as the chosen one
      const moved = viewOf(viewport, step);
      desiredSpan = moved.to - moved.from;
      requestDraw();
      checkNeedHistory();
    },
    zoom(factor: number, xPx: number): void {
      const plot = currentPlot();
      const vp = clamped();
      const frac = plot.w > 0 ? (xPx - plot.x) / plot.w : 0;
      const cursorT = viewOf(vp, step).from + frac * (vp.barsInView * step);
      viewport = zoomViewport(vp, factor, cursorT, bars.length, step, firstT());
      yAnim = null;
      following = atRightEdge();
      const zoomed = viewOf(viewport, step);
      desiredSpan = zoomed.to - zoomed.from;
      requestDraw();
      checkNeedHistory();
    },
    crosshair(xPx: number, yPx: number): void {
      const plot = currentPlot();
      const x = Math.min(Math.max(xPx, plot.x), plot.x + plot.w);
      const y = Math.min(Math.max(yPx, plot.y), plot.y + plot.h);
      crosshairPos = { x, y };
      emitCrosshair(snappedBar(x));
      requestDraw();
    },
    crosshairEnd(): void {
      crosshairPos = null;
      emitCrosshair(null);
      requestDraw();
    },
  };

  const scheduler = createScheduler(draw);
  const disposeInput = options.touch === false ? null : attachInput(canvas, host);
  const disposeSize = observeSize(container, (s) => {
    if (!destroyed) applySize(s.w, s.h, s.dpr);
  });

  const chart: Chart = {
    setSeries(input: SeriesInput): void {
      const sameTf = input.timeframe === timeframe;
      const sameSymbol = input.symbol === symbol;
      const oldStep = step; // the outgoing timeframe's step, for the right edge
      const oldLastT = bars[bars.length - 1]?.t;
      const hadView = bars.length > 0;
      bars = normalizeBars(input.bars);
      liveAppended = 0; // an explicit load starts a new live-growth budget
      // Gutter latch: refit only on the first load or a symbol change; a
      // same-symbol reconnect must never shrink the plot mid-session.
      const measured = priceGutter(bars);
      if (input.symbol !== gutterSymbol) {
        gutterSymbol = input.symbol;
        gutterPx = measured;
      } else {
        gutterPx = Math.max(gutterPx ?? 0, measured);
      }
      symbol = input.symbol;
      timeframe = input.timeframe;
      step = TIMEFRAME_SECONDS[timeframe];
      if (!hadView) {
        viewport = fitViewport(bars, step);
        const fitted = viewOf(viewport, step);
        desiredSpan = fitted.to - fitted.from;
        following = true;
      } else if (sameTf) {
        // reconnect: keep the viewport exactly, only clamp to the new buffer
        viewport = clampViewport(viewport, bars.length, step, firstT());
        // a same-series reconnect/refetch resumes at the live edge it rode
        if (sameSymbol && following) {
          const newLastT = bars[bars.length - 1]?.t;
          if (newLastT !== undefined && oldLastT !== undefined && newLastT > oldLastT) {
            viewport = { anchorT: viewport.anchorT + (newLastT - oldLastT), barsInView: viewport.barsInView };
          }
        }
      } else {
        // timeframe switch: keep the moment at the right edge and the chosen
        // wall-clock span, never the displayed (clamped) one — desiredSpan is
        // not overwritten here — but widen to at least MIN_SWITCH_BARS so a
        // coarse timeframe opens on a readable trend, not one candle.
        const wanted = Math.max(desiredSpan / step, MIN_SWITCH_BARS);
        const barsInView = Math.min(Math.max(wanted, 1), Math.max(bars.length, 1));
        const oldRight = viewport.anchorT + viewport.barsInView * oldStep;
        const firstNew = bars[0]?.t;
        const lastNew = bars[bars.length - 1]?.t;
        // A finer timeframe may only hold recent bars (a 1m page is ~3.5 days):
        // if the new buffer does not reach the watched moment, land on its live
        // edge instead of showing a blank pre-buffer view.
        const rightT =
          firstNew !== undefined && oldRight < firstNew && lastNew !== undefined
            ? lastNew + 2 * step
            : oldRight;
        viewport = clampViewport(
          { anchorT: rightT - barsInView * step, barsInView },
          bars.length,
          step,
          firstT(),
        );
      }
      // The anchor is absolute: a reconnect or a timeframe switch keeps it. Only
      // a comparison added before the first load has no timestamp yet, and this
      // load pins one once.
      if (compareAnchorT === null && comparisons.length > 0 && bars.length > 0) {
        compareAnchorT = leftEdgeT();
      }
      // a first load or a new series snaps the eased scale instead of gliding
      if (!hadView || !sameSymbol || !sameTf) yAnim = null;
      needHistoryFired = false; // a new series re-arms the left-edge prefetch
      requestDraw();
    },

    prependHistory(older: Bar[]): void {
      // existing (newer) bars win a duplicate t from the overlapping page
      bars = normalizeBars([...older, ...bars]);
      liveAppended = 0; // an explicit page starts a new live-growth budget
      // Gutter latch: an older page may widen the range and the gutter, never shrink it.
      gutterPx = Math.max(gutterPx ?? 0, priceGutter(bars));
      // A page can fill the blank pad left of the old edge, so the visible price
      // range can change wholesale: snap instead of gliding from the old era.
      yAnim = null;
      requestDraw();
    },

    addComparison(input: ComparisonInput): void {
      if (input.symbol === symbol) {
        throw new Error("addComparison: symbol must differ from the primary");
      }
      const existing = comparisons.findIndex((c) => c.symbol === input.symbol);
      if (existing < 0 && comparisons.length >= 3) {
        throw new Error("addComparison: max 3 comparisons");
      }
      const index = existing >= 0 ? existing : comparisons.length;
      const entry: ComparisonInput = {
        symbol: input.symbol,
        bars: normalizeBars(input.bars),
        color: input.color ?? colors.palette[1 + index]!,
      };
      if (existing >= 0) comparisons[existing] = entry;
      else comparisons.push(entry);
      comparisonLiveAppended.set(input.symbol, 0);
      // The first comparison pins the anchor once, to the current left edge; it
      // then survives pans, zooms, reconnects and timeframe switches.
      if (compareAnchorT === null && bars.length > 0) compareAnchorT = leftEdgeT();
      yAnim = null; // price <-> percent units: snap, never glide across them
      requestDraw();
    },

    removeComparison(symbol: string): void {
      comparisons = comparisons.filter((c) => c.symbol !== symbol);
      comparisonLiveAppended.delete(symbol);
      yAnim = null; // the last removal returns the axis to price units
      requestDraw();
    },

    setCompare(options: CompareOptions): void {
      if (destroyed) return;
      if (options.mode === "percent" || options.mode === "beta") compareMode = options.mode;
      if (options.anchorT === null) {
        // With no buffer yet there is no left edge to resolve; the first load pins.
        if (bars.length > 0) compareAnchorT = leftEdgeT();
      } else if (typeof options.anchorT === "number" && Number.isFinite(options.anchorT)) {
        compareAnchorT = options.anchorT;
      }
      yAnim = null; // a re-anchor or mode change is a new answer, shown at once
      requestDraw();
    },

    getCompare(): { mode: CompareMode; anchorT: number | null } {
      return { mode: compareMode, anchorT: compareAnchorT };
    },

    pushUpdate(update: Update, target?: string): void {
      if (destroyed) return;
      // shortcut: setSeries can later adopt a comparison's symbol, which then
      // shadows that line; upgrade if symbol sets are allowed to overlap.
      const primary = target === undefined || target === symbol;
      const comparison = primary ? undefined : comparisons.find((c) => c.symbol === target);
      if (!primary && comparison === undefined) {
        throw new Error(`pushUpdate: ${target} is not on the chart; add it with addComparison first`);
      }
      const t = normalizeTime(update.t);
      const follow = primary ? following : false;
      const prevLast = primary ? bars[bars.length - 1]?.t : undefined;
      const result = applyUpdate(comparison?.bars ?? bars, update, step);
      if (result.kind === "duplicate") duplicates++;
      if (result.kind === "out-of-order") outOfOrder++;
      if (result.revision) {
        revisions++;
        // The 600ms flash is a primary-candle overlay; a comparison revision
        // still counts and repaints, but must not flash an unrelated candle.
        if (primary) addFlash(bars[result.index]?.t ?? t);
      }
      const appended = result.kind === "new" || result.kind === "gap";
      if (primary) {
        if (appended) liveAppended++;
        capLiveBars();
        // auto-follow: the view rides the live edge forward, one step per append
        const last = bars[bars.length - 1];
        if (follow && appended && last !== undefined && prevLast !== undefined && last.t > prevLast) {
          viewport = { anchorT: viewport.anchorT + (last.t - prevLast), barsInView: viewport.barsInView };
        }
      } else if (comparison !== undefined) {
        if (appended) {
          const live = comparisonLiveAppended.get(comparison.symbol) ?? 0;
          comparisonLiveAppended.set(comparison.symbol, live + 1);
        }
        capComparison(comparison);
      }
      lastUpdateAtMs = Date.now();
      requestDraw();
    },

    setDrawings(items: Drawing[]): void {
      drawings = items.map((item) => copyDrawing(item));
      requestDraw();
    },

    setIndicators(items: IndicatorSpec[]): void {
      indicators = items.map((spec) => {
        if (!INDICATOR_KINDS.includes(spec?.kind)) {
          throw new Error("indicators: expected kind sma | ema | rsi | atr | macd | bb | vwap");
        }
        const instance = createIndicator(spec);
        return { spec: instance.spec, instance };
      });
      requestDraw();
    },

    setSessions(enabled: boolean): void {
      sessions = enabled;
      requestDraw();
    },

    setView(view: View): void {
      desiredSpan = view.to - view.from; // the user's explicit span
      viewport = viewportFromView(view, step, bars.length, firstT());
      yAnim = null;
      following = atRightEdge();
      requestDraw();
      checkNeedHistory();
    },

    getView(): View {
      return viewOf(viewport, step);
    },

    resize(): void {
      if (destroyed) return;
      const s = measure(container);
      applySize(s.w, s.h, s.dpr);
    },

    toPNG(): string {
      if (dirty) draw();
      return canvas.toDataURL("image/png");
    },

    on,

    get stats(): Stats {
      return snapshotStats();
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      disposeInput?.();
      disposeSize();
      scheduler.cancel();
      for (const timer of flashTimers.values()) clearTimeout(timer);
      flashTimers.clear();
      if (staleTimer !== null) {
        clearTimeout(staleTimer);
        staleTimer = null;
      }
      flashes = [];
      needHistoryListeners.clear();
      crosshairListeners.clear();
      canvas.remove();
      plotRect = null;
      ctx = null;
    },
  };

  return chart;
}
