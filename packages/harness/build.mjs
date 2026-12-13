// Bundles the harness UI with esbuild (a root devDependency) and copies the
// static shell next to the bundle. Anything missing at the end is a hard error.

import { copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

const here = import.meta.dirname;
const uiSrc = path.join(here, "src", "ui");
const uiDist = path.join(here, "dist", "ui");
// The UI imports "voxa-charts"; there is no node_modules link (the harness does
// not declare the workspace package), so resolve the name to the library source.
const libEntry = path.resolve(here, "..", "chart", "src", "index.ts");

const outputs = ["main.js", "index.html", "styles.css"];

try {
  await stat(libEntry);
  await mkdir(uiDist, { recursive: true });
  await build({
    entryPoints: [path.join(uiSrc, "main.ts")],
    outfile: path.join(uiDist, "main.js"),
    bundle: true,
    format: "esm",
    target: "es2023",
    alias: { "voxa-charts": libEntry },
  });
  await copyFile(path.join(uiSrc, "index.html"), path.join(uiDist, "index.html"));
  await copyFile(path.join(uiSrc, "styles.css"), path.join(uiDist, "styles.css"));
  for (const name of outputs) await stat(path.join(uiDist, name));
  console.log(`[ui] built dist/ui (${outputs.join(", ")})`);
} catch (error) {
  console.error("[ui] build failed:", error instanceof Error ? error.message : error);
  process.exit(1);
}
