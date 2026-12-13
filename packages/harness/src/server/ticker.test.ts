import assert from "node:assert/strict";
import { test } from "node:test";
import { BarStore } from "./bars.ts";
import type { ChaosController } from "./chaos.ts";
import { createChaos } from "./chaos.ts";
import type { Tick, Ticker } from "./ticker.ts";
import { startTicker } from "./ticker.ts";
import type { Bar } from "./types.ts";

const T0 = 1_800_000_000; // divisible by 60, so bucketing is exact

function setup(opts: { live?: boolean } = {}) {
  const bars = new BarStore();
  const seeded: Bar[] = [];
  for (let i = 0; i < 5; i++) {
    seeded.push({ t: T0 - (4 - i) * 60, o: 100, h: 101, l: 99, c: 100 + i, v: 10 });
  }
  bars.seed("TEST", "1m", seeded);

  const ticks: Tick[] = [];
  let nowSec = T0;
  const chaos: ChaosController = createChaos(opts.live ? "live" : "replay");
  const ticker: Ticker = startTicker({
    bars,
    symbols: ["TEST"],
    onTick: (tick) => ticks.push(tick),
    chaos,
    now: () => nowSec,
    random: () => 0.75,
    intervalMs: 0, // manual stepping: no timers in tests
  });
  return {
    bars,
    ticks,
    chaos,
    ticker,
    setNow: (t: number) => {
      nowSec = t;
    },
  };
}

test("ticks advance the last bar and roll a new bucket", () => {
  const { bars, ticks, ticker, setNow } = setup();
  const before = bars.get("TEST", "1m").at(-1)!;

  ticker.pumpOnce();
  const after = bars.get("TEST", "1m").at(-1)!;
  assert.equal(after.t, T0, "same minute bucket folds in");
  assert.ok(after.c > before.c, "the random walk moves the close");
  assert.equal(ticks.length, 1);
  assert.equal(ticks[0]!.bar.c, after.c, "onTick carries the resulting bar");

  setNow(T0 + 60);
  ticker.pumpOnce();
  const rolled = bars.get("TEST", "1m").at(-1)!;
  assert.equal(rolled.t, T0 + 60, "a new bucket opens a new bar");
  assert.equal(bars.get("TEST", "1m").length, 6);
});

test("drop at the default 1m advances the clock 4 minutes: 3 bars go missing", () => {
  const { ticks, chaos, ticker } = setup();
  ticker.pumpOnce();
  const prev = ticks.at(-1)!;

  chaos.command("drop");
  ticker.pumpOnce();
  const next = ticks.at(-1)!;
  assert.equal(next.ts - prev.ts, 4 * 60, "a 4-step jump the client reads as 3 missing bars");
  assert.equal(next.bar.t - prev.bar.t, 4 * 60);
});

test("drop at 1h advances the clock 4 hours", () => {
  const { ticks, chaos, ticker } = setup();
  ticker.pumpOnce();
  const prevTs = ticks.at(-1)!.ts;

  chaos.command("drop", "1h");
  ticker.pumpOnce();
  assert.equal(ticks.at(-1)!.ts - prevTs, 4 * 3600, "4 steps of the requested timeframe");
});

test("duplicate re-emits the exact previous tick twice and changes nothing", () => {
  const { bars, ticks, chaos, ticker } = setup();
  ticker.pumpOnce();
  const first = JSON.stringify(ticks[0]);
  const closeBefore = bars.get("TEST", "1m").at(-1)!.c;

  chaos.command("duplicate");
  ticker.pumpOnce();
  assert.equal(ticks.length, 3, "two duplicate emissions, no new tick");
  assert.equal(JSON.stringify(ticks[1]), first, "identical values");
  assert.equal(JSON.stringify(ticks[2]), first, "identical values");
  assert.equal(bars.get("TEST", "1m").at(-1)!.c, closeBefore, "the store does not advance");
});

