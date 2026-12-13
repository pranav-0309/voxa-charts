// Self-registering <voxa-chart> entry: importing this module (or loading
// dist/voxa-charts-element.js) defines the element exactly once and exports
// the class. Declarations land at dist/types/elements/index.d.ts.

export { VoxaChartElement } from "./voxa-chart.ts";

import { VoxaChartElement } from "./voxa-chart.ts";

if (typeof customElements !== "undefined" && customElements.get("voxa-chart") === undefined) {
  customElements.define("voxa-chart", VoxaChartElement);
}
