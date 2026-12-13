// createChart tests against a fake DOM: a recording canvas context, fake
// ResizeObserver / matchMedia / RAF globals, and a fake container. buildFrame
// and drawFrame run for real — the fake context only records that drawing
// happened (and survives every canvas call the renderer makes).
import assert from "node:assert/strict";
import { test } from "node:test";
import { THEMES } from "../core/colors.ts";
import { priceGutter } from "../core/frame.ts";
import type { Bar, Drawing, View } from "../core/types.ts";
import { createChart, type Chart } from "./createChart.ts";

type AnyFn = (...args: any[]) => any;

interface CtxOp {
  method: string;
  fillStyle: string;
  args: unknown[];
}

function makeCtx(): { ctx: any; ops: CtxOp[] } {
  const ops: CtxOp[] = [];
  const props: Record<string, unknown> = { fillStyle: "#000000" };
  const recorded = new Set(["fillRect", "strokeRect", "fillText", "strokeText", "clearRect"]);
  const ctx = new Proxy(
    {},
    {
      get(_target, prop): unknown {
        if (typeof prop !== "string") return undefined;
        if (prop === "measureText") return () => ({ width: 12 });
        if (prop in props) return props[prop];
        return (...args: unknown[]) => {
          if (recorded.has(prop)) {
            ops.push({ method: prop, fillStyle: String(props["fillStyle"]), args });
          }
          return undefined;
        };
      },
      set(_target, prop, value): boolean {
        props[String(prop)] = value;
        return true;
      },
    },
  );
  return { ctx, ops };
}

function makeCanvas(ctxOk: boolean): any {
  const { ctx, ops } = makeCtx();
  const listeners = new Map<string, Set<AnyFn>>();
  const canvas: any = {
    width: 300,
    height: 150,
    style: {} as Record<string, string>,
    addCount: 0,
    removeCount: 0,
    ops,
    parent: null,
    getContext(kind: string): unknown {
      return kind === "2d" && ctxOk ? ctx : null;
    },
    getBoundingClientRect: () => ({ width: 400, height: 300, top: 0, left: 0, right: 400, bottom: 300 }),
    addEventListener(type: string, fn: AnyFn): void {
      canvas.addCount++;
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: AnyFn): void {
      canvas.removeCount++;
      listeners.get(type)?.delete(fn);
    },
    setPointerCapture(): void {},
    releasePointerCapture(): void {},
    hasPointerCapture: () => false,
    toDataURL: (type?: string) => (type === "image/png" ? "data:image/png;base64,AAAA" : "data:,"),
    remove(): void {
      canvas.parent?.removeChild(canvas);
    },
  };
  return canvas;
}

function makeContainer(opts: { w?: number; h?: number; ctxOk?: boolean } = {}): {
  container: any;
  canvases: any[];
  children: any[];
} {
  const w = opts.w ?? 400;
  const h = opts.h ?? 300;
  const canvases: any[] = [];
  const children: any[] = [];
  const doc: any = {
    defaultView: null as any,
    createElement(tag: string): any {
      assert.equal(tag, "canvas");
      const canvas = makeCanvas(opts.ctxOk !== false);
      canvases.push(canvas);
      return canvas;
    },
  };
  const container: any = {
    clientWidth: w,
    clientHeight: h,
    ownerDocument: doc,
    getBoundingClientRect: () => ({ width: w, height: h, top: 0, left: 0, right: w, bottom: h }),
    appendChild(child: any): any {
      children.push(child);
      child.parent = container;
      return child;
    },
    removeChild(child: any): any {
      const i = children.indexOf(child);
      if (i >= 0) children.splice(i, 1);
      child.parent = null;
      return child;
    },
  };
  doc.defaultView = g;
  return { container, canvases, children };
}

// --- global stubs (createChart only touches these through platform/*) ---

const g = globalThis as any;
const rafPending = new Map<number, AnyFn>();
let rafSeq = 1;
g.requestAnimationFrame = (cb: AnyFn): number => {
  const id = rafSeq++;
  rafPending.set(id, cb);
  return id;
};
g.cancelAnimationFrame = (id: number): void => {
  rafPending.delete(id);
};
function flushRaf(): void {
  const callbacks = [...rafPending.values()];
  rafPending.clear();
  for (const cb of callbacks) cb(Date.now());
}

