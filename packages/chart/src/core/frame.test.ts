import assert from "node:assert/strict";
import { test } from "node:test";
import { THEMES } from "./colors.ts";
import type { CrosshairFrame, FrameInput, OverlayFrame } from "./frame-types.ts";
import { buildFrame, priceGutter } from "./frame.ts";
import { sessionLevels } from "./sessions.ts";
import type { Bar, Drawing, IndicatorSpec, Stats } from "./types.ts";

const STEP = 60;
const T0 = 1_700_000_000;

const stats: Stats = {
  barsInView: 0, fps: 0, lastUpdateLagMs: 0,
  duplicates: 0, outOfOrder: 0, gaps: 0, revisions: 0,
};

/** 1m bars on a gentle uptrend; close alternates around the open for mixed up/down. */
function bars(n: number, t0 = T0, step = STEP): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const base = 100 + i * 0.25;
    out.push({
      t: t0 + i * step,
      o: base,
      h: base + 1,
      l: base - 1,
      c: base + (i % 2 === 0 ? 0.5 : -0.5),
    });
  }
  return out;
}

/** Same shape as `bars(100)` but with a 3-bar hole after index 19 (slots 20..22 missing). */
function holedBars(): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < 100; i++) {
    const base = 100 + i * 0.25;
    out.push({
      t: T0 + (i < 20 ? i : i + 3) * STEP,
      o: base,
      h: base + 1,
      l: base - 1,
      c: base + (i % 2 === 0 ? 0.5 : -0.5),
    });
  }
  return out;
}

function input(over: Partial<FrameInput> = {}): FrameInput {
  const bs = over.bars ?? bars(100);
  return {
    w: 400, h: 300, dpr: 1, theme: "dark", symbol: "BTC/USD", timeframe: "1m",
    bars: bs,
    viewport: { anchorT: bs[0]?.t ?? T0, barsInView: 100 },
    comparisons: [], indicators: [], drawings: [], crosshair: null,
    stats,
    now: bs[bs.length - 1]?.t ?? T0,
    nowMs: 1_000,
    flash: [], logScale: false, sessions: false,
    ...over,
  };
}

function overlaysOf<T extends OverlayFrame["kind"]>(kind: T): (o: OverlayFrame) => o is Extract<OverlayFrame, { kind: T }> {
  return (o): o is Extract<OverlayFrame, { kind: T }> => o.kind === kind;
}

test("100 bars at 400x300: layout, candle projection and up flags", () => {
  const f = buildFrame(input());
  assert.equal(f.plot.x, 8);
  assert.equal(f.plot.y, 8);
  assert.equal(f.plot.h, 300 - 8 - 22);
  assert.equal(f.plot.w, 336); // gutter pinned to its 56px floor: widest label is 6 chars
  assert.deepEqual(f.panes[0]!.rect, f.plot);
  assert.equal(f.panes.length, 1);
  assert.equal(f.candles.length, 100);
  const barW = f.plot.w / 100;
  assert.ok(Math.abs(f.candles[40]!.x - (8 + 40 * barW)) < 1e-9);
  assert.ok(Math.abs(f.candles[0]!.x - 8) < 1e-9);
  for (let i = 0; i < f.candles.length; i++) {
    const c = f.candles[i]!;
    for (const y of [c.o, c.h, c.l, c.c]) {
      assert.ok(Number.isFinite(y));
      assert.ok(y >= f.plot.y && y <= f.plot.y + f.plot.h);
    }
    assert.equal(c.up, i % 2 === 0);
    assert.ok(c.w >= 1);
    assert.ok(Math.abs(c.w - barW * 0.7) < 1e-9);
  }
  assert.equal(f.axisY.length > 0, true);
  assert.ok(Array.isArray(f.axisX));
  assert.equal(f.crosshair, null);
});

test("the y gutter is byte-identical when only the last close ticks", () => {
  const a = bars(100);
  const b = bars(100);
  b[99] = { ...b[99]!, c: b[99]!.c + 0.1 }; // stays inside [l, h]
  const fa = buildFrame(input({ bars: a }));
  const fb = buildFrame(input({ bars: b }));
  assert.equal(400 - 8 - fa.plot.w, 400 - 8 - fb.plot.w);
  assert.deepEqual(fa.plot, fb.plot);
  assert.deepEqual(fa.axisY, fb.axisY);
});

