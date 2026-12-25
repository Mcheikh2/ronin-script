import { type Capabilities, compile, type CostModel, type HostValue, type Program, VM } from "../src/index.ts";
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

/** Time one capability call adds to a loop, beyond the loop itself. */
export interface HostOverhead {
  readonly what: string;
  readonly nsPerCall: number;
}

export interface FuelTimeResult {
  readonly rows: readonly FuelTimeRow[];
  readonly hostCalls: readonly HostOverhead[];
  readonly runs: number;
  readonly spread: { readonly flat: Spread; readonly weighted: Spread };
  readonly validation: {
    readonly seeds: readonly [number, number];
    readonly programs: number;
    readonly minMsPerSample: number;
    readonly flat: Spread;
    readonly weighted: Spread;
    /**
     * Median weighted ns per unit of the quarter of validation programs with the most capability calls
     * per 1,000 units, and of the quarter with the fewest.
     */
    readonly byHostCalls: { readonly most: number; readonly fewest: number; readonly mostCallsPer1000: number; readonly fewestCallsPer1000: number };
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

/** Nanoseconds a capability call adds to a loop iteration: median of 5 timings of 200,000 calls, minus the bare loop. */
function hostOverhead(): HostOverhead[] {
  const calls = 200_000;
  const cases: { what: string; arg: string; cap: Capabilities[string] }[] = [
    { what: "no arguments, returns nil", arg: "", cap: { fn: () => null, cost: 1 } },
    { what: "one number argument, returns nil", arg: "i", cap: { fn: () => null, arity: 1, cost: 1 } },
    { what: "no arguments, returns a map of three fields (one a two-item list)", arg: "", cap: { fn: () => ({ input: "x", ok: true, items: [1, 2] }), cost: 1 } },
  ];
  const bare = compile(`let n = 0\nfor i in 0..${calls} {\n  n += 1\n}\nreturn n`);
  if (!bare.ok) throw new Error("bare loop does not compile");
  return cases.map((c) => {
    const withCall = compile(`use h\nlet n = 0\nfor i in 0..${calls} {\n  h(${c.arg})\n  n += 1\n}\nreturn n`);
    if (!withCall.ok) throw new Error(`${c.what} does not compile`);
    const time = (program: Program): number => {
      const vm = new VM(program, { fuel: 1e12, capabilities: { h: c.cap } });
      const t0 = performance.now();
      vm.run();
      return performance.now() - t0;
    };
    time(withCall.program);
    time(bare.program);
    const a: number[] = [];
    const b: number[] = [];
    for (let i = 0; i < 5; i++) {
      a.push(time(withCall.program));
      b.push(time(bare.program));
    }
    return { what: c.what, nsPerCall: ((median(a) - median(b)) * 1e6) / calls };
  });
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
  const density: number[] = [];
  const caps = (): Capabilities => testCapabilities([]);
  for (let seed = seeds[0]; seed <= seeds[1]; seed++) {
    const compiled = compile(generateProgram(seed, { hostility: 0 }));
    if (!compiled.ok) continue;
    // The probe run also counts capability calls.
    let calls = 0;
    const counted: Capabilities = Object.fromEntries(Object.entries(caps()).map(([k, c]) => [k, { ...c, fn: (...a: HostValue[]) => {
      calls++;
      return c.fn(...a);
    } }]));
    const probe = new VM(compiled.program, { fuel: 5_000_000, capabilities: counted, memoryLimit: 1 << 22 }).run();
    if (probe.status !== "done" || probe.fuelUsed < 2000) continue;
    density.push((1000 * calls) / probe.fuelUsed);
    vf.push(nsPerUnit(compiled.program, "flat", 1 << 22, caps, 3, minMsPerSample).ns);
    vw.push(nsPerUnit(compiled.program, "weighted", 1 << 22, caps, 3, minMsPerSample).ns);
  }
  log(`  validation: ${vf.length} generated programs timed`);
  const order = density.map((d, i) => [d, i] as const).sort((a, b) => a[0] - b[0]);
  const quarter = Math.max(1, Math.floor(order.length / 4));
  const fewestQ = order.slice(0, quarter);
  const mostQ = order.slice(order.length - quarter);
  const byHostCalls = {
    most: median(mostQ.map(([, i]) => vw[i]!)),
    fewest: median(fewestQ.map(([, i]) => vw[i]!)),
    mostCallsPer1000: median(mostQ.map(([d]) => d)),
    fewestCallsPer1000: median(fewestQ.map(([d]) => d)),
  };
  log(`  weighted ns/unit, quarter with most capability calls: ${byHostCalls.most.toFixed(1)}; fewest: ${byHostCalls.fewest.toFixed(1)}`);
  const hostCalls = hostOverhead();
  for (const h of hostCalls) log(`  capability call, ${h.what}: ${h.nsPerCall.toFixed(0)} ns`);
  const worst = (key: "flatNsPerUnit" | "weightedNsPerUnit", extra: readonly number[]): number => Math.max(...rows.map((r) => r[key]), ...extra);
  return {
    rows, runs, hostCalls,
    spread: { flat: spread(rows.map((r) => r.flatNsPerUnit)), weighted: spread(rows.map((r) => r.weightedNsPerUnit)) },
    validation: { seeds, programs: vf.length, minMsPerSample, flat: spread(vf), weighted: spread(vw), byHostCalls },
    // X ns per unit times one million units is X ms, so the worst ns per unit is the worst ms per million.
    worstMsPerMillion: { flat: worst("flatNsPerUnit", vf), weighted: worst("weightedNsPerUnit", vw) },
  };
}
