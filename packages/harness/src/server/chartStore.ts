import type { ChartOp, ChartState, Drawing, Indicator, OpEnvelope } from "./types.ts";

// shortcut: process-local ids, switch to ULIDs when the store is persisted or multi-instance.
let seq = 0;
const nextId = (prefix: string) => `${prefix}_${(++seq).toString(36)}`;

type Listener = (envelope: OpEnvelope) => void;

export class ChartStore {
  private state: ChartState;
  private listeners = new Set<Listener>();

  constructor(primary = "BTC/USD", timeframe: ChartState["timeframe"] = "1m") {
    this.state = {
      rev: 0,
      primary,
      timeframe,
      visible: null,
      drawings: [],
      indicators: [],
    };
  }

  get rev(): number {
    return this.state.rev;
  }

  get primary(): string {
    return this.state.primary;
  }

  snapshot(): ChartState {
    return structuredClone(this.state);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Applies an op, bumps the revision once, and broadcasts it. Invalid ops throw. */
  apply(op: ChartOp): OpEnvelope {
    this.state = this.reduce(this.state, op);
    this.state.rev += 1;
    const envelope: OpEnvelope = { kind: op.kind, op, rev: this.state.rev };
    for (const fn of this.listeners) fn(envelope);
    return envelope;
  }

  private reduce(state: ChartState, op: ChartOp): ChartState {
    switch (op.kind) {
      case "draw.add": {
        const existing = state.drawings;
        const created: Drawing[] = [];
        for (const input of op.items) {
          // key makes retries idempotent: same key replaces, never duplicates.
          // Prior matches the pre-op drawings and items already built in this
          // batch, so a shared key inside one request replaces too.
          // key is scoped per symbol, like the unique (symbol, key) store.
          const prior = input.key
            ? [...existing, ...created].find((d) => d.symbol === op.symbol && d.key === input.key)
            : undefined;
          const drawing = {
            ...input,
            id: prior?.id ?? nextId("d"),
            symbol: op.symbol,
            createdBy: input.evidence?.source === "user" ? "user" : "agent",
            createdAt: prior?.createdAt ?? Date.now(),
            rev: state.rev + 1,
          } as Drawing;
          const dup = created.findIndex((d) => d.id === drawing.id);
          if (dup === -1) created.push(drawing);
          else created[dup] = drawing; // same key twice in one batch: later wins
        }
        const replaced = new Set(created.map((d) => d.id));
        return { ...state, drawings: [...created, ...existing.filter((d) => !replaced.has(d.id))] };
      }
      case "draw.remove": {
        const keep =
          op.ids === "all"
            ? state.drawings.filter((d) => d.symbol !== op.symbol)
            : state.drawings.filter((d) => !op.ids.includes(d.id));
        return { ...state, drawings: keep };
      }
      case "indicator.add": {
        const indicator: Indicator = { ...op.indicator, id: nextId("i"), rev: state.rev + 1 };
        return { ...state, indicators: [...state.indicators, indicator] };
      }
      case "indicator.remove": {
        const keep =
          op.ids === "all" ? [] : state.indicators.filter((i) => !op.ids.includes(i.id));
        return { ...state, indicators: keep };
      }
      case "view.set":
        return {
          ...state,
          visible: { from: op.from, to: op.to },
          timeframe: op.timeframe ?? state.timeframe,
        };
      case "tf.set":
        return { ...state, timeframe: op.timeframe };
      case "symbol.set":
        return {
          ...state,
          primary: op.primary ?? state.primary,
        };
      case "chart.clear":
        return { ...state, drawings: [], indicators: [] };
    }
  }
}