// Settle: run frames until the eased y scale goes quiet (a glide re-arms RAF).
function flushAll(): void {
  for (let i = 0; i < 300 && rafPending.size > 0; i++) flushRaf();
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const mediaLists: { adds: number; removes: number }[] = [];
g.matchMedia = (): any => {
  const rec = { adds: 0, removes: 0 };
  mediaLists.push(rec);
  return {
    matches: false,
    media: "",
    addEventListener: () => {
      rec.adds++;
    },
    removeEventListener: () => {
      rec.removes++;
    },
    addListener: () => {
      rec.adds++;
    },
    removeListener: () => {
      rec.removes++;
    },
  };
};

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  disconnected = false;
  constructor(_cb: AnyFn) {
    FakeResizeObserver.instances.push(this);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    this.disconnected = true;
  }
}
g.ResizeObserver = FakeResizeObserver;
g.devicePixelRatio = 1;
g.window = g;
g.document = { createElement: () => null, defaultView: g, documentElement: {} };

// --- helpers ---

const T0 = 1_700_000_000;

function seed(count: number, stepSec: number, startT = T0, base = 100): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < count; i++) {
    const p = base + (i % 7) * 0.5;
    bars.push({ t: startT + i * stepSec, o: p, h: p + 1, l: p - 1, c: p + 0.25, v: 10 + i });
  }
  return bars;
}

function assertView(actual: View, expected: View): void {
  assert.ok(Math.abs(actual.from - expected.from) < 1e-6, `from ${actual.from} != ${expected.from}`);
  assert.ok(Math.abs(actual.to - expected.to) < 1e-6, `to ${actual.to} != ${expected.to}`);
}

// The zone's fillRect is the one recorded op tagged with a caller-chosen fill
// color; its x/w track plot.w exactly (any gutter move resizes them).
const ZONE_FILL = "#010203";

function zoneXW(ops: CtxOp[]): { x: number; w: number } {
  const found = ops.filter((op) => op.method === "fillRect" && op.fillStyle === ZONE_FILL).at(-1);
  assert.ok(found, "expected the zone fill rect in the recorded draw");
  const [x, , w] = found.args as [number, number, number, number];
  return { x, w };
}

// Y-axis price labels are the right-most textMuted fillText (drawn at
// plot.x + plot.w + 6); time labels end at plot.x + plot.w at most.
function axisLabelX(ops: CtxOp[]): number {
  const xs = ops
    .filter((op) => op.method === "fillText" && op.fillStyle === THEMES.dark.textMuted)
    .map((op) => op.args[1] as number);
  assert.ok(xs.length > 0, "expected y-axis labels in the recorded draw");
  return Math.max(...xs);
}

// Y positions of every recorded textMuted label (price + time axis), rounded
// to 0.01 to kill float noise, ascending.
function labelYs(ops: CtxOp[]): number[] {
  return ops
    .filter((op) => op.method === "fillText" && op.fillStyle === THEMES.dark.textMuted)
    .map((op) => Math.round((op.args[2] as number) * 100) / 100)
    .sort((a, b) => a - b);
}

// --- tests ---

test("createChart rejects a zero-height container and a null 2d context", () => {
  const zero = makeContainer({ h: 0 });
  assert.throws(() => createChart(zero.container), {
    message: "voxa-charts: container needs a non-zero height",
  });
  assert.equal(zero.canvases.length, 0); // nothing created before validation
  const noCtx = makeContainer({ ctxOk: false });
  assert.throws(() => createChart(noCtx.container), {
    message: "voxa-charts: canvas 2d context unavailable (jsdom/Node?)",
  });
  assert.equal(noCtx.children.length, 0); // a failed construction leaves no canvas
});

test("createChart renders after one RAF flush and fits the viewport", () => {
  const { container, canvases } = makeContainer();
  const chart: Chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  flushRaf();
  assert.ok(canvases[0].ops.some((op: CtxOp) => op.method === "fillRect"), "expected a background fill");
  assert.ok(chart.stats.barsInView > 0);
  chart.destroy();
});

test("setSeries with the same timeframe keeps the view (reconnect does not jump)", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  chart.setView({ from: T0 + 6000, to: T0 + 12000 });
  const before = chart.getView();
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(180, 60) });
  assertView(chart.getView(), before);
  chart.destroy();
});