test("empty input builds a frame with axes and no candles", () => {
  const f = buildFrame(input({ bars: [], viewport: { anchorT: T0, barsInView: 100 }, now: T0 }));
  assert.equal(f.candles.length, 0);
  assert.equal(f.series.length, 0);
  assert.equal(f.overlays.length, 0);
  assert.ok(Array.isArray(f.axisX));
  assert.ok(f.axisY.length > 0); // the empty 1..2 scale keeps ticks alive
  assert.equal(f.panes.length, 1);
  assert.equal(f.legend.length, 1);
  assert.equal(f.legend[0]!.primary, true);
  assert.equal(f.crosshair, null);
});

test("compare mode rebases to percent and never bridges missing bars", () => {
  const prim = bars(100);
  const eth: Bar[] = [];
  for (let i = 0; i < 100; i++) {
    if (i >= 40 && i <= 43) continue; // a 4-bar hole in the comparison feed
    const base = 50 + i * 0.1;
    eth.push({ t: T0 + i * STEP, o: base, h: base + 0.5, l: base - 0.5, c: base + 0.2 });
  }
  const values = prim.map((_, i) => (i < 5 ? null : 105 + i * 0.1));
  const spec: IndicatorSpec = { kind: "sma", period: 20 };
  const f = buildFrame(input({
    bars: prim,
    comparisons: [{ symbol: "ETH/USD", bars: eth }],
    indicators: [{ spec, values }],
  }));

  assert.equal(f.legend.length, 2);
  assert.equal(f.legend[0]!.primary, true);
  assert.equal(f.legend[0]!.symbol, "BTC/USD");
  assert.equal(f.legend[0]!.last, prim[99]!.c); // raw price, not percent
  assert.equal(f.legend[1]!.primary, false);
  assert.equal(f.legend[1]!.symbol, "ETH/USD");
  assert.ok(f.legend[0]!.changePct !== undefined && f.legend[1]!.changePct !== undefined);
  assert.ok(Math.abs(f.legend[1]!.changePct! - (60.1 / 50.2 - 1) * 100) < 1e-9);

  assert.ok(f.axisY.length > 0);
  assert.ok(f.axisY.every((l) => l.label.endsWith("%")));
  assert.equal(f.plot.w, 400 - 8 - 64); // fixed compare gutter

  assert.equal(f.series.length, 2); // comparison line + the price-pane indicator
  const line = f.series[0]!;
  assert.equal(line.label, "ETH/USD");
  assert.equal(line.pane, 0);
  assert.equal(line.points.length, 96); // one point per real bar, nothing interpolated
  const barW = f.plot.w / 100;
  let maxDx = -Infinity;
  for (let i = 1; i < line.points.length; i++) {
    maxDx = Math.max(maxDx, line.points[i]!.x - line.points[i - 1]!.x);
  }
  assert.ok(maxDx > 2 * barW); // the hole is one wide jump the renderer breaks across
  assert.ok(Math.abs(line.points[0]!.x - f.plot.x) < 1e-9);
  const ind = f.series[1]!;
  assert.equal(ind.label, "SMA 20");
  assert.equal(ind.points.length, 95); // null warmup skipped

  // primary candles are percent-transformed through the shared rebase
  assert.equal(f.candles[0]!.up, true);
  assert.ok(f.candles[0]!.c < f.candles[0]!.o); // +0% close sits above the -0.5% open
});

test("a 3-minute hole in 1m bars is one loud gap with count 2", () => {
  const bs: Bar[] = [];
  for (let i = 0; i < 20; i++) {
    if (i === 5 || i === 6) continue; // 3 bar-times apart -> 2 bars missing
    bs.push({ t: T0 + i * STEP, o: 100, h: 101, l: 99, c: 100 });
  }
  const f = buildFrame(input({ bars: bs, viewport: { anchorT: T0, barsInView: 20 } }));
  const gaps = f.overlays.filter(overlaysOf("gap"));
  assert.equal(f.overlays.length, 1);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0]!.count, 2);
  assert.equal(gaps[0]!.loud, true);
  assert.equal(gaps[0]!.rect.w, 10); // min(barW, 10): barW = 336/20 = 16.8
  assert.equal(gaps[0]!.rect.y, f.plot.y);
  assert.equal(gaps[0]!.rect.h, f.plot.h);
});

