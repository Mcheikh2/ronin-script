import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type CostModel, type RunResult, TreeWalker, VM, analyze } from "../src/index.ts";
import { compileOk, testCapabilities } from "./support/run.ts";

/** Programs that exercise every kind of cost: calls, strings, lists, maps, builtins, host calls, memory walks. */
const PROGRAMS: Record<string, string> = {
  calls: `
fn fib(n) { if n < 2 { return n } return fib(n - 1) + fib(n - 2) }
return fib(16)`,
  strings: `
use print
let s = ""
for i in 0..200 { s = s + str(i) + "," }
let parts = split(s, ",")
print(len(s), len(parts), join(slice(parts, 0, 5), "+"))
return len(s)`,
  collections: `
use print, sense
let m = {}
let xs = []
for i in 0..300 {
  push(xs, i * 3 % 17)
  m["k" + str(i % 40)] = xs[-1]
}
sort(xs)
let ks = keys(m)
print(xs[0], xs[-1], len(ks), sense(ks).items)
return len(m)`,
  garbage: `
let total = 0
for i in 0..400 {
  let tmp = [i, [i, i], {a: i}]
  let cyc = []
  push(cyc, cyc)
  total += len(tmp)
}
return total`,
};

function fresh(src: string, fuel: number, costModel: CostModel, memoryLimit = 64 * 1024): { vm: VM; out: string[] } {
  const out: string[] = [];
  const vm = new VM(compileOk(src), { fuel, costModel, memoryLimit, capabilities: testCapabilities(out) });
  return { vm, out };
}

const UNLIMITED = 1e12;

