// <voxa-chart> element tests against a minimal fake DOM: a fake HTMLElement
// base, document/customElements stubs and a recording-free canvas. The
// custom-element lifecycle (upgrade, attributeChangedCallback, connect and
// disconnect) is simulated by hand; createChart, the core and the renderer
// run for real underneath.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Bar, View } from "../core/types.ts";

const g = globalThis as any;
const T0 = 1_700_000_000;

// --- fake DOM ---------------------------------------------------------------

class FakeHTMLElement {
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  shadowRoot: any = null;
  isConnected = false;

  attachShadow(): any {
    this.shadowRoot = { innerHTML: "", append: (..._args: any[]) => undefined };
    return this.shadowRoot;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    const old = this.getAttribute(name);
    this.attributes.set(name, String(value));
    (this as any).attributeChangedCallback?.(name, old, String(value));
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
}

function makeCanvas(): any {
  const ctx = new Proxy(
    {},
    {
      get(_target, prop): unknown {
        if (prop === "measureText") return () => ({ width: 12 });
        return () => undefined;
      },
      set: () => true,
    },
  );
  const canvas: any = {
    width: 300,
    height: 150,
    style: {} as Record<string, string>,
    parent: null,
    getContext: (kind: string): unknown => (kind === "2d" ? ctx : null),
    getBoundingClientRect: () => ({ width: 400, height: 300, top: 0, left: 0, right: 400, bottom: 300 }),
    addEventListener(): void {},
    removeEventListener(): void {},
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

function makeBox(): any {
  const children: any[] = [];
  const doc: any = {
    defaultView: g,
    createElement: (tag: string): any => {
      assert.equal(tag, "canvas");
      return makeCanvas();
    },
  };
  const box: any = {
    id: "",
    style: {},
    clientWidth: 400,
    clientHeight: 300,
    ownerDocument: doc,
    getBoundingClientRect: () => ({ width: 400, height: 300, top: 0, left: 0, right: 400, bottom: 300 }),
    appendChild(child: any): any {
      children.push(child);
      child.parent = box;
      return child;
    },
    removeChild(child: any): any {
      const i = children.indexOf(child);
      if (i >= 0) children.splice(i, 1);
      return child;
    },
  };
  return box;
}

g.HTMLElement = FakeHTMLElement;
g.customElements = { define: () => undefined, get: () => undefined };
g.document = {
  createElement: (tag: string): any => {
    if (tag === "style") return { textContent: "" };
    if (tag === "div") return makeBox();
    throw new Error(`unexpected document.createElement(${tag})`);
  },
};
g.devicePixelRatio = 1;
g.requestAnimationFrame = (): number => 0;
g.cancelAnimationFrame = (): void => {};
g.matchMedia = (): any => ({
  matches: false,
  media: "",
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
});
class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
g.ResizeObserver = FakeResizeObserver;

const { VoxaChartElement } = await import("./voxa-chart.ts");
type El = InstanceType<typeof VoxaChartElement>;

// --- lifecycle + helpers ----------------------------------------------------

function connect(el: El): void {
  (el as any).isConnected = true;
  el.connectedCallback();
}

function disconnect(el: El): void {
  el.disconnectedCallback();
  (el as any).isConnected = false;
}

/** 200 bars so the fitted view round-trips through setView without clamping. */
function seedBars(): Bar[] {
  return Array.from({ length: 200 }, (_, i) => {
    const p = 100 + (i % 7) * 0.5;
    return { t: T0 + i * 60, o: p, h: p + 1, l: p - 1, c: p + 0.25, v: 10 + i };
  });
}

function assertView(actual: View, expected: View): void {
  assert.ok(Math.abs(actual.from - expected.from) < 1e-6, `from ${actual.from} != ${expected.from}`);
  assert.ok(Math.abs(actual.to - expected.to) < 1e-6, `to ${actual.to} != ${expected.to}`);
}

/**
 * Bars survived a rebuild: a full-bar update for an old in-buffer t reads as
 * out-of-order on the fresh chart only if setSeries replayed the mirror.
 */
function assertBarsReplayed(el: El): void {
  el.pushUpdate({ t: T0 + 5 * 60, o: 1, h: 2, l: 0.5, c: 1.5 });
  assert.equal(el.chart!.stats.outOfOrder, 1, "the rebuilt chart must hold the mirrored bars");
}

// --- tests ------------------------------------------------------------------

test("the element keeps the view and the bars across an option recreate", () => {
  const el = new VoxaChartElement();
  el.setAttribute("symbol", "BTC/USD");
  el.setAttribute("timeframe", "1m");
  connect(el);
  el.setBars(seedBars());
  el.setView({ from: T0 + 2400, to: T0 + 6000 });
  const before = el.getView();
  assertView(before, { from: T0 + 2400, to: T0 + 6000 });
  el.setAttribute("theme", "light"); // options are baked in: rebuild + replay
  assertView(el.getView(), before);
  assertBarsReplayed(el);
  disconnect(el);
  assert.equal(el.chart, null);
});

test("disconnect destroys the chart; reconnect recreates it with the same bars and view", () => {
  const el = new VoxaChartElement();
  connect(el);
  el.setBars(seedBars());
  el.setView({ from: T0 + 2400, to: T0 + 6000 });
  const before = el.getView();
  disconnect(el);
  assert.equal(el.chart, null);
  connect(el);
  assertView(el.getView(), before);
  assertBarsReplayed(el);
  disconnect(el);
});

test("the element routes a symbol-targeted update to a comparison and rejects unknown symbols", () => {
  const el = new VoxaChartElement();
  connect(el);
  el.setBars(seedBars());
  el.addComparison({ symbol: "ETH/USD", bars: seedBars() });

  el.pushUpdate({ t: T0 + 5 * 60, price: 100 }, "ETH/USD");
  assert.equal(el.stats.outOfOrder, 1, "the comparison mirror and chart both received the update");
  assert.throws(
    () => el.pushUpdate({ t: T0, price: 1 }, "XRP/USD"),
    { message: "pushUpdate: XRP/USD is not on the chart; add it with addComparison first" },
  );
  disconnect(el);
  assert.throws(
    () => el.pushUpdate({ t: T0, price: 1 }, "XRP/USD"),
    { message: "pushUpdate: XRP/USD is not on the chart; add it with addComparison first" },
  );
});

test("the initial mount restores no bogus view until one exists", () => {
  const el = new VoxaChartElement();
  connect(el);
  el.setBars(seedBars());
  const fitted = el.getView();
  assert.ok(fitted.to > fitted.from && fitted.from >= T0, `bogus initial view ${fitted.from}..${fitted.to}`);
  el.setAttribute("theme", "light"); // rebuild before any explicit setView
  assertView(el.getView(), fitted); // the fitted place survives; nothing invented
  disconnect(el);
});
