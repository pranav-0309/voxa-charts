import assert from "node:assert/strict";
import { test } from "node:test";

import { THEMES } from "../core/colors.ts";
import type { CandleFrame, Frame, LegendItem, OverlayFrame, SeriesFrame } from "../core/frame-types.ts";
import { drawFrame } from "./canvas.ts";

// Recording fake 2D context: every call is logged with the style state at the
// time of the call, so assertions can be behavioural (which batch used which
// colour) instead of snapshots.

interface Recorded {
  name: string;
  args: unknown[];
  fillStyle: unknown;
  strokeStyle: unknown;
  globalAlpha: number;
  lineWidth: number;
  font: string;
  lineDash: number[];
}

class FakeCtx {
  readonly calls: Recorded[] = [];
  fillStyle: unknown = "#000";
  strokeStyle: unknown = "#000";
  lineWidth = 1;
  font = "10px sans-serif";
  globalAlpha = 1;
  textAlign = "start";
  textBaseline = "alphabetic";
  lineCap = "butt";
  private dash: number[] = [];

  private rec(name: string, ...args: unknown[]): void {
    this.calls.push({
      name,
      args,
      fillStyle: this.fillStyle,
      strokeStyle: this.strokeStyle,
      globalAlpha: this.globalAlpha,
      lineWidth: this.lineWidth,
      font: this.font,
      lineDash: [...this.dash],
    });
  }

  setTransform(...args: unknown[]): void { this.rec("setTransform", ...args); }
  fillRect(...args: unknown[]): void { this.rec("fillRect", ...args); }
  beginPath(): void { this.rec("beginPath"); }
  moveTo(...args: unknown[]): void { this.rec("moveTo", ...args); }
  lineTo(...args: unknown[]): void { this.rec("lineTo", ...args); }
  closePath(): void { this.rec("closePath"); }
  arc(...args: unknown[]): void { this.rec("arc", ...args); }
  stroke(): void { this.rec("stroke"); }
  fill(): void { this.rec("fill"); }
  save(): void { this.rec("save"); }
  restore(): void { this.rec("restore"); }
  clip(): void { this.rec("clip"); }
  setLineDash(segments: number[]): void { this.dash = [...segments]; this.rec("setLineDash", segments); }
  measureText(text: string): { width: number } { this.rec("measureText", text); return { width: text.length * 6 }; }
  fillText(...args: unknown[]): void { this.rec("fillText", ...args); }

  /** Path batches: the segments recorded since the previous draw call. */
  pathBatches(): { draw: Recorded; moves: Recorded[]; lines: Recorded[]; arcs: Recorded[] }[] {
    const out: { draw: Recorded; moves: Recorded[]; lines: Recorded[]; arcs: Recorded[] }[] = [];
    let moves: Recorded[] = [];
    let lines: Recorded[] = [];
    let arcs: Recorded[] = [];
    for (const c of this.calls) {
      if (c.name === "moveTo") moves.push(c);
      else if (c.name === "lineTo") lines.push(c);
      else if (c.name === "arc") arcs.push(c);
      else if (c.name === "stroke" || c.name === "fill") {
        out.push({ draw: c, moves, lines, arcs });
        moves = [];
        lines = [];
        arcs = [];
      } else if (c.name === "clip" || c.name === "beginPath") {
        moves = [];
        lines = [];
        arcs = [];
      }
    }
    return out;
  }
}

function asCtx(fake: FakeCtx): CanvasRenderingContext2D {
  return fake as unknown as CanvasRenderingContext2D;
}

function baseFrame(over: Partial<Frame> = {}): Frame {
  const plot = { x: 8, y: 8, w: 320, h: 250 };
  return {
    w: 400,
    h: 300,
    dpr: 1,
    colors: THEMES.dark,
    plot,
    panes: [{ rect: plot, kind: "price", axisY: [] }],
    candles: [],
    series: [],
    overlays: [],
    priceRange: { min: 0, max: 1 },
    axisY: [],
    axisX: [],
    legend: [],
    crosshair: null,
    ...over,
  };
}

