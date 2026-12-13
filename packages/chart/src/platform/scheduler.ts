export interface Scheduler {
  schedule(): void;
  cancel(): void;
}

const g = globalThis as unknown as {
  requestAnimationFrame?: (cb: () => void) => number;
  cancelAnimationFrame?: (id: number) => void;
};

export function createScheduler(draw: () => void): Scheduler {
  let cancelPending: (() => void) | null = null;

  return {
    schedule(): void {
      if (cancelPending) return;
      // Clear the pending slot before draw() so a draw that schedules again
      // queues a fresh frame instead of being swallowed (and never recursing).
      if (typeof g.requestAnimationFrame === "function") {
        const raf = g.requestAnimationFrame;
        const id = raf(() => {
          cancelPending = null;
          draw();
        });
        cancelPending = () => g.cancelAnimationFrame?.(id);
      } else {
        const id = setTimeout(() => {
          cancelPending = null;
          draw();
        }, 16);
        cancelPending = () => clearTimeout(id);
      }
    },
    cancel(): void {
      cancelPending?.();
      cancelPending = null;
    },
  };
}
