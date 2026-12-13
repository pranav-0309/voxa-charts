# Voxa Charts

A zero-dependency canvas charting engine in TypeScript whose numbers are computed in a DOM-free
core, whose renderer only draws a pre-projected frame, and whose first-class job is telling you
the truth about your data — gaps, staleness, and revisions included.

> No charting library under it. No framework around it. One core you could reimplement in Dart.

**Live demo:** <https://voxa-charts-harness.onrender.com/> — login `demo` / `demo1234`
(Render free tier, so give it a few seconds to wake).

Built for the Twelve Data real-time market charts hackathon. The repo holds two things: the
library (the deliverable) and a small server harness that feeds it real bars.

## Architecture

```
core/       pure TS. Zero DOM, zero imports outside core.  →  Frame
render/     Canvas 2D. draw(ctx, frame). Reads the frame, owns nothing.
platform/   RAF, pointer, wheel, touch, ResizeObserver, DPR. The only place `window` exists.
api/        createChart(). Wires the three together.
elements/   <voxa-chart>, a self-contained custom element over the API (small local data mirror).
```

The boundary is one plain object: the **Frame**. `core` emits pre-projected screen coordinates
(pixels, never prices); the renderer draws them and inverts nothing. Two consequences, and they
are the whole portability argument:

1. **The core is testable in Node with no canvas.** Tests assert numbers — "at 400px wide with 100
   bars, bar 40 starts at x=160." No mocks, no jsdom, no headless browser.
2. **Porting to Flutter is mechanical.** `core` → Dart (plain arrays, integer timestamps),
   `render` → `CustomPainter` against the same Frame, `platform` → Flutter gestures.

This is enforced, not promised: `tsconfig.core.json` compiles `src/core/**` **without the DOM
lib**, so `document` is a compile error inside the core. `packages/chart` ships
`"dependencies": {}` — every dependency would be a Dart rewrite in the port.

## Run it locally

Node 22+ and pnpm 12 (`npm i -g pnpm`). Nothing else — the library has zero dependencies.

```sh
pnpm install
pnpm check   # 3 x tsc --noEmit (core without DOM lib, chart, harness)
pnpm test    # node:test via tsx — all core math, API, server and security gates
pnpm build   # bundles + declarations + self-contained examples + the harness UI
```

### The harness (live bars, WebSockets, chaos controls)

Run `pnpm build` first: it produces the harness UI at `packages/harness/dist/ui`, and the server
serves it. Then:

```sh
cp .env.example .env          # Windows: Copy-Item .env.example .env
# edit .env: paste TWELVEDATA_API_KEY=... to stream live bars.
# Leave it empty and the server boots a labelled replay feed instead — same code path.
pnpm start                    # http://localhost:8787   (pnpm dev = tsx watch)
```

Open <http://localhost:8787>. The login is prefilled (`demo` / `demo1234`; change it with
`APP_USER` / `APP_PASSWORD` in `.env`). That page is the engine fed by the server's single
WebSocket — pan, zoom, switch timeframe, then the chaos buttons (duplicate, out-of-order, stall,
reconnect, drop 3 bars). Two more things worth trying: `GET /api/health` reports uptime, WS
clients and whether the feed is `key-present` or `replay`; and the same URL on a phone gives
pinch-zoom and long-press. `PORT` in `.env` moves the server.

### The examples (no server, no key, no build)

`examples/vanilla.html` and `examples/replay.html` are self-contained: double-click either one.
It opens over `file://` with the bundle and 600 deterministic bars inlined — no build step, no
network, no login.

## Use it

Published as **`voxa-charts`** on npm — <https://www.npmjs.com/package/voxa-charts>

```sh
npm i voxa-charts
```

Three ways to consume it, all from one source:

**ESM** — `import { createChart } from "voxa-charts"`

