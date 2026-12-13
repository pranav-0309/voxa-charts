import assert from "node:assert/strict";
import { test } from "node:test";
import { attachInput, createScheduler, observeSize } from "./index.ts";
import type { InputHost, Size } from "./index.ts";

type Fn = (...args: never[]) => void;

class FakeCanvas {
  style: Record<string, string> = {};
  clientWidth = 400;
  clientHeight = 300;
  listeners = new Map<string, Set<Fn>>();
  added = new Map<string, number>();
  removed = new Map<string, number>();

  addEventListener(type: string, fn: Fn, _opts?: unknown): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set<Fn>();
      this.listeners.set(type, set);
    }
    set.add(fn);
    this.added.set(type, (this.added.get(type) ?? 0) + 1);
  }

  removeEventListener(type: string, fn: Fn): void {
    this.listeners.get(type)?.delete(fn);
    this.removed.set(type, (this.removed.get(type) ?? 0) + 1);
  }

  dispatch(type: string, event: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event as never);
  }

  setPointerCapture(_pointerId: number): void {}
  releasePointerCapture(_pointerId: number): void {}

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 400, height: 300 };
  }
}

const asCanvas = (fake: FakeCanvas): HTMLCanvasElement => fake as unknown as HTMLCanvasElement;

interface Call {
  name: "pan" | "zoom" | "crosshair" | "crosshairEnd";
  args: number[];
}

function fakeHost(): { host: InputHost; calls: Call[]; of: (name: Call["name"]) => Call[] } {
  const calls: Call[] = [];
  const host: InputHost = {
    pan: (d) => calls.push({ name: "pan", args: [d] }),
    zoom: (f, x) => calls.push({ name: "zoom", args: [f, x] }),
    crosshair: (x, y) => calls.push({ name: "crosshair", args: [x, y] }),
    crosshairEnd: () => calls.push({ name: "crosshairEnd", args: [] }),
  };
  return { host, calls, of: (name) => calls.filter((c) => c.name === name) };
}

function pe(
  pointerId: number,
  clientX: number,
  clientY = 0,
  opts: { type?: string; buttons?: number } = {},
): Record<string, unknown> {
  return {
    pointerId,
    clientX,
    clientY,
    pointerType: opts.type ?? "mouse",
    buttons: opts.buttons ?? 0,
    preventDefault: () => {},
  };
}

test("attachInput removes every listener it added and dispose is idempotent", () => {
  const fake = new FakeCanvas();
  const { host, calls } = fakeHost();
  const dispose = attachInput(asCanvas(fake), host);
  assert.equal(fake.style.touchAction, "none");
  assert.deepEqual(
    [...fake.added.keys()].sort(),
    ["contextmenu", "pointercancel", "pointerdown", "pointerleave", "pointermove", "pointerup", "wheel"],
  );
  let prevented = 0;
  fake.dispatch("contextmenu", { preventDefault: () => prevented++ });
  assert.equal(prevented, 1);

  dispose();
  dispose();
  assert.deepEqual(fake.removed, fake.added);
  for (const set of fake.listeners.values()) assert.equal(set.size, 0);

  fake.dispatch("pointerdown", pe(1, 100, 0, { type: "mouse", buttons: 1 }));
  assert.deepEqual(calls, []);
});

test("single-pointer drag pans by the clientX delta and never fires the crosshair", () => {
  const fake = new FakeCanvas();
  const { host, calls, of } = fakeHost();
  const dispose = attachInput(asCanvas(fake), host);
  fake.dispatch("pointerdown", pe(1, 100, 50, { type: "mouse", buttons: 1 }));
  fake.dispatch("pointermove", pe(1, 130, 50, { type: "mouse", buttons: 1 }));
  assert.deepEqual(of("pan"), [{ name: "pan", args: [30] }]);
  assert.equal(of("crosshair").length, 0);
  assert.deepEqual(calls, [{ name: "pan", args: [30] }]);
  dispose();
});

test("pointer-capture failures do not break the gesture or the teardown", () => {
  const fake = new FakeCanvas();
  fake.setPointerCapture = () => {
    throw new Error("NotFoundError");
  };
  fake.releasePointerCapture = () => {
    throw new Error("NotFoundError");
  };
  const { host, of } = fakeHost();
  const dispose = attachInput(asCanvas(fake), host);
  fake.dispatch("pointerdown", pe(1, 100, 50, { type: "mouse", buttons: 1 }));
  fake.dispatch("pointermove", pe(1, 130, 50, { type: "mouse", buttons: 1 }));
  assert.deepEqual(of("pan"), [{ name: "pan", args: [30] }]);
  fake.dispatch("pointerup", pe(1, 130, 50, { type: "mouse", buttons: 1 }));
  dispose();
  assert.deepEqual(fake.removed, fake.added, "listener add/remove parity holds when capture fails");
});