test("a 60h weekend hole stays quiet", () => {
  const fri = Date.UTC(2026, 11, 11, 20, 0, 0) / 1000; // Friday 20:00 UTC
  const bs: Bar[] = [];
  for (let i = 0; i < 5; i++) bs.push({ t: fri + i * STEP, o: 100, h: 101, l: 99, c: 100 });
  const resume = fri + 4 * STEP + 60 * 3600; // Sunday 08:04 UTC, 60h later
  for (let i = 0; i < 5; i++) bs.push({ t: resume + i * STEP, o: 100, h: 101, l: 99, c: 100 });
  const f = buildFrame(input({ bars: bs, viewport: { anchorT: fri, barsInView: 20 } }));
  const gaps = f.overlays.filter(overlaysOf("gap"));
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0]!.loud, false); // >= 30h across a UTC weekend: expected, not a broken feed
  assert.equal(gaps[0]!.count, 3599);
});

test("the staleness band appears only beyond two steps", () => {
  const bs = bars(10);
  const live = buildFrame(input({ bars: bs, now: bs[9]!.t + STEP }));
  assert.equal(live.overlays.filter(overlaysOf("stale")).length, 0);
  const dead = buildFrame(input({ bars: bs, now: bs[9]!.t + 3 * STEP }));
  const stale = dead.overlays.filter(overlaysOf("stale"));
  assert.equal(stale.length, 1);
  assert.equal(stale[0]!.rect.x, dead.plot.x + dead.plot.w - 16);
  assert.equal(stale[0]!.rect.w, 16);
  assert.equal(stale[0]!.rect.y, dead.plot.y);
  assert.equal(stale[0]!.rect.h, dead.plot.h);
});

test("revision flashes expire on untilMs", () => {
  const bs = bars(10);
  const nowMs = 50_000;
  const f = buildFrame(input({ bars: bs, flash: [{ t: bs[5]!.t, untilMs: nowMs + 600 }], nowMs }));
  const fl = f.overlays.filter(overlaysOf("flash"));
  assert.equal(fl.length, 1);
  const barW = f.plot.w / 100;
  assert.ok(Math.abs(fl[0]!.rect.x - (f.plot.x + 5 * barW)) < 1e-9);
  assert.equal(fl[0]!.rect.w, barW);
  assert.equal(fl[0]!.rect.h, f.plot.h);
  const expired = buildFrame(input({ bars: bs, flash: [{ t: bs[5]!.t, untilMs: nowMs - 1 }], nowMs }));
  assert.equal(expired.overlays.filter(overlaysOf("flash")).length, 0);
});

test("drawings project to the right overlay kinds and survive a resize", () => {
  const bs = bars(100);
  const drawings: Drawing[] = [
    { type: "hline", price: 100, label: "entry" },
    { type: "hline", price: 10_000 }, // far above the visible range: skipped
    { type: "zone", from: { t: T0 + 600, p: 105 }, to: { t: T0 + 1200, p: 115 } },
    { type: "marker", t: T0 + 1800, p: 110, side: "buy" },
  ];
  const f400 = buildFrame(input({ bars: bs, drawings }));
  const f800 = buildFrame(input({ w: 800, bars: bs, drawings }));
  for (const f of [f400, f800]) {
    assert.equal(f.overlays.filter(overlaysOf("hline")).length, 1);
    const zone = f.overlays.filter(overlaysOf("zone"))[0]!;
    assert.ok(zone.rect.x >= f.plot.x && zone.rect.x + zone.rect.w <= f.plot.x + f.plot.w);
    assert.ok(zone.rect.y >= f.plot.y && zone.rect.y + zone.rect.h <= f.plot.y + f.plot.h);
    const m = f.overlays.filter(overlaysOf("marker"))[0]!;
    assert.ok(m.x >= f.plot.x && m.x <= f.plot.x + f.plot.w);
    assert.ok(m.y >= f.plot.y && m.y <= f.plot.y + f.plot.h);
  }
  const h = f400.overlays.filter(overlaysOf("hline"))[0]!;
  assert.equal(h.label, "entry");
  assert.equal(h.dash, "dashed");
  assert.equal(h.width, 1);
  const zone = f400.overlays.filter(overlaysOf("zone"))[0]!;
  assert.equal(zone.fill, "rgba(41, 98, 255, 0.12)"); // dark session color at 0.12
  assert.equal(zone.stroke, "#2962ff");
  const m = f400.overlays.filter(overlaysOf("marker"))[0]!;
  assert.equal(m.side, "buy");
  assert.equal(m.color, "#26a69a"); // dark markerBuy
});

