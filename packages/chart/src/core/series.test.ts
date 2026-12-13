import assert from "node:assert/strict";
import { test } from "node:test";
import type { Bar } from "./types.ts";
import { detectGaps } from "./series.ts";
import { applyUpdate } from "./update.ts";

const bar = (t: number): Bar => ({ t, o: 1, h: 1, l: 1, c: 1 });

test("detectGaps needs at least two bars", () => {
  assert.deepEqual(detectGaps([], 60), []);
  assert.deepEqual(detectGaps([bar(0)], 60), []);
});

test("contiguous bars are not gaps, exactly 1.5 steps included", () => {
  assert.deepEqual(detectGaps([bar(0), bar(60), bar(120)], 60), []);
  assert.deepEqual(detectGaps([bar(0), bar(90)], 60), []);
  assert.deepEqual(detectGaps([bar(0), bar(91)], 60), [{ fromT: 0, toT: 91, count: 1 }]);
});

test("a hole counts the missing bars between its neighbours", () => {
  assert.deepEqual(detectGaps([bar(0), bar(60), bar(240)], 60), [{ fromT: 60, toT: 240, count: 2 }]);
  // 100/60 rounds up to 2: one missing bar, truncation would say zero
  assert.deepEqual(detectGaps([bar(0), bar(100)], 60), [{ fromT: 0, toT: 100, count: 1 }]);
  assert.deepEqual(detectGaps([bar(0), bar(60), bar(240), bar(300), bar(480)], 60), [
    { fromT: 60, toT: 240, count: 2 },
    { fromT: 300, toT: 480, count: 2 },
  ]);
});

test("a dropped interval is one gap kind and one missing-bar count", () => {
  const bars: Bar[] = [];
  applyUpdate(bars, { t: 1_700_000_000, o: 1, h: 2, l: 0.5, c: 1.5 }, 60);
  const r = applyUpdate(bars, { t: 1_700_000_180, o: 1, h: 2, l: 0.5, c: 1.5 }, 60);
  assert.deepEqual(r, { kind: "gap", index: 1, revision: false });
  assert.deepEqual(detectGaps(bars, 60), [{ fromT: 1_700_000_000, toT: 1_700_000_180, count: 2 }]);
});
