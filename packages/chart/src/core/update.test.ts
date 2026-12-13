import assert from "node:assert/strict";
import { test } from "node:test";
import type { Bar, Update } from "./types.ts";
import { applyUpdate, normalizeTime, validateBar } from "./update.ts";

const STEP = 60;
// Deliberately off the wall-clock minute grid: ticks must bucket onto the
// buffer's own lattice, not the absolute one.
const BASE = 1_700_000_010;

const bar = (t: number, o: number, h: number, l: number, c: number, v: number): Bar => ({ t, o, h, l, c, v });

const filled = (): Bar[] => [
  bar(BASE, 100, 101, 99, 100, 10),
  bar(BASE + STEP, 100, 102, 98, 101, 10),
  bar(BASE + 2 * STEP, 101, 103, 100, 102, 10),
];

test("normalizeTime collapses millisecond timestamps to rounded seconds", () => {
  assert.equal(normalizeTime(1_700_000_000_499), 1_700_000_000);
  assert.equal(normalizeTime(1_700_000_000_500), 1_700_000_001);
  assert.equal(normalizeTime(1_700_000_000), 1_700_000_000);
  assert.equal(normalizeTime(1e12), 1e12); // the seconds side of the boundary
});

test("validateBar returns a clean copy with normalized time and finite v only", () => {
  const input = { t: 1_700_000_000_123, o: 10, h: 12, l: 9, c: 11, v: 5, extra: "ignored" };
  const out = validateBar(input);
  assert.deepEqual(out, { t: 1_700_000_000, o: 10, h: 12, l: 9, c: 11, v: 5 });
  assert.notEqual(out, input);
  assert.deepEqual(validateBar({ t: 1, o: 1, h: 1, l: 1, c: 1, v: NaN }), { t: 1, o: 1, h: 1, l: 1, c: 1 });
  assert.deepEqual(validateBar({ t: 1, o: 1, h: 1, l: 1, c: 1, v: "5" }), { t: 1, o: 1, h: 1, l: 1, c: 1 });
});

test("validateBar rejects malformed bars with one named error", () => {
  const bad: unknown[] = [
    { t: NaN, o: 1, h: 1, l: 1, c: 1 },
    { t: 1, o: Infinity, h: 1, l: 1, c: 1 },
    { t: "1", o: 1, h: 1, l: 1, c: 1 },
    { t: 1, o: 1, h: 1, l: 1 },
    { t: 1, o: 1, h: 1, l: 1, c: "1" },
    { t: 1, o: 1, h: 1, l: 2, c: 1 }, // l > h
    { t: 1, o: 0.5, h: 2, l: 1, c: 1.5 }, // o below l
    { t: 1, o: 3, h: 2, l: 1, c: 1.5 }, // o above h
    { t: 1, o: 1, h: 2, l: 1, c: 2.5 }, // c above h
    { t: 1, o: 1, h: 2, l: 1, c: 0.5 }, // c below l
    { t: 1, price: 1 }, // tick shape
    { t: 1, price: 1, o: 1, h: 1, l: 1, c: 1 }, // both shapes
    null,
    "bar",
  ];
  for (const input of bad) {
    assert.throws(
      () => validateBar(input),
      { message: /^bar shape: expected \{ t, o, h, l, c, v\? \}/ },
      `expected a throw for ${JSON.stringify(input)}`,
    );
  }
});

test("the first update opens the first bar", () => {
  const ticks: Bar[] = [];
  assert.deepEqual(applyUpdate(ticks, { t: BASE, price: 55, volume: 3 }, STEP), {
    kind: "new",
    index: 0,
    revision: false,
  });
  assert.deepEqual(ticks, [{ t: BASE, o: 55, h: 55, l: 55, c: 55, v: 3 }]);

  const bars: Bar[] = [];
  assert.deepEqual(applyUpdate(bars, { t: BASE, o: 10, h: 12, l: 9, c: 11 }, STEP), {
    kind: "new",
    index: 0,
    revision: false,
  });
  assert.deepEqual(bars, [{ t: BASE, o: 10, h: 12, l: 9, c: 11 }]);
});

test("sorted append keeps the buffer strictly ascending across new bars", () => {
  const bars: Bar[] = [];
  const kinds: string[] = [];
  for (let i = 0; i < 5; i++) {
    kinds.push(applyUpdate(bars, { t: BASE + i * STEP, o: i, h: i + 1, l: i - 1, c: i }, STEP).kind);
  }
  assert.deepEqual(kinds, ["new", "new", "new", "new", "new"]);
  assert.deepEqual(
    bars.map((b) => b.t),
    [BASE, BASE + STEP, BASE + 2 * STEP, BASE + 3 * STEP, BASE + 4 * STEP],
  );
});

