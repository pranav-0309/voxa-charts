import type { Bar } from "./types.ts";
import { aggregate, type BarStore } from "./bars.ts";

const BASE = "https://api.twelvedata.com";

interface TimeSeriesResponse {
  status?: string;
  message?: string;
  values?: Record<string, string>[];
}

/** REST bars. WS price ticks are bucketed into 1m separately; this seeds history. */
export async function fetchTimeSeries(
  apiKey: string,
  symbol: string,
  interval: string,
  outputsize: number,
  endDate?: number,
): Promise<Bar[]> {
  const url = new URL(`${BASE}/time_series`);
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("interval", interval);
  url.searchParams.set("outputsize", String(outputsize));
  url.searchParams.set("timezone", "UTC");
  url.searchParams.set("order", "asc");
  if (endDate !== undefined) {
    url.searchParams.set("end_date", new Date(endDate * 1000).toISOString().slice(0, 19).replace("T", " "));
  }
  url.searchParams.set("apikey", apiKey);

  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const json = (await response.json()) as TimeSeriesResponse;
  if (!response.ok || !json.values) {
    // A page before the instrument's first bar comes back as "No data"; that is
    // the end of history, not a failure worth showing the user.
    if (!json.values && /no data|not found|available/i.test(json.message ?? "")) return [];
    throw new Error(`${symbol} ${interval}: ${json.message ?? response.status}`);
  }
  return json.values.map((v) => ({
    t: Math.floor(Date.parse(`${v.datetime!.replace(" ", "T")}Z`) / 1000),
    o: Number(v.open),
    h: Number(v.high),
    l: Number(v.low),
    c: Number(v.close),
    v: Number(v.volume ?? 0),
  }));
}

/**
 * Seeds daily depth plus the recent minute series, then derives the coarser
 * intraday ladder from it. A restart must not blank the chart.
 */
export async function seedSymbol(store: BarStore, apiKey: string, symbol: string) {
  const [daily, minute] = await Promise.all([
    // 1000 daily bars is ~3 years for 7-day crypto; 5000 is the API max and
    // reaches the instrument's real start.
    fetchTimeSeries(apiKey, symbol, "1day", 5000),
    fetchTimeSeries(apiKey, symbol, "1min", 5000),
  ]);
  store.seed(symbol, "1d", daily);
  store.seed(symbol, "1m", minute);
  for (const tf of ["5m", "15m", "1h"] as const) {
    // shortcut: coarser intraday depth is bounded by the 1m pull (~3 days);
    // fetch the tf directly when a viewport asks for more (phase 3).
    store.seed(symbol, tf, aggregate(minute, tf));
  }
  return { daily: daily.length, minute: minute.length };
}
