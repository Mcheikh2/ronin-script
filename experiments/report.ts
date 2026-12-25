import { mkdirSync, writeFileSync } from "node:fs";
import { NATIVE_SEARCH_MAX } from "../src/costs.ts";
import { COSTS, SIZE } from "../src/index.ts";
import type { ThroughputResult } from "./a-throughput.ts";
import type { ExactnessResult } from "./b-fuel-exact.ts";
import type { MemoryResult } from "./c-memory.ts";
import type { DifferentialResult, FuzzResult } from "./d-fuzz.ts";
import type { FuelTimeResult, Spread } from "./f-fuel-time.ts";
import type { DeterminismResult } from "./g-determinism.ts";
import type { Machine } from "./lib/machine.ts";
import { geomean } from "./lib/stats.ts";
import { barChart, dumbbellLog, pairedBars } from "./lib/svg.ts";

/** Everything one run of `npm run experiments` measured, as saved in results/results.json. */
export interface Results {
  readonly date: string;
  readonly commit: string;
  readonly dirty: boolean;
  readonly command: string;
  readonly quick: boolean;
  readonly machine: Machine;
  readonly seconds: Record<string, number>;
  readonly throughput: ThroughputResult;
  readonly exactness: ExactnessResult;
  readonly memory: MemoryResult;
  readonly fuzz: FuzzResult;
  readonly differential: DifferentialResult;
  readonly fuelTime: FuelTimeResult;
  readonly determinism: DeterminismResult;
}

const n0 = (x: number): string => Math.round(x).toLocaleString("en-US");
const n1 = (x: number): string => x.toFixed(1);
const n2 = (x: number): string => x.toFixed(2);
const pct = (a: number, b: number): string => (b === 0 ? "n/a" : `${((100 * a) / b).toFixed(1)}%`);

function table(head: readonly string[], rows: readonly (readonly string[])[], align?: readonly ("l" | "r")[]): string {
  const sep = head.map((_, i) => ((align?.[i] ?? "l") === "r" ? "---:" : "---"));
  return [head, sep, ...rows].map((r) => `| ${r.join(" | ")} |`).join("\n");
}

function procLabel(p: { code: string; flags: readonly string[] }): string {
  return `${p.code === "javascript" ? "JavaScript build" : "TypeScript source"}, node ${p.flags.join(" ") || "(no flags)"}`;
}

function spreadRow(name: string, s: Spread): string[] {
  return [name, n1(s.min), n1(s.p50), n1(s.p95), n1(s.max), `${n1(s.worstOverTypical)}x`];
}

