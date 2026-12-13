import assert from "node:assert/strict";
import { test } from "node:test";
import { ChartStore } from "./chartStore.ts";

const zone = {
  type: "zone" as const,
  from: { t: 1_765_584_000, p: 94_210.5 },
  to: { t: 1_765_591_200, p: 95_180 },
  label: "NY high",
  key: "ny-high-2025-12-13",
};

test("rev is a cheap getter and tracks apply without cloning the state", () => {
  const original = globalThis.structuredClone;
  let clones = 0;
  (globalThis as any).structuredClone = (value: unknown) => {
    clones++;
    return original(value);
  };
  try {
    const store = new ChartStore();
    assert.equal(store.rev, 0);
    store.apply({ kind: "draw.add", symbol: "BTC/USD", items: [zone] });
    assert.equal(store.rev, 1);
    assert.equal(clones, 0, "reading rev must not clone the chart state");
    assert.equal(store.snapshot().rev, 1);
    assert.equal(clones, 1, "snapshot still clones");
  } finally {
    globalThis.structuredClone = original;
  }
});

test("draw.add assigns ids and revs, key replaces instead of duplicating", () => {
  const store = new ChartStore();
  const first = store.apply({ kind: "draw.add", symbol: "BTC/USD", items: [zone] });
  assert.equal(first.rev, 1);

  const again = store.apply({ kind: "draw.add", symbol: "BTC/USD", items: [zone] });
  const { drawings } = store.snapshot();
  assert.equal(drawings.length, 1, "retry must not duplicate");
  assert.equal(again.rev, 2);
  assert.match(drawings[0]!.id, /^d_/);
});

test("one draw.add batch with a shared key keeps one drawing, later values win", () => {
  const store = new ChartStore();
  store.apply({
    kind: "draw.add",
    symbol: "BTC/USD",
    items: [
      { type: "hline", price: 94_000, key: "bias" },
      { type: "hline", price: 96_500, key: "bias" },
    ],
  });
  let state = store.snapshot();
  assert.equal(state.drawings.length, 1, "same key twice in one batch must not duplicate");
  const first = state.drawings[0]!;
  assert.equal(first.type === "hline" && first.price, 96_500, "the later item's values win");

  // A subsequent op with the same key still replaces, keeping the id.
  store.apply({
    kind: "draw.add",
    symbol: "BTC/USD",
    items: [{ type: "hline", price: 99_000, key: "bias" }],
  });
  state = store.snapshot();
  assert.equal(state.drawings.length, 1, "a later op must not duplicate either");
  const again = state.drawings[0]!;
  assert.equal(again.id, first.id, "the same key keeps the same id");
  assert.equal(again.type === "hline" && again.price, 99_000);
});

test("view.set moves only the camera and bumps the revision", () => {
  const store = new ChartStore();
  store.apply({ kind: "draw.add", symbol: "BTC/USD", items: [zone] });
  const before = store.snapshot();
  store.apply({ kind: "view.set", from: 10, to: 20 });
  const after = store.snapshot();
  assert.deepEqual(after.drawings, before.drawings);
  assert.deepEqual(after.visible, { from: 10, to: 20 });
  assert.equal(after.rev, 2);
});

test("draw.remove all clears one symbol only, indicators remove by id", () => {
  const store = new ChartStore();
  store.apply({ kind: "draw.add", symbol: "BTC/USD", items: [zone] });
  store.apply({
    kind: "draw.add",
    symbol: "EUR/USD",
    items: [{ ...zone, key: "other" }],
  });
  const indicator = store.apply({
    kind: "indicator.add",
    indicator: { symbol: "BTC/USD", pane: "rsi", formula: "rsi(14)" },
  }).op;
  assert.equal(indicator.kind, "indicator.add");

  store.apply({ kind: "draw.remove", symbol: "BTC/USD", ids: "all" });
  const state = store.snapshot();
  assert.deepEqual(
    state.drawings.map((d) => d.symbol),
    ["EUR/USD"],
  );
  assert.equal(state.indicators.length, 1);

  store.apply({ kind: "indicator.remove", ids: "all" });
  assert.equal(store.snapshot().indicators.length, 0);
});

test("the same drawing key stays scoped to one symbol", () => {
  const store = new ChartStore();
  store.apply({ kind: "draw.add", symbol: "BTC/USD", items: [zone] });
  store.apply({ kind: "draw.add", symbol: "EUR/USD", items: [{ ...zone }] });
  const state = store.snapshot();
  assert.deepEqual(
    state.drawings.map((d) => d.symbol).sort(),
    ["BTC/USD", "EUR/USD"],
    "a key reused on another symbol must not replace the first symbol's drawing",
  );
});
