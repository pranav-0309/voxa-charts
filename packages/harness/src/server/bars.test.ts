import assert from "node:assert/strict";
import { test } from "node:test";
import type { Bar } from "./types.ts";
import { aggregate, BarStore, MAX_BARS } from "./bars.ts";
import { sessionsFor } from "./sessions.ts";

const bar = (t: number, o: number, h: number, l: number, c: number, v = 1): Bar => ({
  t,
  o,
  h,
  l,
  c,
  v,
});

test("aggregate buckets 1m into 5m: first open, max high, min low, last close, summed volume", () => {
  const source = [
    bar(0, 10, 12, 9, 11, 2),
    bar(60, 11, 15, 10, 14, 3),
    bar(120, 14, 14, 8, 9, 5),
    bar(300, 9, 10, 9, 10, 7),
  ];
  const five = aggregate(source, "5m");
  assert.equal(five.length, 2);
  assert.deepEqual(five[0], bar(0, 10, 15, 8, 9, 10));
  assert.deepEqual(five[1], bar(300, 9, 10, 9, 10, 7));
});

test("history pages backwards from a time cursor", () => {
  const store = new BarStore();
  store.seed("X", "1m", Array.from({ length: 10 }, (_, i) => bar(i * 60, i, i, i, i)));
  const page = store.history("X", "1m", 360, 3);
  assert.deepEqual(
    page.bars.map((b) => b.t),
    [180, 240, 300],
  );
  assert.equal(page.hasMore, true);

  const last = store.history("X", "1m", undefined, 4);
  assert.deepEqual(
    last.bars.map((b) => b.t),
    [360, 420, 480, 540],
  );
  assert.equal(last.hasMore, true);
});

test("upsert replaces the open bar and only touches the coarser last bar", () => {
  const store = new BarStore();
  store.seed("X", "1m", [bar(0, 10, 11, 9, 10)]);
  store.seed("X", "5m", aggregate(store.get("X", "1m"), "5m"));

  store.upsert("X", bar(0, 10, 13, 9, 12, 2));
  assert.deepEqual(store.get("X", "5m")[0], bar(0, 10, 13, 9, 12, 2));

  store.upsert("X", bar(60, 12, 12, 11, 11, 1));
  assert.equal(store.get("X", "1m").length, 2);
  assert.equal(store.get("X", "5m")[0]!.c, 11, "coarser close follows the tick");
});

test("a live upsert keeps the series inside the MAX_BARS cap", () => {
  const store = new BarStore();
  store.seed("X", "1m", Array.from({ length: MAX_BARS }, (_, i) => bar(i * 60, i, i, i, i)));
  store.upsert("X", bar(MAX_BARS * 60, 1, 3, 0, 2, 5));
  const one = store.get("X", "1m");
  assert.equal(one.length, MAX_BARS, "cap holds on live upserts, not only on seed");
  assert.equal(one[0]!.t, 60, "the oldest bar was dropped");
  assert.equal(one.at(-1)!.c, 2, "the newest bar is present");
});

const NY_DAY = 1_766_000_000 - (1_766_000_000 % 86_400);

test("session OHLC uses the session window and marks the active one", () => {
  const bars = [
    bar(NY_DAY + 3600, 100, 101, 99, 100.5), // Asia
    bar(NY_DAY + 4 * 3600, 100.5, 102, 98, 99), // Asia (low)
    bar(NY_DAY + 8 * 3600, 99, 105, 99, 104), // London (high)
    bar(NY_DAY + 14 * 3600, 104, 106, 103, 105), // NY
  ];
  const stats = sessionsFor(bars, NY_DAY + 15 * 3600);
  const byName = Object.fromEntries(stats.map((s) => [s.name, s]));

  assert.equal(byName.Asia!.open, 100);
  assert.equal(byName.Asia!.low, 98);
  assert.equal(byName.London!.high, 106, "London window includes the 14:00 bar");
  assert.equal(byName.NY!.close, 105);
  assert.equal(byName.NY!.active, true);
  assert.equal(byName.Asia!.active, false);
  assert.equal(byName.London!.active, true, "London runs to 16:00, NY overlaps 13:00-16:00");
});