test("wheel zooms on the cursor and consumes the event", () => {
  const fake = new FakeCanvas();
  const { host, of } = fakeHost();
  const dispose = attachInput(asCanvas(fake), host);
  let prevented = 0;
  fake.dispatch("wheel", { deltaY: 100, clientX: 200, clientY: 10, preventDefault: () => prevented++ });
  const zooms = of("zoom");
  assert.equal(zooms.length, 1);
  assert.ok(zooms[0]!.args[0]! > 1, "deltaY > 0 zooms out");
  assert.equal(zooms[0]!.args[1], 200);
  assert.equal(prevented, 1);

  fake.dispatch("wheel", { deltaY: -100, clientX: 200, clientY: 10, preventDefault: () => prevented++ });
  assert.ok(of("zoom")[1]!.args[0]! < 1, "deltaY < 0 zooms in");
  dispose();
});

test("mouse hover drives the crosshair and pointerleave ends it", () => {
  const fake = new FakeCanvas();
  const { host, of } = fakeHost();
  const dispose = attachInput(asCanvas(fake), host);
  fake.dispatch("pointermove", pe(1, 150, 120, { type: "mouse", buttons: 0 }));
  assert.deepEqual(of("crosshair"), [{ name: "crosshair", args: [150, 120] }]);
  fake.dispatch("pointerleave", pe(1, 400, 120, { type: "mouse", buttons: 0 }));
  assert.equal(of("crosshairEnd").length, 1);
  dispose();
});

test("two pointers pinch: zoom in past 1 at the centroid, survivor re-baselines", () => {
  const fake = new FakeCanvas();
  const { host, calls, of } = fakeHost();
  const dispose = attachInput(asCanvas(fake), host);
  fake.dispatch("pointerdown", pe(1, 100, 100, { type: "touch" }));
  fake.dispatch("pointerdown", pe(2, 300, 100, { type: "touch" }));
  fake.dispatch("pointermove", pe(2, 340, 100, { type: "touch" }));

  const zooms = of("zoom");
  assert.equal(zooms.length, 1);
  assert.ok(zooms[0]!.args[0]! < 1, "fingers spread => zoom in (factor < 1)");
  assert.equal(zooms[0]!.args[1], 220, "zoom anchored at the centroid x");
  assert.equal(of("crosshair").length, 0);
  // pan during pinch is the centroid delta and may legitimately be 0; not asserted.

  // Lift one finger: the survivor pans from its own last position (no jump).
  fake.dispatch("pointerup", pe(2, 340, 100, { type: "touch" }));
  calls.length = 0;
  fake.dispatch("pointermove", pe(1, 110, 100, { type: "touch" }));
  assert.deepEqual(of("pan"), [{ name: "pan", args: [10] }]);
  dispose();
});

test("touch long-press shows the crosshair and pointerup ends it", async () => {
  const fake = new FakeCanvas();
  const { host, of } = fakeHost();
  const dispose = attachInput(asCanvas(fake), host);
  fake.dispatch("pointerdown", pe(7, 50, 60, { type: "touch" }));
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.deepEqual(of("crosshair"), [{ name: "crosshair", args: [50, 60] }]);
  assert.equal(of("crosshairEnd").length, 0);
  fake.dispatch("pointerup", pe(7, 50, 60, { type: "touch" }));
  assert.equal(of("crosshairEnd").length, 1);
  dispose();
});