/** Write docs/RESULTS.md and the charts in docs/charts/ from measured results. */
export function writeReport(r: Results, docsDir: URL): void {
  const charts = new URL("charts/", docsDir);
  mkdirSync(charts, { recursive: true });
  const t = r.throughput;
  const speedups = t.rows.map((row) => row.speedup);
  const gm = geomean(speedups);
  writeFileSync(new URL("speedup.svg", charts), barChart({
    title: "Bytecode VM against the tree-walking interpreter",
    subtitle: `Same programs, same answers. Median of ${t.runs} runs after ${t.warmup} warm-up runs; weighted fuel model.`,
    footer: `Measured ${r.date.slice(0, 10)} on ${r.machine.cpu}, Node ${r.machine.node}. Source: results/results.json.`,
    rows: t.rows.map((row) => ({ label: row.program, value: row.speedup, text: `${n2(row.speedup)}x` })),
    ref: { value: 1, label: "as fast" },
    axisLabel: "tree-walker time divided by VM time (higher: the VM is faster)",
  }));
  const ft = r.fuelTime;
  writeFileSync(new URL("fuel-time.svg", charts), dumbbellLog({
    title: "What one unit of fuel costs in time",
    subtitle: "Nanoseconds of host time per fuel unit. A good budget keeps every program close together.",
    footer: `Median of ${ft.runs} runs per program. Measured ${r.date.slice(0, 10)} on ${r.machine.cpu}, Node ${r.machine.node}.`,
    rows: ft.rows.map((row) => ({ label: row.program, a: row.flatNsPerUnit, b: row.weightedNsPerUnit, group: row.group === "benchmark" ? "Benchmarks" : "Adversarial programs" })),
    aLabel: "flat: one unit per instruction",
    bLabel: "weighted: the default cost model",
    axisLabel: "nanoseconds per fuel unit (log scale)",
  }));
  const mem = r.memory;
  writeFileSync(new URL("memory.svg", charts), pairedBars({
    title: "Bytes per value: the budget's model against V8's heap",
    subtitle: `Each value kept in a list, so both figures include its 8-byte list slot. Median of ${mem.repeats} runs.`,
    footer: `V8 heap read after forced collections (node --expose-gc). Measured ${r.date.slice(0, 10)} on ${r.machine.cpu}, Node ${r.machine.node}.`,
    rows: mem.rows.map((row) => ({ label: row.kind, a: row.v8, b: row.model })),
    aLabel: "V8 heap, bytes per value",
    bLabel: "Ronin Script model, bytes per value",
    axisLabel: "bytes per value",
  }));

  const e = r.exactness;
  const fz = r.fuzz;
  const df = r.differential;
  const dt = r.determinism;
  const m = r.machine;
  const procs = dt.processes;
  const worstFlat = ft.rows.reduce((a, b) => (b.flatNsPerUnit > a.flatNsPerUnit ? b : a));
  const worstWeighted = ft.rows.reduce((a, b) => (b.weightedNsPerUnit > a.weightedNsPerUnit ? b : a));
  const totalFuzz = fz.sources.reduce((s, x) => s + x.programs, 0);
  const ranFuzz = fz.sources.reduce((s, x) => s + x.compiled, 0);
  const statusNames = [...new Set(fz.sources.flatMap((s) => Object.keys(s.statuses)))].sort();

  const md = `# Results

Every number on this page was produced by \`${r.command}\` and is stored, unrounded, in
[results/results.json](../results/results.json). Nothing here was typed in by hand: the page and the
three charts are written by [experiments/report.ts](../experiments/report.ts).${r.quick ? "\n\n> **This is a quick run** (`--quick`): smaller sample sizes than the published configuration. Do not quote it." : ""}

## Run

| | |
| --- | --- |
| Date | ${r.date} |
| Commit | \`${r.commit}\`${r.dirty ? " plus uncommitted changes" : ""} |
| CPU | ${m.cpu}, ${m.logicalCores} logical cores |
| Memory | ${m.memoryGiB} GiB |
| OS | ${m.os}, ${m.arch} |
| Runtime | Node ${m.node}, V8 ${m.v8} |
| Wall time | ${Object.entries(r.seconds).map(([k, v]) => `${k} ${n1(v)} s`).join(", ")} |

The machine was not otherwise idle: other programs were running on it, as on any desktop. Timings are
medians so that a single slow run does not move them; the minimum and maximum are in the JSON file.

## Summary

- **Speed.** On ${t.rows.length} benchmark programs the bytecode VM was ${n2(Math.min(...speedups))}x to ${n2(Math.max(...speedups))}x as fast as the
  tree-walking interpreter that runs the same syntax tree (geometric mean ${n2(gm)}x).
- **Fuel is exact.** ${e.checks} runs (${e.programs} programs under ${e.models.length} cost models) were repeated with a budget equal to the fuel
  they used: ${e.exactOk} of ${e.checks} finished identically. With one unit less, ${e.shortOk} of ${e.checks} stopped with \`out_of_fuel\`
  within budget. ${e.sliceRuns} runs cut into slices of ${e.slices.join(", ")} units: ${e.sliceOk} of ${e.sliceRuns} gave the same output and the same total fuel.
  ${e.violationCount === 0 ? "No violations." : `**${e.violationCount} violations**, listed below.`}
- **Fuel as time.** With one unit per instruction, the slowest program took ${n0(worstFlat.flatNsPerUnit)} ns per unit (\`${worstFlat.program}\`),
  ${n0(ft.spread.flat.worstOverTypical)}x the median program. With the weighted model the slowest took ${n1(worstWeighted.weightedNsPerUnit)} ns per unit (\`${worstWeighted.program}\`),
  ${n1(ft.spread.weighted.worstOverTypical)}x the median. On ${ft.validation.programs} generated programs not used to set the costs, the weighted model's spread was ${n1(ft.validation.weighted.worstOverTypical)}x.
- **Memory.** The size model was within a factor of ${n2(Math.max(...mem.rows.map((x) => Math.max(x.model / x.v8, x.v8 / x.model))))} of V8's heap for every kind of value measured.
- **Fuzzing.** ${n0(totalFuzz)} programs (${n0(ranFuzz)} of them compiled and ran on both engines): ${fz.hostExceptions} exceptions reached the host,
  ${fz.internalErrors} internal errors, ${fz.overBudget} runs over their fuel budget, ${fz.overMemory} over their memory limit.
- **Differential testing.** ${df.compared} generated programs ran to completion on both engines; ${df.agreed} of ${df.compared} agreed on everything a script
  can observe${df.firstDisagreement === null ? "" : ` (first disagreement: ${df.firstDisagreement})`}.
- **Determinism.** ${procs.filter((p) => p.matches).length} of ${procs.length} separate Node processes (${procs.map((p) => procLabel(p)).join("; ")})
  computed the same hash over ${dt.seeds[1] - dt.seeds[0] + 1} program fingerprints as the parent process. ${dt.sliced.equal} of ${dt.sliced.programs} programs gave identical results when run in slices of ${dt.slice} units.

## 1. Speed: bytecode VM against the tree-walker

**Question.** How much faster is compiling to bytecode and running a stack VM than walking the syntax tree?

**Method.** [experiments/a-throughput.ts](../experiments/a-throughput.ts). Both engines run the same resolved syntax tree of
the same source file, with the same built-ins, the same host functions (a deterministic mock world: [experiments/lib/hosts.ts](../experiments/lib/hosts.ts))
and the same error checks, and must return the same value. Each program ran ${t.warmup} times per engine to warm up, then ${t.runs} times,
alternating engines so that drift affects both alike. Times are medians, in milliseconds, of \`performance.now()\` around \`run()\`
(compilation not included). "Instructions" is the fuel of a run under the flat model, which charges one unit per instruction.
"Debug" is the same VM running a debug build (line markers in the code for breakpoints), with no breakpoint set.

${table(
    ["program", "what it does", "instructions", "VM ms", "tree ms", "speed-up", "VM M instr/s", "tree M nodes/s", "debug build"],
    t.rows.map((row) => [`\`${row.program}\``, row.what, n0(row.instructions), n1(row.vm.median), n1(row.tree.median), `${n2(row.speedup)}x`, n0(row.vmMips), n0(row.treeMnps), `${n2(row.debugOverhead)}x`]),
    ["l", "l", "r", "r", "r", "r", "r", "r", "r"],
  )}

