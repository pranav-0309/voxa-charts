# voxa-charts

A zero-dependency canvas charting library in TypeScript. The numbers are computed in a DOM-free
core, the renderer draws nothing but a pre-projected frame, and the chart tells the truth about
its data — gaps, staleness and revisions are visible, never swallowed.

No charting library under it, no framework around it, `"dependencies": {}`.

## Install

```sh
npm install voxa-charts
```

## Use

**ESM / TypeScript**

```ts
import { createChart, type Bar } from "voxa-charts";
const chart = createChart(document.getElementById("c")!, { timeframe: "1m", symbol: "BTC/USD" });
```

**UMD** — one global, `Voxa`; also served straight from unpkg/jsDelivr:

```html
<script src="voxa-charts.umd.js"></script>
```

**Custom element** — self-registering, Shadow DOM, no CSS to import:

```html
<script src="voxa-charts-element.js"></script>
<voxa-chart symbol="BTC/USD" timeframe="1m" theme="dark" height="420"></voxa-chart>
```

The ten-line smoke test — if these run, the integration is answered:

```html
<script src="voxa-charts.umd.js"></script>
<div id="c" style="height:400px"></div>
<script>
  const chart = Voxa.createChart(document.getElementById('c'), { timeframe: '1m' });
  chart.setSeries({ symbol: 'BTC/USD', timeframe: '1m', bars });
  chart.pushUpdate({ t: Date.now(), price: 100 });
  chart.resize();
  chart.destroy();
</script>
```

A container with zero height says so once, loudly: `voxa-charts: container needs a non-zero
height`.

Full reference — the public verbs, update-rules table, Frame shape, theme tokens, the
`<voxa-chart>` element and canvas gestures — is `docs/api.md` in the repository, alongside
`README.md` (architecture, data contract, the honest-chart story) and the self-contained demo
pages under `examples/`. MIT — see `LICENSE`.