test("empty frame does not throw and still draws background, pane border and axes", () => {
  const fake = new FakeCtx();
  const frame = baseFrame({ axisY: [{ pos: 100, label: "100" }], axisX: [{ pos: 50, label: "12:00" }] });
  assert.doesNotThrow(() => drawFrame(asCtx(fake), frame));

  const bg = fake.calls.find((c) => c.name === "fillRect");
  assert.ok(bg, "background is filled");
  assert.deepEqual(bg.args, [0, 0, 400, 300]);
  assert.equal(bg.fillStyle, THEMES.dark.background);

  // pane border stroked in the axis color
  assert.ok(fake.calls.some((c) => c.name === "stroke" && c.strokeStyle === THEMES.dark.axis));
  // axis labels drawn as text
  const texts = fake.calls.filter((c) => c.name === "fillText").map((c) => c.args[0]);
  assert.ok(texts.includes("100"), "y label drawn");
  assert.ok(texts.includes("12:00"), "x label drawn");
});

test("candles batch into one path per up/down color for wicks and bodies", () => {
  const fake = new FakeCtx();
  const candles: CandleFrame[] = [
    { x: 10, w: 5, o: 100, h: 80, l: 120, c: 90, up: true },
    { x: 20, w: 5, o: 105, h: 85, l: 115, c: 95, up: true },
    { x: 30, w: 5, o: 90, h: 70, l: 130, c: 120, up: false },
    { x: 40, w: 5, o: 85, h: 75, l: 125, c: 118, up: false },
  ];
  drawFrame(asCtx(fake), baseFrame({ candles }));

  const batches = fake.pathBatches();
  // the last-price tag also fills in up/down; its rounded rect is the batch with arcs
  const bodyBatches = batches.filter(
    (b) => b.draw.name === "fill" && b.arcs.length === 0
      && (b.draw.fillStyle === THEMES.dark.up || b.draw.fillStyle === THEMES.dark.down),
  );
  assert.equal(bodyBatches.length, 2, "exactly one body path per color");
  assert.equal(bodyBatches[0]?.draw.fillStyle, THEMES.dark.up);
  assert.equal(bodyBatches[1]?.draw.fillStyle, THEMES.dark.down);

  const wickBatches = batches.filter(
    (b) => b.draw.name === "stroke" && (b.draw.strokeStyle === THEMES.dark.up || b.draw.strokeStyle === THEMES.dark.down),
  );
  assert.equal(wickBatches.length, 2, "exactly one wick path per color");
  for (const wb of wickBatches) {
    assert.equal(wb.moves.length, 2, "two wicks per batch");
    // wick tops are the candle highs, bottoms the lows (projected y)
    const lows = wb.draw.strokeStyle === THEMES.dark.up ? [115, 120] : [125, 130];
    assert.deepEqual(wb.lines.map((l) => l.args[1]).sort((a, b) => Number(a) - Number(b)), lows);
  }
});

test("dpr 2 sets the transform exactly once and fills the CSS-pixel background", () => {
  const fake = new FakeCtx();
  drawFrame(asCtx(fake), baseFrame({ dpr: 2 }));

  const transforms = fake.calls.filter((c) => c.name === "setTransform");
  assert.equal(transforms.length, 1, "setTransform called exactly once");
  assert.deepEqual(transforms[0]?.args, [2, 0, 0, 2, 0, 0]);

  const bg = fake.calls.find((c) => c.name === "fillRect");
  assert.deepEqual(bg?.args, [0, 0, 400, 300], "background covers frame.w x frame.h in CSS px");
  assert.equal(bg?.fillStyle, THEMES.dark.background);
});

