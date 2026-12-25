import { analyze, compile, LinkError, TreeWalker, VM } from "../src/index.ts";
import { Rng } from "../src/rng.ts";
import { generateProgram, mutate, mutateTokens } from "../tests/support/generator.ts";
import { testCapabilities } from "../tests/support/run.ts";

/**
 * Experiment D: fuzzing. Programs from four sources run under a small budget; the host must never see
 * an exception, the engines never an internal error, and no run may spend more fuel than its budget or
 * hold more reachable data than its memory limit. Experiment E (differential) runs the same generated
 * programs on both engines and compares everything a script can observe.
 */
export interface FuzzSource {
  readonly source: string;
  readonly programs: number;
  readonly compiled: number;
  readonly rejected: number;
  readonly statuses: Record<string, number>;
  /** Largest fuel used by one run, as a fraction of the budget. */
  readonly maxFuelFraction: number;
  /** Largest reachable data after a run, as a fraction of the memory limit. */
  readonly maxMemoryFraction: number;
}

export interface FuzzResult {
  readonly fuel: number;
  readonly memoryLimit: number;
  readonly sources: readonly FuzzSource[];
  readonly hostExceptions: number;
  readonly internalErrors: number;
  readonly overBudget: number;
  readonly overMemory: number;
  readonly firstProblems: readonly string[];
  readonly seconds: number;
}

export interface DifferentialResult {
  readonly programs: number;
  readonly seeds: readonly [number, number];
  readonly hostility: number;
  readonly compared: number;
  readonly agreed: number;
  readonly skippedFuel: number;
  readonly firstDisagreement: string | null;
}

const FUEL = 100_000;
const MEMORY = 256 * 1024;

export function runFuzz(perSource = 3000, log: (s: string) => void = () => {}): FuzzResult {
  const t0 = performance.now();
  let hostExceptions = 0;
  let internalErrors = 0;
  let overBudget = 0;
  let overMemory = 0;
  const problems: string[] = [];
  const rng = new Rng(2025);
  const alphabet = "fnletifelsewhileforinreturnusenilandornot(){}[],.:;=+-*/%<>!\"\\ \n\t0123456789abcxyz_#'\u00e9\ud834\u0000";
  const randomText = (): string => {
    let s = "";
    const n = rng.nextBelow(160);
    for (let k = 0; k < n; k++) s += alphabet[rng.nextBelow(alphabet.length)];
    return s;
  };
  const makers: [string, (i: number) => string][] = [
    ["generated, hostile (hostility 0.3)", (i) => generateProgram(100_000 + i, { hostility: 0.3, statements: 20 })],
    ["token mutations of generated programs", (i) => mutateTokens(generateProgram(200_000 + i, { statements: 12 }), i, 3)],
    ["character mutations of generated programs", (i) => mutate(generateProgram(300_000 + (i % 500), { statements: 10 }), i, 1 + (i % 4))],
    ["random text", () => randomText()],
  ];
  const sources: FuzzSource[] = [];
  for (const [name, make] of makers) {
    let compiled = 0;
    let rejected = 0;
    let maxFuel = 0;
    let maxMem = 0;
    const statuses: Record<string, number> = {};
    for (let i = 0; i < perSource; i++) {
      const src = make(i);
      try {
        const c = compile(src, { name: "fuzz.ronin" });
        if (!c.ok) {
          rejected++;
          continue;
        }
        let vm: VM;
        try {
          vm = new VM(c.program, { capabilities: testCapabilities([]), fuel: FUEL, memoryLimit: MEMORY, maxStringLength: 8192 });
        } catch (e) {
          if (e instanceof LinkError) {
            rejected++;
            continue;
          }
          throw e;
        }
        compiled++;
        const r = vm.run();
        const key = r.error ? r.error.kind : r.status;
        statuses[key] = (statuses[key] ?? 0) + 1;
        if (r.error?.kind === "internal") {
          internalErrors++;
          if (problems.length < 5) problems.push(`${name} #${i}: internal error ${r.error.message}`);
        }
        if (r.fuelUsed > FUEL) overBudget++;
        maxFuel = Math.max(maxFuel, r.fuelUsed / FUEL);
        const reachable = vm.measureMemory();
        if (reachable > MEMORY) overMemory++;
        maxMem = Math.max(maxMem, reachable / MEMORY);
        const a = analyze(src);
        if (a.ok) {
          const t = new TreeWalker(a, { capabilities: testCapabilities([]), fuel: FUEL, memoryLimit: MEMORY, maxStringLength: 8192 }).run();
          if (t.error?.kind === "internal") {
            internalErrors++;
            if (problems.length < 5) problems.push(`${name} #${i}: tree-walker internal error ${t.error.message}`);
          }
        }
      } catch (e) {
        hostExceptions++;
        if (problems.length < 5) problems.push(`${name} #${i}: exception ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    sources.push({ source: name, programs: perSource, compiled, rejected, statuses, maxFuelFraction: maxFuel, maxMemoryFraction: maxMem });
    log(`  ${name}: ${compiled} ran, ${rejected} rejected at compile or link time`);
  }
  return {
    fuel: FUEL, memoryLimit: MEMORY, sources, hostExceptions, internalErrors, overBudget, overMemory,
    firstProblems: problems, seconds: (performance.now() - t0) / 1000,
  };
}

export function runDifferential(count = 2000, log: (s: string) => void = () => {}): DifferentialResult {
  const from = 400_000;
  const hostility = 0.04;
  let compared = 0;
  let agreed = 0;
  let skipped = 0;
  let first: string | null = null;
  for (let seed = from; seed < from + count; seed++) {
    const src = generateProgram(seed, { hostility });
    const c = compile(src);
    const a = analyze(src);
    if (!c.ok || !a.ok) throw new Error(`generated program ${seed} does not compile`);
    const outV: string[] = [];
    const outT: string[] = [];
    const v = new VM(c.program, { capabilities: testCapabilities(outV), fuel: 400_000, memoryLimit: 1 << 26, seed: 11 }).run();
    const t = new TreeWalker(a, { capabilities: testCapabilities(outT), fuel: 800_000, memoryLimit: 1 << 28, seed: 11 }).run();
    if (v.status === "out_of_fuel" || t.status === "out_of_fuel") {
      skipped++;
      continue;
    }
    compared++;
    const sv = JSON.stringify([v.status, v.value ?? null, v.error ? [v.error.kind, v.error.message, v.error.line, v.error.col] : null, outV]);
    const st = JSON.stringify([t.status, t.value ?? null, t.error ? [t.error.kind, t.error.message, t.error.line, t.error.col] : null, outT]);
    if (sv === st) agreed++;
    else first ??= `seed ${seed}`;
  }
  log(`  ${compared} compared, ${agreed} agreed, ${skipped} skipped (out of fuel)`);
  return { programs: count, seeds: [from, from + count - 1], hostility, compared, agreed, skippedFuel: skipped, firstDisagreement: first };
}
