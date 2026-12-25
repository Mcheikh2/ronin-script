import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { runThroughput } from "./a-throughput.ts";
import { runExactness } from "./b-fuel-exact.ts";
import { runMemory } from "./c-memory.ts";
import { runDifferential, runFuzz } from "./d-fuzz.ts";
import { runFuelTime } from "./f-fuel-time.ts";
import { runDeterminism } from "./g-determinism.ts";
import { machine } from "./lib/machine.ts";
import { type Results, writeReport } from "./report.ts";

/**
 * Runs every experiment and writes results/results.json, docs/RESULTS.md and docs/charts/*.svg.
 *
 *   npm run experiments                    the published configuration (about a minute and a half here)
 *   npm run experiments -- --quick         smaller samples, for a smoke test: writes results/quick/
 *                                          (git-ignored) and leaves the published results alone
 *   npm run experiments -- --report-only   rewrite docs/RESULTS.md and the charts from results/results.json
 *
 * The exit code is 1 if any invariant was violated (fuel, memory, host exceptions, engine agreement,
 * determinism), in either mode.
 */
const quick = process.argv.includes("--quick");
const root = new URL("../", import.meta.url);
const log = (s: string): void => {
  process.stdout.write(`${s}\n`);
};

function git(args: string[]): string {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

const seconds: Record<string, number> = {};
function step<T>(name: string, title: string, f: () => T): T {
  log(`\n${title}`);
  const t0 = performance.now();
  const value = f();
  seconds[name] = (performance.now() - t0) / 1000;
  log(`  (${seconds[name].toFixed(1)} s)`);
  return value;
}

if (process.argv.includes("--report-only")) {
  const saved = JSON.parse(readFileSync(new URL("results/results.json", root), "utf8")) as Results;
  writeReport(saved, new URL("docs/", root));
  log(`Rewrote docs/RESULTS.md and docs/charts/ from results/results.json (measured ${saved.date}).`);
  process.exit(0);
}

const m = machine();
log(`Ronin Script experiments${quick ? " (quick run: smaller samples)" : ""}`);
log(`${m.cpu}, ${m.logicalCores} logical cores, ${m.memoryGiB} GiB; ${m.os}; Node ${m.node}`);

const throughput = step("speed", "A. Speed: bytecode VM against the tree-walker", () => runThroughput(quick ? 3 : 10, quick ? 1 : 3, log));
const exactness = step("exactness", "B. Fuel accuracy: budget N, N - 1 and slices", () => runExactness(1, quick ? 60 : 400, log));
const memory = step("memory", "C. Memory per value: model against V8 heap", () => runMemory(log));
const fuzz = step("fuzz", "D. Fuzzing: random programs against the host's invariants", () => runFuzz(quick ? 300 : 3000, log));
const differential = step("differential", "E. Differential testing: VM against tree-walker", () => runDifferential(quick ? 200 : 2000, log));
const fuelTime = step("fuel-time", "F. Fuel as time: nanoseconds per unit, flat and weighted", () => runFuelTime(quick ? 3 : 5, quick ? 60 : 600, log));
const determinism = step("determinism", "G. Determinism: other processes, other V8 flags, slices", () => runDeterminism(1, quick ? 60 : 300, 7, log));

const commit = git(["rev-parse", "--short", "HEAD"]) || "unknown";
const dirty = git(["status", "--porcelain", "--", "src", "experiments", "tests"]) !== "";
const results: Results = {
  date: new Date().toISOString(),
  commit,
  dirty,
  command: quick ? "npm run experiments -- --quick" : "npm run experiments",
  quick,
  machine: m,
  seconds,
  throughput,
  exactness,
  memory,
  fuzz,
  differential,
  fuelTime,
  determinism,
};
// A quick run never replaces the published results.
const resultsDir = new URL(quick ? "results/quick/" : "results/", root);
const reportDir = quick ? resultsDir : new URL("docs/", root);
mkdirSync(resultsDir, { recursive: true });
writeFileSync(new URL("results.json", resultsDir), `${JSON.stringify(results, null, 2)}\n`);
writeReport(results, reportDir);
const bad = exactness.violationCount + fuzz.hostExceptions + fuzz.internalErrors + fuzz.overBudget + fuzz.overMemory
  + (differential.compared - differential.agreed) + determinism.processes.filter((p) => !p.matches).length
  + (determinism.sliced.programs - determinism.sliced.equal);
const written = quick ? "results/quick/ (results.json, RESULTS.md, charts/)" : "results/results.json, docs/RESULTS.md and docs/charts/";
log(`\nWrote ${written} (commit ${commit}${dirty ? " plus uncommitted changes" : ""}).`);
log(bad === 0 ? "Every invariant held." : `${bad} invariant violations: see docs/RESULTS.md.`);
process.exitCode = bad === 0 ? 0 : 1;