test("a tick revises the open bar: max high, min low, close = price, open kept", () => {
  const bars: Bar[] = [bar(BASE, 100, 101, 99, 100, 10)];
  const r = applyUpdate(bars, { t: BASE + 45, price: 103, volume: 2 }, STEP); // mid-interval tick
  assert.deepEqual(r, { kind: "tick", index: 0, revision: false });
  assert.deepEqual(bars[0], { t: BASE, o: 100, h: 103, l: 99, c: 103, v: 12 });

  const r2 = applyUpdate(bars, { t: BASE + 50, price: 97 }, STEP); // no volume: v untouched
  assert.deepEqual(r2, { kind: "tick", index: 0, revision: false });
  assert.deepEqual(bars[0], { t: BASE, o: 100, h: 103, l: 97, c: 97, v: 12 });
});

test("a tick past the open bar opens a new bar from the price", () => {
  const bars: Bar[] = [bar(BASE, 100, 101, 99, 100, 10)];
  const r = applyUpdate(bars, { t: BASE + STEP + 20, price: 55, volume: 3 }, STEP);
  assert.deepEqual(r, { kind: "new", index: 1, revision: false });
  assert.deepEqual(bars[1], { t: BASE + STEP, o: 55, h: 55, l: 55, c: 55, v: 3 });
});

test("a closed bar at the open time replaces values without a revision flag", () => {
  const bars = filled();
  const r = applyUpdate(bars, { t: BASE + 2 * STEP, o: 102, h: 104, l: 101, c: 103, v: 7 }, STEP);
  assert.deepEqual(r, { kind: "corrected", index: 2, revision: false });
  assert.deepEqual(bars[2], { t: BASE + 2 * STEP, o: 102, h: 104, l: 101, c: 103, v: 7 });

  // a revise without v replaces the whole shape, it does not merge
  const r2 = applyUpdate(bars, { t: BASE + 2 * STEP, o: 102, h: 105, l: 101, c: 104 }, STEP);
  assert.deepEqual(r2, { kind: "corrected", index: 2, revision: false });
  assert.deepEqual(bars[2], { t: BASE + 2 * STEP, o: 102, h: 105, l: 101, c: 104 });
});

test("a value-identical update to the open bar is a duplicate and changes nothing", () => {
  const bars = filled();
  const before = bars.map((b) => ({ ...b }));
  const tick = applyUpdate(bars, { t: BASE + 2 * STEP + 10, price: 102 }, STEP); // = close, inside [l, h]
  assert.deepEqual(tick, { kind: "duplicate", index: 2, revision: false });
  const bar = applyUpdate(bars, { t: BASE + 2 * STEP, o: 101, h: 103, l: 100, c: 102, v: 10 }, STEP);
  assert.deepEqual(bar, { kind: "duplicate", index: 2, revision: false });
  assert.deepEqual(bars, before);
});

test("an older in-buffer update corrects that bar, flags a revision, and never reorders", () => {
  const bars = filled();
  const r = applyUpdate(bars, { t: BASE + STEP, o: 100, h: 108, l: 98, c: 107, v: 4 }, STEP);
  assert.deepEqual(r, { kind: "out-of-order", index: 1, revision: true });
  assert.deepEqual(bars[1], { t: BASE + STEP, o: 100, h: 108, l: 98, c: 107, v: 4 });

  const r2 = applyUpdate(bars, { t: BASE + 5, price: 110 }, STEP); // late tick into bar 0
  assert.deepEqual(r2, { kind: "out-of-order", index: 0, revision: true });
  assert.deepEqual(bars[0], { t: BASE, o: 100, h: 110, l: 99, c: 110, v: 10 });
  assert.deepEqual(
    bars.map((b) => b.t),
    [BASE, BASE + STEP, BASE + 2 * STEP],
  );
});