test("every overlay kind draws without throwing and paints its rect or line", () => {
  const cases: { overlay: OverlayFrame; check: (fake: FakeCtx) => void }[] = [
    {
      overlay: { kind: "gap", rect: { x: 60, y: 8, w: 24, h: 100 }, count: 3, loud: true },
      check: (f) => {
        assert.ok(f.calls.some((c) => c.name === "stroke" && c.strokeStyle === THEMES.dark.gapLoud), "loud hatch");
        const texts = f.calls.filter((c) => c.name === "fillText").map((c) => c.args[0]);
        assert.ok(texts.includes("3"), "gap count labelled");
      },
    },
    {
      overlay: { kind: "gap", rect: { x: 60, y: 8, w: 24, h: 100 }, count: 0, loud: false },
      check: (f) => {
        assert.ok(f.calls.some((c) => c.name === "stroke" && c.strokeStyle === THEMES.dark.gapQuiet), "quiet hatch");
        assert.ok(!f.calls.some((c) => c.name === "fillText"), "no label when count is 0");
      },
    },
    {
      overlay: { kind: "stale", rect: { x: 200, y: 8, w: 50, h: 100 } },
      check: (f) => {
        const fill = f.calls.find((c) => c.name === "fillRect" && c.fillStyle === THEMES.dark.stale);
        assert.deepEqual(fill?.args, [200, 8, 50, 100]);
        assert.ok((fill?.globalAlpha ?? 1) < 1, "stale strip is translucent");
      },
    },
    {
      overlay: { kind: "flash", rect: { x: 30, y: 8, w: 5, h: 100 } },
      check: (f) => {
        const fill = f.calls.find((c) => c.name === "fillRect" && c.fillStyle === THEMES.dark.flash);
        assert.deepEqual(fill?.args, [30, 8, 5, 100]);
        assert.ok((fill?.globalAlpha ?? 1) < 1, "flash is translucent");
      },
    },
    {
      overlay: { kind: "hline", y: 42, color: "#fff", width: 1, dash: "solid", label: "entry" },
      check: (f) => {
        assert.ok(f.calls.some((c) => c.name === "stroke" && c.strokeStyle === "#fff"), "hline stroked");
        const texts = f.calls.filter((c) => c.name === "fillText").map((c) => c.args[0]);
        assert.ok(texts.includes("entry"), "hline label drawn");
      },
    },
    {
      overlay: { kind: "session", y: 64, color: THEMES.dark.session, label: "PDH", dash: "dashed" },
      check: (f) => {
        const stroke = f.calls.find((c) => c.name === "stroke" && c.strokeStyle === THEMES.dark.session);
        assert.ok(stroke, "session line stroked");
        const batch = f.pathBatches().find((b) => b.draw === stroke);
        assert.deepEqual(batch?.moves.map((m) => m.args[1]).every((y) => y === batch?.moves[0]?.args[1]), true, "horizontal line");
        assert.ok(
          f.calls.some((c) => c.name === "setLineDash" && (c.args[0] as number[]).length === 2),
          "session line is dashed",
        );
      },
    },
    {
      overlay: { kind: "zone", rect: { x: 10, y: 20, w: 80, h: 30 }, fill: "#123456", stroke: "#654321", label: "supply", dash: "dashed" },
      check: (f) => {
        const fill = f.calls.find((c) => c.name === "fillRect" && c.fillStyle === "#123456");
        assert.deepEqual(fill?.args, [10, 20, 80, 30]);
        assert.ok(f.calls.some((c) => c.name === "stroke" && c.strokeStyle === "#654321"), "zone border");
        const texts = f.calls.filter((c) => c.name === "fillText").map((c) => c.args[0]);
        assert.ok(texts.includes("supply"), "zone label drawn");
      },
    },
    {
      overlay: { kind: "marker", x: 50, y: 90, side: "buy", color: "#0f0", label: "buy" },
      check: (f) => {
        assert.ok(f.calls.some((c) => c.name === "fill" && c.fillStyle === "#0f0"), "marker filled");
        const texts = f.calls.filter((c) => c.name === "fillText").map((c) => c.args[0]);
        assert.ok(texts.includes("buy"), "marker label drawn");
      },
    },
    {
      overlay: { kind: "marker", x: 50, y: 90, side: "sell", color: "#f00" },
      check: (f) => assert.ok(f.calls.some((c) => c.name === "fill" && c.fillStyle === "#f00")),
    },
    {
      overlay: { kind: "marker", x: 50, y: 90, side: "info", color: "#00f" },
      check: (f) => assert.ok(f.calls.some((c) => c.name === "fill" && c.fillStyle === "#00f")),
    },
  ];

  for (const { overlay, check } of cases) {
    const fake = new FakeCtx();
    assert.doesNotThrow(() => drawFrame(asCtx(fake), baseFrame({ overlays: [overlay] })), `${overlay.kind} draws`);
    check(fake);
  }
});