test("a timeframe switch keeps the right edge and opens on at least 60 bars", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  chart.setView({ from: T0 + 3600, to: T0 + 10800 }); // exactly 2h wide
  const before = chart.getView();
  assert.equal(chart.stats.barsInView, 120);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1h", bars: seed(100, 3600) });
  assert.equal(chart.stats.barsInView, 60, "a coarse tf opens on a readable trend, not 2 candles");
  const after = chart.getView();
  assert.ok(Math.abs(after.to - before.to) < 1e-6, "the moment at the right edge is kept");
  assert.ok(Math.abs(after.to - after.from - 60 * 3600) < 1e-6, "60 hourly bars wide");
  // 1d with a buffer that reaches back far enough for the 60-day window
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1d", bars: seed(400, 86_400, T0 - 200 * 86_400) });
  assert.equal(chart.stats.barsInView, 60, "1d opens on 60 days, not one candle");
  // 1m only pages recent bars; a switch from a deep 1d view must land on that
  // buffer's live edge, not on a blank pre-buffer view.
  chart.setView({ from: T0, to: T0 + 7200 }); // deep in the past for the next 1m series
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60, T0 + 200_000) });
  assert.ok(chart.getView().to > T0 + 200_120, "a later buffer falls back to its live edge");
  chart.destroy();
});

test("pushUpdate revises the open bar, counts duplicates, and flashes out-of-order revisions", () => {
  const { container, canvases } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(50, 60) });
  const openT = T0 + 49 * 60;
  chart.pushUpdate({ t: openT + 30, price: 123.5 }); // buckets onto the open bar
  assert.equal(chart.stats.duplicates, 0);
  chart.pushUpdate({ t: openT + 30, price: 123.5 }); // value-identical resend
  assert.equal(chart.stats.duplicates, 1);
  // older in-buffer bar corrected: out-of-order + revision + a 600ms flash
  chart.pushUpdate({ t: T0 + 10 * 60, o: 100, h: 130, l: 90, c: 120 });
  assert.equal(chart.stats.outOfOrder, 1);
  assert.equal(chart.stats.revisions, 1);
  flushRaf();
  const flashColor = THEMES.dark.flash;
  assert.ok(
    canvases[0].ops.some((op: CtxOp) => op.method === "fillRect" && op.fillStyle === flashColor),
    "expected a revision flash fill",
  );
  chart.destroy();
});

test("a new bar after a 3-minute hole increments gaps", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(50, 60) });
  assert.equal(chart.stats.gaps, 0);
  chart.pushUpdate({ t: T0 + 49 * 60 + 180, price: 101 }); // 3 minutes past the open bar
  assert.equal(chart.stats.gaps, 1);
  chart.destroy();
});

test("addComparison caps at 3 and removeComparison frees a slot", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  const bars = seed(30, 60);
  chart.addComparison({ symbol: "ETH/USD", bars });
  chart.addComparison({ symbol: "EUR/USD", bars });
  chart.addComparison({ symbol: "SOL/USD", bars });
  chart.addComparison({ symbol: "ETH/USD", bars }); // replace, not a fourth symbol
  assert.throws(() => chart.addComparison({ symbol: "BTC/USD", bars }), {
    message: "addComparison: symbol must differ from the primary",
  });
  assert.throws(() => chart.addComparison({ symbol: "XRP/USD", bars }), {
    message: "addComparison: max 3 comparisons",
  });
  chart.removeComparison("ETH/USD");
  chart.addComparison({ symbol: "XRP/USD", bars }); // room again
  chart.destroy();
});

test("pushUpdate targets a comparison line when passed its symbol", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  const bars = seed(50, 60);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars });
  chart.addComparison({ symbol: "ETH/USD", bars });

  const openT = bars[49]!.t;
  chart.pushUpdate({ t: openT + 30, price: bars[49]!.c }, "ETH/USD"); // value-identical
  assert.equal(chart.stats.duplicates, 1, "the comparison must use the core update rules");

  const old = bars[10]!;
  chart.pushUpdate({ t: old.t, o: old.o, h: old.h + 2, l: old.l, c: old.c + 1 }, "ETH/USD");
  assert.equal(chart.stats.outOfOrder, 1);
  assert.equal(chart.stats.revisions, 1);

  assert.throws(
    () => chart.pushUpdate({ t: openT, price: 1 }, "XRP/USD"),
    { message: "pushUpdate: XRP/USD is not on the chart; add it with addComparison first" },
  );
  chart.destroy();
});

test("live growth is capped without moving the right-edge view", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  const bars = seed(20_000, 60);
  bars[0] = { ...bars[0]!, t: T0 - 4 * 60 }; // one 4-bar hole at the left edge
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars });
  assert.equal(chart.stats.gaps, 1);
  const before = chart.getView();

  chart.pushUpdate({ t: T0 + 20_000 * 60, price: 100 }); // 20,001 bars: trim the oldest
  assert.equal(chart.stats.gaps, 0, "the oldest bar (and its gap) was trimmed");
  // auto-follow advances the view exactly one step; the trim of the off-screen
  // left edge must add no further jump
  assertView(chart.getView(), { from: before.from + 60, to: before.to + 60 });
  chart.destroy();
});

