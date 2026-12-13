// Harness UI — one chart driven through the public voxa-charts API, with an
// honest stats readout and a chaos panel that breaks the feed on purpose.
// Vanilla TS: no framework, no innerHTML with data.

import { TIMEFRAMES, TIMEFRAME_SECONDS, createChart } from "voxa-charts";
import type { Bar, Chart, CompareMode, IndicatorSpec, Timeframe } from "voxa-charts";
import type { HealthResponse, HistoryResponse, ServerMessage, ServerState } from "./api.ts";
import { api, historyUrl, messageOf, post } from "./api.ts";
import { $, chip, clear, el } from "./dom.ts";
import type { AppState } from "./state.ts";
import { createState, indicatorLabel, mapDrawing, parseFormula } from "./state.ts";

const STATS_POLL_MS = 500;
const RECONNECT_MS = 2000;
const BACKFILL_RETRY_MS = 5000;
const HONESTY_KEYS = new Set(["duplicates", "outOfOrder", "gaps", "revisions"]);

const INDICATORS: { key: string; spec: IndicatorSpec }[] = [
  { key: "sma20", spec: { kind: "sma", period: 20 } },
  { key: "ema9", spec: { kind: "ema", period: 9 } },
  { key: "ema20", spec: { kind: "ema", period: 20 } },
  { key: "ema50", spec: { kind: "ema", period: 50 } },
  { key: "ema200", spec: { kind: "ema", period: 200 } },
  { key: "rsi14", spec: { kind: "rsi", period: 14 } },
  { key: "macd", spec: { kind: "macd", fast: 12, slow: 26, signal: 9 } },
  { key: "bb20", spec: { kind: "bb", period: 20, stdDev: 2 } },
  { key: "vwap", spec: { kind: "vwap" } },
  { key: "atr14", spec: { kind: "atr", period: 14 } },
];

const login = $("login");
const app = $("app");
const loginForm = $("login-form") as HTMLFormElement;
const loginUser = $("login-user") as HTMLInputElement;
const loginPass = $("login-pass") as HTMLInputElement;
const loginError = $("login-error");
const chartBox = $("chart");
const symbolSel = $("symbol") as HTMLSelectElement;
const tfGroup = $("timeframes");
const sessionsToggle = $("sessions") as HTMLInputElement;
const statusEl = $("status");
const noticeEl = $("notice");
const statsEl = $("stats");
const compareSel = $("compare-select") as HTMLSelectElement;
const compareChips = $("compare-chips");
const compareModeButton = $("compare-mode") as HTMLButtonElement;
const compareAnchorButton = $("compare-anchor") as HTMLButtonElement;
const compareResetButton = $("compare-reset") as HTMLButtonElement;
const indChips = $("indicator-chips");
const pngButton = $("png");
const logoutButton = $("logout");
const reconnectButton = $("reconnect");
const overlay = $("overlay");
const panelButtons = document.querySelectorAll<HTMLButtonElement>("[data-panel]");
const panelBodies = document.querySelectorAll<HTMLElement>("[data-panel-body]");

const state: AppState = createState();
let chart: Chart | null = null;
let socket: WebSocket | null = null;
let serverState: ServerState | null = null; // last state the socket greeted us with
let wantSocket = false; // false after logout: no reconnect
let statsTimer: ReturnType<typeof setInterval> | undefined;
let needsResync = false; // set on close: the reopened socket refetches + setSeries
let drawingSeq = 0;
// Two monotonic request tokens, never shared: loadSeq guards series/symbol/
// reconnect loads only; compareSeq guards comparison fetches. A comparison
// refresh must never bump loadSeq — that used to invalidate the newest series
// load in flight (rapid tf clicks left the old tf's bars under the new label).
let loadSeq = 0;
let compareSeq = 0;
let lastTick: { ts: number; price: number } | null = null; // last primary tick, for the duplicate sim
let hoverT: number | null = null; // last crosshair bar time, for "anchor at crosshair"
let liveDropAhead = 0; // cumulative synthetic future offset for live Drop, reset on refetch
// Infinite scroll-back: one page in flight at a time, a terminal "start of
// history" flag, and a cooldown so a failing provider cannot be hammered.
let backfillSeq = 0;
let backfillBusy = false;
let backfillDone = false;
let backfillRetryAt = 0;
let mirrorKey = ""; // symbol|timeframe the mirrored bars belong to

