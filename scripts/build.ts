/**
 * Build: type-check and compile the library, the playground and its server to JavaScript in dist/,
 * then copy the playground's page, styles, fonts (with their licences), the example scripts and the
 * measured charts next to them.
 *
 *   npm run build
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const at = (p: string): string => fileURLToPath(new URL(p, root));

function copy(from: string, to: string): void {
  mkdirSync(fileURLToPath(new URL(".", new URL(to, root))), { recursive: true });
  copyFileSync(at(from), at(to));
}

rmSync(at("dist"), { recursive: true, force: true });
execFileSync(process.execPath, [at("node_modules/typescript/bin/tsc"), "-p", at("tsconfig.build.json")], { stdio: "inherit" });

for (const f of ["index.html", "style.css", "favicon.svg"]) copy(`playground/${f}`, `dist/playground/${f}`);

const fonts: [string, string][] = [
  ["@fontsource/inconsolata/files/inconsolata-latin-400-normal.woff2", "inconsolata-400.woff2"],
  ["@fontsource/inconsolata/files/inconsolata-latin-700-normal.woff2", "inconsolata-700.woff2"],
  ["@fontsource/libertinus-serif/files/libertinus-serif-latin-400-normal.woff2", "libertinus-serif-400.woff2"],
  ["@fontsource/libertinus-serif/files/libertinus-serif-latin-400-italic.woff2", "libertinus-serif-400-italic.woff2"],
  ["@fontsource/libertinus-serif/files/libertinus-serif-latin-600-normal.woff2", "libertinus-serif-600.woff2"],
];
for (const [from, to] of fonts) copy(`node_modules/${from}`, `dist/playground/fonts/${to}`);
copy("node_modules/@fontsource/inconsolata/LICENSE", "dist/playground/fonts/LICENSE-Inconsolata.txt");
copy("node_modules/@fontsource/libertinus-serif/LICENSE", "dist/playground/fonts/LICENSE-Libertinus-Serif.txt");

for (const f of readdirSync(at("examples")).filter((n) => n.endsWith(".ronin"))) copy(`examples/${f}`, `dist/examples/${f}`);

if (existsSync(at("docs/charts"))) {
  for (const f of readdirSync(at("docs/charts")).filter((n) => n.endsWith(".svg"))) copy(`docs/charts/${f}`, `dist/playground/charts/${f}`);
}

// A short summary of the measured results for the playground's appendix.
if (existsSync(at("results/results.json"))) {
  const r = JSON.parse(readFileSync(at("results/results.json"), "utf8"));
  const speedups: number[] = r.throughput.rows.map((x: { speedup: number }) => x.speedup);
  const summary = {
    date: r.date,
    commit: r.commit,
    machine: `${r.machine.cpu}, Node ${r.machine.node}`,
    speedup: { min: Math.min(...speedups), max: Math.max(...speedups), programs: speedups.length },
    exactness: { checks: r.exactness.checks, exactOk: r.exactness.exactOk, sliceRuns: r.exactness.sliceRuns, sliceOk: r.exactness.sliceOk },
    fuzz: {
      programs: r.fuzz.sources.reduce((s: number, x: { programs: number }) => s + x.programs, 0),
      problems: r.fuzz.hostExceptions + r.fuzz.internalErrors + r.fuzz.overBudget + r.fuzz.overMemory,
    },
    fuelTime: { flatWorst: r.fuelTime.spread.flat.worstOverTypical, weightedWorst: r.fuelTime.spread.weighted.worstOverTypical },
  };
  writeFileSync(at("dist/playground/results.json"), `${JSON.stringify(summary, null, 2)}\n`);
}

for (const f of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) if (existsSync(at(f))) copy(f, `dist/${f}`);

console.log("Built dist/: library (dist/src), playground (dist/playground), examples (dist/examples).");