test("the live cap leaves a zoomed-out view untouched", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  const bars = seed(20_000, 60);
  bars[0] = { ...bars[0]!, t: T0 - 4 * 60 };
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars });
  chart.setView({ from: T0 - 4 * 60, to: T0 + 20_000 * 60 });
  const before = chart.getView();

  chart.pushUpdate({ t: T0 + 20_000 * 60, price: 100 });
  assert.equal(chart.stats.gaps, 1, "a zoomed-out view must not lose old bars");
  // the zoomed-out view still shows the live edge, so auto-follow advances it
  // exactly one step; the cap must add no further jump
  assertView(chart.getView(), { from: before.from + 60, to: before.to + 60 });
  chart.destroy();
});

test("one live tick after a 25k historical load does not mass-delete history", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  const bars = seed(25_000, 60);
  // A real hole ten bars into the loaded history: a mass trim would erase it.
  for (let i = 10; i < bars.length; i++) {
    bars[i] = { ...bars[i]!, t: bars[i]!.t + 4 * 60 };
  }
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars });
  assert.equal(chart.stats.gaps, 1);
  const before = chart.getView();

  chart.pushUpdate({ t: bars[bars.length - 1]!.t + 60, price: 100 });
  assert.equal(chart.stats.gaps, 1, "one live append must not delete the loaded gap");
  // auto-follow advances the view exactly one step; nothing more
  assertView(chart.getView(), { from: before.from + 60, to: before.to + 60 });
  chart.destroy();
});

test("prependHistory resets the live budget so one tick cannot delete the page", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(10_000, 60) });
  // Fill the live budget to the cap: the old bug made prependHistory inherit it.
  for (let i = 0; i < 10_000; i++) {
    chart.pushUpdate({ t: T0 + (10_000 + i) * 60, price: 100 });
  }
  const page = seed(5_000, 60, T0 - 5_000 * 60);
  for (let i = 10; i < page.length; i++) {
    page[i] = { ...page[i]!, t: page[i]!.t + 4 * 60 }; // a hole deep in the page
  }
  chart.prependHistory(page);
  assert.equal(chart.stats.gaps, 1);

  chart.pushUpdate({ t: T0 + 20_000 * 60, price: 100 });
  assert.equal(chart.stats.gaps, 1, "one live tick must not delete the prepended page");
  chart.destroy();
});

test("setDrawings validates types and coordinates; setIndicators rsi draws a sub-pane", () => {
  const { container, canvases } = makeContainer();
  const chart = createChart(container);
  const badType = [{ type: "trendline" }] as unknown as Drawing[];
  assert.throws(() => chart.setDrawings(badType), {
    message: "drawings: expected hline | zone | marker with finite price/time coordinates",
  });
  assert.throws(() => chart.setDrawings([{ type: "hline", price: NaN }]), {
    message: "drawings: expected hline | zone | marker with finite price/time coordinates",
  });
  chart.setDrawings([{ type: "hline", price: 105 }]);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(80, 60) });
  chart.setIndicators([{ kind: "rsi", period: 14 }]);
  flushRaf(); // sub-pane layout must survive the real frame builder + renderer
  assert.ok(canvases[0].ops.some((op: CtxOp) => op.method === "fillRect"));
  chart.destroy();
});

test("needHistory fires once per left-edge crossing and unsubscribes cleanly", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  const views: View[] = [];
  const off = chart.on("needHistory", (v) => views.push(v));
  chart.setView({ from: T0, to: T0 + 600 });
  assert.equal(views.length, 1);
  assertView(views[0]!, { from: T0, to: T0 + 600 });
  chart.setView({ from: T0 + 60, to: T0 + 660 }); // still at the left edge
  assert.equal(views.length, 1);
  chart.setView({ from: T0 + 11_000, to: T0 + 11_600 }); // moves right: re-arms
  chart.setView({ from: T0, to: T0 + 600 });
  assert.equal(views.length, 2);
  off();
  chart.setView({ from: T0 + 11_000, to: T0 + 11_600 });
  chart.setView({ from: T0, to: T0 + 600 });
  assert.equal(views.length, 2);
  chart.destroy();
});

test("toPNG returns the canvas data URL", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(10, 60) });
  assert.equal(chart.toPNG(), "data:image/png;base64,AAAA");
  chart.destroy();
});

