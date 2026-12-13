import assert from "node:assert/strict";
import { test } from "node:test";
import type { Rect } from "./frame-types.ts";
import { formatPrice, niceTicks, nextRange, priceBounds, priceScale } from "./scale.ts";

const rect: Rect = { x: 56, y: 8, w: 800, h: 400 };

test("linear priceScale maps the range onto the rect exactly (pad 0)", () => {
  const s = priceScale([100, 200], rect, false, 0);
  assert.equal(s.min, 100);
  assert.equal(s.max, 200);
  assert.equal(s.yOf(200), 8); // high -> top of the rect
  assert.equal(s.yOf(100), 408); // low -> bottom (rect.y + rect.h)
  assert.equal(s.pOf(8), 200);
  assert.equal(s.pOf(408), 100);
});

test("the 5% default pad expands both ends", () => {
  const s = priceScale([100, 200], rect, false);
  assert.equal(s.min, 95);
  assert.equal(s.max, 205);
  assert.equal(s.yOf(205), 8);
  assert.equal(s.yOf(95), 408);
  // 200 sits 5/110 of the way down from the padded top
  assert.ok(Math.abs(s.yOf(200) - (8 + 200 / 11)) < 1e-9);
});

test("log scale is monotonic and invertible", () => {
  const s = priceScale([10, 100, 1000, 10000], rect, true, 0);
  assert.ok(s.yOf(10) > s.yOf(100) && s.yOf(100) > s.yOf(1000) && s.yOf(1000) > s.yOf(10000));
  assert.ok(Math.abs(s.yOf(10) - 408) < 1e-9);
  assert.ok(Math.abs(s.yOf(10000) - 8) < 1e-9);
  for (const p of [10, 100, 1000, 10000]) {
    assert.ok(Math.abs(s.pOf(s.yOf(p)) - p) < 1e-6 * p);
  }
  assert.ok(Math.abs(s.min - 10) < 1e-9);
  assert.ok(Math.abs(s.max - 10000) < 1e-9);
});

test("log falls back to linear below two positive values", () => {
  const s = priceScale([-5, 0, 100], rect, true, 0);
  assert.equal(s.min, -5); // linear over all finite values
  assert.equal(s.max, 100);
  // with enough positives, non-positive values are dropped instead
  const l = priceScale([-5, 0, 10, 100], rect, true, 0);
  assert.ok(Math.abs(l.min - 10) < 1e-9);
  assert.ok(Math.abs(l.max - 100) < 1e-9);
});

test("empty and flat inputs never divide by zero", () => {
  const e = priceScale([], rect, false);
  assert.equal(e.min, 1);
  assert.equal(e.max, 2);
  assert.ok(Number.isFinite(e.yOf(1)));
  assert.ok(Number.isFinite(e.pOf(8)));
  assert.equal(priceScale([], rect, true).max, 2);
  const flat = priceScale([100], rect, false, 0);
  assert.equal(flat.min, 99); // flat range expands by max(1, |min|*0.01) per side
  assert.equal(flat.max, 101);
});

test("non-finite values are ignored", () => {
  const s = priceScale([NaN, Infinity, -Infinity, 100, 200], rect, false, 0);
  assert.equal(s.min, 100);
  assert.equal(s.max, 200);
});

test("priceBounds reproduces the scale bounds and reports the log fallback", () => {
  // the same numbers the priceScale tests pin down
  assert.deepEqual(priceBounds([100, 200], false), { min: 95, max: 205, log: false });
  assert.deepEqual(priceBounds([100, 200], false, 0), { min: 100, max: 200, log: false });
  assert.deepEqual(priceBounds([], false), { min: 1, max: 2, log: false });
  assert.deepEqual(priceBounds([], true), { min: 1, max: 2, log: false });
  assert.deepEqual(priceBounds([NaN, Infinity, -Infinity, 100, 200], false, 0), { min: 100, max: 200, log: false });
  assert.deepEqual(priceBounds([100], false, 0), { min: 99, max: 101, log: false });
  assert.deepEqual(priceBounds([-5, 0, 100], true, 0), { min: -5, max: 100, log: false }); // too few positives
  const lg = priceBounds([-5, 0, 10, 100], true, 0); // non-positives dropped instead
  assert.equal(lg.log, true);
  assert.ok(Math.abs(lg.min - 10) < 1e-9);
  assert.ok(Math.abs(lg.max - 100) < 1e-9);
  // a scale's bounds are exactly its priceBounds
  for (const [vs, log] of [[[100, 200], false], [[10, 10000], true], [[], true], [[100], false]] as [number[], boolean][]) {
    const b = priceBounds(vs, log);
    const s = priceScale(vs, rect, log);
    assert.equal(s.min, b.min);
    assert.equal(s.max, b.max);
  }
});

test("a usable fixed range is the displayed domain, unpadded", () => {
  const s = priceScale([100, 200], rect, false, 0.05, { min: 0, max: 300 });
  assert.equal(s.min, 0);
  assert.equal(s.max, 300);
  assert.equal(s.yOf(300), 8); // range max -> top of the rect
  assert.equal(s.yOf(0), 408); // range min -> bottom
  assert.equal(s.pOf(8), 300);
  assert.equal(s.pOf(408), 0);
  // unusable fixed ranges (non-finite, empty, inverted) fall back to the natural bounds
  const nat = priceScale([100, 200], rect, false, 0.05);
  for (const bad of [{ min: NaN, max: 300 }, { min: 0, max: Infinity }, { min: 300, max: 0 }, { min: 5, max: 5 }]) {
    const b = priceScale([100, 200], rect, false, 0.05, bad);
    assert.equal(b.min, nat.min);
    assert.equal(b.max, nat.max);
    assert.equal(b.yOf(200), nat.yOf(200));
  }
});

