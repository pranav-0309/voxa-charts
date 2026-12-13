import assert from "node:assert/strict";
import { test } from "node:test";
import type { Bar, IndicatorSpec } from "./types.ts";
import { atr, bb, createIndicator, ema, macd, rsi, sma, vwap, type IndicatorInstance } from "./indicators.ts";

function mk(closes: number[]): Bar[] {
  return closes.map((c, i) => ({
    t: 1_700_000_000 + i * 60,
    o: c,
    h: c + 1 + (i % 3),
    l: c - 1 - (i % 2),
    c,
    v: 1 + (i % 5),
  }));
}

/** Deterministic varied walk: no randomness anywhere in these tests. */
function walk(n: number): number[] {
  const closes: number[] = [];
  let x = 100;
  for (let i = 0; i < n; i++) {
    x = x + ((i * 37) % 11) - 5 + (((i * 13) % 7) - 3) / 4;
    closes.push(x);
  }
  return closes;
}

/** Same field selection and defaults as createIndicator, via the pure functions. */
function expected(spec: IndicatorSpec, bars: Bar[]): (number | null)[] {
  switch (spec.kind) {
    case "sma":
      return sma(bars, spec.period ?? 20);
    case "ema":
      return ema(bars, spec.period ?? 20);
    case "rsi":
      return rsi(bars, spec.period ?? 14);
    case "atr":
      return atr(bars, spec.period ?? 14);
    case "vwap":
      return vwap(bars);
    case "macd": {
      const m = macd(bars, spec.fast ?? 12, spec.slow ?? 26, spec.signal ?? 9);
      return spec.field === "signal" ? m.signal : spec.field === "hist" ? m.hist : m.macd;
    }
    case "bb": {
      const b = bb(bars, spec.period ?? 20, spec.stdDev ?? 2);
      return spec.field === "upper" ? b.upper : spec.field === "lower" ? b.lower : b.middle;
    }
  }
}

function fullRecomputes(inst: IndicatorInstance): number {
  return (inst as unknown as { fullRecomputes: number }).fullRecomputes;
}

test("sma: null until the window fills, then a simple mean", () => {
  assert.deepEqual(sma(mk([1, 2, 3, 4, 5]), 3), [null, null, 2, 3, 4]);
});

test("ema: seeds with the SMA of the first period closes, then one alpha step", () => {
  // [1,2,3,9] period 3: seed (1+2+3)/3 = 2 at index 2, alpha = 2/(3+1) = 0.5 -> 0.5*9 + 0.5*2
  assert.deepEqual(ema(mk([1, 2, 3, 9]), 3), [null, null, 2, 5.5]);
});

test("rsi: 100 on a rising series, 0 on a falling one, 50 when flat", () => {
  const up = mk(Array.from({ length: 20 }, (_, i) => i + 1));
  const r = rsi(up, 14);
  for (let i = 0; i < 14; i++) assert.equal(r[i], null);
  for (let i = 14; i < 20; i++) assert.equal(r[i], 100);

  const down = mk(Array.from({ length: 20 }, (_, i) => 20 - i));
  const d = rsi(down, 14);
  for (let i = 0; i < 14; i++) assert.equal(d[i], null);
  for (let i = 14; i < 20; i++) assert.equal(d[i], 0);

  const flat = mk(Array.from({ length: 20 }, () => 7));
  const f = rsi(flat, 14);
  for (let i = 14; i < 20; i++) assert.equal(f[i], 50); // zero gain / zero loss
});

test("atr: a constant range keeps a constant true range, previous close included", () => {
  const bars: Bar[] = [];
  for (let i = 0; i < 8; i++) bars.push({ t: i * 60, o: 105, h: 110, l: 100, c: 105, v: 1 });
  const a = atr(bars, 3);
  assert.deepEqual(a.slice(0, 3), [null, null, null]); // null before index period
  for (let i = 3; i < 8; i++) assert.equal(a[i], 10); // TR = max(10, 5, 5)

  // true range uses the previous close: |h - cPrev| dominates here
  const jump: Bar[] = [
    { t: 0, o: 95, h: 100, l: 90, c: 90, v: 1 },
    { t: 60, o: 119, h: 120, l: 119, c: 119.5, v: 1 },
  ];
  assert.equal(atr(jump, 1)[1], 30);
});

