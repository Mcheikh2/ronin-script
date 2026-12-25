import { type Capabilities, compile, type CostModel, type Program, VM } from "../src/index.ts";
import { generateProgram } from "../tests/support/generator.ts";
import { testCapabilities } from "../tests/support/run.ts";
import { ADVERSARIES } from "./lib/adversarial.ts";
import { benchHost } from "./lib/hosts.ts";
import { benchPrograms } from "./lib/programs.ts";
import { median, percentile } from "./lib/stats.ts";

/**
 * Experiment F: is fuel a time budget? For each program, the wall time of a run divided by the fuel it
 * used, under the flat model (one unit per instruction) and the weighted model (the default). A model
 * that predicts time well gives every program about the same nanoseconds per unit.
 *
 * The weighted model's divisors (src/costs.ts) were set while looking at the benchmark and adversarial
 * programs, so those two groups are not independent of the model. The generated programs were not
 * looked at when the divisors were chosen: they are the validation set.
 */
export interface FuelTimeRow {
  readonly program: string;
  readonly group: "benchmark" | "adversarial";
  readonly what: string;
  readonly flatNsPerUnit: number;
  readonly weightedNsPerUnit: number;
  readonly flatFuel: number;
  readonly weightedFuel: number;
}

export interface Spread {
  readonly min: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  /** max / p50: how much slower than typical the worst program is per unit. */
  readonly worstOverTypical: number;
}

export interface FuelTimeResult {
  readonly rows: readonly FuelTimeRow[];
  readonly runs: number;
  readonly spread: { readonly flat: Spread; readonly weighted: Spread };
  readonly validation: {
    readonly seeds: readonly [number, number];
    readonly programs: number;
    readonly minMsPerSample: number;
    readonly flat: Spread;
    readonly weighted: Spread;
  };
  /** Longest time one million units of fuel took in any measured program, in milliseconds. */
  readonly worstMsPerMillion: { readonly flat: number; readonly weighted: number };
}

function makeVM(program: Program, costModel: CostModel, memoryLimit: number, capabilities: Capabilities): VM {
  return new VM(program, { fuel: 1e12, costModel, memoryLimit, capabilities });
}

/** Median over `runs` samples of nanoseconds per fuel unit; a sample repeats runs until `minMs` passed. */
function nsPerUnit(program: Program, model: CostModel, memoryLimit: number, caps: () => Capabilities, runs: number, minMs = 0): { ns: number; fuel: number } {
  const samples: number[] = [];
  let fuel = 0;
  makeVM(program, model, memoryLimit, caps()).run(); // warm-up
  for (let i = 0; i < runs; i++) {
    let elapsed = 0;
    let used = 0;
    do {
      const vm = makeVM(program, model, memoryLimit, caps());
      const t0 = performance.now();
      const r = vm.run();
      elapsed += performance.now() - t0;
      used += r.fuelUsed;
      fuel = r.fuelUsed;
    } while (elapsed < minMs);
    samples.push((elapsed * 1e6) / used);
  }
  return { ns: median(samples), fuel };
}

function spread(xs: readonly number[]): Spread {
  const p50 = percentile(xs, 50);
  const max = Math.max(...xs);
  return { min: Math.min(...xs), p50, p95: percentile(xs, 95), max, worstOverTypical: max / p50 };
}

export function runFuelTime(runs = 5, validationCount = 300, log: (s: string) => void = () => {}): FuelTimeResult {
  const rows: FuelTimeRow[] = [];
  const cases = [
    ...benchPrograms().map((p) => ({ name: p.name, group: "benchmark" as const, what: p.what, source: p.source, memoryLimit: 1 << 26, caps: (): Capabilities => benchHost() })),
    ...ADVERSARIES.map((a) => ({ name: a.name, group: "adversarial" as const, what: a.what, source: a.source, memoryLimit: a.memoryLimit ?? 1 << 26, caps: (): Capabilities => a.capabilities ?? {} })),
  ];
  for (const c of cases) {
    const compiled = compile(c.source);
    if (!compiled.ok) throw new Error(`${c.name} does not compile`);
    const flat = nsPerUnit(compiled.program, "flat", c.memoryLimit, c.caps, runs);
    const weighted = nsPerUnit(compiled.program, "weighted", c.memoryLimit, c.caps, runs);
    rows.push({
      program: c.name, group: c.group, what: c.what,
      flatNsPerUnit: flat.ns, weightedNsPerUnit: weighted.ns, flatFuel: flat.fuel, weightedFuel: weighted.fuel,
    });
    log(`  ${c.name.padEnd(15)} flat ${flat.ns.toFixed(1).padStart(9)} ns/unit   weighted ${weighted.ns.toFixed(1).padStart(6)} ns/unit`);
  }
  // Validation: generated programs that finish and use at least 2,000 units, each sample at least 4 ms.
  const minMsPerSample = 4;
  const seeds: [number, number] = [500_000, 500_000 + validationCount - 1];
  const vf: number[] = [];
  const vw: number[] = [];
  const caps = (): Capabilities => testCapabilities([]);
  for (let seed = seeds[0]; seed <= seeds[1]; seed++) {
    const compiled = compile(generateProgram(seed, { hostility: 0 }));
    if (!compiled.ok) continue;
    const probe = new VM(compiled.program, { fuel: 5_000_000, capabilities: caps(), memoryLimit: 1 << 22 }).run();
    if (probe.status !== "done" || probe.fuelUsed < 2000) continue;
    vf.push(nsPerUnit(compiled.program, "flat", 1 << 22, caps, 3, minMsPerSample).ns);
    vw.push(nsPerUnit(compiled.program, "weighted", 1 << 22, caps, 3, minMsPerSample).ns);
  }
  log(`  validation: ${vf.length} generated programs timed`);
  const worst = (key: "flatNsPerUnit" | "weightedNsPerUnit", extra: readonly number[]): number => Math.max(...rows.map((r) => r[key]), ...extra);
  return {
    rows, runs,
    spread: { flat: spread(rows.map((r) => r.flatNsPerUnit)), weighted: spread(rows.map((r) => r.weightedNsPerUnit)) },
    validation: { seeds, programs: vf.length, minMsPerSample, flat: spread(vf), weighted: spread(vw) },
    // X ns per unit times one million units is X ms, so the worst ns per unit is the worst ms per million.
    worstMsPerMillion: { flat: worst("flatNsPerUnit", vf), weighted: worst("weightedNsPerUnit", vw) },
  };
}