test("zone fills accept #rgb/#rgba/#rrggbb/#rrggbbaa and rgb()/rgba(); unparseable passes through", () => {
  const bs = bars(100);
  const zone = (color: string, fill?: string): Drawing => ({
    type: "zone",
    from: { t: bs[5]!.t, p: 105 },
    to: { t: bs[10]!.t, p: 115 },
    color,
    fill,
  });
  const fillsOf = (colors: [string, string?][]): string[] =>
    buildFrame(input({ bars: bs, drawings: colors.map(([color, fill]) => zone(color, fill)) }))
      .overlays.filter(overlaysOf("zone"))
      .map((z) => z.fill);
  // shorthand and long hex at the 0.12 fill alpha; the 8-digit hex contributes its own alpha
  assert.deepEqual(fillsOf([["#123"], ["#112233"], ["#11223380"], ["rgb(1, 2, 3)"]]), [
    "rgba(17, 34, 51, 0.12)", // #123 expands to #112233
    "rgba(17, 34, 51, 0.12)",
    "rgba(17, 34, 51, 0.06)", // 0x80/255 × 0.12
    "rgba(1, 2, 3, 0.12)",
  ]);
  // css-modern spacing and rgba with an explicit alpha blend too
  assert.deepEqual(fillsOf([["rgba(1 2 3 / 0.5)"], ["#1234"]]), ["rgba(1, 2, 3, 0.06)", "rgba(17, 34, 51, 0.032)"]);
  // anything unparseable is handed to the renderer untouched
  assert.deepEqual(fillsOf([["not-a-color"], ["rgb(50% 2 3)"]]), ["not-a-color", "rgb(50% 2 3)"]);
  // an explicit fill string is used verbatim (existing behaviour)
  assert.deepEqual(fillsOf([["#123", "rebeccapurple"]]), ["rebeccapurple"]);
});

test("a sub-pane indicator gets its own pane and scale", () => {
  const bs = bars(100);
  const values = bs.map((_, i) => (i < 14 ? null : 50 + 10 * Math.sin(i / 5)));
  const f = buildFrame(input({ bars: bs, indicators: [{ spec: { kind: "rsi", period: 14 }, values }] }));
  assert.equal(f.panes.length, 2);
  assert.ok(Math.abs(f.plot.h - 270 * 0.68) < 1e-9); // 68/32 vertical split
  const pane1 = f.panes[1]!;
  assert.equal(pane1.kind, "indicator");
  assert.equal(pane1.label, "RSI 14");
  assert.ok(pane1.axisY.length > 0);
  const s = f.series.find((x) => x.label === "RSI 14")!;
  assert.equal(s.pane, 1);
  assert.equal(s.points.length, 86); // 14 null warmup values skipped
  for (const p of s.points) {
    assert.ok(p.x >= pane1.rect.x && p.x <= pane1.rect.x + pane1.rect.w);
    assert.ok(p.y >= pane1.rect.y && p.y <= pane1.rect.y + pane1.rect.h);
  }
});

test("log scale projects positive prices without NaN", () => {
  const bs: Bar[] = [];
  for (let i = 0; i < 100; i++) {
    const p = 100 * Math.pow(1.05, i);
    bs.push({ t: T0 + i * STEP, o: p, h: p * 1.02, l: p / 1.02, c: p * 1.01 });
  }
  const f = buildFrame(input({ bars: bs, logScale: true }));
  assert.equal(f.candles.length, 100);
  for (const c of f.candles) {
    for (const y of [c.o, c.h, c.l, c.c]) assert.ok(Number.isFinite(y));
  }
  for (const t of f.axisY) {
    assert.ok(Number.isFinite(t.pos));
    assert.ok(Number.isFinite(Number(t.label.replace(/,/g, ""))));
  }
});