test("destroy is idempotent and frees listeners, observer, RAF and updates", () => {
  const { container, canvases, children } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(30, 60) });
  const canvas = canvases[0];
  const observerCount = FakeResizeObserver.instances.length;
  assert.ok(rafPending.size > 0, "expected a pending frame before destroy");
  chart.destroy();
  assert.ok(canvas.addCount > 0, "input attach added canvas listeners");
  assert.equal(canvas.addCount, canvas.removeCount);
  assert.equal(FakeResizeObserver.instances[observerCount - 1]!.disconnected, true);
  assert.equal(rafPending.size, 0);
  assert.equal(children.length, 0);
  const mediaAdds = mediaLists.reduce((n, m) => n + m.adds, 0);
  const mediaRemoves = mediaLists.reduce((n, m) => n + m.removes, 0);
  assert.equal(mediaAdds, mediaRemoves);
  chart.pushUpdate({ t: T0, price: 1 }); // no-op, no throw
  chart.resize(); // no-op after destroy
  chart.destroy(); // second call: no throw
  assert.equal(chart.stats.duplicates, 0);
});

test("create → destroy → create on the same container works", () => {
  const { container, canvases } = makeContainer();
  const first = createChart(container);
  first.destroy();
  const second = createChart(container);
  second.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(20, 60) });
  flushRaf();
  assert.equal(canvases.length, 2);
  assert.ok(canvases[1].ops.some((op: CtxOp) => op.method === "fillRect"));
  assert.ok(second.stats.barsInView > 0);
  second.destroy();
});

test("an idle feed repaints itself stale exactly once, and never after destroy", async () => {
  const { container, canvases } = makeContainer();
  const chart = createChart(container);
  const nowSec = Date.now() / 1000;
  // one bar whose staleness threshold (t + 2 steps) is ~100ms in the future
  chart.setSeries({
    symbol: "BTC/USD",
    timeframe: "1m",
    bars: [{ t: nowSec - 119.9, o: 100, h: 101, l: 99, c: 100.25, v: 1 }],
  });
  flushRaf(); // the initial frame
  const base = canvases[0].ops.length;
  await wait(600); // threshold at +100ms, the staleness timer at +150ms
  flushRaf(); // the one frame the staleness timer scheduled
  const repaint = canvases[0].ops.slice(base);
  assert.ok(repaint.length > 0, "expected the stale repaint");
  assert.ok(
    repaint.some((op: CtxOp) => op.method === "fillRect" && op.fillStyle === THEMES.dark.stale),
    "expected the staleness band",
  );
  await wait(400);
  flushRaf();
  assert.equal(canvases[0].ops.length, base + repaint.length, "expected exactly one stale repaint");
  chart.destroy();
  const after = canvases[0].ops.length;
  await wait(100);
  flushRaf();
  assert.equal(canvases[0].ops.length, after, "expected no draw and no timer leak after destroy");
});

test("the y gutter is latched: a tick printing a new high (99,999 -> 100,000) never resizes the plot", () => {
  const { container, canvases } = makeContainer();
  const chart = createChart(container);
  const bars: Bar[] = Array.from({ length: 60 }, (_, i) => {
    const p = 99_000 + (i % 8) * 100;
    return { t: T0 + i * 60, o: p, h: 99_999 - (i % 6) * 10, l: p - 40, c: p + 30, v: 1 };
  });
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars });
  chart.setView({ from: T0, to: T0 + 3540 });
  chart.setDrawings([
    { type: "zone", from: { t: T0 + 300, p: 99_100 }, to: { t: T0 + 1800, p: 99_800 }, fill: ZONE_FILL },
  ]);
  flushRaf();
  const before = zoneXW(canvases[0]!.ops);
  const labelX = axisLabelX(canvases[0]!.ops);
  const mark = canvases[0]!.ops.length;
  chart.pushUpdate({ t: T0 + 59 * 60 + 30, price: 100_000 }); // new high across the digit group
  flushRaf();
  const slice = canvases[0]!.ops.slice(mark);
  assert.deepEqual(zoneXW(slice), before, "the zone x/w must not move when the high ticks");
  assert.equal(axisLabelX(slice), labelX, "the y-axis label x must not move when the high ticks");
  chart.destroy();
});