test("updates older than the buffer or into a hole are dropped", () => {
  const bars = filled();
  const before = bars.map((b) => ({ ...b }));
  assert.deepEqual(applyUpdate(bars, { t: BASE - STEP, price: 1 }, STEP), {
    kind: "dropped",
    index: -1,
    revision: false,
  });
  assert.deepEqual(applyUpdate(bars, { t: BASE - 5, o: 1, h: 1, l: 1, c: 1 }, STEP), {
    kind: "dropped",
    index: -1,
    revision: false,
  });
  assert.deepEqual(bars, before);

  // the slot exists in time but holds no bar: the chart is not a warehouse
  const holed: Bar[] = [bar(BASE, 1, 1, 1, 1, 1), bar(BASE + 3 * STEP, 1, 1, 1, 1, 1)];
  assert.deepEqual(applyUpdate(holed, { t: BASE + STEP + 10, price: 2 }, STEP), {
    kind: "dropped",
    index: -1,
    revision: false,
  });
  assert.equal(holed.length, 2);
});

test("a missing interval opens one bar and reports a gap, never intermediate candles", () => {
  const bars: Bar[] = [bar(BASE, 1, 1, 1, 1, 1)];
  const r = applyUpdate(bars, { t: BASE + 3 * STEP, o: 2, h: 3, l: 1, c: 2 }, STEP);
  assert.deepEqual(r, { kind: "gap", index: 1, revision: false });
  assert.deepEqual(
    bars.map((b) => b.t),
    [BASE, BASE + 3 * STEP],
  );

  const near = applyUpdate(bars, { t: BASE + 3 * STEP + 84, o: 2, h: 2, l: 2, c: 2 }, STEP); // 1.4 steps
  assert.equal(near.kind, "new");
  assert.deepEqual(
    bars.map((b) => b.t),
    [BASE, BASE + 3 * STEP, BASE + 3 * STEP + 84],
  );

  const tickGap = applyUpdate(bars, { t: BASE + 3 * STEP + 84 + 200, price: 9 }, STEP);
  assert.deepEqual(tickGap, { kind: "gap", index: 3, revision: false });
  assert.equal(bars[3]!.t, BASE + 3 * STEP + 84 + 180); // snapped onto the step lattice
});

test("applyUpdate rejects ambiguous shapes and non-finite ticks", () => {
  const bars: Bar[] = [];
  assert.throws(() => applyUpdate(bars, { t: BASE } as unknown as Update, STEP), { message: /^update shape/ });
  assert.throws(
    () => applyUpdate(bars, { t: BASE, price: 1, o: 1, h: 1, l: 1, c: 1 } as unknown as Update, STEP),
    { message: /^update shape/ },
  );
  assert.throws(() => applyUpdate(bars, { t: NaN, price: 1 }, STEP), { message: /^update shape/ });
  assert.equal(bars.length, 0);
});

test("millisecond timestamps land on the same bars as their seconds", () => {
  const bars: Bar[] = [bar(1_700_000_000, 1, 1, 1, 1, 1)];
  const r = applyUpdate(bars, { t: 1_700_000_030_000, price: 2 }, STEP);
  assert.deepEqual(r, { kind: "tick", index: 0, revision: false });
  assert.deepEqual(bars[0], { t: 1_700_000_000, o: 1, h: 2, l: 1, c: 2, v: 1 });
});

test("a 200-update stream stays strictly ascending and totals match", () => {
  const bars: Bar[] = [];
  const counts = { new: 0, tick: 0, other: 0 };
  for (let i = 0; i < 100; i++) {
    const r = applyUpdate(bars, { t: BASE + i * STEP, o: 100, h: 101, l: 99, c: 100, v: 10 }, STEP);
    counts[r.kind === "new" ? "new" : "other"] += 1;
  }
  for (let k = 0; k < 20; k++) {
    for (let j = 0; j < 5; j++) {
      const r = applyUpdate(
        bars,
        { t: BASE + (100 + k) * STEP + 30 + j * 5, price: 100 + k + j * 0.25, volume: 1 },
        STEP,
      );
      counts[r.kind === "tick" ? "tick" : r.kind === "new" ? "new" : "other"] += 1;
    }
  }

  assert.deepEqual(counts, { new: 120, tick: 80, other: 0 });
  assert.equal(bars.length, 120);
  for (let i = 1; i < bars.length; i++) {
    assert.ok(bars[i]!.t > bars[i - 1]!.t, `bar ${i} is not ascending`);
  }
  // 100 closed bars at v = 10 plus 20 tick bars of 5 volume units each
  assert.equal(bars.reduce((sum, b) => sum + (b.v ?? 0), 0), 1_100);
  assert.deepEqual(bars[100], { t: BASE + 100 * STEP, o: 100, h: 101, l: 100, c: 101, v: 5 });
});
