// Indicators — seven pure machines over Bar[] plus one streaming cache in
// createIndicator. Every result aligns 1:1 with the input bars: null during
// warmup, never a fake 0 (a 0 is a lie the y-axis believes). No DOM here, ever.

import type { Bar, IndicatorSpec } from "./types.ts";

type Row = (number | null)[];

interface StepResult<T> {
  state: T;
  row: Row;
}

/** One bar in, one row out; `state` carries everything the next bar needs. */
type StepFn<T> = (state: T | null, bar: Bar) => StepResult<T>;

function checkPeriod(period: number): void {
  if (period < 1) throw new Error("period must be >= 1");
}

function mean(win: readonly number[]): number {
  let sum = 0;
  for (const x of win) sum += x;
  return sum / win.length;
}

function pushWindow(prev: readonly number[] | null, x: number, period: number): number[] {
  const win = prev === null ? [x] : [...prev, x];
  if (win.length > period) win.shift();
  return win;
}

interface EmaState {
  k: number;
  sum: number;
  ema: number;
}

function emaAdvance(prev: EmaState | null, x: number, period: number): { state: EmaState; value: number | null } {
  const k = prev === null ? 0 : prev.k + 1;
  const sum = (prev === null ? 0 : prev.sum) + x;
  // seed with the SMA of the first `period` values at index period-1
  if (k < period - 1) return { state: { k, sum, ema: 0 }, value: null };
  if (k === period - 1) {
    const ema = sum / period;
    return { state: { k, sum: 0, ema }, value: ema };
  }
  const a = 2 / (period + 1);
  const ema = a * x + (1 - a) * (prev === null ? 0 : prev.ema);
  return { state: { k, sum: 0, ema }, value: ema };
}

function smaStep(period: number): StepFn<number[]> {
  checkPeriod(period);
  return (state, bar) => {
    const win = pushWindow(state, bar.c, period);
    return { state: win, row: [win.length === period ? mean(win) : null] };
  };
}

function emaStep(period: number): StepFn<EmaState> {
  checkPeriod(period);
  return (state, bar) => {
    const r = emaAdvance(state, bar.c, period);
    return { state: r.state, row: [r.value] };
  };
}

interface RsiState {
  prevClose: number;
  deltas: number;
  sumGain: number;
  sumLoss: number;
  avgGain: number;
  avgLoss: number;
}

function rsiStep(period: number): StepFn<RsiState> {
  checkPeriod(period);
  return (state, bar) => {
    if (state === null) {
      return {
        state: { prevClose: bar.c, deltas: 0, sumGain: 0, sumLoss: 0, avgGain: 0, avgLoss: 0 },
        row: [null],
      };
    }
    const d = bar.c - state.prevClose;
    const gain = d > 0 ? d : 0;
    const loss = d < 0 ? -d : 0;
    const deltas = state.deltas + 1;
    const base = { prevClose: bar.c, deltas };
    if (deltas < period) {
      return {
        state: { ...base, sumGain: state.sumGain + gain, sumLoss: state.sumLoss + loss, avgGain: 0, avgLoss: 0 },
        row: [null],
      };
    }
    // seed = mean of the first `period` deltas; then Wilder smoothing
    const avgGain =
      deltas === period ? (state.sumGain + gain) / period : (state.avgGain * (period - 1) + gain) / period;
    const avgLoss =
      deltas === period ? (state.sumLoss + loss) / period : (state.avgLoss * (period - 1) + loss) / period;
    let value: number;
    if (avgGain === 0 && avgLoss === 0) value = 50;
    else if (avgLoss === 0) value = 100;
    else if (avgGain === 0) value = 0;
    else value = (100 * avgGain) / (avgGain + avgLoss);
    return { state: { ...base, sumGain: 0, sumLoss: 0, avgGain, avgLoss }, row: [value] };
  };
}

interface AtrState {
  prevClose: number;
  nTr: number;
  sumTr: number;
  atr: number;
}

function atrStep(period: number): StepFn<AtrState> {
  checkPeriod(period);
  return (state, bar) => {
    if (state === null) return { state: { prevClose: bar.c, nTr: 0, sumTr: 0, atr: 0 }, row: [null] };
    const tr = Math.max(bar.h - bar.l, Math.abs(bar.h - state.prevClose), Math.abs(bar.l - state.prevClose));
    const nTr = state.nTr + 1;
    if (nTr < period) {
      return { state: { prevClose: bar.c, nTr, sumTr: state.sumTr + tr, atr: 0 }, row: [null] };
    }
    // seed = mean of the first `period` true ranges at index period; then Wilder smoothing
    const atr = nTr === period ? (state.sumTr + tr) / period : (state.atr * (period - 1) + tr) / period;
    return { state: { prevClose: bar.c, nTr, sumTr: 0, atr }, row: [atr] };
  };
}