Geometric mean of the speed-ups: **${n2(gm)}x**. The flat cost model ran at a median of
${n2(t.rows.map((row) => row.vm.median / row.vmFlat.median).sort((a, b) => a - b)[Math.floor(t.rows.length / 2)]!)}x the speed of the weighted model (weighted time over flat time).

![Speed-up of the VM over the tree-walker](charts/speedup.svg)

**Reading.** The gap is smallest where the time goes to work both engines share (built-ins such as \`sort\`, host calls, map
lookups) and largest for calls and arithmetic in tight loops, where the tree-walker pays for recursion over nodes and the VM does not.

## 2. Fuel accuracy: is the budget exact?

**Question.** Does a script ever run past its budget, and is the fuel it reports exactly what it needed?

**Method.** [experiments/b-fuel-exact.ts](../experiments/b-fuel-exact.ts). For each program and each cost model, one run with a large
budget (${n0(20_000_000)} units) measures the fuel N it needs; programs that do not finish within that are skipped
(${e.skippedTooLong} runs). Then: a run with budget N must finish with the same status, value, output and fuel; a run with N - 1 must stop
with \`out_of_fuel\` having spent at most N - 1; and runs that start with S units and get S more each time they stop
(S = ${e.slices.join(", ")}; slice sizes that would need more than 200,000 resumptions are skipped) must give the same output and total N.
Programs: the ${t.rows.length} benchmarks, the ${ft.rows.filter((x) => x.group === "adversarial").length} adversarial programs, and generated programs with seeds
${e.generatedSeeds[0]} to ${e.generatedSeeds[1]} ([tests/support/generator.ts](../tests/support/generator.ts), memory limit 64 KiB so that heap walks happen often).

${table(["check", "passed", "of", "rate"], [
    ["budget N finishes identically", n0(e.exactOk), n0(e.checks), pct(e.exactOk, e.checks)],
    ["budget N - 1 stops within budget", n0(e.shortOk), n0(e.checks), pct(e.shortOk, e.checks)],
    ["sliced runs identical", n0(e.sliceOk), n0(e.sliceRuns), pct(e.sliceOk, e.sliceRuns)],
  ], ["l", "r", "r", "r"])}

${e.violationCount === 0 ? "No violations." : `Violations (first ten of ${e.violationCount}):\n\n${e.violations.map((v) => `- ${v}`).join("\n")}`}

**Why it holds.** Every instruction checks its whole cost before doing anything; an instruction whose cost is larger than the fuel
left does not start, and the program counter stays on it (see [docs/EXPLANATION.md](EXPLANATION.md)). Built-ins that do work proportional
to their input compute that cost before they start; the three whose cost is known only while they work (\`str\`, \`split\` and the copies
made for a capability call) stop once their work passes twice the fuel left and pause before the instruction (D-021). A heap walk is
charged its worst case before it begins, so the charge does not depend on what the walk finds.

## 3. Fuel as time

**Question.** If a host gives a script one million units, how long can that take? This is what a game engine needs to know to set a
per-frame budget.

**Method.** [experiments/f-fuel-time.ts](../experiments/f-fuel-time.ts). For every program, wall time divided by the fuel it used, under
the flat model (one unit per instruction) and the weighted model (the default: [src/costs.ts](../src/costs.ts)). Median of ${ft.runs} runs after
one warm-up run. The adversarial programs ([experiments/lib/adversarial.ts](../experiments/lib/adversarial.ts)) are written to make
one instruction or built-in do as much work as possible; the ones named \`review-...\` were added by the independent review of 2026-12-25
([VERIFICATION.md](../VERIFICATION.md)) for the attacks it found and fixed (D-020 to D-024); VERIFICATION.md gives their times before and after.
**The weighted model's divisors were chosen while looking at the benchmark and adversarial programs** (the string-search ones by the
review, while measuring the search cases), so those rows are not an independent test of it. The validation set is ${ft.validation.programs} generated
programs (seeds ${ft.validation.seeds[0]} to ${ft.validation.seeds[1]}, those that finish and use at least 2,000 units), which were not looked at
when the costs were chosen; each sample repeats the program until at least ${ft.validation.minMsPerSample} ms have passed.

${table(
    ["program", "group", "what it does", "flat ns/unit", "weighted ns/unit"],
    ft.rows.map((row) => [`\`${row.program}\``, row.group, row.what, n1(row.flatNsPerUnit), n1(row.weightedNsPerUnit)]),
    ["l", "l", "l", "r", "r"],
  )}

