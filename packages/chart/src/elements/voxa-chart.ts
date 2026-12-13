// <voxa-chart> — a thin custom element over createChart: attributes are the
// chart options, methods delegate to the public API. The element mirrors its
// own inputs so an attribute change or a DOM reconnect can recreate the chart
// without losing data (an upgraded element cannot be rebuilt, only re-wired).

import { createChart, type Chart } from "../api/createChart.ts";
import { type ThemeName } from "../core/colors.ts";
import {
  TIMEFRAMES,
  TIMEFRAME_SECONDS,
  type Bar,
  type ChartOptions,
  type ComparisonInput,
  type Drawing,
  type IndicatorSpec,
  type Stats,
  type Timeframe,
  type Update,
  type View,
} from "../core/types.ts";
import { applyUpdate, validateBar } from "../core/update.ts";

const OBSERVED = ["symbol", "timeframe", "theme", "sessions", "log-scale", "height"];
const MAX_LIVE_BARS = 20_000;

const EMPTY_STATS: Stats = {
  barsInView: 0,
  fps: 0,
  lastUpdateLagMs: 0,
  duplicates: 0,
  outOfOrder: 0,
  gaps: 0,
  revisions: 0,
};

/** Same cleaning as the API boundary: valid copies, ascending, one per t (last wins). */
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

function parseTimeframe(value: string | null): Timeframe {
  const tf = value ?? "1m";
  if (!(TIMEFRAMES as readonly string[]).includes(tf)) {
    throw new Error(`voxa-chart: timeframe must be one of ${TIMEFRAMES.join(" | ")}`);
  }
  return tf as Timeframe;
}

function parseTheme(value: string | null): ThemeName {
  const theme = value ?? "dark";
  if (theme !== "dark" && theme !== "light") {
    throw new Error("voxa-chart: theme must be dark | light");
  }
  return theme;
}

/** `height="420"` or `height="420px"`; absent falls back to the :host default. */
function parseHeight(value: string | null): string {
  if (value === null || value === "") return "";
  return /^\d+$/.test(value) ? `${value}px` : value;
}

export class VoxaChartElement extends HTMLElement {
  static get observedAttributes(): string[] {
    return OBSERVED;
  }

  #chart: Chart | null = null;
  #box: HTMLDivElement | null = null;
  #bars: Bar[] = [];
  #liveAppended = 0;
  #comparisonLiveAppended = new Map<string, number>();
  #comparisons: ComparisonInput[] = [];
  #drawings: Drawing[] = [];
  #indicators: IndicatorSpec[] = [];
  #view: View | null = null;

  /** The live `Chart`, or `null` while disconnected. */
  get chart(): Chart | null {
    return this.#chart;
  }

  get stats(): Stats {
    return this.#chart?.stats ?? { ...EMPTY_STATS };
  }

  connectedCallback(): void {
    const root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    root.innerHTML = "";
    const style = document.createElement("style");
    style.textContent = ":host{display:block;height:400px}\n#host{width:100%;height:100%}";
    const box = document.createElement("div");
    box.id = "host";
    root.append(style, box);
    this.#box = box;
    this.style.height = parseHeight(this.getAttribute("height"));
    this.#create();
  }

  disconnectedCallback(): void {
    this.#view = this.#chart?.getView() ?? this.#view;
    this.#chart?.destroy();
    this.#chart = null;
    this.#box = null;
  }

  attributeChangedCallback(name: string, _old: string | null, value: string | null): void {
    if (!this.isConnected) return;
    if (name === "height") {
      this.style.height = parseHeight(value);
      this.#chart?.resize();
      return;
    }
    // Options are baked in at construction: rebuild and replay the mirror.
    this.#create();
  }

  /** Primary series in the element's current symbol/timeframe. */
  setBars(bars: Bar[]): void {
    this.#bars = normalizeBars(bars);
    this.#liveAppended = 0;
    this.#chart?.setSeries({ symbol: this.#symbol(), timeframe: this.#timeframe(), bars: this.#bars });
  }

  prependHistory(bars: Bar[]): void {
    // existing (newer) bars win a duplicate t from the overlapping page
    this.#bars = normalizeBars([...bars, ...this.#bars]);
    this.#liveAppended = 0; // an explicit page starts a new live-growth budget
    this.#chart?.prependHistory(bars);
  }

