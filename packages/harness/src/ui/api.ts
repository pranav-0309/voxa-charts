// Fetch wrapper for the harness API: JSON in, JSON out, and the server's
// { ok: false, error } bodies surfaced as thrown Errors with the server text.

import type { Bar, Timeframe, View } from "voxa-charts";

export interface WireDrawing {
  id: string;
  symbol: string;
  type: string;
  label?: string;
  style?: { color?: string; fill?: string; width?: number; dash?: "solid" | "dashed" };
  price?: number;
  from?: { t: number; p: number };
  to?: { t: number; p: number };
  t?: number;
  p?: number;
  side?: "buy" | "sell" | "info";
}

export interface WireIndicator {
  id: string;
  symbol: string;
  formula: string;
}

export interface ServerState {
  rev: number;
  primary: string;
  timeframe: Timeframe;
  visible: View | null;
  drawings: WireDrawing[];
  indicators: WireIndicator[];
}

export interface HistoryResponse {
  symbol: string;
  tf: Timeframe;
  bars: Bar[];
  hasMore: boolean;
}

export interface HealthResponse {
  ok: boolean;
  feed: "key-present" | "replay";
}

export interface TickMessage {
  t: "tick";
  symbol: string;
  price: number;
  bar: Bar;
  ts: number;
  rev: number;
}

export interface HelloMessage {
  t: "hello";
  state: ServerState;
}

export type ServerMessage =
  | HelloMessage
  | TickMessage
  | { t: "op"; rev: number; op: unknown }
  | { t: "error"; code: string; message: string };

function errorMessage(body: unknown, status: number): string {
  const error = (body as { error?: unknown } | null)?.error;
  return typeof error === "string" && error !== "" ? error : `HTTP ${status}`;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // non-JSON body: the status text below is all we have
  }
  if (!res.ok) throw new Error(errorMessage(body, res.status));
  return body as T;
}

export function post<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function historyUrl(symbol: string, tf: Timeframe, before?: number): string {
  const page = before === undefined ? "" : `&before=${before}`;
  return `/api/history?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}&limit=5000${page}`;
}