test("the gutter latch holds through a same-symbol reconnect and refits on a symbol change", () => {
  const { container, canvases } = makeContainer();
  const chart = createChart(container);
  const ts = Array.from({ length: 60 }, (_, i) => T0 + i * 60);
  const wide: Bar[] = ts.map((t, i) => ({ t, o: 9_900_000 + i * 100, h: 9_990_000, l: 9_800_000, c: 9_950_000, v: 1 }));
  const narrow: Bar[] = ts.map((t, i) => ({ t, o: 99 + (i % 5) * 0.25, h: 101, l: 98, c: 100, v: 1 }));
  // fixture sanity: without the latch, this reconnect would want to shrink the gutter
  assert.ok(priceGutter(wide) > priceGutter(narrow), "recomputed gutter must want to shrink");
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: wide });
  chart.setView({ from: T0, to: T0 + 3540 });
  chart.setDrawings([
    { type: "zone", from: { t: T0 + 300, p: 9_850_000 }, to: { t: T0 + 1800, p: 9_980_000 }, fill: ZONE_FILL },
  ]);
  flushRaf();
  const before = zoneXW(canvases[0]!.ops);
  const labelX = axisLabelX(canvases[0]!.ops);

  let mark = canvases[0]!.ops.length;
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: narrow }); // same symbol: the latch holds
  chart.setDrawings([
    { type: "zone", from: { t: T0 + 300, p: 99.2 }, to: { t: T0 + 1800, p: 99.8 }, fill: ZONE_FILL },
  ]);
  flushAll(); // a reconnect glides the scale: assert against the settled frame
  let slice = canvases[0]!.ops.slice(mark);
  assert.deepEqual(zoneXW(slice), before, "a same-symbol reconnect must not shrink the gutter");
  assert.equal(axisLabelX(slice), labelX, "the y-axis label x must survive a same-symbol reconnect");

  mark = canvases[0]!.ops.length;
  chart.setSeries({ symbol: "ETH/USD", timeframe: "1m", bars: narrow }); // new symbol: re-measure
  flushAll();
  slice = canvases[0]!.ops.slice(mark);
  assert.ok(zoneXW(slice).w > before.w, "a symbol change refits the (smaller) gutter and widens the plot");
  assert.ok(axisLabelX(slice) > labelX, "the y-axis label x follows the refitted gutter");
  chart.destroy();
});

test("stats.lastUpdateLagMs measures receive time, not the bar's open time", async () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(50, 60) }); // bars from 2023
  chart.pushUpdate({ t: T0 + 49 * 60 + 30, price: 101 }); // ancient bar open time
  assert.ok(chart.stats.lastUpdateLagMs < 100, `lag ${chart.stats.lastUpdateLagMs} must read the receive time`);
  await wait(40);
  assert.ok(chart.stats.lastUpdateLagMs >= 30, `lag ${chart.stats.lastUpdateLagMs} must grow while the feed is silent`);
  chart.pushUpdate({ t: T0 + 49 * 60 + 45, price: 101.5 });
  assert.ok(chart.stats.lastUpdateLagMs < 100, `lag ${chart.stats.lastUpdateLagMs} must drop back on a new update`);
  chart.destroy();
});

test("on() after destroy is an inert no-op", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(30, 60) });
  chart.destroy();
  let calls = 0;
  const offCross = chart.on("crosshair", () => {
    calls++;
  });
  const offNeed = chart.on("needHistory", () => {
    calls++;
  });
  assert.equal(typeof offCross, "function");
  assert.equal(typeof offNeed, "function");
  offCross();
  offNeed(); // unsubscribing a never-registered listener must not throw
  assert.equal(calls, 0);
});

test("a timeframe round trip keeps the chosen span through display clamps (1m -> 1d -> 1m)", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(2000, 60) });
  const before = chart.getView();
  const beforeBars = chart.stats.barsInView;
  assert.ok(beforeBars > 100 && beforeBars < 200, `fit barsInView ${beforeBars}`);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1d", bars: seed(20, 86_400) });
  assert.equal(chart.stats.barsInView, 20, "a 20-bar buffer is shown whole, not as one clamp");
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(2000, 60) });
  const after = chart.getView();
  assert.ok(Math.abs(after.from - before.from) < 1, `from ${after.from} != ${before.from}`);
  assert.ok(Math.abs(after.to - before.to) < 1, `to ${after.to} != ${before.to}`);
  assert.equal(chart.stats.barsInView, beforeBars, "the clamp must not become the chosen span");
  chart.destroy();
});

test("an explicit setView span survives a timeframe round trip", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(2000, 60) });
  chart.setView({ from: T0 + 60_000, to: T0 + 63_600 }); // a 1h window on 1m: 60 bars
  const before = chart.getView();
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1d", bars: seed(20, 86_400) });
  assert.equal(chart.stats.barsInView, 20, "the 1h window opens on the 20-bar daily buffer");
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(2000, 60) });
  assertView(chart.getView(), before);
  assert.equal(chart.stats.barsInView, 60);
  chart.destroy();
});