interface MacdState {
  fast: EmaState | null;
  slow: EmaState | null;
  signal: EmaState | null;
}

function macdStep(fast: number, slow: number, signal: number): StepFn<MacdState> {
  checkPeriod(fast);
  checkPeriod(slow);
  checkPeriod(signal);
  return (state, bar) => {
    const f = emaAdvance(state === null ? null : state.fast, bar.c, fast);
    const s = emaAdvance(state === null ? null : state.slow, bar.c, slow);
    const m = f.value !== null && s.value !== null ? f.value - s.value : null;
    let sigState: EmaState | null = state === null ? null : state.signal;
    let sig: number | null = null;
    if (m !== null) {
      // the signal EMA runs over the non-null macd values only (nulls dropped)
      const g = emaAdvance(sigState, m, signal);
      sigState = g.state;
      sig = g.value;
    }
    const hist = m !== null && sig !== null ? m - sig : null;
    return { state: { fast: f.state, slow: s.state, signal: sigState }, row: [m, sig, hist] };
  };
}

function bbStep(period: number, stdDev: number): StepFn<number[]> {
  checkPeriod(period);
  return (state, bar) => {
    const win = pushWindow(state, bar.c, period);
    if (win.length < period) return { state: win, row: [null, null, null] };
    const mid = mean(win);
    let sq = 0;
    for (const x of win) sq += (x - mid) * (x - mid);
    const sd = Math.sqrt(sq / period); // population standard deviation
    return { state: win, row: [mid + sd * stdDev, mid, mid - sd * stdDev] };
  };
}

interface VwapState {
  cumPv: number;
  cumV: number;
}

function vwapStep(): StepFn<VwapState> {
  return (state, bar) => {
    const v = bar.v ?? 0;
    const tp = (bar.h + bar.l + bar.c) / 3;
    const cumPv = (state === null ? 0 : state.cumPv) + tp * v;
    const cumV = (state === null ? 0 : state.cumV) + v;
    // null until some bar carries volume; zero-volume bars carry the value
    return { state: { cumPv, cumV }, row: [cumV > 0 ? cumPv / cumV : null] };
  };
}

function runAll<T>(step: StepFn<T>, bars: Bar[]): Row[] {
  const rows: Row[] = [];
  let state: T | null = null;
  for (const bar of bars) {
    const r = step(state, bar);
    state = r.state;
    rows.push(r.row);
  }
  return rows;
}

function col(rows: Row[], i: number): (number | null)[] {
  return rows.map((r) => r[i] ?? null);
}

function barChanged(a: Bar, b: Bar): boolean {
  return (
    a.t !== b.t || a.o !== b.o || a.h !== b.h || a.l !== b.l || a.c !== b.c || (a.v ?? 0) !== (b.v ?? 0)
  );
}

function buildInstance<T>(
  resolved: IndicatorSpec,
  pane: "price" | "sub",
  step: StepFn<T>,
  field: number,
): IndicatorInstance {
  // Streaming cache. The snapshot (copies — callers mutate live bars in place)
  // picks the path: unchanged prefix + same length = only the last bar changed,
  // recompute one value; unchanged prefix + longer = appends extend incrementally;
  // anything else (interior change, shrink) is a full recompute with fresh arrays,
  // so an unchanged returned array also proves no recompute happened.
  let snap: Bar[] | null = null;
  let out: (number | null)[] = [];
  let prev: T | null = null;
  let cur: T | null = null;
  let fulls = 0;

  const values = (bars: Bar[]): (number | null)[] => {
    const n = bars.length;
    // shortcut: the prefix scans below are O(n) compares per values() call — fine
    // at the 5k-20k bars this chart targets; upgrade to a revision counter if hot.
    if (snap !== null && n === snap.length) {
      if (n === 0) return out;
      let same = true;
      for (let i = 0; i < n - 1; i++) {
        if (barChanged(snap[i]!, bars[i]!)) {
          same = false;
          break;
        }
      }
      if (same) {
        const r = step(prev, bars[n - 1]!);
        cur = r.state;
        out[n - 1] = r.row[field] ?? null;
        snap[n - 1] = { ...bars[n - 1]! };
        return out;
      }
    } else if (snap !== null && n > snap.length) {
      const keep = snap.length;
      let same = true;
      for (let i = 0; i < keep; i++) {
        if (barChanged(snap[i]!, bars[i]!)) {
          same = false;
          break;
        }
      }
      if (same) {
        for (let i = keep; i < n; i++) {
          const r = step(cur, bars[i]!);
          prev = cur;
          cur = r.state;
          out.push(r.row[field] ?? null);
          snap.push({ ...bars[i]! });
        }
        return out;
      }
    }
    fulls++;
    snap = [];
    out = [];
    prev = null;
    cur = null;
    for (let i = 0; i < n; i++) {
      const r = step(cur, bars[i]!);
      prev = cur;
      cur = r.state;
      out.push(r.row[field] ?? null);
      snap.push({ ...bars[i]! });
    }
    return out;
  };

  const inst = {
    spec: resolved,
    pane,
    values,
    // test hook: full series recomputes so far (kept off the public type)
    get fullRecomputes(): number {
      return fulls;
    },
  };
  return inst;
}

