import assert from "node:assert/strict";
import { test } from "node:test";
import type { Bar } from "./types.ts";
import type { Rect } from "./frame-types.ts";
import { chooseStep, timeLabels } from "./timeaxis.ts";

// 2023-11-14T22:13:20Z — deliberately not on a minute boundary.
const T0 = 1_700_000_000;

const mkBars = (n: number, t0 = T0, step = 60): Bar[] =>
  Array.from({ length: n }, (_, i) => ({ t: t0 + i * step, o: 1, h: 1, l: 1, c: 1 }));

test("chooseStep keeps label spacing at or above minLabelPx", () => {
  // 60s bars at 8px/bar: 600s would give exactly 80px but is not on the ladder,
  // so the smallest qualifying step is 900s (120px).
  assert.equal(chooseStep(60, 8, 80), 900);
  // 60s bars at 20px/bar: 300s -> 100px
  assert.equal(chooseStep(60, 20, 80), 300);
  // 1d bars at 1px/bar: not even 1w (7px) fits -> the largest step
  assert.equal(chooseStep(86_400, 1, 80), 604_800);
  // guards
  assert.equal(chooseStep(0, 8, 80), 604_800);
  assert.equal(chooseStep(60, -1, 80), 604_800);
  assert.equal(chooseStep(60, 8, 0), 900); // minLabelPx <= 0 falls back to 80
});

test("timeLabels sit on round UTC boundaries and never crowd", () => {
  const bars = mkBars(200);
  const vp = { anchorT: T0, barsInView: 100 };
  const plot: Rect = { x: 0, y: 0, w: 800, h: 400 }; // 8px/bar -> 15-minute steps
  const labels = timeLabels(vp, bars, 60, plot, 80);
  // 2023-11-14T22:15:00Z .. 23:45Z at 900s = multiples of 900 in the window
  assert.deepEqual(
    labels.map((l) => l.label),
    ["22:15", "22:30", "22:45", "23:00", "23:15", "23:30", "23:45"],
  );
  const expectedT = [
    1_700_000_100, 1_700_001_000, 1_700_001_900, 1_700_002_800,
    1_700_003_700, 1_700_004_600, 1_700_005_500,
  ];
  labels.forEach((l, i) => {
    assert.ok(Math.abs(l.x - ((expectedT[i]! - T0) / 60) * 8) < 1e-9, `x of label ${i}`);
    assert.ok(l.x >= 0 && l.x <= 800);
    if (i > 0) assert.ok(l.x - labels[i - 1]!.x >= 80); // 120px apart
  });
});

test("a small pan moves labels with the view but keeps the label step", () => {
  const bars = mkBars(200);
  const plot: Rect = { x: 0, y: 0, w: 800, h: 400 };
  const before = timeLabels({ anchorT: T0, barsInView: 100 }, bars, 60, plot, 80);
  const after = timeLabels({ anchorT: T0 + 30, barsInView: 100 }, bars, 60, plot, 80);
  assert.deepEqual(after.map((l) => l.label), before.map((l) => l.label)); // same 15-min step
  // 30s at 8px per 60s = exactly 4px left
  after.forEach((l, i) => assert.ok(Math.abs(l.x - (before[i]!.x - 4)) < 1e-9));
});

test("daily bars label with MMM D 'YY on UTC day boundaries", () => {
  const bars = mkBars(30, T0, 86_400);
  const vp = { anchorT: T0, barsInView: 19.5 };
  const plot: Rect = { x: 0, y: 0, w: 2000, h: 400 }; // ~103px/bar -> 1-day labels
  assert.equal(chooseStep(86_400, 2000 / 19.5, 80), 86_400);
  const labels = timeLabels(vp, bars, 86_400, plot, 80);
  // 2023-11-15T00:00:00Z .. 2023-12-04T00:00:00Z
  assert.deepEqual(labels.map((l) => l.label), [
    "Nov 15 '23", "Nov 16 '23", "Nov 17 '23", "Nov 18 '23", "Nov 19 '23", "Nov 20 '23",
    "Nov 21 '23", "Nov 22 '23", "Nov 23 '23", "Nov 24 '23", "Nov 25 '23", "Nov 26 '23",
    "Nov 27 '23", "Nov 28 '23", "Nov 29 '23", "Nov 30 '23",
    "Dec 1 '23", "Dec 2 '23", "Dec 3 '23", "Dec 4 '23",
  ]);
  labels.forEach((l, i) => {
    assert.ok(l.x >= 0 && l.x <= 2000);
    if (i > 0) assert.ok(l.x - labels[i - 1]!.x >= 80);
  });
});

