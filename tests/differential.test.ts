import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze, compile, TreeWalker, VM } from "../src/index.ts";
import { generateProgram } from "./support/generator.ts";
import { testCapabilities } from "./support/run.ts";

/**
 * Differential testing: the bytecode VM and the tree-walking interpreter are separate implementations
 * of one language. On generated programs they must agree on everything a script can observe: printed
 * output, the returned value, and for a runtime error its kind, message and position. Fuel is counted
 * differently (instructions against tree nodes), so runs that stop for fuel are not compared.
 */
interface Observed {
  readonly status: string;
  readonly out: readonly string[];
  readonly value: unknown;
  readonly error: string | null;
}

function viaVM(src: string): Observed {
  const c = compile(src);
  if (!c.ok) throw new Error(`generated program does not compile: ${c.diagnostics[0]!.message}`);
  const out: string[] = [];
  const r = new VM(c.program, { capabilities: testCapabilities(out), fuel: 400_000, memoryLimit: 1 << 26, seed: 7 }).run();
  const e = r.error;
  return { status: r.status, out, value: r.value, error: e ? `${e.kind} ${e.line}:${e.col} ${e.message} ${e.hint ?? ""}` : null };
}

function viaTree(src: string): Observed {
  const a = analyze(src);
  if (!a.ok) throw new Error("analyze() rejected a program compile() accepted");
  const out: string[] = [];
  const r = new TreeWalker(a, { capabilities: testCapabilities(out), fuel: 800_000, memoryLimit: 1 << 28, seed: 7 }).run();
  const e = r.error;
  return { status: r.status, out, value: r.value, error: e ? `${e.kind} ${e.line}:${e.col} ${e.message} ${e.hint ?? ""}` : null };
}

function campaign(seeds: readonly number[], hostility: number): { compared: number; skipped: number; statuses: Map<string, number> } {
  let compared = 0;
  let skipped = 0;
  const statuses = new Map<string, number>();
  for (const seed of seeds) {
    const src = generateProgram(seed, { hostility });
    const vm = viaVM(src);
    const tree = viaTree(src);
    if (vm.status === "out_of_fuel" || tree.status === "out_of_fuel") {
      skipped++;
      continue;
    }
    // Allocation limits differ by design (the tree-walker counts every allocation, the VM what is reachable).
    if (vm.error?.startsWith("out-of-memory") || tree.error?.startsWith("out-of-memory")) {
      skipped++;
      continue;
    }
    assert.deepEqual(tree, vm, `engines disagree on seed ${seed} (hostility ${hostility}):\n${src}`);
    compared++;
    const key = vm.error === null ? vm.status : vm.error.split(" ")[0]!;
    statuses.set(key, (statuses.get(key) ?? 0) + 1);
  }
  return { compared, skipped, statuses };
}

describe("differential: VM against tree-walker", () => {
  it("agree on 300 generated programs with the default hostility", () => {
    const seeds = Array.from({ length: 300 }, (_, i) => 1000 + i);
    const { compared, statuses } = campaign(seeds, 0.04);
    assert.ok(compared >= 240, `compared ${compared}`);
    assert.ok((statuses.get("done") ?? 0) >= 150, `programs that ran to the end: ${statuses.get("done") ?? 0}`);
  });

  it("agree on 150 hostile programs, error for error", () => {
    const seeds = Array.from({ length: 150 }, (_, i) => 50_000 + i);
    const { compared, statuses } = campaign(seeds, 0.3);
    assert.ok(compared >= 90, `compared ${compared}`);
    const errorKinds = [...statuses.keys()].filter((k) => k !== "done");
    assert.ok(errorKinds.length >= 4, `error kinds seen: ${errorKinds.join(", ")}`);
  });
});
