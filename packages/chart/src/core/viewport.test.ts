import assert from "node:assert/strict";
import { test } from "node:test";
import type { Bar } from "./types.ts";
import {
  clampViewport,
  fitViewport,
  indexOfTime,
  panViewport,
  startIndex,
  viewOf,
  viewportFromView,
  zoomViewport,
} from "./viewport.ts";

// 2023-11-14T22:13:20Z — deliberately not on a minute boundary.
const T0 = 1_700_000_000;

const mkBars = (n: number, t0 = T0, step = 60): Bar[] =>
  Array.from({ length: n }, (_, i) => ({ t: t0 + i * step, o: 1, h: 1, l: 1, c: 1 }));

// 100 bars with a 3-bar hole after index 19 (slots 20..22 are missing).
const mkHoled = (): Bar[] =>
  Array.from({ length: 100 }, (_, i) => ({
    t: T0 + (i < 20 ? i : i + 3) * 60,
    o: 1,
    h: 1,
    l: 1,
    c: 1,
  }));

test("fitViewport shows the last 120 of 200 bars with the right edge 2 steps past the last", () => {
  const bars = mkBars(200);
  const vp = fitViewport(bars, 60);
  const view = viewOf(vp, 60);
  assert.equal(view.from, bars[80]!.t); // indices 80..199 = the last 120 bars
  assert.equal(view.to, bars[199]!.t + 2 * 60); // right edge at last bar + 2 steps
  assert.equal(bars.filter((b) => b.t >= view.from && b.t < view.to).length, 120);
  // 119 steps between first and last shown opens + 2 steps of right pad.
  assert.equal(vp.barsInView, 121);
});

test("fitViewport honours an explicit bar count and a short buffer", () => {
  const bars = mkBars(200);
  const vp = fitViewport(bars, 60, 50);
  assert.equal(viewOf(vp, 60).from, bars[150]!.t);
  assert.equal(viewOf(vp, 60).to, bars[199]!.t + 120);
  assert.equal(bars.filter((b) => b.t >= viewOf(vp, 60).from && b.t < viewOf(vp, 60).to).length, 50);

  const short = mkBars(10);
  const sv = fitViewport(short, 60);
  assert.equal(viewOf(sv, 60).from, short[0]!.t);
  assert.equal(short.filter((b) => b.t >= viewOf(sv, 60).from && b.t < viewOf(sv, 60).to).length, 10);
});

test("fitViewport on empty bars is a safe one-bar view", () => {
  assert.deepEqual(fitViewport([], 60), { anchorT: 0, barsInView: 1 });
});

test("zoomViewport keeps the time under the cursor fixed", () => {
  const vp = { anchorT: T0, barsInView: 100 };
  const cursorT = T0 + 30 * 60; // 30 bars in = fraction 0.3 of the view
  for (const factor of [0.5, 2]) {
    const z = zoomViewport(vp, factor, cursorT, 200, 60, T0);
    assert.equal(z.barsInView, 100 * factor);
    const under = z.anchorT + 0.3 * z.barsInView * 60;
    assert.ok(Math.abs(under - cursorT) < 1e-6, `cursor drift ${under - cursorT}`);
  }
});

test("panViewport clamps at the buffer edges", () => {
  const bars = mkBars(200);
  const vp = fitViewport(bars, 60);
  const firstT = bars[0]!.t;
  const lastT = bars[199]!.t;
  // drag right hard -> view moves left, but only one screen past the first bar
  assert.equal(panViewport(vp, 1e9, 200, 60, firstT).anchorT, firstT - vp.barsInView * 60);
  // drag left hard -> the left edge stops at the last bar's open
  assert.equal(panViewport(vp, -1e9, 200, 60, firstT).anchorT, lastT);
  // a small drag is exact
  assert.equal(panViewport(vp, 600, 200, 60, firstT).anchorT, vp.anchorT - 600);
});

test("clampViewport clamps barsInView to [1, max(barCount,1)]", () => {
  assert.equal(clampViewport({ anchorT: 0, barsInView: 500 }, 200, 60).barsInView, 200);
  assert.equal(clampViewport({ anchorT: 0, barsInView: 0 }, 200, 60).barsInView, 1);
  assert.equal(clampViewport({ anchorT: 0, barsInView: 50 }, 0, 60).barsInView, 1);
});

test("viewOf/viewportFromView round-trip", () => {
  const vp = { anchorT: 123_456.5, barsInView: 42.5 };
  assert.deepEqual(viewportFromView(viewOf(vp, 60), 60, 100), vp);
  // span clamps into [1, max(barCount,1)]
  assert.equal(viewportFromView({ from: 0, to: 100_000 }, 60, 200).barsInView, 200);
  assert.equal(viewportFromView({ from: 0, to: 10 }, 60, 200).barsInView, 1);
});

test("startIndex is the fractional index of the left edge", () => {
  const bars = mkBars(200);
  assert.equal(startIndex({ anchorT: bars[80]!.t, barsInView: 10 }, bars, 60), 80);
  assert.equal(startIndex({ anchorT: bars[80]!.t + 30, barsInView: 10 }, bars, 60), 80.5);
  assert.equal(startIndex({ anchorT: 0, barsInView: 1 }, [], 60), 0);
});

test("indexOfTime packs holes exactly like the index-based candles", () => {
  const bars = mkHoled();
  assert.equal(indexOfTime([], 123, 60), 0);
  // an exact hit lands on its packed index, hole or not
  for (const k of [0, 19, 20, 50, 99]) assert.equal(indexOfTime(bars, bars[k]!.t, 60), k);
  // inside the hole: interpolate within the straddling cell (19 -> 20 is 4 steps wide)
  assert.equal(indexOfTime(bars, bars[19]!.t + 30, 60), 19 + 30 / 240);
  assert.equal(indexOfTime(bars, bars[19]!.t + 120, 60), 19.5);
  // outside the buffer time runs at step slope
  assert.equal(indexOfTime(bars, T0 - 120, 60), -2);
  assert.equal(indexOfTime(bars, bars[99]!.t + 60, 60), 100);
});

test("startIndex is the packed index across holes and setView lands on the bar", () => {
  const bars = mkHoled();
  for (const k of [20, 37, 64, 96]) {
    assert.equal(startIndex({ anchorT: bars[k]!.t, barsInView: 50 }, bars, 60), k);
    // setView({ from, to }) runs through viewportFromView; the anchor maps back to bar k
    const vp = viewportFromView({ from: bars[k]!.t, to: bars[k]!.t + 50 * 60 }, 60, bars.length, bars[0]!.t);
    assert.equal(startIndex(vp, bars, 60), k);
  }
  assert.equal(startIndex({ anchorT: bars[99]!.t, barsInView: 50 }, bars, 60), 99);
});