function notice(message: string, isError = false): void {
  noticeEl.textContent = message;
  noticeEl.className = isError ? "notice error" : "notice";
}

function setStatus(): void {
  const open = socket?.readyState === WebSocket.OPEN;
  statusEl.textContent = open ? state.feed : "disconnected";
  statusEl.className = `status ${open ? state.feed : "off"}`;
}

// --- chart lifecycle ---------------------------------------------------------

function createChartInstance(): void {
  chart?.destroy();
  chart = createChart(chartBox, {
    symbol: state.primary,
    timeframe: state.timeframe,
    // partial theme: the chart matches the black shell, candles keep their colours
    theme: {
      background: "#000000",
      surface: "#0d0d0d",
      legendBackground: "#0d0d0d",
      grid: "#1c1c1c",
      axis: "#2b2b2b",
    },
    sessions: state.sessions,
    touch: true,
  });
  chart.setSeries({ symbol: state.primary, timeframe: state.timeframe, bars: state.bars });
  for (const comparison of state.comparisons) chart.addComparison(comparison);
  chart.setCompare({ mode: state.compareMode, anchorT: state.compareAnchorT });
  state.compareAnchorT = chart.getCompare().anchorT;
  chart.on("crosshair", (bar) => {
    if (bar !== null) hoverT = bar.t;
  });
  chart.setIndicators(state.indicators);
  chart.setDrawings(state.drawings);
  chart.on("needHistory", () => void loadOlder());
}

/** Fetch + apply the primary series. False when a newer load won the race. */
async function loadSeries(): Promise<boolean> {
  const seq = ++loadSeq;
  const symbol = state.primary;
  const timeframe = state.timeframe;
  const history = await api<HistoryResponse>(historyUrl(symbol, timeframe));
  if (seq !== loadSeq) return false; // a newer load won the race
  // A resync of the same series keeps the pages the user scrolled back through;
  // a symbol/timeframe change replaces the mirror outright (different bars).
  const key = `${symbol}|${timeframe}`;
  const firstT = history.bars[0]?.t;
  const older =
    key === mirrorKey && firstT !== undefined && state.bars[0] !== undefined && state.bars[0].t < firstT
      ? state.bars.filter((b) => b.t < firstT)
      : [];
  state.bars = older.length > 0 ? [...older, ...history.bars] : history.bars;
  if (key !== mirrorKey) resetBackfill();
  mirrorKey = key;
  liveDropAhead = 0; // a refetch restores the real clock
  lastTick = null; // never duplicate/drop a tick from the previous symbol
  if (chart === null) createChartInstance();
  // setSeries keeps the viewport exactly: a resync must not jump or flash
  else chart.setSeries({ symbol, timeframe, bars: state.bars });
  return true;
}

/** Refetch the primary series, then comparison lines that survived the reload. */
async function resync(): Promise<void> {
  if (await loadSeries()) await refreshComparisons();
}

/** One older page per left-edge approach; prependHistory keeps the view still. */
async function loadOlder(): Promise<void> {
  const oldest = state.bars[0];
  if (chart === null || backfillBusy || backfillDone || oldest === undefined) return;
  if (Date.now() < backfillRetryAt) return;
  const key = mirrorKey;
  const my = ++backfillSeq;
  backfillBusy = true;
  try {
    const page = await api<HistoryResponse>(historyUrl(state.primary, state.timeframe, oldest.t));
    if (my !== backfillSeq || key !== mirrorKey || chart === null) return; // superseded
    if (page.bars.length === 0) {
      backfillDone = true;
      notice("start of history");
      return;
    }
    chart.prependHistory(page.bars);
    state.bars = [...page.bars, ...state.bars];
    backfillRetryAt = 0;
    if (!page.hasMore) backfillDone = true;
  } catch (error) {
    if (my !== backfillSeq) return;
    backfillRetryAt = Date.now() + BACKFILL_RETRY_MS;
    notice(`history: ${messageOf(error)}`, true);
  } finally {
    if (my === backfillSeq) backfillBusy = false;
  }
}