describe("fuel", () => {
  for (const model of ["weighted", "flat"] as const) {
    for (const [name, src] of Object.entries(PROGRAMS)) {
      it(`${model}: ${name} finishes with exactly the fuel it needs and not one unit less`, () => {
        const full = fresh(src, UNLIMITED, model);
        const r = full.vm.run();
        assert.equal(r.status, "done", r.error?.message);
        const need = r.fuelUsed;
        assert.ok(need > 0);

        const exact = fresh(src, need, model);
        const e = exact.vm.run();
        assert.equal(e.status, "done");
        assert.equal(e.fuelUsed, need);
        assert.equal(exact.vm.fuel, 0);
        assert.deepEqual(exact.out, full.out);

        const short = fresh(src, need - 1, model);
        const s = short.vm.run();
        assert.equal(s.status, "out_of_fuel");
        assert.ok(s.fuelUsed <= need - 1, "never spends more than its budget");
      });

      it(`${model}: ${name} gives the same output and total fuel when run in slices`, () => {
        const full = fresh(src, UNLIMITED, model);
        const whole = full.vm.run();
        for (const slice of [1, 3, 64, 1000]) {
          const sliced = fresh(src, slice, model);
          let total = 0;
          let r: RunResult;
          let rounds = 0;
          for (;;) {
            const available = sliced.vm.fuel;
            r = sliced.vm.run();
            total += r.fuelUsed;
            assert.ok(r.fuelUsed <= available, "a run never spends more than the fuel it was given");
            assert.equal(sliced.vm.fuel, available - r.fuelUsed);
            if (r.status !== "out_of_fuel") break;
            sliced.vm.addFuel(slice);
            rounds++;
            assert.ok(rounds < 10_000_000, "slicing makes progress");
          }
          assert.equal(r.status, "done", `slice ${slice}: ${r.error?.message ?? ""}`);
          assert.equal(total, whole.fuelUsed, `slice ${slice}: total fuel`);
          assert.equal(sliced.vm.fuelUsed, whole.fuelUsed);
          assert.deepEqual(sliced.out, full.out, `slice ${slice}: output`);
          assert.deepEqual(r.value, whole.value);
        }
      });
    }
  }

  it("stops an infinite loop at exactly the budget", () => {
    const vm = new VM(compileOk("while true { }"), { fuel: 50_000 });
    const r = vm.run();
    assert.equal(r.status, "out_of_fuel");
    assert.equal(r.fuelUsed, 50_000);
    assert.equal(vm.state, "suspended");
    vm.addFuel(10);
    assert.equal(vm.run().fuelUsed, 10);
    vm.abort();
    assert.equal(vm.state, "idle");
  });

  // Found by experiment B: an instruction that paid for a heap walk and then failed with out-of-memory
  // reported less fuel than it had spent, so a budget of exactly that much stopped short of the error.
  const FAILING: Record<string, string> = {
    "concatenation out of memory": `let s = "ab"\nfor i in 0..20 { s = s + s }`,
    "join out of memory": `let xs = []\nlet p = "${"j".repeat(500)}"\nfor i in 0..200 { push(xs, p) }\nlet all = []\nfor i in 0..20 { push(all, join(xs, ",")) }`,
    "type error in a built-in": `let xs = [3, 1, "two"]\nsort(xs)`,
  };
  for (const model of ["weighted", "flat"] as const) {
    for (const [name, src] of Object.entries(FAILING)) {
      it(`${model}: ${name} fails the same way with exactly the fuel it reported, and runs out of fuel with one unit less`, () => {
        const opts = { costModel: model, memoryLimit: 1 << 16 };
        const whole = new VM(compileOk(src), { ...opts, fuel: 10_000_000 }).run();
        assert.equal(whole.status, "error");
        const exact = new VM(compileOk(src), { ...opts, fuel: whole.fuelUsed }).run();
        assert.deepEqual([exact.status, exact.fuelUsed, exact.error?.kind, exact.error?.message], [whole.status, whole.fuelUsed, whole.error?.kind, whole.error?.message]);
        const short = new VM(compileOk(src), { ...opts, fuel: whole.fuelUsed - 1 }).run();
        assert.equal(short.status, "out_of_fuel");
      });
    }
  }

  it("does not redo a paused instruction's work until the fuel covers what it was short", () => {
    // sort() of 3,000 long strings costs about 600,000 units. Fed one unit at a time it is resumed
    // 600,000 times; each resume must return at once instead of re-checking 3,000 items.
    // Measured on the development machine: 19 ms with this rule, 1,025 ms without it
    // (experiments/micro/resume-cost.ts, docs/DECISIONS.md D-014).
    const src = `let p = "q"\nfor i in 0..10 { p = p + p }\nlet xs = []\nfor i in 0..3000 { push(xs, p + str((i * 7919) % 3000)) }\nsort(xs)\nreturn len(xs)`;
    const whole = new VM(compileOk(src), { fuel: 1e9 }).run();
    const vm = new VM(compileOk(src), { fuel: 1 });
    const t0 = performance.now();
    let r = vm.run();
    let total = r.fuelUsed;
    let idle = 0;
    while (r.status === "out_of_fuel") {
      vm.addFuel(1);
      r = vm.run();
      total += r.fuelUsed;
      if (r.status === "out_of_fuel" && r.fuelUsed === 0) idle++;
    }
    const ms = performance.now() - t0;
    assert.deepEqual([r.status, r.value, total], ["done", 3000, whole.fuelUsed]);
    assert.ok(idle > 100_000, `expected many resumes that could not pay yet, got ${idle}`);
    assert.ok(ms < 500, `${total} one-unit slices took ${ms.toFixed(0)} ms`);
  });

  it("starts with zero fuel without running anything", () => {
    const out: string[] = [];
    const vm = new VM(compileOk("use print\nprint(1)"), { fuel: 0, capabilities: testCapabilities(out) });
    const r = vm.run();
    assert.equal(r.status, "out_of_fuel");
    assert.equal(r.fuelUsed, 0);
    assert.deepEqual(out, []);
    vm.addFuel(1000);
    assert.equal(vm.run().status, "done");
    assert.deepEqual(out, ["1"]);
  });

  it("charges linear work: a long concatenation costs more than a short one in the weighted model", () => {
    const cost = (n: number, model: CostModel): number => {
      const vm = new VM(compileOk(`let a = "${"x".repeat(n)}"\nlet b = a + a`), { costModel: model });
      return vm.run().fuelUsed;
    };
    assert.equal(cost(4, "flat"), cost(4000, "flat"));
    assert.ok(cost(4000, "weighted") - cost(4, "weighted") >= 4000 * 2 / 16 - 1);
  });

  it("charges a host capability its declared cost in the weighted model", () => {
    const run = (cost: number): number => {
      const vm = new VM(compileOk("use ping\nfor i in 0..10 { ping() }"), { capabilities: { ping: { fn: () => null, cost } } });
      return vm.run().fuelUsed;
    };
    assert.equal(run(50) - run(1), 10 * 49);
  });

  it("rejects invalid budgets", () => {
    assert.throws(() => new VM(compileOk("let x = 1"), { fuel: -1 }), RangeError);
    assert.throws(() => new VM(compileOk("let x = 1"), { fuel: 1.5 }), RangeError);
    assert.throws(() => new VM(compileOk("let x = 1"), { fuel: Number.NaN }), RangeError);
    assert.throws(() => new VM(compileOk("let x = 1"), { costModel: "free" as CostModel }), RangeError);
  });
});