test("gap count pill renders at the plot top even for a 2px band; zero-count gaps stay unlabelled", () => {
  const fake = new FakeCtx();
  const gap: OverlayFrame = { kind: "gap", rect: { x: 60, y: 8, w: 2, h: 100 }, count: 3, loud: true };
  assert.doesNotThrow(() => drawFrame(asCtx(fake), baseFrame({ overlays: [gap] })));

  const label = fake.calls.find((c) => c.name === "fillText" && c.args[0] === "3");
  assert.ok(label, "narrow band still gets its count label");
  assert.equal(label.args[2], 8 + 4 + 7, "pill text sits at the top of the price plot (plot.y + 4)");
  assert.equal(label.fillStyle, THEMES.dark.text, "count drawn in the text color, not muted");
  const pill = fake.calls.find((c) => c.name === "fill" && c.fillStyle === THEMES.dark.surface);
  assert.ok(pill, "pill background filled in the surface color");
  assert.ok((pill.globalAlpha ?? 1) < 1, "pill is slightly translucent");
  assert.ok(fake.calls.some((c) => c.name === "stroke" && c.strokeStyle === THEMES.dark.gapLoud), "pill border in the gap color");

  const empty = new FakeCtx();
  drawFrame(asCtx(empty), baseFrame({
    overlays: [{ kind: "gap", rect: { x: 60, y: 8, w: 2, h: 100 }, count: 0, loud: true }],
  }));
  assert.ok(!empty.calls.some((c) => c.name === "fillText"), "no pill for a zero-count gap");
});

test("series lines break (multiple moveTo) across x gaps larger than 2x the modal delta", () => {
  const fake = new FakeCtx();
  const series: SeriesFrame[] = [{
    pane: 0,
    kind: "line",
    points: [
      { x: 10, y: 50 },
      { x: 20, y: 55 },
      { x: 30, y: 60 },
      { x: 130, y: 40 }, // 10x modal gap: no interpolation across it
      { x: 140, y: 45 },
      { x: 135, y: 42 }, // x goes backwards: new segment again
    ],
    color: "#2962ff",
    width: 1.5,
  }];
  drawFrame(asCtx(fake), baseFrame({ series }));

  const batch = fake.pathBatches().find((b) => b.draw.name === "stroke" && b.draw.strokeStyle === "#2962ff");
  assert.ok(batch, "series stroke batch exists");
  assert.ok(batch.moves.length > 1, "line is broken into segments");
  assert.equal(batch.moves.length, 3, "one moveTo per segment start (gap + backwards x)");
  assert.equal(batch.lines.length, 3, "no lineTo across the break");
});

