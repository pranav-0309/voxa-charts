export interface InputHost {
  pan(deltaPx: number): void;
  zoom(factor: number, xPx: number): void;
  crosshair(xPx: number, yPx: number): void;
  crosshairEnd(): void;
}

interface PointerRec {
  x: number;
  y: number;
  startX: number;
  startY: number;
  type: string;
  crosshair: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const LONG_PRESS_MS = 350;
const LONG_PRESS_SLOP_PX = 6;
const WHEEL_ZOOM = 1.12;

export function attachInput(canvas: HTMLCanvasElement, host: InputHost): () => void {
  canvas.style.touchAction = "none";

  const pointers = new Map<number, PointerRec>();
  // Pinch baseline: pair distance and centroid x as of the previous pinch move.
  let pinch: { dist: number; cx: number } | null = null;
  let disposed = false;

  const rect = (): DOMRect => canvas.getBoundingClientRect();

  const clearTimer = (rec: PointerRec): void => {
    if (rec.timer !== null) {
      clearTimeout(rec.timer);
      rec.timer = null;
    }
  };

  const onDown = (e: PointerEvent): void => {
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // capture can fail on odd pointercancel/capture-loss orderings; the
      // gesture still works without it
    }
    const rec: PointerRec = {
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      type: e.pointerType,
      crosshair: false,
      timer: null,
    };
    pointers.set(e.pointerId, rec);
    if (pointers.size === 2) {
      // A second finger is a pinch, not a long-press: drop pending timers so the
      // two gestures cannot both claim the touch.
      for (const p of pointers.values()) clearTimer(p);
      const pair = [...pointers.values()];
      const a = pair[0] as PointerRec;
      const b = pair[1] as PointerRec;
      pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2 };
    } else if (pointers.size === 1 && rec.type !== "mouse") {
      rec.timer = setTimeout(() => {
        rec.timer = null;
        const moved = Math.hypot(rec.x - rec.startX, rec.y - rec.startY);
        if (moved < LONG_PRESS_SLOP_PX && pointers.has(e.pointerId)) {
          rec.crosshair = true;
          const r = rect();
          host.crosshair(rec.x - r.left, rec.y - r.top);
        }
      }, LONG_PRESS_MS);
    }
  };

  const onMove = (e: PointerEvent): void => {
    const rec = pointers.get(e.pointerId);
    const r = rect();
    if (!rec) {
      // Untracked mouse with nothing held: hover drives the crosshair.
      if (e.pointerType === "mouse" && e.buttons === 0) {
        host.crosshair(e.clientX - r.left, e.clientY - r.top);
      }
      return;
    }
    const dx = e.clientX - rec.x;
    rec.x = e.clientX;
    rec.y = e.clientY;
    if (rec.timer !== null && Math.hypot(rec.x - rec.startX, rec.y - rec.startY) >= LONG_PRESS_SLOP_PX) {
      clearTimer(rec); // a drag cancels the long-press
    }
    if (pointers.size === 2 && pinch) {
      // Pinch owns both fingers: centroid dx pans, distance ratio zooms at the centroid.
      // The single-pointer pan below must not also fire.
      const pair = [...pointers.values()];
      const a = pair[0];
      const b = pair[1];
      if (a && b) {
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const cx = (a.x + b.x) / 2;
        host.pan(cx - pinch.cx);
        if (dist > 0 && pinch.dist > 0) host.zoom(pinch.dist / dist, cx - r.left);
        pinch = { dist, cx };
      }
      return;
    }
    if (rec.crosshair) {
      host.crosshair(rec.x - r.left, rec.y - r.top);
    } else {
      host.pan(dx);
    }
  };

  const onUp = (e: PointerEvent): void => {
    const rec = pointers.get(e.pointerId);
    if (!rec) return;
    clearTimer(rec);
    pointers.delete(e.pointerId);
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      // capture may already be gone (lost capture or odd cancel ordering)
    }
    if (rec.crosshair) host.crosshairEnd();
    // One survivor left: its record already holds its last position, so the next
    // pan starts from there and nothing jumps.
    if (pointers.size < 2) pinch = null;
  };

  const onLeave = (): void => {
    host.crosshairEnd();
  };

  const onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const r = rect();
    host.zoom(e.deltaY > 0 ? WHEEL_ZOOM : 1 / WHEEL_ZOOM, e.clientX - r.left);
  };

  const onContext = (e: Event): void => {
    e.preventDefault();
  };

  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("contextmenu", onContext);

  return () => {
    if (disposed) return;
    disposed = true;
    canvas.removeEventListener("pointerdown", onDown);
    canvas.removeEventListener("pointermove", onMove);
    canvas.removeEventListener("pointerup", onUp);
    canvas.removeEventListener("pointercancel", onUp);
    canvas.removeEventListener("pointerleave", onLeave);
    canvas.removeEventListener("wheel", onWheel);
    canvas.removeEventListener("contextmenu", onContext);
    for (const rec of pointers.values()) clearTimer(rec);
    pointers.clear();
    pinch = null;
  };
}