describe("memory", () => {
  it("stops a program that keeps everything it allocates, before the limit is crossed", () => {
    const limit = 64 * 1024;
    const vm = new VM(compileOk("let xs = []\nwhile true { push(xs, [1, 2, 3]) }"), { memoryLimit: limit, fuel: 1e9 });
    const r = vm.run();
    assert.equal(r.status, "error");
    assert.equal(r.error!.kind, "out-of-memory");
    assert.equal(r.error!.line, 2);
    const reachable = vm.measureMemory();
    assert.ok(reachable <= limit, `reachable ${reachable} <= ${limit}`);
    assert.ok(reachable > limit * 0.8, `the limit is used, not wasted: ${reachable}`);
  });

  it("reclaims garbage, including cycles, so a long run in a small heap completes", () => {
    const vm = new VM(compileOk(PROGRAMS.garbage!), { memoryLimit: 4096, fuel: 1e9 });
    const r = vm.run();
    assert.equal(r.status, "done", r.error?.message);
    assert.equal(r.value, 1200);
    const m = vm.memoryStats();
    assert.ok(m.walks > 10, `walks: ${m.walks}`);
  });

  it("pays for memory walks in fuel in the weighted model, and not in the flat model", () => {
    const run = (memoryLimit: number, costModel: CostModel): number =>
      new VM(compileOk(PROGRAMS.garbage!), { memoryLimit, costModel, fuel: 1e9 }).run().fuelUsed;
    assert.ok(run(4096, "weighted") > run(1 << 24, "weighted"));
    assert.equal(run(4096, "flat"), run(1 << 24, "flat"));
  });

  it("refuses a value from the host that does not fit", () => {
    const vm = new VM(compileOk("use big\nlet x = big()"), {
      memoryLimit: 16 * 1024,
      capabilities: { big: { fn: () => Array.from({ length: 5000 }, (_, i) => i) } },
    });
    const r = vm.run();
    assert.equal(r.status, "error");
    assert.equal(r.error!.kind, "out-of-memory");
  });

  it("limits string length", () => {
    const vm = new VM(compileOk("let s = \"x\"\nwhile true { s = s + s }"), { maxStringLength: 1000 });
    const r = vm.run();
    assert.equal(r.error?.kind, "string-too-long");
  });

  it("limits the text form of a value", () => {
    const vm = new VM(compileOk("let xs = []\nfor i in 0..500 { push(xs, \"abcdefghij\") }\nlet s = str(xs)"), { maxStringLength: 1000 });
    assert.equal(vm.run().error?.kind, "string-too-long");
  });
});

describe("call depth and stack", () => {
  const deep = "fn f(n) { if n == 0 { return 0 }\n return 1 + f(n - 1) }\nreturn f(DEPTH)";

  it("runs very deep recursion without using the host stack", () => {
    const vm = new VM(compileOk(deep.replace("DEPTH", "40000")), { maxCallDepth: 50_000, maxStackSlots: 1 << 20, fuel: 1e9 });
    const r = vm.run();
    assert.equal(r.status, "done", r.error?.message);
    assert.equal(r.value, 40000);
  });

  it("stops recursion at the call-depth limit with a clear error", () => {
    const vm = new VM(compileOk(deep.replace("DEPTH", "1000")), { maxCallDepth: 100 });
    const r = vm.run();
    assert.equal(r.error?.kind, "call-depth");
    assert.equal(r.error?.trace.length, 100);
  });

  it("stops at the value-stack limit", () => {
    const vm = new VM(compileOk(deep.replace("DEPTH", "1000")), { maxCallDepth: 100_000, maxStackSlots: 256 });
    assert.equal(vm.run().error?.kind, "stack-overflow");
  });

  it("the tree-walker turns host stack exhaustion into an error instead of crashing", () => {
    const a = analyze(deep.replace("DEPTH", "200000"));
    assert.ok(a.ok);
    const tw = new TreeWalker(a, { maxCallDepth: 1_000_000, fuel: 1e12, memoryLimit: 1 << 30 });
    const r = tw.run();
    assert.equal(r.status, "error");
    assert.equal(r.error!.kind, "stack-overflow");
  });
});
