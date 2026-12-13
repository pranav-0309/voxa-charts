// Builds the library: ESM + IIFE (global "Voxa") bundles, the self-registering
// element bundles (IIFE for classic <script>, ESM for `import "voxa-charts/element"`),
// tsc declarations, and the self-contained examples pages. The harness UI builds
// through its own script when present (skip with SKIP_HARNESS=1).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chartDir = path.join(root, "packages", "chart");
const entry = path.join(chartDir, "src", "index.ts");
const elementEntry = path.join(chartDir, "src", "elements", "index.ts");
const outdir = path.join(chartDir, "dist");

const run = (cmd, args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: root, stdio: "inherit", ...options });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(" ")} exited with code ${code}`)),
    );
  });

const bundle = (options) =>
  build({
    bundle: true,
    target: "es2023",
    ...options,
  });

// --- library bundles -------------------------------------------------------

await bundle({ entryPoints: [entry], outfile: path.join(outdir, "voxa-charts.js"), format: "esm" });
await bundle({
  entryPoints: [entry],
  outfile: path.join(outdir, "voxa-charts.umd.js"),
  format: "iife",
  globalName: "Voxa",
});
await bundle({
  entryPoints: [elementEntry],
  outfile: path.join(outdir, "voxa-charts-element.js"),
  format: "iife",
});
await bundle({
  entryPoints: [elementEntry],
  outfile: path.join(outdir, "voxa-charts-element.mjs"),
  format: "esm",
});

// --- declarations ----------------------------------------------------------

await run(process.execPath, [
  path.join(root, "node_modules", "typescript", "bin", "tsc"),
  "-p",
  "packages/chart/tsconfig.build.json",
]);

// --- examples --------------------------------------------------------------
// Self-contained pages: the UMD bundle and the fixture are inlined so the files
// open from file:// (no fetch, no module scripts, no build step for a reviewer).

const FIXTURE_BARS = 600;
const FIXTURE_START = Math.floor(Date.UTC(2026, 11, 12, 0, 0, 0) / 1000); // fixed base: the file is byte-stable
const BUNDLE_PLACEHOLDER = "/*__VOXA_BUNDLE__*/";
const FIXTURE_PLACEHOLDER = "/*__VOXA_FIXTURE__*/";

/** Deterministic seeded walk: same seed, same bytes, every build. */
function makeFixture() {
  let seed = 0x9e3779b9;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const r2 = (x) => Math.round(x * 100) / 100;
  const bars = [];
  let c = 68_000;
  for (let i = 0; i < FIXTURE_BARS; i++) {
    const o = c;
    let h = o;
    let l = o;
    for (let k = 0; k < 8; k++) {
      c *= 1 + (rand() - 0.4994) * 0.0012;
      if (c > h) h = c;
      if (c < l) l = c;
    }
    const ro = r2(o);
    const rc = r2(c);
    bars.push({
      t: FIXTURE_START + i * 60,
      o: ro,
      h: Math.max(r2(h), ro, rc),
      l: Math.min(r2(l), ro, rc),
      c: rc,
      v: Math.round((0.5 + rand() * 5) * 1000) / 1000,
    });
  }
  return bars;
}

/** `</script` in inlined text would end the classic script element early. */
const safeForScript = (text) => text.replace(/<\/script/gi, "<\\/script");

function generateExamples() {
  const examplesDir = path.join(root, "examples");
  mkdirSync(path.join(examplesDir, "fixtures"), { recursive: true });
  const fixtureJson = JSON.stringify(makeFixture());
  writeFileSync(path.join(examplesDir, "fixtures", "btc-1m.json"), `${fixtureJson}\n`);

  const umd = readFileSync(path.join(outdir, "voxa-charts.umd.js"), "utf8");
  for (const [templateName, outName] of [
    ["vanilla.template.html", "vanilla.html"],
    ["replay.template.html", "replay.html"],
  ]) {
    const template = readFileSync(path.join(examplesDir, "src", templateName), "utf8");
    if (!template.includes(BUNDLE_PLACEHOLDER) || !template.includes(FIXTURE_PLACEHOLDER)) {
      throw new Error(`examples/src/${templateName}: missing bundle/fixture placeholder`);
    }
    const html = template
      .replace(BUNDLE_PLACEHOLDER, () => safeForScript(umd))
      .replace(FIXTURE_PLACEHOLDER, () => safeForScript(fixtureJson));
    if (/<script[^>]*\bsrc\s*=|<link[^>]*\bhref\s*=|\bfetch\s*\(/i.test(html)) {
      throw new Error(`examples/${outName}: not self-contained (external src/href or fetch)`);
    }
    writeFileSync(path.join(examplesDir, outName), html);
  }
  console.log(`examples: vanilla.html + replay.html generated (fixture: ${FIXTURE_BARS} bars)`);
}

generateExamples();

// --- harness UI (owned by the harness package) ------------------------------

const harnessBuild = path.join(root, "packages", "harness", "build.mjs");
if (process.env.SKIP_HARNESS) {
  console.log("harness: UI build skipped (SKIP_HARNESS is set)");
} else if (existsSync(harnessBuild)) {
  await run("pnpm", ["--filter", "@voxa/harness", "build"], { shell: true });
} else {
  console.log("harness: UI build skipped (packages/harness/build.mjs not present)");
}