test("crosshair draws a vertical and a horizontal dashed line plus a dot", () => {
  const fake = new FakeCtx();
  drawFrame(asCtx(fake), baseFrame({ crosshair: { x: 100, y: 50, t: 0, p: 0 } }));

  const stroke = fake.calls.find((c) => c.name === "stroke" && c.strokeStyle === THEMES.dark.crosshair);
  assert.ok(stroke, "crosshair stroked");
  const batch = fake.pathBatches().find((b) => b.draw === stroke);
  assert.ok(batch, "crosshair batch");
  assert.ok(
    batch.moves.some((m, i) => batch.lines[i]?.args[0] === m.args[0] && batch.lines[i]?.args[1] !== m.args[1]),
    "vertical segment",
  );
  assert.ok(
    batch.moves.some((m, i) => batch.lines[i]?.args[1] === m.args[1] && batch.lines[i]?.args[0] !== m.args[0]),
    "horizontal segment",
  );
  assert.ok(fake.calls.some((c) => c.name === "arc"), "dot at the intersection");
  assert.ok(
    fake.calls.some((c) => c.name === "setLineDash" && (c.args[0] as number[]).length > 0),
    "crosshair is dashed",
  );
});

test("a candle far outside the plot draws clipped instead of over the gutter", () => {
  const fake = new FakeCtx();
  const candles: CandleFrame[] = [
    // an eased y domain can park a whole candle off-screen mid-glide
    { x: 10, w: 5, o: -4100, h: -5000, l: -3000, c: -4000, up: true },
    { x: 20, w: 5, o: 900, h: 1200, l: 800, c: 1000, up: false },
  ];
  assert.doesNotThrow(() => drawFrame(asCtx(fake), baseFrame({ candles })));
  // the grid clips once per pane; the candle block adds its own clip to the plot
  assert.ok(fake.calls.filter((c) => c.name === "clip").length >= 2, "candles are clipped to the plot");
});

test("vline draws one dashed vertical at its x with a near-top label", () => {
  const fake = new FakeCtx();
  const overlay: OverlayFrame = { kind: "vline", x: 120, color: THEMES.dark.textMuted, label: "since Mar 3 '26" };
  drawFrame(asCtx(fake), baseFrame({ overlays: [overlay] }));

  const stroke = fake.calls.find(
    (c) => c.name === "stroke" && c.strokeStyle === THEMES.dark.textMuted && c.lineDash.length === 2,
  );
  assert.ok(stroke, "vline stroked with a dash pattern");
  const batch = fake.pathBatches().find((b) => b.draw === stroke)!;
  assert.equal(batch.moves.length, 1, "one vertical segment");
  assert.equal(batch.moves[0]!.args[0], batch.lines[0]!.args[0], "vertical: same x");
  assert.ok(Number(batch.moves[0]!.args[1]) < Number(batch.lines[0]!.args[1]), "top to bottom");
  const label = fake.calls.find((c) => c.name === "fillText");
  assert.equal(label?.args[0], "since Mar 3 '26");
  assert.equal(label?.args[2], 8 + 250 - 8, "label sits just above the plot bottom, clear of the legend");
});

test("legend shows the beta estimate and the anchor note, or n/a when the overlap is short", () => {
  const legend = (beta: number | null): LegendItem[] => [
    { symbol: "ETH/USD", color: "#f80", last: 3120.4, changePct: 12.4, primary: false, beta, note: "anchor before data" },
  ];
  const withBeta = new FakeCtx();
  drawFrame(asCtx(withBeta), baseFrame({ legend: legend(1.42) }));
  const text = withBeta.calls.filter((c) => c.name === "fillText").map((c) => String(c.args[0])).join(" | ");
  assert.ok(text.includes("β 1.42"), "beta is stated");
  assert.ok(text.includes("anchor before data"), "the anchor note is stated");

  const noBeta = new FakeCtx();
  drawFrame(asCtx(noBeta), baseFrame({ legend: legend(null) }));
  const flat = noBeta.calls.filter((c) => c.name === "fillText").map((c) => String(c.args[0])).join(" | ");
  assert.ok(flat.includes("β n/a"), "an unavailable beta is disclosed, not hidden");
});