test("auto-follow advances the view with each new bar at the live edge", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  flushRaf();
  const before = chart.getView();
  const barsInView = chart.stats.barsInView;
  chart.pushUpdate({ t: T0 + 200 * 60, price: 101 }); // a new bucket at the live edge
  assertView(chart.getView(), { from: before.from + 60, to: before.to + 60 });
  assert.equal(chart.stats.barsInView, barsInView);
  chart.pushUpdate({ t: T0 + 201 * 60, price: 101 }); // and again
  assertView(chart.getView(), { from: before.from + 120, to: before.to + 120 });
  chart.destroy();
});

test("browsing history disarms auto-follow: appends leave the view alone", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  flushRaf();
  chart.setView({ from: T0, to: T0 + 6000 }); // an older window
  const before = chart.getView();
  chart.pushUpdate({ t: T0 + 200 * 60, price: 101 });
  assertView(chart.getView(), before);
  chart.destroy();
});

test("setView back to the live edge re-arms auto-follow", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  flushRaf();
  chart.setView({ from: T0, to: T0 + 6000 }); // history: disarmed
  chart.setView({ from: T0 + 4800, to: T0 + 4800 + 121 * 60 }); // back at the live edge
  const before = chart.getView();
  chart.pushUpdate({ t: T0 + 200 * 60, price: 101 });
  assertView(chart.getView(), { from: before.from + 60, to: before.to + 60 });
  chart.destroy();
});

test("setSessions redraws in place: no canvas teardown", () => {
  const { container, canvases, children } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  flushRaf();
  assert.equal(children.length, 1);
  let mark = canvases[0].ops.length;
  chart.setSessions(true);
  flushRaf();
  assert.equal(children.length, 1, "toggling sessions must not recreate the canvas");
  assert.ok(canvases[0].ops.length > mark, "expected a redraw");
  mark = canvases[0].ops.length;
  chart.setSessions(false);
  flushRaf();
  assert.equal(children.length, 1);
  assert.ok(canvases[0].ops.length > mark, "expected a redraw");
  chart.destroy();
  assert.equal(children.length, 0, "destroy still tears the canvas down");
});

test("resize with an unchanged size is a no-op (no redraw)", () => {
  const { container, canvases } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(50, 60) });
  flushRaf();
  const mark = canvases[0].ops.length;
  chart.resize(); // the container size is unchanged
  flushRaf();
  assert.equal(canvases[0].ops.length, mark, "an unchanged size must not repaint");
  chart.destroy();
});

test("the y scale glides to the natural range, settles, and deadband ticks add no frame", () => {
  const { container, canvases } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  flushRaf();
  chart.pushUpdate({ t: T0 + 199 * 60 + 30, price: 123 }); // 20% above the last high (102.5)
  flushRaf();
  assert.ok(rafPending.size > 0, "expected the scale glide to be running");
  let mark = canvases[0].ops.length;
  for (let i = 0; i < 300 && rafPending.size > 0; i++) {
    mark = canvases[0].ops.length;
    flushRaf();
  }
  assert.equal(rafPending.size, 0, "the glide must settle");
  const settled = labelYs(canvases[0].ops.slice(mark));

  // reference: a fresh chart fed the same final bars shows the natural scale
  const finalBars = seed(200, 60);
  finalBars[199] = { ...finalBars[199]!, h: 123, c: 123 }; // the merged open bar
  const ref = makeContainer();
  const fresh = createChart(ref.container);
  fresh.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: finalBars });
  let fmark = ref.canvases[0].ops.length;
  for (let i = 0; i < 300 && rafPending.size > 0; i++) {
    fmark = ref.canvases[0].ops.length;
    flushRaf();
  }
  assert.equal(rafPending.size, 0, "the fresh chart must settle too");
  const natural = labelYs(ref.canvases[0].ops.slice(fmark));
  assert.equal(settled.length, natural.length, "the label sets must match");
  // The settle deadband (0.1% of the span) parks labels up to 0.2% of the plot
  // height off the natural scale (~0.3px here); half a pixel is the tightest
  // match it can promise, and a stuck or drifting glide blows way past it.
  settled.forEach((y, i) => {
    assert.ok(Math.abs(y - natural[i]!) <= 0.5, `label ${i}: settled ${y} vs natural ${natural[i]}`);
  });

  // a tick that moves the range only inside the deadband schedules no frame
  chart.pushUpdate({ t: T0 + 199 * 60 + 45, price: 123.0001 });
  flushRaf();
  assert.equal(rafPending.size, 0, "a deadband-sized change must not schedule a frame");
  fresh.destroy();
  chart.destroy();
});

