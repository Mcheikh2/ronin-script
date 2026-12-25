import { type Capabilities, compile, type CostModel, type Program, type RunResult, VM } from "../src/index.ts";
import { generateProgram } from "../tests/support/generator.ts";
import { testCapabilities } from "../tests/support/run.ts";
import { ADVERSARIES } from "./lib/adversarial.ts";
import { benchHost } from "./lib/hosts.ts";
import { benchPrograms } from "./lib/programs.ts";

/**
 * Experiment B: is the budget exact? For every program that finishes, with N the fuel it used:
 * a budget of N must finish the same way, a budget of N - 1 must stop with out_of_fuel having spent at
 * most N - 1, and running in slices must give the same output and the same total fuel.
 */
export interface ExactnessResult {
  readonly generatedSeeds: readonly [number, number];
  readonly models: readonly CostModel[];
  readonly slices: readonly number[];
  readonly programs: number;
  readonly checks: number;
  readonly exactOk: number;
  readonly shortOk: number;
  readonly sliceRuns: number;
  readonly sliceOk: number;
  readonly violationCount: number;
  /** The first ten, if any. */
  readonly violations: readonly string[];
  readonly skippedTooLong: number;
}

interface Case {
  readonly name: string;
  readonly source: string;
  readonly memoryLimit: number;
  readonly caps: (out: string[]) => Capabilities;
}

const CAP = 20_000_000;

const compiledCache = new Map<string, Program>();

function run(c: Case, fuel: number, model: CostModel): { r: RunResult; out: string[]; vm: VM } {
  const out: string[] = [];
  let program = compiledCache.get(c.source);
  if (program === undefined) {
    const compiled = compile(c.source);
    if (!compiled.ok) throw new Error(`${c.name} does not compile`);
    program = compiled.program;
    compiledCache.set(c.source, program);
  }
  const vm = new VM(program, { fuel, costModel: model, memoryLimit: c.memoryLimit, capabilities: c.caps(out) });
  return { r: vm.run(), out, vm };
}

function outcome(r: RunResult, out: readonly string[]): string {
  return JSON.stringify([r.status, r.value ?? null, r.error ? [r.error.kind, r.error.message, r.error.line] : null, out]);
}

export function runExactness(seedFrom = 1, seedTo = 400, log: (s: string) => void = () => {}): ExactnessResult {
  const cases: Case[] = [
    ...benchPrograms().map((p) => ({ name: p.name, source: p.source, memoryLimit: 1 << 26, caps: (): Capabilities => benchHost() })),
    ...ADVERSARIES.map((a) => ({ name: a.name, source: a.source, memoryLimit: a.memoryLimit ?? 1 << 26, caps: (): Capabilities => a.capabilities ?? {} })),
  ];
  for (let seed = seedFrom; seed <= seedTo; seed++) {
    // A small memory limit, so that many generated programs also exercise heap walks.
    cases.push({ name: `generated ${seed}`, source: generateProgram(seed), memoryLimit: 1 << 16, caps: (out) => testCapabilities(out) });
  }
  const models: CostModel[] = ["weighted", "flat"];
  const slices = [1, 7, 100, 4096];
  let checks = 0;
  let exactOk = 0;
  let shortOk = 0;
  let sliceRuns = 0;
  let sliceOk = 0;
  let skipped = 0;
  const violations: string[] = [];
  for (const model of models) {
    for (const c of cases) {
      const whole = run(c, CAP, model);
      if (whole.r.status === "out_of_fuel") {
        skipped++;
        continue;
      }
      const n = whole.r.fuelUsed;
      const expected = outcome(whole.r, whole.out);
      checks++;
      const exact = run(c, n, model);
      if (exact.r.fuelUsed === n && outcome(exact.r, exact.out) === expected) exactOk++;
      else violations.push(`${model} ${c.name}: budget ${n} gave ${exact.r.status} after ${exact.r.fuelUsed}`);
      if (n > 0) {
        const short = run(c, n - 1, model);
        if (short.r.status === "out_of_fuel" && short.r.fuelUsed <= n - 1) shortOk++;
        else violations.push(`${model} ${c.name}: budget ${n - 1} gave ${short.r.status} after ${short.r.fuelUsed}`);
      } else {
        shortOk++;
      }
      for (const slice of slices) {
        if (n / slice > 200_000) continue; // keep the number of resumptions reasonable
        sliceRuns++;
        const s = run(c, slice, model);
        let r = s.r;
        let total = r.fuelUsed;
        while (r.status === "out_of_fuel") {
          s.vm.addFuel(slice);
          r = s.vm.run();
          total += r.fuelUsed;
        }
        if (total === n && outcome(r, s.out) === expected) sliceOk++;
        else violations.push(`${model} ${c.name}: slices of ${slice} used ${total}, ${r.status}`);
      }
    }
    log(`  ${model}: ${checks} programs checked so far, ${violations.length} violations`);
  }
  return {
    generatedSeeds: [seedFrom, seedTo], models, slices, programs: cases.length, checks, exactOk, shortOk, sliceRuns, sliceOk,
    violationCount: violations.length, violations: violations.slice(0, 10), skippedTooLong: skipped,
  };
}