test("log with a fixed range maps through the transform", () => {
  const s = priceScale([10, 10000], rect, true, 0, { min: 100, max: 100000 });
  assert.equal(s.min, 100);
  assert.equal(s.max, 100000);
  assert.ok(Math.abs(s.yOf(100000) - 8) < 1e-9);
  assert.ok(Math.abs(s.yOf(100) - 408) < 1e-9);
  for (const p of [100, 1000, 10000, 100000]) {
    assert.ok(Math.abs(s.pOf(s.yOf(p)) - p) < 1e-6 * p);
  }
});

test("ticks follow the displayed domain and stay inside it", () => {
  const s = priceScale([100, 200], rect, false, 0.05, { min: 97, max: 203.5 });
  assert.deepEqual(s.ticks.map((t) => t.p), [100, 150, 200]); // nice for 97..203.5, not for 95..205
  for (const t of s.ticks) {
    assert.ok(t.p >= s.min && t.p <= s.max);
    assert.ok(t.y >= rect.y && t.y <= rect.y + rect.h);
  }
});

test("ticks are nice, ascending and inside the range", () => {
  const s = priceScale([100, 200], rect, false, 0);
  assert.deepEqual(s.ticks.map((t) => t.p), [100, 120, 140, 160, 180, 200]);
  assert.deepEqual(s.ticks.map((t) => t.label), [
    "100.00", "120.00", "140.00", "160.00", "180.00", "200.00",
  ]);
  assert.equal(s.ticks[0]!.y, 408); // p = min -> bottom
  assert.equal(s.ticks[5]!.y, 8); // p = max -> top
  for (let i = 1; i < s.ticks.length; i++) assert.ok(s.ticks[i]!.p > s.ticks[i - 1]!.p);

  // log ticks are price-space nice values mapped through the transform
  const l = priceScale([10, 10000], rect, true, 0);
  assert.deepEqual(l.ticks.map((t) => t.p), [2000, 4000, 6000, 8000, 10000]);
  for (const t of l.ticks) assert.ok(t.p >= 9.9 && t.p <= 10001 && Number.isFinite(t.y));
});

test("formatPrice is deterministic and locale-free", () => {
  assert.equal(formatPrice(1), "1.00");
  assert.equal(formatPrice(150), "150.00");
  assert.equal(formatPrice(150.126), "150.13");
  assert.equal(formatPrice(1234.5), "1,234.50");
  assert.equal(formatPrice(1000000), "1,000,000.00");
  assert.equal(formatPrice(999.999), "1,000.00"); // grouped after rounding
  assert.equal(formatPrice(-1234.5), "-1,234.50");
  assert.equal(formatPrice(0.5), "0.50"); // zeros trimmed past the 2nd decimal
  assert.equal(formatPrice(0.01), "0.01");
  assert.equal(formatPrice(0.0123456), "0.0123");
  assert.equal(formatPrice(0.001234), "0.001234");
});

test("niceTicks picks 1/2/5 steps and lands on them", () => {
  assert.deepEqual(niceTicks(100, 200, 5), [100, 120, 140, 160, 180, 200]);
  // bounds are included only when they land on a step
  assert.deepEqual(niceTicks(100.5, 200, 5), [120, 140, 160, 180, 200]);
  const small = niceTicks(0, 1, 5);
  assert.equal(small.length, 6);
  assert.equal(small[0], 0);
  assert.equal(small[5], 1);
  assert.ok(Math.abs(small[3]! - 0.6) < 1e-12);
  for (let i = 1; i < small.length; i++) assert.ok(small[i]! > small[i - 1]!);
  assert.deepEqual(niceTicks(5, 5, 5), []);
  assert.deepEqual(niceTicks(0, 1, 0), []);
  assert.deepEqual(niceTicks(200, 100, 5), []);
});

test("nextRange eases one step and settles in a deadband instead of snapping", () => {
  const target = { min: 100, max: 200 };
  // k = 0.5 halves the gap on the first step
  assert.deepEqual(nextRange({ min: 90, max: 220 }, target, 0.5), { min: 95, max: 210 });
  const step = nextRange({ min: 90, max: 220 }, target); // default k = 0.22
  assert.ok(Math.abs(step!.min - 92.2) < 1e-9);
  assert.ok(Math.abs(step!.max - 215.6) < 1e-9);
  // null at and within the deadband (tol = span * epsilon = 0.1 here)
  assert.equal(nextRange(target, target), null);
  assert.equal(nextRange({ min: 100.05, max: 199.95 }, target), null);
  // just outside the deadband still steps
  assert.notEqual(nextRange({ min: 99, max: 200 }, target), null);
  // null for non-finite inputs
  assert.equal(nextRange({ min: NaN, max: 200 }, target), null);
  assert.equal(nextRange({ min: 100, max: 200 }, { min: 100, max: Infinity }), null);
  // converges well within 60 steps from a 10%-of-span gap
  let cur = { min: 90, max: 210 };
  let n = 0;
  for (; n < 60; n++) {
    const next = nextRange(cur, target);
    if (next === null) break;
    cur = next;
  }
  assert.ok(n < 60, `settled after ${n} steps`);
});