test("out-of-order emits an older-timestamped tick after the normal one", () => {
  const { bars, ticks, chaos, ticker, setNow } = setup();
  for (let i = 0; i < 6; i++) {
    setNow(T0 + i * 60);
    ticker.pumpOnce();
  }

  chaos.command("out-of-order");
  setNow(T0 + 6 * 60);
  ticker.pumpOnce();
  const normal = ticks.at(-2)!;
  const late = ticks.at(-1)!;
  assert.ok(late.bar.t < normal.bar.t, "the correction is older than the open bar");
  assert.equal(late.bar.t, normal.bar.t - 5 * 60, "the real bar 5 positions back");
  assert.equal(late.ts, late.bar.t, "emitted for that bar's open time");
  assert.notEqual(late.price, normal.price, "a correction must change the value");
  assert.equal(bars.get("TEST", "1m").at(-1)!.t, normal.bar.t, "the store ignores the late tick");
});

test("out-of-order at 1h corrects the 1h bar 5 hours back", () => {
  const { bars, ticks, chaos, ticker } = setup();
  const hours: Bar[] = [];
  for (let i = 8; i >= 0; i--) {
    hours.push({ t: T0 - i * 3600, o: 100, h: 101, l: 99, c: 100, v: 1 });
  }
  bars.seed("TEST", "1h", hours);

  ticker.pumpOnce();
  chaos.command("out-of-order", "1h");
  ticker.pumpOnce();
  const late = ticks.at(-1)!;
  assert.equal(late.bar.t, T0 - 5 * 3600, "points at an older 1h bar, 5x3600 behind");
  assert.equal(late.ts, T0 - 5 * 3600, "emitted for that bar's open time");
});

test("every emitted tick carries a ts within the pump second", () => {
  const { ticks, ticker, setNow } = setup();
  for (let i = 0; i < 3; i++) {
    setNow(T0 + i * 60);
    ticker.pumpOnce();
    const tick = ticks.at(-1)!;
    assert.ok(tick.ts >= T0 + i * 60 && tick.ts < T0 + i * 60 + 1, "ts is the pump second");
  }
});

test("stall emits and updates nothing until resume", () => {
  const { bars, ticks, chaos, ticker } = setup();
  chaos.command("stall");
  const lengthBefore = bars.get("TEST", "1m").length;

  ticker.pumpOnce();
  assert.equal(ticks.length, 0, "a stalled pump emits nothing");
  assert.equal(bars.get("TEST", "1m").length, lengthBefore, "and touches no bars");

  chaos.command("resume");
  ticker.pumpOnce();
  assert.equal(ticks.length, 1, "resume restarts emissions");

  chaos.command("stall");
  ticker.pumpOnce();
  chaos.command("reset");
  ticker.pumpOnce();
  assert.equal(ticks.length, 2, "reset also resumes a stalled feed");
});

test("reset after a drop keeps the tape running: no rewind, no late rejections", () => {
  const { bars, ticks, chaos, ticker, setNow } = setup();
  ticker.pumpOnce();
  chaos.command("drop");
  ticker.pumpOnce();
  const dropped = ticks.at(-1)!;
  assert.equal(bars.get("TEST", "1m").at(-1)!.t, dropped.bar.t);

  chaos.command("reset");
  setNow(T0 + 60);
  ticker.pumpOnce();
  const next = ticks.at(-1)!;
  assert.ok(next.ts >= dropped.ts, "reset does not rewind the replay clock");
  assert.ok(next.bar.t >= dropped.bar.t, "the tick is not a late correction");
  assert.equal(
    bars.get("TEST", "1m").at(-1)!.t,
    next.bar.t,
    "the store advances instead of rejecting the tick",
  );

  chaos.command("drop");
  ticker.pumpOnce();
  assert.equal(ticks.at(-1)!.bar.t - next.bar.t, 4 * 60, "a second drop still jumps 4 steps");
});

test("drop on a live feed degrades to suppressing the next 3 broadcasts", () => {
  const { bars, ticks, chaos, ticker } = setup({ live: true });
  ticker.pumpOnce();
  assert.equal(ticks.length, 1);

  chaos.command("drop");
  ticker.pumpOnce();
  ticker.pumpOnce();
  ticker.pumpOnce();
  assert.equal(ticks.length, 1, "3 broadcasts suppressed");
  ticker.pumpOnce();
  assert.equal(ticks.length, 2, "then the stream resumes");
  assert.equal(bars.get("TEST", "1m").at(-1)!.t, T0, "the live clock is never rewound");
});