![Nanoseconds per fuel unit, flat and weighted](charts/fuel-time.svg)

Spread of nanoseconds per unit (worst over median shows how far one program can stretch a budget):

${table(["set", "min", "median", "p95", "max", "max / median"], [
    spreadRow("benchmarks + adversarial, flat", ft.spread.flat),
    spreadRow("benchmarks + adversarial, weighted", ft.spread.weighted),
    spreadRow(`validation (${ft.validation.programs} generated), flat`, ft.validation.flat),
    spreadRow(`validation (${ft.validation.programs} generated), weighted`, ft.validation.weighted),
  ], ["l", "r", "r", "r", "r", "r"])}

Worst measured time for one million units: **${n0(ft.worstMsPerMillion.flat)} ms** with the flat model, **${n1(ft.worstMsPerMillion.weighted)} ms** with the weighted
model. Cost constants in force: \`CALL\` ${COSTS.CALL}, \`HOST_CALL\` ${COSTS.HOST_CALL}, one unit per ${COSTS.BUILD_CHARS_PER_UNIT} characters built,
per ${COSTS.SCAN_CHARS_PER_UNIT} characters compared, per ${COSTS.SEARCH_CHARS_PER_UNIT} characters searched (per ${COSTS.LONG_SEARCH_CHARS_PER_UNIT} for needles over ${NATIVE_SEARCH_MAX} characters), per ${COSTS.ITEMS_PER_UNIT} items copied, per ${COSTS.SHIFT_PER_UNIT} slots shifted, ${COSTS.OBJECT} per object made by \`split\` or \`str\`, ${COSTS.COMPARE} per comparison in \`sort\`.

What a capability call adds to a loop iteration, beyond the loop itself (200,000 calls, median of 5 timings; the host
function itself does nothing):

${table(["capability", "ns per call"], ft.hostCalls.map((h) => [h.what, n0(h.nsPerCall)]), ["l", "r"])}

**Reading.** Under the flat model a single instruction can hide a large amount of work (comparing or splitting long strings,
copying data to the host), so a budget counted in instructions is not a time budget. The weighted model is not a time model either:
it charges work, not nanoseconds, and the ratio still varies between programs and machines. It bounds the variation instead of
leaving it open. Weighted costs are calibrated on one machine and one V8 version.

In the validation set, the quarter of programs that call the host most (median ${n1(ft.validation.byHostCalls.mostCallsPer1000)} calls per 1,000 units) ran at a
median of ${n1(ft.validation.byHostCalls.most)} ns per unit under the weighted model; the quarter that call it least (${n1(ft.validation.byHostCalls.fewestCallsPer1000)} per 1,000 units), at
${n1(ft.validation.byHostCalls.fewest)} ns. The test host used there declares
\`print\` at 2 units and \`sense\` at 5, below what those calls take (\`print\` formats its argument; \`sense\` returns a map that
the VM converts into script values, a conversion the VM does not charge by size). A capability's declared cost is the embedder's
estimate of its time; the default, ${COSTS.HOST_CALL} units, is about the cost of crossing the boundary measured above at the median
nanoseconds per unit. A host that declares 1 unit for an expensive function lets a script stretch its budget by that ratio.

## 4. Memory per value

**Question.** How close is the size model that the memory limit counts to what the values occupy on V8's heap?

**Method.** [experiments/c-memory-child.ts](../experiments/c-memory-child.ts), run in its own process with \`--expose-gc\`. A script
creates K values of one kind and keeps them all in a list. Heap use (\`process.memoryUsage().heapUsed\`) is read after two forced
collections before and after the run; the model figure is \`measureMemory()\` (reachable bytes in the model) minus the same for a
script that makes an empty list. Both are divided by K. Median of ${mem.repeats} repetitions, each in a fresh VM.
Model sizes ([src/memory.ts](../src/memory.ts)): string ${SIZE.STRING_HEADER} + ${SIZE.STRING_CHAR} per character, list ${SIZE.LIST_HEADER} + ${SIZE.SLOT} per slot, map ${SIZE.MAP_HEADER} + ${SIZE.MAP_ENTRY} per
entry, closure ${SIZE.CLOSURE_HEADER} + ${SIZE.SLOT} per capture; numbers, booleans and nil occupy only their ${SIZE.SLOT}-byte slot.

${table(["value", "K", "model bytes", "V8 bytes", "model / V8"], mem.rows.map((row) => [row.kind, n0(row.count), n1(row.model), n1(row.v8), n2(row.model / row.v8)]), ["l", "r", "r", "r", "r"])}

![Bytes per value, model against V8](charts/memory.svg)

**Reading.** The model is a budget, not a profiler: it is deterministic (the same on every machine and every V8 version, which a
heap reading is not) and it must never let a script hold much more real memory than its limit suggests. It undercounts most where
V8 boxes a number (fractions are heap objects; small integers are not) and where a closure carries V8's function object; it
overcounts long strings built by concatenation, which V8 stores as ropes that share their parts. Strings of up to 12 characters
with equal contents are counted once per reachability walk; longer strings once per reference (D-020, from the independent review:
equal long strings used to count once, so a script could hold hundreds of separate copies under one limit). The two \`copies\` rows
are separate strings equal to each other, each made a flat copy by indexing it: the 12-character row is the largest undercount left,
the 32-character row is counted per reference.

## 5. Fuzzing: random programs never crash the host or escape their budgets

**Method.** [experiments/d-fuzz.ts](../experiments/d-fuzz.ts). Four sources, ${n0(fz.sources[0]?.programs ?? 0)} programs each: generated programs with a 30% chance per statement of
planting a fault (type errors, bad indexes, endless loops and recursion, doubling strings), generated programs with three tokens
changed at random, generated programs with one to four characters changed, and random text over the language's characters
(including a NUL and a lone UTF-16 surrogate). Each source that compiles runs on the VM and on the tree-walker with
${n0(fz.fuel)} units of fuel and a ${fz.memoryLimit / 1024} KiB memory limit. Checked: no exception reaches the host (every failure must be a
result), no \`internal\` error, fuel used never above the budget, reachable memory after the run never above the limit. The memory check
reads the model itself, so it cannot find a script that holds more real memory than the model counts (the review found one by measuring
V8's heap instead: D-020).

${table(["source", "programs", "ran", "rejected by compiler", "most fuel used", "most memory held"], fz.sources.map((s) => [s.source, n0(s.programs), n0(s.compiled), n0(s.rejected), pct(s.maxFuelFraction, 1), pct(s.maxMemoryFraction, 1)]), ["l", "r", "r", "r", "r", "r"])}

How the VM runs ended:

${table(["source", ...statusNames], fz.sources.map((s) => [s.source, ...statusNames.map((k) => n0(s.statuses[k] ?? 0))]), ["l", ...statusNames.map(() => "r" as const)])}

Invariant violations: **${fz.hostExceptions}** host exceptions, **${fz.internalErrors}** internal errors, **${fz.overBudget}** runs over budget, **${fz.overMemory}** over the memory limit
(${n1(fz.seconds)} s).${fz.firstProblems.length > 0 ? `\n\n${fz.firstProblems.map((p) => `- ${p}`).join("\n")}` : ""}

The unit tests run a smaller version of the same campaign on every \`npm test\` ([tests/fuzz.test.ts](../tests/fuzz.test.ts)).

## 6. Differential testing: the two engines agree

**Method.** ${df.programs} generated programs (seeds ${df.seeds[0]} to ${df.seeds[1]}, ${df.hostility * 100}% hostility) run on both engines with the
same random seed; compared: status, returned value, error kind, message, line and column, and every line printed. Runs that ran out
of fuel on either engine are not compared (${df.skippedFuel}), because the two engines count fuel in different units.

Result: **${df.agreed} of ${df.compared}** agreed.${df.firstDisagreement === null ? "" : ` First disagreement: ${df.firstDisagreement}.`}

## 7. Determinism

**Method.** [experiments/g-determinism.ts](../experiments/g-determinism.ts). The fingerprint of a run is its status, fuel, value, error, printed
lines and memory figures. One SHA-256 over the fingerprints of generated programs ${dt.seeds[0]} to ${dt.seeds[1]} (random seed ${dt.rngSeed}) was computed in the
experiment process and again in separate Node processes. \`--jitless\` turns off every JIT tier; it runs on a JavaScript build made by
\`tsc\` for this purpose, because Node's TypeScript support needs WebAssembly, which \`--jitless\` disables. A 1 MiB young generation
(\`--max-semi-space-size=1\`) makes the garbage collector run far more often.

${table(["process", "hash", "same"], [
    ["this process", `\`${dt.hash.slice(0, 24)}...\``, "-"],
    ...procs.map((p) => [procLabel(p), p.hash === null ? (p.note ?? "did not run") : `\`${p.hash.slice(0, 24)}...\``, p.matches ? "yes" : "**no**"]),
  ])}