test("prependHistory snaps the price scale to the page instead of gliding from the old era", () => {
  const { container, canvases } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) }); // ~100 era
  flushRaf();
  // Park the view in the blank pad left of the first bar (an empty scale), then
  // let a page arrive in a 10x era: the very next frame must already be on it.
  chart.setView({ from: T0 - 7200, to: T0 - 7200 + 7200 });
  flushRaf();
  chart.prependHistory(seed(100, 60, T0 - 100 * 60, 1000));
  flushRaf();
  const prices = canvases[0].ops
    .filter((op: CtxOp) => op.method === "fillText" && op.fillStyle === THEMES.dark.textMuted)
    .map((op: CtxOp) => String(op.args[0]))
    .filter((t: string) => /^[\d,]+\.\d{2}$/.test(t))
    .map((t: string) => Number(t.replace(/,/g, "")));
  assert.ok(prices.length > 0, "expected price-axis labels");
  // A glide would show the old (empty-scale) labels or a fraction of the way;
  // only a snap shows the page's era immediately.
  assert.ok(Math.max(...prices) > 500, `the first frame after a page must show its era; got ${prices}`);
  chart.destroy();
});

// --- anchored, beta-adjusted compare -----------------------------------------

test("addComparison pins the left edge; setCompare changes the mode without moving it", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  const left = chart.getView().from;
  chart.addComparison({ symbol: "ETH/USD", bars: seed(200, 60) });
  assert.equal(chart.getCompare().anchorT, left, "the first comparison pins the left edge once");
  chart.setCompare({ mode: "beta" });
  assert.deepEqual(chart.getCompare(), { mode: "beta", anchorT: left });
  chart.setCompare({ mode: "percent" });
  assert.equal(chart.getCompare().mode, "percent");
  chart.destroy();
});

test("setCompare anchors to the left edge on demand and the anchor survives pan and setView", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  chart.addComparison({ symbol: "ETH/USD", bars: seed(200, 60) });
  chart.setView({ from: T0 + 6000, to: T0 + 12000 });
  chart.setCompare({ anchorT: null });
  assert.equal(chart.getCompare().anchorT, T0 + 6000);
  chart.setView({ from: T0 + 3000, to: T0 + 9000 });
  assert.equal(chart.getCompare().anchorT, T0 + 6000, "panning must not re-anchor");
  chart.destroy();
});

test("the compare anchor survives a reconnect and a timeframe switch, even when the buffer no longer covers it", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  chart.addComparison({ symbol: "ETH/USD", bars: seed(200, 60) });
  chart.setCompare({ anchorT: T0 - 10_000 }); // earlier than every bar
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(180, 60) }); // reconnect
  assert.equal(chart.getCompare().anchorT, T0 - 10_000);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1h", bars: seed(100, 3600) }); // timeframe switch
  assert.equal(chart.getCompare().anchorT, T0 - 10_000);
  chart.destroy();
});

test("getCompare reports the resolved state and setCompare is a no-op after destroy", () => {
  const { container } = makeContainer();
  const chart = createChart(container);
  assert.deepEqual(chart.getCompare(), { mode: "percent", anchorT: null });
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  chart.addComparison({ symbol: "ETH/USD", bars: seed(200, 60) });
  chart.setCompare({ anchorT: T0 + 1200, mode: "beta" });
  assert.deepEqual(chart.getCompare(), { mode: "beta", anchorT: T0 + 1200 });
  chart.destroy();
  chart.setCompare({ mode: "percent", anchorT: T0 });
  assert.deepEqual(chart.getCompare(), { mode: "beta", anchorT: T0 + 1200 });
});

test("adding a comparison snaps the y scale instead of gliding across price and percent units", () => {
  const { container, canvases } = makeContainer();
  const chart = createChart(container);
  chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars: seed(200, 60) });
  flushAll(); // settle the price scale
  const mark = canvases[0]!.ops.length;
  chart.addComparison({ symbol: "ETH/USD", bars: seed(200, 60) });
  flushRaf(); // a glide would need many frames to cross ~100 vs percent
  const labels = canvases[0]!.ops
    .slice(mark)
    .filter((op: CtxOp) => op.method === "fillText" && op.fillStyle === THEMES.dark.textMuted)
    .map((op: CtxOp) => String(op.args[0]))
    .filter((t: string) => t.endsWith("%"));
  assert.ok(labels.length > 0, "expected percent axis labels on the first frame");
  for (const label of labels) {
    assert.ok(Math.abs(Number(label.replace(/[%,]/g, ""))) < 1000, `first frame is already percent: ${label}`);
  }
  chart.destroy();
});

