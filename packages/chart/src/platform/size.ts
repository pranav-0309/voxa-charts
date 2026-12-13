export interface Size {
  w: number;
  h: number;
  dpr: number;
}

interface MediaList {
  addEventListener?: (type: "change", fn: () => void) => void;
  removeEventListener?: (type: "change", fn: () => void) => void;
  addListener?: (fn: () => void) => void;
  removeListener?: (fn: () => void) => void;
}

const g = globalThis as unknown as {
  devicePixelRatio?: number;
  ResizeObserver?: new (cb: () => void) => { observe(el: HTMLElement): void; disconnect(): void };
  matchMedia?: (query: string) => MediaList;
};

export function observeSize(el: HTMLElement, cb: (s: Size) => void): () => void {
  let disposed = false;
  let mql: MediaList | null = null;
  let mqlListener: (() => void) | null = null;
  let ro: { observe(el: HTMLElement): void; disconnect(): void } | null = null;

  const measure = (): Size => {
    let w = el.clientWidth;
    let h = el.clientHeight;
    if (w === 0 || h === 0) {
      const r = el.getBoundingClientRect();
      if (w === 0) w = r.width;
      if (h === 0) h = r.height;
    }
    return { w, h, dpr: g.devicePixelRatio || 1 };
  };

  const emit = (): void => {
    cb(measure());
  };

  const unmedia = (): void => {
    if (!mql || !mqlListener) return;
    if (typeof mql.removeEventListener === "function") mql.removeEventListener("change", mqlListener);
    else if (typeof mql.removeListener === "function") mql.removeListener(mqlListener);
    mql = null;
    mqlListener = null;
  };

  const onDprChange = (): void => {
    // A "(resolution: N dppx)" query never matches again once the DPR moves:
    // drop it, arm one for the new DPR, then report the new size.
    unmedia();
    media();
    emit();
  };

  const media = (): void => {
    const mm = g.matchMedia;
    if (typeof mm !== "function") return;
    const list = mm(`(resolution: ${g.devicePixelRatio || 1}dppx)`);
    mql = list;
    mqlListener = onDprChange;
    if (typeof list.addEventListener === "function") list.addEventListener("change", onDprChange);
    else if (typeof list.addListener === "function") list.addListener(onDprChange);
  };

  if (typeof g.ResizeObserver === "function") {
    const RO = g.ResizeObserver;
    ro = new RO(() => {
      if (!disposed) emit();
    });
    ro.observe(el);
  }

  emit();
  media();

  return () => {
    if (disposed) return;
    disposed = true;
    if (ro) ro.disconnect();
    unmedia();
  };
}