```ts
import { createChart, type Bar } from "voxa-charts";
const chart = createChart(document.getElementById("c")!, { timeframe: "1m", symbol: "BTC/USD" });
```

**UMD** — one global, `Voxa`:

```html
<script src="voxa-charts.umd.js"></script>
```

**Custom element** — Shadow DOM, no CSS to import:

```html
<script src="voxa-charts-element.js"></script>
<voxa-chart symbol="BTC/USD" timeframe="1m" theme="dark" height="420"></voxa-chart>
<script>
  document.querySelector("voxa-chart").setBars(bars);
</script>
```

Wheel over the chart zooms (that is the gesture); page scrolling works everywhere outside the
canvas. Drag pans, pinch zooms, long-press/mouse-move drives the crosshair.

The smoke test from `docs/idea.md`, verbatim — if these ten lines run on your machine, the
integration is answered:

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
height`. jsdom/Node without canvas gets one clear error at construction, not a null dereference
three frames later.

## The data contract

One canonical bar shape, documented in five lines:

```ts
{ t: number; o: number; h: number; l: number; c: number; v?: number }
```

- `t` is the bar's **open time in unix seconds**. Milliseconds (`t > 1e12`) are accepted and
  divided by 1000 once at the API boundary — unit mismatch is the most common integration bug in
  this category and it costs two lines to tolerate.
- A **tick** update is `{ t, price, volume? }`; a **closed bar** update is `{ t, o, h, l, c, v? }`.
  The shape decides which it is. Both or neither throws.
- Rejected with `bar shape: expected { t, o, h, l, c, v? } ...`: NaN/non-finite fields, `l > h`,
  `o` outside `[l, h]`, `c` outside `[l, h]`. No silent coercion.

## Public API

These verbs, these events, this getter — **nothing else is exported** (plus the types and the two
theme palettes, see `docs/api.md`).

| Verb | What it does |
|---|---|
| `createChart(container, options?)` | One chart in one container. `create → destroy → create` is a supported sequence. |
| `chart.setSeries({ symbol, timeframe, bars })` | Primary candles. On reconnect it keeps your zoom and scroll — no jump. A timeframe switch keeps the moment at the right edge and opens on at least 60 bars (a readable trend), remembering your span. |
| `chart.prependHistory(olderBars)` | Older page; the left edge stays put, duplicate `t` keeps the newer bar. |
| `chart.addComparison({ symbol, bars, color? })` | A line on the shared compare axis. Max 3, replaces same symbol. |
| `chart.removeComparison(symbol)` | Frees the slot. |
| `chart.setCompare({ mode?, anchorT? })` | Pin the compare anchor (unix seconds; `null` re-pins to the left edge) and pick `percent` or `beta`. |
| `chart.getCompare()` | `{ mode, anchorT }` — the pinned timestamp, so a host can assert it survived a pan or a reconnect. |
| `chart.pushUpdate({ t, price, volume? })` | Live tick — the core buckets it into the open bar. An optional second `symbol` argument targets a comparison line. |
| `chart.pushUpdate({ t, o, h, l, c, v? })` | Closed bar — the core revises it. Duplicates/out-of-order/gaps are counted, never swallowed. An optional second `symbol` argument targets a comparison line. |
| `chart.setDrawings(items)` | `hline` / `zone` / `marker`, in price and time coordinates. |
| `chart.setIndicators(items)` | `sma` `ema` `rsi` `atr` `macd` `bb` `vwap`. |
| `chart.setSessions(on)` | Session levels as a live option: no canvas rebuild, no lost view. |
| `chart.setView({ from, to })` | Unix seconds, not indices. |
| `chart.getView()` | `{ from, to }` — so a harness can assert without touching internals. |
| `chart.resize()` | Also automatic via ResizeObserver. |
| `chart.toPNG()` | `data:image/png` of the canvas, overlays included. |
| `chart.on("needHistory", view => {})` | Fires when the view approaches the left edge of the buffer (two-screen prefetch). Returns an unsubscribe function. |
| `chart.on("crosshair", bar => {})` | The snapped bar `{ t, o, h, l, c }` or `null`. Returns an unsubscribe function. |
| `chart.destroy()` | Idempotent contract: every listener, observer, RAF and subscription freed. A later `pushUpdate` is a no-op. |
| `chart.stats` | Fresh object: `{ barsInView, fps, lastUpdateLagMs, duplicates, outOfOrder, gaps, revisions }` |

Full reference, update-rules table, Frame shape and theme tokens: **`docs/api.md`**.

## The honest chart

TradingView draws candles straight across a feed outage. You cannot tell "nobody traded" from
"the data is broken." This chart says which:

- **Gaps** — a hatched band with the missing-bar count wherever `Δt > 1.5 × step`. Quiet for
  expected holes (weekends on equities), loud for an unexpected hole on a 24/7 crypto feed.
- **Staleness** — when `now − lastBar.t` passes two bars, the right edge desaturates and the last
  price tag greys. When the socket dies, the chart *looks* dead instead of looking calm.
- **Revisions** — a late correction to a bar older than the last one flashes it for 600 ms. You
  see the data being corrected instead of silently disagreeing with a chart you looked at earlier.

**Compare** puts up to three symbols on one rebased axis with one crosshair and one legend.
TradingView rebases to the first *visible* bar, so every pan silently changes the question. Here
the anchor is an absolute timestamp: the first comparison pins the current left edge, and
`setCompare({ anchorT: 1751500800 })` pins any moment you choose. Pan, zoom, reconnect, switch
1m → 1h — the percentages at a given bar and the dashed `since …` line do not move. Every line is
0% at the anchor by construction.

`setCompare({ mode: "beta" })` keeps the primary's raw percent line and plots each comparison's
**excess return** instead: `rₛ − β · rₚ`, where `β` is estimated on the last 120 aligned returns
ending at the anchor. That separates "it went up more" from "it did better for the risk taken",
and the legend states the beta (`β 1.42`, or `β n/a` when the overlap is short). Adding compare
cost one dashed line in the renderer and one pure module in `core/` — the Frame argument, not a
second chart mode.

**Indicators** are seven in-house pure functions over `Bar[]` with shared math and a streaming
cache, streaming-safe, with `null` warmup — a zero is a lie the y-axis believes. **Drawings** are `hline`, `zone`, `marker` in
price/time coordinates, so they survive zoom, resize and timeframe switches. Session levels
(prior-day high/low/close, current open) are a built-in overlay.

## The harness (evidence, not the product)

```sh
pnpm start        # server + built UI on :8787  (pnpm dev = watch mode)
```

- **Login is prefilled: `demo` / `demo1234`.** One user from env, no signup. Nothing is visible or
  mutable without a session — `/api/history`, `/api/sessions`, `/api/state` and the `/ws` upgrade
  all check it. The one deliberate exception is `/api/health`, an unauthenticated liveness
  probe for load balancers that returns only `{ ok, uptime, rev, wsClients, feed }` — labels, no
  secrets, no key material.
- **Build regenerates.** `pnpm build` rewrites the bundles, declarations, `examples/vanilla.html`,
  `examples/replay.html` (from `examples/src/*.template.html`) and the harness UI
  (`packages/harness/dist/ui`). Edit the templates and sources, never the generated pages.
- **Replay vs live.** With `TWELVEDATA_API_KEY` set, the server streams Twelve Data price ticks.
  Without it, a clearly logged replay ticker synthesizes ticks from seeded 1m data. Same client
  path either way.
- **Chaos panel** — `duplicate`, `out-of-order`, `drop 3 bars`, `stall`, `resume`, reconnect.
  Thirty lines of demo code that turn every graded edge case into a button a judge can press.
- **Reconnect drill** — kill the upstream socket on stage, watch the staleness band appear, then
  watch `setSeries` restore the feed with no scroll jump and no lost zoom.

Environment (`.env`, see `.env.example`):

| Var | Purpose |
|---|---|
| `TWELVEDATA_API_KEY` | Server-side only. Unset = labelled replay data. |
| `SYMBOLS` | Comma-separated symbols to seed (default `BTC/USD,EUR/USD`). |
| `API_KEY` | Required on `/api/agent/*`. |
| `APP_USER` / `APP_PASSWORD` | The single user (default `demo` / `demo1234`). |
| `SESSION_SECRET` | Signs the session cookie. Unset = sessions die on restart. |
| `PORT` | Server port (default `8787`). |

Demo script (also in `docs/idea.md`): open the harness (login is prefilled) → open
`examples/vanilla.html` **from the filesystem** (same engine, no build, no network) → pan, zoom,
point at `stats` → switch 1m → 1h (the view stays on the same moment) → press duplicate, then
out-of-order (counters tick, nothing moves) → kill the feed (staleness band) → reconnect
(`setSeries`, no jump) → drop 3 bars (gap hatch) → add ETH/EUR comparisons (rebased, one
crosshair — *this added no renderer code*) → RSI 14 + a `zone` on the session high → `toPNG()` →
open `examples/replay.html` for the zero-backend proof → same link on a phone: pan, pinch,
long-press.

## Data hygiene, honestly

Raw series live in the chart's closure. Not on `window`, not in DOM attributes. Only the visible
slice is projected and drawn. But the honest limit: **anything the browser receives is readable
by anyone with devtools.** Client-side obfuscation is theatre. The real protection is
architectural — the Twelve Data key never leaves the server, and the library never touches the
network or holds a credential. The host loads history and owns the socket.

## Build outputs and layout

`pnpm build` produces, with no runtime dependencies anywhere in `packages/chart`:

| Output | What |
|---|---|
| `packages/chart/dist/voxa-charts.js` | ESM |
| `packages/chart/dist/voxa-charts.umd.js` | IIFE, one global: `Voxa` |
| `packages/chart/dist/voxa-charts-element.js` | IIFE, self-registering `<voxa-chart>` |
| `packages/chart/dist/voxa-charts-element.mjs` | ESM, self-registering + `VoxaChartElement` export |
| `packages/chart/dist/types/**` | `tsc` declarations (`dist/types/elements/index.d.ts` included) |
| `examples/vanilla.html`, `examples/replay.html` | Self-contained pages: UMD bundle and fixture inlined. Open from `file://`, no build step. |
| `examples/fixtures/btc-1m.json` | 600 deterministic 1m bars (seeded, byte-stable). |
| `packages/harness/dist/ui/` | Harness UI (`main.js`, `index.html`, `styles.css`) for `pnpm start`. |

```
packages/chart     the library — "dependencies": {}
packages/harness   express, ws, dotenv — evidence only, not shipped
examples/          vanilla.html · replay.html · fixtures/ · src/ templates · ts-example/
docs/              idea.md · contracts.md · api.md · deploy.md · ...
```

## Deployment and publishing

The harness ships as one container (`Dockerfile`) on Render's free web service (`render.yaml`):
<https://voxa-charts-harness.onrender.com/>. WebSockets included, spins down when idle, so warm
it up before a demo. Set
`TWELVEDATA_API_KEY` in the dashboard; `SESSION_SECRET` is generated. Login stays
`demo` / `demo1234` so a judge is never blocked.

The library publishes to npm as **`voxa-charts`**:

```sh
pnpm check && pnpm test && pnpm build
cd packages/chart && npm publish --access public
```

After that, `unpkg`/`jsDelivr` serve `voxa-charts/dist/voxa-charts.umd.js` for a plain `<script>`
tag. The library itself is never hosted: shipping a live URL is the demo, shipping a port is the
product.

## License

MIT — see `LICENSE`.