Running each program in slices of ${dt.slice} units (adding fuel each time it stops) gave results identical to one uninterrupted run, memory
figures included, for **${dt.sliced.equal} of ${dt.sliced.programs}** programs.${dt.sliced.first === null ? "" : ` First difference: ${dt.sliced.first}.`}

Not tested: other operating systems, other CPU architectures and other JavaScript engines. Arithmetic is IEEE 754 double
precision; the math built-ins are \`floor\`, \`ceil\`, \`round\`, \`abs\`, \`min\`, \`max\`, \`clamp\` (exact) and \`sqrt\` (correctly
rounded under IEEE 754), and numbers become text by ECMAScript's shortest round-trip rule. Results should therefore not depend on
the platform, but that is a reasoned expectation, not a measurement.

## Limitations of these measurements

- One machine, one Node version, one run of the suite. Timings on a desktop that is doing other work vary by several percent between runs.
- The benchmark programs are small and written for this experiment; they are not a standard suite, and they are not real game mods.
- The weighted cost model was tuned on the same machine and partly on the same programs it is evaluated on (see section 3).
- The tree-walker is a baseline written for this comparison by the same author, sharing the built-ins and checks; a tree-walker
  optimised on its own (closure compilation, caching) would be faster.
- The memory model's V8 figures depend on V8's object layout and pointer compression, which change between versions.
`;
  writeFileSync(new URL("RESULTS.md", docsDir), md);
}