test("macd: alignment — macd at the slow EMA seed, signal and hist later", () => {
  const bars = mk(walk(40));
  const m = macd(bars); // defaults 12/26/9
  assert.equal(m.macd.length, 40);
  assert.equal(m.signal.length, 40);
  assert.equal(m.hist.length, 40);
  assert.equal(m.macd[24], null);
  assert.notEqual(m.macd[25], null); // slow EMA warmup index
  assert.equal(m.signal[32], null);
  assert.notEqual(m.signal[33], null); // slow + signal - 2
  assert.equal(m.hist[32], null);
  assert.notEqual(m.hist[33], null);

  const f = ema(bars, 12);
  const s = ema(bars, 26);
  for (const i of [25, 30, 39]) {
    const want = (f[i] as number) - (s[i] as number);
    assert.ok(Math.abs((m.macd[i] as number) - want) < 1e-12);
  }
  const wantHist = (m.macd[35] as number) - (m.signal[35] as number);
  assert.ok(Math.abs((m.hist[35] as number) - wantHist) < 1e-12);
});

test("bb: constant series has zero-width bands", () => {
  const b = bb(mk([5, 5, 5, 5, 5]), 3, 2);
  assert.deepEqual(b.upper.slice(0, 2), [null, null]);
  for (let i = 2; i < 5; i++) {
    assert.equal(b.middle[i], 5);
    assert.equal(b.upper[i], 5); // stdDev 0 -> upper = lower = middle
    assert.equal(b.lower[i], 5);
  }
});

test("bb: population standard deviation over the window", () => {
  const b = bb(mk([1, 2, 3]), 3, 2);
  const sd = Math.sqrt(2 / 3); // population: divide by period, not period-1
  assert.ok(Math.abs((b.middle[2] as number) - 2) < 1e-12);
  assert.ok(Math.abs((b.upper[2] as number) - (2 + 2 * sd)) < 1e-12);
  assert.ok(Math.abs((b.lower[2] as number) - (2 - 2 * sd)) < 1e-12);
});

test("vwap: cumulative typical price x volume, null until volume appears", () => {
  const bars: Bar[] = [
    { t: 60, o: 2, h: 3, l: 1, c: 2, v: 100 },
    { t: 120, o: 5, h: 6, l: 4, c: 5, v: 300 },
    { t: 180, o: 2, h: 3, l: 1, c: 2, v: 0 },
  ];
  const v = vwap(bars);
  assert.equal(v[0], 2); // tp = (3+1+2)/3 = 2
  assert.equal(v[1], 4.25); // (2*100 + 5*300) / 400
  assert.equal(v[2], 4.25); // zero volume carries the running value

  const lead: Bar[] = [
    { t: 60, o: 2, h: 3, l: 1, c: 2, v: 0 },
    { t: 120, o: 2, h: 3, l: 1, c: 2 }, // v ?? 0
    { t: 180, o: 6, h: 6, l: 4, c: 5, v: 300 },
  ];
  assert.deepEqual(vwap(lead), [null, null, 5]);
});

test("createIndicator: pane defaults, overrides, and field selection", () => {
  assert.equal(createIndicator({ kind: "rsi" }).pane, "sub");
  assert.equal(createIndicator({ kind: "atr" }).pane, "sub");
  assert.equal(createIndicator({ kind: "macd" }).pane, "sub");
  assert.equal(createIndicator({ kind: "sma" }).pane, "price");
  assert.equal(createIndicator({ kind: "ema" }).pane, "price");
  assert.equal(createIndicator({ kind: "bb" }).pane, "price");
  assert.equal(createIndicator({ kind: "vwap" }).pane, "price");
  assert.equal(createIndicator({ kind: "rsi", pane: "price" }).pane, "price");
  assert.equal(createIndicator({ kind: "sma", pane: "sub" }).pane, "sub");

  const bars = mk(walk(60));
  const m = macd(bars);
  assert.deepEqual(createIndicator({ kind: "macd" }).values(bars), m.macd); // default field
  assert.deepEqual(createIndicator({ kind: "macd", field: "hist" }).values(bars), m.hist);
  assert.deepEqual(createIndicator({ kind: "macd", field: "upper" }).values(bars), m.macd); // invalid for kind
  const b = bb(bars);
  assert.deepEqual(createIndicator({ kind: "bb" }).values(bars), b.middle); // default field
  assert.deepEqual(createIndicator({ kind: "bb", field: "upper" }).values(bars), b.upper);
  assert.deepEqual(createIndicator({ kind: "bb", field: "hist" }).values(bars), b.middle); // invalid for kind
  assert.deepEqual(createIndicator({ kind: "sma", period: 5 }).values(bars), sma(bars, 5));
  assert.deepEqual(createIndicator({ kind: "sma", period: 5, field: "upper" }).values(bars), sma(bars, 5));

  // default periods: sma/ema 20
  const s = createIndicator({ kind: "sma" }).values(bars);
  assert.equal(s[18], null);
  assert.notEqual(s[19], null);
});

