import assert from "node:assert/strict";
import { test } from "node:test";
import { anchorBar, anchoredPct, estimateBeta, excessPct, resolveAnchor } from "./compare.ts";
import type { Bar } from "./types.ts";

const T0 = 1_700_000_000;
const STEP = 60;

/** Bars whose o/h/l/c are all `close`; timestamps ascend from T0. */
function series(closes: number[]): Bar[] {
  return closes.map((c, i) => ({ t: T0 + i * STEP, o: c, h: c, l: c, c }));
}

/** Close path from simple returns: one more close than returns. */
function path(start: number, returns: number[]): number[] {
  const out = [start];
  for (const r of returns) out.push(out[out.length - 1]! * (1 + r));
  return out;
}

const RETURNS = Array.from({ length: 60 }, (_, i) => (i % 3 === 0 ? 0.012 : i % 3 === 1 ? -0.007 : 0.004));

test("anchorBar clamps an anchor before, inside and after the buffer", () => {
  const bs = series([100, 101, 102, 103]);
  assert.equal(anchorBar(bs, T0 - 1)!.c, 100); // before data -> first bar
  assert.equal(anchorBar(bs, T0 + 2 * STEP)!.c, 102); // exact bar
  assert.equal(anchorBar(bs, T0 + 2 * STEP + 30)!.c, 102); // between -> last at or before
  assert.equal(anchorBar(bs, T0 + 10 * 60)!.c, 103); // after -> last bar
  assert.equal(anchorBar([], T0), undefined);
});

test("resolveAnchor reports an anchor that predates the buffer", () => {
  const bs = series([100, 101, 102]);
  const before = resolveAnchor(bs, T0 - 1)!;
  assert.equal(before.bar.c, 100);
  assert.equal(before.beforeData, true);
  const inside = resolveAnchor(bs, T0 + STEP)!;
  assert.equal(inside.bar.c, 101);
  assert.equal(inside.beforeData, false);
  assert.equal(resolveAnchor([], T0), null);
});

test("anchored percent is 0 at the base, linear elsewhere, and guards a zero base", () => {
  assert.equal(anchoredPct(100, 100), 0);
  assert.ok(Math.abs(anchoredPct(110, 100) - 10) < 1e-9);
  assert.ok(Math.abs(anchoredPct(90, 100) + 10) < 1e-9);
  assert.ok(Number.isFinite(anchoredPct(50, 0))); // a zero base falls back to 1
});

test("beta of a comparison whose returns are exactly 2x the primary's is 2", () => {
  const primary = series(path(100, RETURNS));
  const comparison = series(path(50, RETURNS.map((r) => 2 * r)));
  const beta = estimateBeta(primary, comparison, primary[primary.length - 1]!.t);
  assert.ok(beta !== null && Math.abs(beta - 2) < 1e-9, `beta ${beta}`);
});

test("beta uses only the trailing window ending at the anchor (no look-ahead)", () => {
  const returns = [...RETURNS, ...Array.from({ length: 30 }, () => 0.5)];
  const primary = series(path(100, returns));
  const comparison = series(path(50, returns.map((r) => 2 * r)));
  const beta = estimateBeta(primary, comparison, primary[60]!.t); // before the wild tail
  assert.ok(beta !== null && Math.abs(beta - 2) < 1e-9, `beta ${beta}`);
});

test("a flat primary or too few overlapping bars gives no beta", () => {
  const flat = series(Array.from({ length: 60 }, () => 100));
  const moved = series(path(50, RETURNS));
  assert.equal(estimateBeta(flat, moved, flat[flat.length - 1]!.t), null);
  const few = series([100, 101, 102, 103, 104]);
  assert.equal(estimateBeta(few, few, few[4]!.t), null); // 4 pairs < 20
});

test("beta aligns on exact t: a disjoint grid has no overlap", () => {
  const primary = series(path(100, RETURNS));
  const comparison = series(path(50, RETURNS.map((r) => 2 * r))).map((b) => ({ ...b, t: b.t + 30 }));
  assert.equal(estimateBeta(primary, comparison, primary[primary.length - 1]!.t), null);
});

test("excess return is exactly 0 at the anchor and matches the formula later", () => {
  assert.equal(excessPct(0, 0, 1.42), 0);
  const primaryPct = (110 / 100 - 1) * 100;
  const comparisonPct = (130 / 100 - 1) * 100;
  assert.ok(Math.abs(excessPct(comparisonPct, primaryPct, 1.5) - (30 - 1.5 * 10)) < 1e-9);
});