class FakeEl {
  clientWidth = 400;
  clientHeight = 300;
  rect = { left: 0, top: 0, width: 400, height: 300 };
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return this.rect;
  }
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed: unknown[] = [];
  disconnected = false;
  constructor(readonly cb: () => void) {
    FakeResizeObserver.instances.push(this);
  }
  observe(el: unknown): void {
    this.observed.push(el);
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeMQL {
  changes = new Set<() => void>();
  added = 0;
  removed = 0;
  constructor(readonly query: string) {}
  addEventListener(type: string, fn: () => void): void {
    assert.equal(type, "change");
    this.changes.add(fn);
    this.added++;
  }
  removeEventListener(type: string, fn: () => void): void {
    this.changes.delete(fn);
    this.removed++;
  }
  fire(): void {
    for (const fn of [...this.changes]) fn();
  }
}

interface StubGlobals {
  ResizeObserver?: unknown;
  matchMedia?: unknown;
  devicePixelRatio?: number;
}

test("observeSize reports immediately, on resize and on DPR change, then tears down", (t) => {
  const g = globalThis as unknown as StubGlobals;
  const prev = { ro: g.ResizeObserver, mm: g.matchMedia, dpr: g.devicePixelRatio };
  t.after(() => {
    g.ResizeObserver = prev.ro;
    g.matchMedia = prev.mm;
    g.devicePixelRatio = prev.dpr;
  });
  FakeResizeObserver.instances.length = 0;
  const media: FakeMQL[] = [];
  g.ResizeObserver = FakeResizeObserver;
  g.matchMedia = (query: string): FakeMQL => {
    const m = new FakeMQL(query);
    media.push(m);
    return m;
  };
  g.devicePixelRatio = 2;

  const el = new FakeEl();
  const sizes: Size[] = [];
  const dispose = observeSize(el as unknown as HTMLElement, (s) => sizes.push(s));

  assert.deepEqual(sizes, [{ w: 400, h: 300, dpr: 2 }], "immediate callback");
  assert.equal(FakeResizeObserver.instances.length, 1);
  assert.equal(FakeResizeObserver.instances[0]!.observed.length, 1);
  assert.deepEqual(media.map((m) => m.query), ["(resolution: 2dppx)"]);

  el.clientWidth = 500;
  FakeResizeObserver.instances[0]!.cb();
  assert.deepEqual(sizes.at(-1), { w: 500, h: 300, dpr: 2 }, "resize callback");

  g.devicePixelRatio = 3;
  media[0]!.fire();
  assert.equal(media[0]!.removed, 1, "old media listener removed on DPR change");
  assert.deepEqual(media.map((m) => m.query), ["(resolution: 2dppx)", "(resolution: 3dppx)"]);
  assert.deepEqual(sizes.at(-1), { w: 500, h: 300, dpr: 3 }, "DPR change callback");

  dispose();
  dispose();
  assert.equal(FakeResizeObserver.instances[0]!.disconnected, true);
  assert.equal(media[1]!.removed, 1, "current media listener removed on dispose");
});

test("observeSize falls back to the bounding rect when client sizes are zero", (t) => {
  const g = globalThis as unknown as StubGlobals;
  const prev = { ro: g.ResizeObserver, mm: g.matchMedia, dpr: g.devicePixelRatio };
  t.after(() => {
    g.ResizeObserver = prev.ro;
    g.matchMedia = prev.mm;
    g.devicePixelRatio = prev.dpr;
  });
  g.ResizeObserver = undefined;
  g.matchMedia = undefined;
  g.devicePixelRatio = undefined;

  const el = new FakeEl();
  el.clientWidth = 0;
  el.clientHeight = 0;
  el.rect = { left: 0, top: 0, width: 640, height: 480 };
  const sizes: Size[] = [];
  const dispose = observeSize(el as unknown as HTMLElement, (s) => sizes.push(s));
  assert.deepEqual(sizes, [{ w: 640, h: 480, dpr: 1 }]);
  dispose();
});

test("createScheduler coalesces frames, cancels, reschedules and never recurses", (t) => {
  const g = globalThis as unknown as {
    requestAnimationFrame?: (cb: () => void) => number;
    cancelAnimationFrame?: (id: number) => void;
  };
  const prev = { raf: g.requestAnimationFrame, caf: g.cancelAnimationFrame };
  t.after(() => {
    g.requestAnimationFrame = prev.raf;
    g.cancelAnimationFrame = prev.caf;
  });

  const queue = new Map<number, () => void>();
  const cancelled: number[] = [];
  let nextId = 1;
  g.requestAnimationFrame = (cb): number => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  g.cancelAnimationFrame = (id): void => {
    cancelled.push(id);
    queue.delete(id);
  };
  const flush = (): void => {
    const pending = [...queue.values()];
    queue.clear();
    for (const cb of pending) cb();
  };

  let draws = 0;
  const s = createScheduler(() => draws++);
  s.schedule();
  s.schedule();
  assert.equal(queue.size, 1, "two schedules coalesce into one frame");
  flush();
  assert.equal(draws, 1);

  s.schedule();
  s.cancel();
  flush();
  assert.equal(draws, 1, "cancelled frame never draws");
  assert.equal(cancelled.length, 1);

  s.schedule(); // safe after cancel
  flush();
  assert.equal(draws, 2);

  // draw() scheduling again must queue a new frame, not recurse.
  let reentrant = 0;
  const s2 = createScheduler(() => {
    reentrant++;
    if (reentrant < 3) s2.schedule();
  });
  s2.schedule();
  flush();
  assert.equal(reentrant, 1);
  assert.equal(queue.size, 1, "draw() rescheduled a fresh frame");
  flush();
  assert.equal(reentrant, 2);
  flush();
  assert.equal(reentrant, 3, "re-entrant schedule is bounded by its own guard");
  assert.equal(queue.size, 0);
});