  pushUpdate(update: Update, symbol?: string): void {
    const primary = symbol === undefined || symbol === this.#symbol();
    const comparison = primary ? undefined : this.#comparisons.find((c) => c.symbol === symbol);
    if (!primary && comparison === undefined) {
      throw new Error(`pushUpdate: ${symbol} is not on the chart; add it with addComparison first`);
    }
    const target = comparison?.bars ?? this.#bars;
    const result = applyUpdate(target, update, TIMEFRAME_SECONDS[this.#timeframe()]);
    const appended = result.kind === "new" || result.kind === "gap";
    if (primary) {
      if (appended) this.#liveAppended++;
      const capped = this.#capSeries(this.#bars, this.#liveAppended);
      this.#bars = capped.series;
      this.#liveAppended = capped.live;
    } else if (comparison !== undefined) {
      const live = this.#comparisonLiveAppended.get(comparison.symbol) ?? 0;
      if (appended) {
        this.#comparisonLiveAppended.set(comparison.symbol, live + 1);
      }
      const capped = this.#capSeries(comparison.bars, live + (appended ? 1 : 0));
      comparison.bars = capped.series;
      this.#comparisonLiveAppended.set(comparison.symbol, capped.live);
    }
    this.#chart?.pushUpdate(update, symbol);
  }

  addComparison(input: ComparisonInput): void {
    if (input.symbol === this.#symbol()) {
      throw new Error("addComparison: symbol must differ from the primary");
    }
    const at = this.#comparisons.findIndex((c) => c.symbol === input.symbol);
    if (at < 0 && this.#comparisons.length >= 3) {
      throw new Error("addComparison: max 3 comparisons");
    }
    const entry: ComparisonInput = { ...input, bars: normalizeBars(input.bars) };
    if (at >= 0) this.#comparisons[at] = entry;
    else this.#comparisons.push(entry);
    this.#comparisonLiveAppended.set(input.symbol, 0);
    this.#chart?.addComparison(input);
  }

  removeComparison(symbol: string): void {
    this.#comparisons = this.#comparisons.filter((c) => c.symbol !== symbol);
    this.#comparisonLiveAppended.delete(symbol);
    this.#chart?.removeComparison(symbol);
  }

  #capSeries(series: Bar[], live: number): { series: Bar[]; live: number } {
    const excess = series.length - MAX_LIVE_BARS;
    if (excess <= 0 || live <= 0) return { series, live };
    const drop = Math.min(live, excess);
    const boundary = series[drop]!.t;
    const from = this.#chart?.getView().from ?? this.#view?.from;
    if (from !== undefined && from < boundary) return { series, live };
    return { series: series.slice(drop), live: live - drop };
  }

  setDrawings(items: Drawing[]): void {
    this.#drawings = [...items];
    this.#chart?.setDrawings(items);
  }

  setIndicators(items: IndicatorSpec[]): void {
    this.#indicators = [...items];
    this.#chart?.setIndicators(items);
  }

  setView(view: View): void {
    this.#view = { ...view };
    this.#chart?.setView(view);
  }

  getView(): View {
    return this.#chart?.getView() ?? this.#view ?? { from: 0, to: 0 };
  }

  toPNG(): string {
    return this.#chart?.toPNG() ?? "";
  }

  #symbol(): string {
    return this.getAttribute("symbol") ?? "BTC/USD";
  }

  #timeframe(): Timeframe {
    return parseTimeframe(this.getAttribute("timeframe"));
  }

  #create(): void {
    this.#view = this.#chart?.getView() ?? this.#view;
    this.#chart?.destroy();
    this.#chart = null;
    const box = this.#box;
    if (box === null) return;
    const options: ChartOptions = {
      symbol: this.#symbol(),
      timeframe: this.#timeframe(),
      theme: parseTheme(this.getAttribute("theme")),
      logScale: this.hasAttribute("log-scale"),
      sessions: this.hasAttribute("sessions"),
    };
    const chart = createChart(box, options);
    this.#chart = chart;
    if (this.#bars.length > 0) {
      chart.setSeries({ symbol: options.symbol ?? "BTC/USD", timeframe: options.timeframe ?? "1m", bars: this.#bars });
    }
    for (const c of this.#comparisons) chart.addComparison(c);
    if (this.#drawings.length > 0) chart.setDrawings(this.#drawings);
    if (this.#indicators.length > 0) chart.setIndicators(this.#indicators);
    if (this.#view !== null) chart.setView(this.#view);
  }
}