test("session levels overlay the previous day and today's open", () => {
  const dayStart = Date.UTC(2026, 11, 10) / 1000;
  const bs: Bar[] = [];
  for (let i = 0; i < 4320; i++) {
    const t = dayStart + i * 60;
    if (i === 1440) {
      bs.push({ t, o: 100, h: 100.5, l: 99.5, c: 100 }); // previous day's range
      continue;
    }
    const p = i >= 2880 ? 98 + (i % 5) : 100; // current day wanders 98..102
    bs.push({ t, o: p, h: p, l: p, c: p });
  }
  const now = bs[4319]!.t;
  assert.deepEqual(sessionLevels(bs, now), {
    prevHigh: 100.5, prevLow: 99.5, prevClose: 100, dayOpen: 98,
  });
  const base = {
    bars: bs,
    viewport: { anchorT: bs[4120]!.t, barsInView: 200 },
    now,
  };
  const f = buildFrame(input({ ...base, sessions: true }));
  const ses = f.overlays.filter(overlaysOf("session"));
  assert.deepEqual(ses.map((s) => s.label).sort(), ["Day open", "PDC", "PDH", "PDL"]);
  const open = ses.find((s) => s.label === "Day open")!;
  assert.equal(open.dash, "solid");
  assert.ok(ses.filter((s) => s.label !== "Day open").every((s) => s.dash === "dashed"));
  assert.ok(ses.every((s) => s.y >= f.plot.y && s.y <= f.plot.y + f.plot.h));
  const off = buildFrame(input({ ...base, sessions: false }));
  assert.equal(off.overlays.filter(overlaysOf("session")).length, 0);
});

test("crosshair snaps to the nearest bar", () => {
  const bs = bars(100);
  const f = buildFrame(input({ bars: bs, crosshair: { x: 8 + 30.4 * 3.36, y: 100 } }));
  const ch: CrosshairFrame | null = f.crosshair;
  assert.ok(ch);
  assert.equal(ch.t, bs[30]!.t);
  assert.ok(Math.abs(ch.x - (8 + 30 * 3.36)) < 1e-9);
  assert.equal(ch.y, 100);
  assert.ok(Number.isFinite(ch.p));
});

test("one time->x model: candles, markers and axis labels agree across a hole", () => {
  const bs = holedBars();
  // the hole sits before the visible window
  const after = buildFrame(input({
    bars: bs,
    viewport: { anchorT: bs[60]!.t, barsInView: 30 },
    drawings: [{ type: "marker", t: bs[70]!.t, p: bs[70]!.c, side: "buy" }],
  }));
  const barW = after.plot.w / 30;
  // the hole before the window does not shift the visible candle range
  assert.equal(after.candles.length, 30);
  after.candles.forEach((c, j) => {
    assert.ok(Math.abs(c.x - (after.plot.x + j * barW)) < 1e-9);
    assert.equal(c.up, (60 + j) % 2 === 0); // packed cells are exactly bars 60..89
  });
  // a marker at a post-hole bar's t sits exactly on that candle
  const marks = after.overlays.filter(overlaysOf("marker"));
  assert.equal(marks.length, 1);
  assert.equal(marks[0]!.x, after.candles[10]!.x); // bar 70 = window cell 10
  // the time-axis label nearest that bar is within half a barW of the candle
  const cx = after.candles[14]!.x; // bar 74 opens just after a 15-minute boundary
  const near = Math.min(...after.axisX.map((l) => Math.abs(l.pos - cx)));
  assert.ok(near <= barW / 2, `nearest label ${near}px from the candle, barW ${barW}`);
  // with the hole inside the view the model still agrees
  const during = buildFrame(input({
    bars: bs,
    viewport: { anchorT: bs[15]!.t, barsInView: 30 },
    drawings: [{ type: "marker", t: bs[25]!.t, p: bs[25]!.c, side: "sell" }],
  }));
  const dm = during.overlays.filter(overlaysOf("marker"));
  assert.equal(dm.length, 1);
  assert.equal(dm[0]!.x, during.candles[10]!.x); // bar 25 = window cell 10, across the hole
});

test("log scale with a zero low and a negative close projects everything finitely", () => {
  const bs = bars(50);
  bs[10] = { t: bs[10]!.t, o: 0.5, h: 1, l: 0, c: 0.75 }; // a zero print
  bs[20] = { t: bs[20]!.t, o: -2, h: -1, l: -3, c: -2.5 }; // a negative glitch
  const f = buildFrame(input({ bars: bs, logScale: true }));
  assert.equal(f.candles.length, 50); // the pane falls back to linear: bad bars stay, finite
  for (const c of f.candles) {
    for (const y of [c.o, c.h, c.l, c.c]) assert.ok(Number.isFinite(y));
  }
  for (const s of f.series) {
    for (const p of s.points) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
  }
  for (const l of f.axisY) assert.ok(Number.isFinite(l.pos));
});