function resetBackfill(): void {
  backfillSeq++;
  backfillBusy = false;
  backfillDone = false;
  backfillRetryAt = 0;
}

// --- websocket ---------------------------------------------------------------

function connect(): void {
  if (!wantSocket || socket !== null) return;
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${window.location.host}/ws`);
  socket = ws;
  ws.addEventListener("open", () => setStatus());
  ws.addEventListener("message", (event: MessageEvent<string>) => {
    let message: ServerMessage;
    try {
      message = JSON.parse(event.data) as ServerMessage;
    } catch {
      return;
    }
    if (message.t === "hello") {
      serverState = message.state;
      // reopen resync: refetch history and setSeries (no jump), then ticks resume
      if (!needsResync || chart === null) return;
      needsResync = false;
      void resync().catch((error: unknown) => notice(messageOf(error), true));
      return;
    }
    if (message.t === "tick") {
      // The chart owns the live series: primary ticks update it, and a symbol
      // that names a comparison updates that line. Bars are never mirrored
      // here — reconnect/refetch restores them.
      if (state.comparisons.some((c) => c.symbol === message.symbol)) {
        chart?.pushUpdate({ t: message.ts, price: message.price }, message.symbol);
        return;
      }
      if (message.symbol !== state.primary || chart === null) return;
      // tick shape with the real tick time; the core buckets it onto the chart's
      // own step, so lag is honest and every tf revises its open bar correctly
      lastTick = { ts: message.ts, price: message.price };
      chart.pushUpdate({ t: message.ts, price: message.price });
      return;
    }
    if (message.t === "error") notice(message.message, true);
  });
  ws.addEventListener("close", () => {
    if (socket === ws) socket = null;
    setStatus();
    if (!wantSocket) return;
    needsResync = true;
    setTimeout(() => connect(), RECONNECT_MS);
  });
}

// --- header ------------------------------------------------------------------

function renderTimeframeButtons(): void {
  clear(tfGroup);
  for (const tf of TIMEFRAMES) {
    const button = el("button", {
      text: tf,
      class: tf === state.timeframe ? "active" : "",
      onClick: () => void switchTimeframe(tf),
    });
    button.type = "button";
    button.setAttribute("aria-pressed", String(tf === state.timeframe));
    tfGroup.append(button);
  }
}

// Buttons are built once (by renderTimeframeButtons, in TIMEFRAMES order) and
// synced in place: rebuilding on every switch dropped focus for no benefit.
function syncTimeframeButtons(): void {
  tfGroup.querySelectorAll("button").forEach((button, index) => {
    const active = TIMEFRAMES[index] === state.timeframe;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function renderSymbolOptions(): void {
  for (const select of [symbolSel, compareSel]) {
    clear(select);
    for (const symbol of state.symbols) {
      const option = el("option", { text: symbol });
      option.value = symbol;
      select.append(option);
    }
  }
  symbolSel.value = state.primary;
}

async function switchTimeframe(tf: Timeframe): Promise<void> {
  if (tf === state.timeframe) return;
  state.timeframe = tf;
  syncTimeframeButtons();
  try {
    // refresh comparisons only after this switch's series load actually applied
    // (setSeries keeps the wall-clock window); comparison fetches run on
    // compareSeq and never invalidate the series token
    if (await loadSeries()) await refreshComparisons(); // comparison bars must match the new timeframe
  } catch (error) {
    notice(messageOf(error), true);
  }
}

async function switchSymbol(symbol: string): Promise<void> {
  if (symbol === state.primary) return;
  state.primary = symbol;
  clearComparisons();
  try {
    await loadSeries();
  } catch (error) {
    notice(messageOf(error), true);
  }
  // the socket broadcasts every symbol; ticks are filtered by primary — no reconnect
}

// --- stats -------------------------------------------------------------------

// Rows update in place: rebuilding ~14 nodes every poll churned layout for no
// benefit. logout() clears #stats, so a poll rebuilds when the row set is gone.
const statRows = new Map<string, { row: HTMLDivElement; value: HTMLSpanElement; hot: boolean }>();

function renderStats(): void {
  if (chart === null) return;
  const stats = chart.stats;
  const rows: [string, number][] = [
    ["barsInView", stats.barsInView],
    ["fps", stats.fps],
    ["lag ms", stats.lastUpdateLagMs],
    ["duplicates", stats.duplicates],
    ["outOfOrder", stats.outOfOrder],
    ["gaps", stats.gaps],
    ["revisions", stats.revisions],
  ];
  if (statRows.size !== 7 || statsEl.childElementCount !== 7) {
    clear(statsEl); // build path only: the polling update below never clears
    statRows.clear();
    for (const [key] of rows) {
      const row = el("div", { class: "stat" });
      const value = el("span", { class: "stat-v" });
      row.append(el("span", { class: "k", text: key }), value);
      statRows.set(key, { row, value, hot: false });
      statsEl.append(row);
    }
  }
  for (const [key, value] of rows) {
    const entry = statRows.get(key);
    if (entry === undefined) continue;
    const text = String(Math.round(value));
    if (entry.value.textContent !== text) entry.value.textContent = text;
    const hot = HONESTY_KEYS.has(key) && value > 0;
    if (hot !== entry.hot) {
      entry.row.classList.toggle("hot", hot);
      entry.hot = hot;
    }
  }
}

// --- compare -----------------------------------------------------------------

function clearComparisons(): void {
  for (const comparison of state.comparisons) chart?.removeComparison(comparison.symbol);
  state.comparisons = [];
  renderCompareChips();
}

async function refreshComparisons(): Promise<void> {
  const seq = ++compareSeq;
  const kept: AppState["comparisons"] = [];
  for (const comparison of state.comparisons) {
    try {
      const history = await api<HistoryResponse>(historyUrl(comparison.symbol, state.timeframe));
      if (seq !== compareSeq) return;
      chart?.addComparison({ symbol: comparison.symbol, bars: history.bars });
      kept.push({ symbol: comparison.symbol, bars: history.bars });
    } catch {
      if (seq !== compareSeq) return;
      // a comparison we cannot refetch is dropped rather than left on stale bars;
      // remove it from state immediately so a tick cannot target the removed line
      chart?.removeComparison(comparison.symbol);
      state.comparisons = state.comparisons.filter((c) => c.symbol !== comparison.symbol);
    }
  }
  if (seq !== compareSeq) return;
  state.comparisons = kept;
  renderCompareChips();
}

async function addComparison(symbol: string): Promise<void> {
  if (chart === null || symbol === "" || symbol === state.primary) {
    notice("pick a symbol other than the primary to compare", true);
    return;
  }
  if (state.comparisons.some((c) => c.symbol === symbol)) {
    notice(`${symbol} is already on the chart`, true);
    return;
  }
  if (state.comparisons.length >= 3) {
    notice("max 3 comparison lines", true);
    return;
  }
  const seq = ++compareSeq;
  try {
    const history = await api<HistoryResponse>(historyUrl(symbol, state.timeframe));
    if (seq !== compareSeq) return;
    chart.addComparison({ symbol, bars: history.bars }); // rebases at the pinned anchor
    state.compareAnchorT = chart.getCompare().anchorT;
    state.comparisons.push({ symbol, bars: history.bars });
    renderCompareChips();
  } catch (error) {
    notice(messageOf(error), true);
  }
}

function renderCompareChips(): void {
  clear(compareChips);
  for (const comparison of state.comparisons) {
    compareChips.append(
      chip(comparison.symbol, () => {
        chart?.removeComparison(comparison.symbol);
        state.comparisons = state.comparisons.filter((c) => c.symbol !== comparison.symbol);
        renderCompareChips();
      }),
    );
  }
}

// --- indicators --------------------------------------------------------------

function renderCompareMode(): void {
  const beta = state.compareMode === "beta";
  compareModeButton.textContent = beta ? "Beta-adjust: on" : "Beta-adjust: off";
  compareModeButton.setAttribute("aria-pressed", String(beta));
}

function renderIndicatorChips(): void {
  clear(indChips);
  state.indicators.forEach((spec, index) => {
    indChips.append(
      chip(indicatorLabel(spec), () => {
        state.indicators.splice(index, 1);
        chart?.setIndicators(state.indicators);
        renderIndicatorChips();
      }),
    );
  });
}

function addIndicator(spec: IndicatorSpec): void {
  const label = indicatorLabel(spec);
  if (state.indicators.some((s) => indicatorLabel(s) === label)) {
    notice(`${label} is already on the chart`, true);
    return;
  }
  state.indicators.push(spec);
  chart?.setIndicators(state.indicators);
  renderIndicatorChips();
}

// --- drawings ----------------------------------------------------------------

function addDrawing(kind: string): void {
  if (kind === "clear") {
    state.drawings = [];
    chart?.setDrawings([]);
    return;
  }
  const last = state.bars[state.bars.length - 1];
  if (last === undefined) {
    notice("no bars yet", true);
    return;
  }
  drawingSeq += 1;
  const id = `ui-${drawingSeq}`;
  if (kind === "hline") {
    state.drawings.push({ type: "hline", id, price: last.c, label: "hline", dash: "dashed" });
  } else if (kind === "marker") {
    state.drawings.push({ type: "marker", id, t: last.t, p: last.c, side: "info", label: "last" });
  } else if (kind === "zone") {
    // the default view right-aligns, so the last 20 buffer bars are the visible ones
    const window20 = state.bars.slice(-20);
    let lo = Infinity;
    let hi = -Infinity;
    for (const bar of window20) {
      lo = Math.min(lo, bar.l);
      hi = Math.max(hi, bar.h);
    }
    const first = window20[0] as Bar;
    const newest = window20[window20.length - 1] as Bar;
    state.drawings.push({
      type: "zone",
      id,
      from: { t: first.t, p: lo },
      to: { t: newest.t, p: hi },
      label: "last 20",
      color: "#4f8cff",
      fill: "rgba(79, 140, 255, 0.12)",
    });
  } else {
    return;
  }
  chart?.setDrawings(state.drawings);
}

// --- boot / teardown ---------------------------------------------------------

async function boot(): Promise<void> {
  const [health, server, symbols] = await Promise.all([
    api<HealthResponse>("/api/health"),
    api<ServerState>("/api/state"),
    api<{ symbols: string[] }>("/api/symbols"),
  ]);
  state.feed = health.feed === "key-present" ? "live" : "replay";
  state.primary = server.primary;
  state.timeframe = server.timeframe;
  state.symbols = symbols.symbols.length > 0 ? symbols.symbols : [server.primary];
  renderSymbolOptions();
  renderTimeframeButtons();

  // server-side drawings/indicators that map to library shapes, primary symbol only
  for (const wire of server.drawings) {
    if (wire.symbol !== state.primary) continue;
    const mapped = mapDrawing(wire);
    if (mapped !== null) state.drawings.push(mapped);
  }
  for (const indicator of server.indicators) {
    if (indicator.symbol !== state.primary) continue;
    const spec = parseFormula(indicator.formula);
    if (spec !== null) state.indicators.push(spec);
  }
  renderIndicatorChips();
  renderCompareMode();

  login.hidden = true;
  app.hidden = false; // the chart needs a laid-out container with real height
  await loadSeries();
  renderStats();

  wantSocket = true;
  connect();
  statsTimer = setInterval(renderStats, STATS_POLL_MS);
}

async function logout(): Promise<void> {
  wantSocket = false;
  if (statsTimer !== undefined) clearInterval(statsTimer);
  needsResync = false;
  socket?.close();
  socket = null;
  chart?.destroy();
  chart = null;
  try {
    await post("/api/logout", {});
  } catch {
    // a failed logout call still logs out locally
  }
  const fresh = createState();
  state.symbols = fresh.symbols;
  state.comparisons = fresh.comparisons;
  state.indicators = fresh.indicators;
  state.drawings = fresh.drawings;
  state.bars = fresh.bars;
  state.sessions = false;
  state.compareMode = fresh.compareMode;
  state.compareAnchorT = fresh.compareAnchorT;
  lastTick = null;
  hoverT = null;
  sessionsToggle.checked = false;
  clear(statsEl);
  clear(compareChips);
  clear(indChips);
  renderCompareMode();
  notice("");
  setStatus();
  showPanel(null);
  app.hidden = true;
  login.hidden = false;
}

// --- tool panels -------------------------------------------------------------

// One panel at a time, drawn as an overlay over the chart area only; the same
// button toggles it closed, and Escape or the backdrop does too.
function showPanel(name: string | null): void {
  for (const button of panelButtons) {
    const open = button.dataset["panel"] === name;
    button.classList.toggle("active", open);
    button.setAttribute("aria-expanded", String(open));
  }
  let opened: HTMLElement | null = null;
  for (const panel of panelBodies) {
    const open = panel.dataset["panelBody"] === name;
    panel.hidden = !open;
    if (open) opened = panel;
  }
  overlay.hidden = opened === null;
  if (opened !== null) opened.querySelector<HTMLButtonElement>("[data-close]")?.focus();
}

// --- wiring ------------------------------------------------------------------

loginForm.addEventListener("submit", (event) => {
  event.preventDefault();
  loginError.textContent = "";
  void (async () => {
    try {
      await post("/api/login", { user: loginUser.value, password: loginPass.value });
      await boot();
    } catch (error) {
      loginError.textContent = messageOf(error); // the server's JSON error, verbatim
    }
  })();
});

logoutButton.addEventListener("click", () => void logout());

for (const button of panelButtons) {
  button.addEventListener("click", () => {
    const name = button.dataset["panel"] ?? null;
    showPanel(button.getAttribute("aria-expanded") === "true" ? null : name);
  });
}

for (const close of document.querySelectorAll<HTMLButtonElement>("[data-close]")) {
  close.addEventListener("click", () => showPanel(null));
}

overlay.addEventListener("click", (event) => {
  if (event.target === overlay) showPanel(null); // click the dimmed chart to dismiss
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") showPanel(null);
});

symbolSel.addEventListener("change", () => void switchSymbol(symbolSel.value));

sessionsToggle.addEventListener("change", () => {
  state.sessions = sessionsToggle.checked;
  chart?.setSessions(state.sessions);
});

pngButton.addEventListener("click", () => {
  if (chart === null) return;
  const anchor = el("a", { label: "chart PNG" });
  anchor.href = chart.toPNG();
  anchor.download = "voxa-chart.png";
  anchor.click();
});

reconnectButton.addEventListener("click", () => {
  void resync().catch((error: unknown) => notice(messageOf(error), true));
});

// Stall demo: the staleness band appears 2 chart intervals after the last bar,
// which is up to 2h on 1h — so the stall simulates a feed that died 3 bars ago by
// dropping the last 3 cached bars; resume/reset refetch and setSeries restores them.
function simulateStall(): void {
  if (chart === null || state.bars.length < 4) return;
  chart.setSeries({
    symbol: state.primary,
    timeframe: state.timeframe,
    bars: state.bars.slice(0, -3),
  });
}

// Duplicate / out-of-order are client-side host simulations (the host owns the
// socket, so a synthetic pushUpdate works in live and replay alike). Drop in
// live mode is client-side too: a live feed cannot rewind, so a synthetic
// 4-step jump injects the 3-bar gap via pushUpdate. Drop / stall / resume /
// reset in replay mode stay server POSTs: the replay clock and pause are
// server-owned.
function simulateDuplicate(): void {
  if (chart === null || lastTick === null) {
    notice("no tick yet to duplicate");
    return;
  }
  chart.pushUpdate({ t: lastTick.ts, price: lastTick.price }); // one value-identical update
}

function simulateOutOfOrder(): void {
  const bars = state.bars;
  if (chart === null || bars.length < 2) {
    notice("no bars yet", true);
    return;
  }
  // the bar 5 positions back (clamped to the buffer start): the core corrects
  // that older chart bar — outOfOrder++, a revision flash, never a rewind
  const bar = bars[Math.max(0, bars.length - 6)] as Bar;
  chart.pushUpdate({ t: bar.t, price: bar.c * 1.0001 });
}

function simulateLiveDrop(): void {
  if (chart === null || lastTick === null) {
    notice("no tick yet to drop", true);
    return;
  }
  // a synthetic 4-step jump => the 3 bars in between are missing. The offset
  // accumulates so repeated presses keep opening gaps ahead of the live clock.
  // shortcut: the synthetic head is future-dated, so real ticks until it catches
  // up count as outOfOrder/revisions and delay staleness onset; a fake feed clock
  // would be needed to keep the honesty counters pristine during this demo.
  const step = TIMEFRAME_SECONDS[state.timeframe];
  liveDropAhead += 4 * step;
  chart.pushUpdate({ t: lastTick.ts + liveDropAhead, price: lastTick.price });
  notice("chaos: synthetic 3-bar gap injected (live feed cannot rewind)");
}

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-chaos]")) {
  button.addEventListener("click", () => {
    const kind = button.dataset["chaos"];
    if (kind === undefined) return;
    if (kind === "duplicate") simulateDuplicate();
    else if (kind === "out-of-order") simulateOutOfOrder();
    else if (kind === "drop" && state.feed === "live") simulateLiveDrop();
    else void (async () => {
      try {
        await post("/api/chaos", { kind, tf: state.timeframe });
        if (kind === "stall") simulateStall();
        else if (kind === "resume" || kind === "reset") await loadSeries();
      } catch (error) {
        notice(messageOf(error), true);
      }
    })();
  });
}

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-ind]")) {
  button.addEventListener("click", () => {
    const key = button.dataset["ind"];
    const entry = INDICATORS.find((i) => i.key === key);
    if (entry !== undefined) addIndicator({ ...entry.spec });
  });
}

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-draw]")) {
  button.addEventListener("click", () => {
    const kind = button.dataset["draw"];
    if (kind !== undefined) addDrawing(kind);
  });
}

$("compare-add").addEventListener("click", () => void addComparison(compareSel.value));

compareModeButton.addEventListener("click", () => {
  if (chart === null) return;
  const next: CompareMode = state.compareMode === "beta" ? "percent" : "beta";
  chart.setCompare({ mode: next });
  state.compareMode = chart.getCompare().mode;
  renderCompareMode();
});

compareAnchorButton.addEventListener("click", () => {
  if (chart === null) return;
  if (hoverT === null) {
    notice("hover a bar to choose an anchor");
    return;
  }
  chart.setCompare({ anchorT: hoverT });
  state.compareAnchorT = chart.getCompare().anchorT;
  const when = new Date(hoverT * 1000).toISOString().slice(0, 16).replace("T", " ");
  notice(`anchor pinned to ${when} UTC`);
});

compareResetButton.addEventListener("click", () => {
  if (chart === null) return;
  chart.setCompare({ anchorT: null });
  state.compareAnchorT = chart.getCompare().anchorT;
  notice("anchor re-pinned to the left edge");
});
