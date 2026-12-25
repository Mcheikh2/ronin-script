import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze, compile, formatDiagnostic, formatRuntimeError, LinkError, TreeWalker, VM } from "../src/index.ts";
import { Rng } from "../src/rng.ts";
import { generateProgram, mutate, mutateTokens } from "./support/generator.ts";
import { testCapabilities } from "./support/run.ts";

/**
 * Fuzzing: random and mutated programs must never crash the host, never hit an internal error, never
 * spend more fuel than they were given and never hold more memory than the limit. The experiment
 * script runs the same checks on many more programs (docs/RESULTS.md); these runs keep the suite fast.
 */
const FUEL = 60_000;
const MEMORY = 256 * 1024;

interface Tally {
  compiled: number;
  rejected: number;
  linkRejected: number;
  statuses: Map<string, number>;
}

function check(src: string, label: string, tally: Tally): void {
  const c = compile(src, { name: "fuzz.ronin" });
  if (!c.ok) {
    tally.rejected++;
    for (const d of c.diagnostics) {
      assert.ok(d.span.start >= 0 && d.span.end >= d.span.start && d.span.end <= src.length, `${label}: span in bounds`);
      assert.equal(typeof formatDiagnostic(c.source, d), "string");
    }
    assert.equal(analyze(src).ok, false, `${label}: analyze agrees`);
    return;
  }
  tally.compiled++;
  let vm: VM;
  try {
    vm = new VM(c.program, { capabilities: testCapabilities([]), fuel: FUEL, memoryLimit: MEMORY, maxStringLength: 4096 });
  } catch (e) {
    if (e instanceof LinkError) {
      tally.linkRejected++;
      return;
    }
    throw e;
  }
  const r = vm.run();
  const key = r.error ? `error:${r.error.kind}` : r.status;
  tally.statuses.set(key, (tally.statuses.get(key) ?? 0) + 1);
  assert.notEqual(r.error?.kind, "internal", `${label}: internal error ${r.error?.message}\n${src}`);
  assert.ok(r.fuelUsed <= FUEL, `${label}: fuel ${r.fuelUsed} <= ${FUEL}`);
  assert.ok(vm.fuel >= 0);
  const reachable = vm.measureMemory();
  assert.ok(reachable <= MEMORY, `${label}: reachable ${reachable} <= ${MEMORY}\n${src}`);
  if (r.error) {
    assert.ok(r.error.span.start >= 0 && r.error.span.end <= src.length, `${label}: error span in bounds`);
    assert.equal(typeof formatRuntimeError(c.program.source, r.error), "string");
  }
  if (r.status === "out_of_fuel") {
    // A paused run can always be resumed or dropped.
    vm.addFuel(1000);
    const again = vm.run();
    assert.notEqual(again.error?.kind, "internal");
    vm.abort();
  }

  const a = analyze(src);
  assert.ok(a.ok);
  const tw = new TreeWalker(a, { capabilities: testCapabilities([]), fuel: FUEL, memoryLimit: MEMORY, maxStringLength: 4096 });
  const t = tw.run();
  assert.notEqual(t.error?.kind, "internal", `${label}: tree-walker internal error ${t.error?.message}`);
  assert.ok(t.fuelUsed <= FUEL);
}

function tally(): Tally {
  return { compiled: 0, rejected: 0, linkRejected: 0, statuses: new Map() };
}

describe("fuzz", () => {
  it("hostile generated programs stay inside their budgets", () => {
    const t = tally();
    for (let seed = 1; seed <= 250; seed++) check(generateProgram(seed, { hostility: 0.5, statements: 20 }), `hostile ${seed}`, t);
    assert.equal(t.rejected, 0);
    assert.ok((t.statuses.get("out_of_fuel") ?? 0) > 10, "some programs run away");
    assert.ok([...t.statuses.keys()].filter((k) => k.startsWith("error:")).length >= 5, [...t.statuses.keys()].join(", "));
  });

  it("programs with random character edits never crash the compiler or the engines", () => {
    const t = tally();
    for (let seed = 1; seed <= 400; seed++) {
      const base = generateProgram(seed % 50, { statements: 8 });
      check(mutate(base, seed, 1 + (seed % 4)), `mutant ${seed}`, t);
    }
    assert.ok(t.rejected > 250, `rejected ${t.rejected}`);
  });

  it("programs with token edits reach the engines and stay inside their budgets", () => {
    const t = tally();
    for (let seed = 1; seed <= 300; seed++) check(mutateTokens(generateProgram(seed, { statements: 10 }), seed, 3), `token mutant ${seed}`, t);
    assert.ok(t.compiled >= 80, `compiled ${t.compiled}`);
    assert.ok([...t.statuses.keys()].length >= 5, [...t.statuses.keys()].join(", "));
  });

  it("random text never crashes the compiler", () => {
    const rng = new Rng(99);
    const alphabet = "fnletifelsewhileforinreturnusenilandornot(){}[],.:;=+-*/%<>!\"\\ \n\t0123456789abcxyz_#'é\ud834\u0000";
    const t = tally();
    for (let i = 0; i < 1500; i++) {
      const n = rng.nextBelow(120);
      let s = "";
      for (let k = 0; k < n; k++) s += alphabet[rng.nextBelow(alphabet.length)];
      check(s, `random ${i}`, t);
    }
    assert.ok(t.rejected > 1000);
  });

  it("pathological shapes hit limits, not the host stack", () => {
    const t = tally();
    const shapes = [
      "let x = " + "(".repeat(100_000),
      "let x = " + "-".repeat(100_000) + "1",
      "let x = " + "not ".repeat(50_000) + "true",
      "let x = " + "[".repeat(100_000),
      "let x = {" + "a: {".repeat(10_000),
      "fn f() {".repeat(10_000),
      "let x = 1" + " + 1".repeat(200_000),
      "let s = \"" + "\\u{".repeat(1000),
      "x".repeat(300_000),
      "let x = f" + "()".repeat(50_000),
      "let x = a" + ".b".repeat(50_000),
      "let x = a" + "[0]".repeat(50_000),
    ];
    for (const s of shapes) check(s, s.slice(0, 20), t);
    assert.equal(t.rejected, shapes.length);
  });
});