test("log mode skips projections that are not finite instead of emitting them", () => {
  const bs = bars(50);
  const f = buildFrame(input({
    bars: bs,
    logScale: true,
    drawings: [
      { type: "hline", price: -5 }, // log(-5) is NaN: dropped, not drawn
      { type: "zone", from: { t: bs[5]!.t, p: -5 }, to: { t: bs[10]!.t, p: 110 } },
      { type: "marker", t: bs[7]!.t, p: -5, side: "info" },
      { type: "marker", t: bs[7]!.t, p: 110, side: "info" },
    ],
  }));
  assert.equal(f.overlays.filter(overlaysOf("hline")).length, 0);
  assert.equal(f.overlays.filter(overlaysOf("zone")).length, 0);
  const m = f.overlays.filter(overlaysOf("marker"));
  assert.equal(m.length, 1); // only the finite-price marker survives
  assert.ok(Number.isFinite(m[0]!.x) && Number.isFinite(m[0]!.y));
  for (const c of f.candles) {
    for (const y of [c.o, c.h, c.l, c.c]) assert.ok(Number.isFinite(y));
  }
});

test("crosshair clamps to the edge bars in the margins", () => {
  const bs = bars(100);
  // right pad past the last candle snaps to the last bar
  const right = buildFrame(input({ bars: bs, crosshair: { x: 8 + 335, y: 100 } }));
  assert.ok(right.crosshair);
  assert.equal(right.crosshair!.t, bs[99]!.t);
  // blank left of bar 0 snaps to the first bar
  const left = buildFrame(input({
    bars: bs,
    viewport: { anchorT: bs[0]!.t - 5 * STEP, barsInView: 100 },
    crosshair: { x: 10, y: 100 },
  }));
  assert.ok(left.crosshair);
  assert.equal(left.crosshair!.t, bs[0]!.t);
});

test("comparisons and indicators take disjoint palette slots", () => {
  for (const theme of [THEMES.dark, THEMES.light]) {
    assert.ok(theme.palette.length >= 8);
    assert.equal(new Set(theme.palette).size, theme.palette.length);
  }
  const prim = bars(100);
  const values = prim.map(() => 110);
  const f = buildFrame(input({
    bars: prim,
    comparisons: ["ETH/USD", "EUR/USD", "SOL/USD"].map((symbol) => ({ symbol, bars: bars(100) })),
    indicators: [
      { spec: { kind: "sma", period: 20 }, values },
      { spec: { kind: "ema", period: 20 }, values },
      { spec: { kind: "bb", period: 20 }, values },
      { spec: { kind: "rsi", period: 14 }, values },
    ],
  }));
  const pal = THEMES.dark.palette;
  // comparisons take 1..3, price indicators 4.., sub-pane indicators continue the same range
  assert.deepEqual(f.series.map((s) => s.color), [pal[1], pal[2], pal[3], pal[4], pal[5], pal[6], pal[7]]);
  assert.equal(new Set(f.series.map((s) => s.color)).size, 7);
});

test("priceGutter is stable across a digit-group crossing, and gutterPx pins the plot", () => {
  const topping = (hi: number): Bar[] => [
    { t: T0, o: hi - 999, h: hi - 500, l: hi - 999, c: hi - 400 },
    { t: T0 + STEP, o: hi - 400, h: hi, l: hi - 450, c: hi - 100 },
  ];
  assert.equal(priceGutter(topping(99_999)), priceGutter(topping(100_000)));
  const pinned = buildFrame(input({ gutterPx: 70 }));
  assert.equal(pinned.plot.w, 400 - 8 - 70);
  const bs = bars(100);
  const computed = buildFrame(input({ bars: bs }));
  assert.equal(computed.plot.w, 400 - 8 - priceGutter(bs));
});