export interface IndicatorInstance {
  spec: IndicatorSpec;
  pane: "price" | "sub";
  values(bars: Bar[]): (number | null)[];
}

export function sma(bars: Bar[], period: number): (number | null)[] {
  return col(runAll(smaStep(period), bars), 0);
}

export function ema(bars: Bar[], period: number): (number | null)[] {
  return col(runAll(emaStep(period), bars), 0);
}

export function rsi(bars: Bar[], period = 14): (number | null)[] {
  return col(runAll(rsiStep(period), bars), 0);
}

export function atr(bars: Bar[], period = 14): (number | null)[] {
  return col(runAll(atrStep(period), bars), 0);
}

export function macd(
  bars: Bar[],
  fast = 12,
  slow = 26,
  signal = 9,
): { macd: (number | null)[]; signal: (number | null)[]; hist: (number | null)[] } {
  const rows = runAll(macdStep(fast, slow, signal), bars);
  return { macd: col(rows, 0), signal: col(rows, 1), hist: col(rows, 2) };
}

export function bb(
  bars: Bar[],
  period = 20,
  stdDev = 2,
): { upper: (number | null)[]; middle: (number | null)[]; lower: (number | null)[] } {
  const rows = runAll(bbStep(period, stdDev), bars);
  return { upper: col(rows, 0), middle: col(rows, 1), lower: col(rows, 2) };
}

export function vwap(bars: Bar[]): (number | null)[] {
  return col(runAll(vwapStep(), bars), 0);
}

export function createIndicator(spec: IndicatorSpec): IndicatorInstance {
  const pane = spec.pane ?? (spec.kind === "rsi" || spec.kind === "atr" || spec.kind === "macd" ? "sub" : "price");
  switch (spec.kind) {
    case "sma": {
      const period = spec.period ?? 20;
      return buildInstance({ ...spec, period, pane }, pane, smaStep(period), 0);
    }
    case "ema": {
      const period = spec.period ?? 20;
      return buildInstance({ ...spec, period, pane }, pane, emaStep(period), 0);
    }
    case "rsi": {
      const period = spec.period ?? 14;
      return buildInstance({ ...spec, period, pane }, pane, rsiStep(period), 0);
    }
    case "atr": {
      const period = spec.period ?? 14;
      return buildInstance({ ...spec, period, pane }, pane, atrStep(period), 0);
    }
    case "macd": {
      const fast = spec.fast ?? 12;
      const slow = spec.slow ?? 26;
      const signal = spec.signal ?? 9;
      const field = spec.field === "signal" || spec.field === "hist" ? spec.field : "macd";
      const idx = field === "macd" ? 0 : field === "signal" ? 1 : 2;
      return buildInstance({ ...spec, fast, slow, signal, field, pane }, pane, macdStep(fast, slow, signal), idx);
    }
    case "bb": {
      const period = spec.period ?? 20;
      const stdDev = spec.stdDev ?? 2;
      const field = spec.field === "upper" || spec.field === "lower" ? spec.field : "middle";
      const idx = field === "upper" ? 0 : field === "middle" ? 1 : 2;
      return buildInstance({ ...spec, period, stdDev, field, pane }, pane, bbStep(period, stdDev), idx);
    }
    case "vwap":
      return buildInstance({ ...spec, pane }, pane, vwapStep(), 0);
  }
}
