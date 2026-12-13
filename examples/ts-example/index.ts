// examples/ts-example — a typed consumer of voxa-charts (not built by
// scripts/build.mjs). To bundle it, point any bundler at the package root:
//   esbuild index.ts --bundle --outfile=bundle.js
// or add "voxa-charts": "workspace:*" to a package and import as usual.
import { createChart, type Bar, type Stats } from "voxa-charts";

const bars: Bar[] = [
  { t: 1_797_033_600, o: 68_000, h: 68_120, l: 67_940, c: 68_080, v: 1.4 },
  { t: 1_797_033_660, o: 68_080, h: 68_210, l: 68_050, c: 68_190, v: 0.9 },
  // ... one bar per interval, ascending, t in unix seconds (ms also accepted)
];

const chart = createChart(document.getElementById("chart")!, {
  timeframe: "1m",
  symbol: "BTC/USD",
  theme: "dark",
});

chart.setSeries({ symbol: "BTC/USD", timeframe: "1m", bars });
chart.setIndicators([{ kind: "rsi", period: 14 }]);
chart.on("crosshair", (bar) => {
  if (bar !== null) console.log("crosshair", bar.t, bar.c);
});

// live tick: the core buckets it into the open bar
chart.pushUpdate({ t: 1_797_033_720, price: 68_240, volume: 0.2 });

const stats: Stats = chart.stats;
console.log(stats.barsInView, stats.fps, stats.lastUpdateLagMs);