test("yRange is the displayed domain while priceRange stays the natural padded bounds", () => {
  const bs = bars(100); // trades 99..125.75
  const f = buildFrame(input({ bars: bs, yRange: { min: 95, max: 125.75 } }));
  // the candle whose high is the range max lands exactly at the plot top
  assert.ok(Math.abs(f.candles[99]!.h - f.plot.y) < 1e-9);
  // priceRange reports the natural padded bounds (99..125.75 at 5% pad), not yRange
  assert.ok(Math.abs(f.priceRange.min - 97.6625) < 1e-9);
  assert.ok(Math.abs(f.priceRange.max - 127.0875) < 1e-9);
  assert.deepEqual(f.priceRange, buildFrame(input({ bars: bs })).priceRange);
});

test("a candle outside the displayed domain is still emitted, with y outside the plot", () => {
  const bs = bars(100);
  const f = buildFrame(input({ bars: bs, yRange: { min: 110, max: 115 } }));
  assert.equal(f.candles.length, 100); // nothing dropped: the renderer clips
  assert.ok(f.candles[0]!.l > f.plot.y + f.plot.h); // bar 0 low (99) below the range floor
  assert.ok(f.candles[99]!.h < f.plot.y); // bar 99 high (125.75) above the range ceiling
  for (const c of f.candles) {
    for (const y of [c.o, c.h, c.l, c.c]) assert.ok(Number.isFinite(y));
  }
});

test("compare mode reports priceRange in percent space", () => {
  const prim: Bar[] = [
    { t: T0, o: 100, h: 100, l: 100, c: 100 },
    { t: T0 + STEP, o: 110, h: 110, l: 110, c: 110 },
  ];
  const f = buildFrame(input({ bars: prim, comparisons: [{ symbol: "ETH/USD", bars: prim }] }));
  // the scaled values are pct(base 100): 0 and 10, padded 5% of the 10 span
  assert.ok(Math.abs(f.priceRange.min - -0.5) < 1e-9);
  assert.ok(Math.abs(f.priceRange.max - 10.5) < 1e-9);
});

// --- anchored, beta-adjusted compare -----------------------------------------

/** Bars from a close path, one more close than returns; o/h/l collapse onto c. */
function closePath(start: number, returns: number[]): Bar[] {
  const closes = [start];
  for (const r of returns) closes.push(closes[closes.length - 1]! * (1 + r));
  return closes.map((c, i) => ({ t: T0 + i * STEP, o: c, h: c, l: c, c }));
}

const RETURNS = Array.from({ length: 60 }, (_, i) => (i % 3 === 0 ? 0.012 : i % 3 === 1 ? -0.007 : 0.004));

/** A distinct comparison shape; c moves 0.5 per bar from 50. */
function ethBars(n: number): Bar[] {
  return Array.from({ length: n }, (_, i) => {
    const base = 50 + i * 0.5;
    return { t: T0 + i * STEP, o: base, h: base + 0.5, l: base - 0.5, c: base + 0.2 };
  });
}

test("a pinned compare anchor makes the same bar report the same percent from any viewport", () => {
  const prim = bars(100);
  const eth = ethBars(100);
  const anchorT = prim[20]!.t;
  const frame = (vpAnchorT: number, barsInView: number, pinned?: number): ReturnType<typeof buildFrame> =>
    buildFrame(input({
      bars: prim,
      comparisons: [{ symbol: "ETH/USD", bars: eth }],
      compareAnchorT: pinned,
      viewport: { anchorT: vpAnchorT, barsInView },
    }));
  // both windows end on bar 99 but start decades of bars apart
  const wide = frame(prim[0]!.t, 100, anchorT);
  const narrow = frame(prim[50]!.t, 50, anchorT);
  assert.equal(wide.legend[1]!.changePct, narrow.legend[1]!.changePct);
  assert.ok(Math.abs(wide.legend[1]!.changePct! - ((eth[99]!.c / eth[20]!.c - 1) * 100)) < 1e-9);
  // the old scroll-anchored base would disagree; that is the friction being fixed
  const legacy = frame(prim[50]!.t, 50);
  assert.notEqual(legacy.legend[1]!.changePct, wide.legend[1]!.changePct);
});