test("periods below 1 throw", () => {
  const bars = mk([1, 2, 3]);
  assert.throws(() => sma(bars, 0), { message: "period must be >= 1" });
  assert.throws(() => ema(bars, -1), { message: "period must be >= 1" });
  assert.throws(() => rsi(bars, 0), { message: "period must be >= 1" });
  assert.throws(() => atr(bars, 0), { message: "period must be >= 1" });
  assert.throws(() => macd(bars, 0), { message: "period must be >= 1" });
  assert.throws(() => macd(bars, 12, 0), { message: "period must be >= 1" });
  assert.throws(() => macd(bars, 12, 26, 0), { message: "period must be >= 1" });
  assert.throws(() => bb(bars, 0), { message: "period must be >= 1" });
  assert.throws(() => createIndicator({ kind: "rsi", period: 0 }), { message: "period must be >= 1" });
});

test("warmup is null (never 0) for every indicator", () => {
  const bars: Bar[] = [];
  for (let i = 0; i < 40; i++) {
    const c = 100 + ((i * 37) % 11) - 5;
    bars.push({ t: 1_700_000_000 + i * 60, o: c, h: c + 2, l: c - 2, c, v: i < 3 ? 0 : 1 });
  }
  const cases: [(number | null)[], number][] = [
    [sma(bars, 20), 19],
    [ema(bars, 20), 19],
    [rsi(bars, 14), 14],
    [atr(bars, 14), 14],
    [macd(bars).macd, 25],
    [macd(bars).signal, 33],
    [bb(bars, 20).middle, 19],
    [vwap(bars), 3], // null through the leading zero-volume bars
  ];
  for (const [values, first] of cases) {
    assert.equal(values.length, 40);
    for (let i = 0; i < first; i++) assert.equal(values[i], null);
    assert.equal(typeof values[first], "number");
  }
});

test("cache: 500 appends equal one full computation, and a last-close tick recomputes only the last value", () => {
  assert.deepEqual(createIndicator({ kind: "sma", period: 5 }).values([]), []);

  const specs: IndicatorSpec[] = [
    { kind: "sma", period: 5 },
    { kind: "ema", period: 5 },
    { kind: "rsi", period: 5 },
    { kind: "atr", period: 5 },
    { kind: "macd", fast: 3, slow: 5, signal: 2, field: "hist" },
    { kind: "bb", period: 5, stdDev: 2, field: "upper" },
    { kind: "vwap" },
  ];

  const all = mk(walk(1000));
  for (const spec of specs) {
    const inst = createIndicator(spec);
    const streaming: Bar[] = all.slice(0, 500);
    const out = inst.values(streaming);
    for (let i = 500; i < 1000; i++) {
      streaming.push(all[i]!);
      assert.equal(inst.values(streaming), out); // same array: extended in place
    }
    assert.deepEqual(out, expected(spec, all)); // equals a single full computation
    assert.equal(fullRecomputes(inst), 1); // 500 appends, zero full recomputes
  }

  for (const spec of specs) {
    const bars = mk(walk(300));
    const inst = createIndicator(spec);
    const out = inst.values(bars);
    const before = out.slice();
    bars[299] = { ...bars[299]!, c: bars[299]!.c + 1 };
    const out2 = inst.values(bars);
    assert.equal(out2, out); // same array: last slot refreshed in place
    assert.deepEqual(out2.slice(0, 299), before.slice(0, 299)); // earlier values untouched
    assert.deepEqual(out2, expected(spec, bars));
    assert.equal(fullRecomputes(inst), 1); // no full recompute for a last-close tick
  }

  // the refreshed slot really updates (sma: period 5, last close 5 -> 6 moves the mean)
  const tiny = mk([1, 2, 3, 4, 5]);
  const inst = createIndicator({ kind: "sma", period: 5 });
  const v = inst.values(tiny);
  assert.equal(v[4], 3);
  tiny[4] = { ...tiny[4]!, c: 6 };
  inst.values(tiny);
  assert.equal(v[4], 3.2);
  assert.equal(fullRecomputes(inst), 1);
});

test("cache: an interior change or a shorter series forces a full recompute", () => {
  const bars = mk(walk(50));
  const inst = createIndicator({ kind: "sma", period: 5 });
  const out = inst.values(bars);
  bars[10] = { ...bars[10]!, c: bars[10]!.c + 1 };
  const out2 = inst.values(bars);
  assert.equal(fullRecomputes(inst), 2);
  assert.notEqual(out2, out); // full recompute allocates fresh arrays
  assert.deepEqual(out2, sma(bars, 5));

  const shorter = bars.slice(0, 40);
  inst.values(shorter);
  assert.equal(fullRecomputes(inst), 3);
  assert.deepEqual(inst.values(shorter), sma(shorter, 5));
});