test("labels thin out rather than crowd when even 1w is tight", () => {
  // 1d bars at 8px/bar: weekly boundaries are 56px apart -> every other one kept
  assert.equal(chooseStep(86_400, 8, 80), 604_800);
  const bars = mkBars(100, T0, 86_400);
  const labels = timeLabels(
    { anchorT: T0, barsInView: 100 },
    bars,
    86_400,
    { x: 0, y: 0, w: 800, h: 400 },
    80,
  );
  assert.equal(labels.length, 8); // 15 weekly boundaries in the window, 8 fit
  labels.forEach((l, i) => {
    assert.match(l.label, /^[A-Z][a-z]{2} \d{1,2} '\d{2}$/); // MMM D 'YY
    assert.ok(l.x >= 0 && l.x <= 800);
    if (i > 0) assert.ok(l.x - labels[i - 1]!.x >= 80); // thinned to 112px
  });
});

test("daily labels carry the year; 60s labels stay HH:MM", () => {
  const t0 = Date.UTC(2024, 2, 19) / 1000; // 2024-03-19T00:00:00Z, exactly on a day boundary
  const daily = timeLabels(
    { anchorT: t0, barsInView: 2 },
    mkBars(10, t0, 86_400),
    86_400,
    { x: 0, y: 0, w: 200, h: 400 },
    80,
  );
  assert.equal(daily[0]!.label, "Mar 19 '24");
  const intraday = timeLabels(
    { anchorT: T0, barsInView: 100 },
    mkBars(200),
    60,
    { x: 0, y: 0, w: 800, h: 400 },
    80,
  );
  intraday.forEach((l) => assert.match(l.label, /^\d{2}:\d{2}$/)); // no date, no year
});

test("no bars, no labels", () => {
  assert.deepEqual(timeLabels({ anchorT: T0, barsInView: 100 }, [], 60, { x: 0, y: 0, w: 800, h: 400 }), []);
});

test("intraday labels show the date at UTC midnight, times elsewhere", () => {
  const t0 = Date.UTC(2023, 11, 14, 22, 0, 0) / 1000; // 2023-12-14T22:00Z
  const plot: Rect = { x: 0, y: 0, w: 800, h: 400 };
  const labels = timeLabels({ anchorT: t0, barsInView: 180 }, mkBars(241, t0), 60, plot, 80);
  assert.ok(labels.some((l) => l.label === "Dec 15 '23"), `expected a dated midnight label; got ${JSON.stringify(labels)}`);
  for (const l of labels) if (l.label !== "Dec 15 '23") assert.match(l.label, /^\d{2}:\d{2}$/);
});

test("intraday midnight labels always carry the year (deep scroll-back is unambiguous)", () => {
  const t0 = Date.UTC(2024, 11, 31, 22, 0, 0) / 1000; // 2024-12-31T22:00Z
  const plot: Rect = { x: 0, y: 0, w: 800, h: 400 };
  const labels = timeLabels({ anchorT: t0, barsInView: 180 }, mkBars(241, t0), 60, plot, 80);
  assert.ok(labels.some((l) => l.label === "Jan 1 '25"), `expected the year at midnight; got ${JSON.stringify(labels)}`);
});

test("labels follow the packed index model, so a hole never drifts them off the candles", () => {
  // 60 bars at 1m with a 3-bar hole (slots 10..12 missing); t0 sits on a 300s boundary
  const t0 = 1_700_001_000;
  const bars: Bar[] = [];
  for (let i = 0; i < 60; i++) {
    const slot = i < 10 ? i : i + 3;
    bars.push({ t: t0 + slot * 60, o: 1, h: 1, l: 1, c: 1 });
  }
  const plot: Rect = { x: 0, y: 0, w: 600, h: 400 }; // 20px/bar -> 5-minute labels
  const labels = timeLabels({ anchorT: bars[5]!.t, barsInView: 30 }, bars, 60, plot, 80);
  // bar 27 opens exactly on a 5-minute boundary; its label sits on its candle slot
  const at = labels.find((l) => Math.abs(l.x - (27 - 5) * 20) < 1e-9);
  assert.ok(at, `no label on the bar; got ${JSON.stringify(labels)}`);
});