test("at the anchor bar every line is exactly 0% and the anchor line is visible", () => {
  const prim = bars(100);
  const eth = ethBars(100);
  const anchorT = prim[30]!.t;
  const f = buildFrame(input({
    bars: prim,
    comparisons: [{ symbol: "ETH/USD", bars: eth }],
    compareAnchorT: anchorT,
    viewport: { anchorT: prim[0]!.t, barsInView: 31 }, // ends on the anchor bar
  }));
  assert.equal(f.legend[0]!.changePct, 0);
  assert.equal(f.legend[1]!.changePct, 0);
  const vlines = f.overlays.filter(overlaysOf("vline"));
  assert.equal(vlines.length, 1);
  assert.ok(Math.abs(vlines[0]!.x - f.candles[30]!.x) < 1e-9);
  assert.ok(vlines[0]!.label!.startsWith("since "));
});

test("the anchor line is drawn only while the anchor is on screen", () => {
  const prim = bars(200);
  const compare = { symbol: "ETH/USD", bars: bars(200) };
  const anchorT = prim[150]!.t;
  const off = buildFrame(input({
    bars: prim,
    comparisons: [compare],
    compareAnchorT: anchorT,
    viewport: { anchorT: prim[0]!.t, barsInView: 100 },
  }));
  assert.equal(off.overlays.filter(overlaysOf("vline")).length, 0);
  const on = buildFrame(input({
    bars: prim,
    comparisons: [compare],
    compareAnchorT: anchorT,
    viewport: { anchorT: prim[100]!.t, barsInView: 100 },
  }));
  assert.equal(on.overlays.filter(overlaysOf("vline")).length, 1);
});

test("an anchor on the first bar of a half-cell view is clamped to the plot edge", () => {
  const prim = bars(100);
  const compare = { symbol: "ETH/USD", bars: ethBars(100) };
  // left edge lands mid-bar, so the first visible bar's x is left of plot.x
  const f = buildFrame(input({
    bars: prim,
    comparisons: [compare],
    compareAnchorT: prim[10]!.t,
    viewport: { anchorT: prim[10]!.t + 30, barsInView: 20 },
  }));
  const vlines = f.overlays.filter(overlaysOf("vline"));
  assert.equal(vlines.length, 1);
  assert.equal(vlines[0]!.x, f.plot.x);
});

test("beta mode plots excess returns and states the beta in the legend", () => {
  const prim = closePath(100, RETURNS);
  const comp = closePath(50, RETURNS.map((r) => 2 * r));
  const anchorT = prim[40]!.t;
  const f = buildFrame(input({
    bars: prim,
    comparisons: [{ symbol: "ETH/USD", bars: comp }],
    compareMode: "beta",
    compareAnchorT: anchorT,
  }));
  const last = comp[comp.length - 1]!;
  const rp = (prim[prim.length - 1]!.c / prim[40]!.c - 1) * 100;
  const rs = (last.c / comp[40]!.c - 1) * 100;
  assert.ok(Math.abs(f.legend[1]!.beta! - 2) < 1e-9);
  assert.ok(Math.abs(f.legend[0]!.changePct! - rp) < 1e-9, "the primary stays a raw percent line");
  assert.ok(Math.abs(f.legend[1]!.changePct! - (rs - 2 * rp)) < 1e-9, "the comparison plots excess");
  assert.ok(Math.abs(f.series[0]!.changePct! - (rs - 2 * rp)) < 1e-9);
});

test("beta falls back to 1 and says n/a when the primary is flat", () => {
  const prim = closePath(100, RETURNS.map(() => 0));
  const comp = closePath(50, RETURNS.map((r) => 2 * r));
  const f = buildFrame(input({
    bars: prim,
    comparisons: [{ symbol: "ETH/USD", bars: comp }],
    compareMode: "beta",
    compareAnchorT: prim[40]!.t,
  }));
  assert.equal(f.legend[1]!.beta, null);
  const last = comp[comp.length - 1]!;
  const rs = (last.c / comp[40]!.c - 1) * 100;
  assert.ok(Math.abs(f.legend[1]!.changePct! - rs) < 1e-9); // beta 1: raw percent of the comparison
});

test("an anchor that predates a comparison buffer is disclosed, not hidden", () => {
  const prim = bars(100);
  const later = ethBars(100).map((b) => ({ ...b, t: b.t + 100 * STEP }));
  const f = buildFrame(input({
    bars: prim,
    comparisons: [{ symbol: "ETH/USD", bars: later }],
    compareAnchorT: prim[0]!.t,
    viewport: { anchorT: prim[50]!.t, barsInView: 50 },
  }));
  assert.equal(f.legend[1]!.note, "anchor before data");
});

