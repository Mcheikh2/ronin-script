import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Finder } from "../src/builtins.ts";
import { COSTS, NATIVE_SEARCH_MAX } from "../src/costs.ts";
import { NEED_FUEL } from "../src/diagnostics.ts";
import { toHostCounted } from "../src/host.ts";
import { analyze, compile, type CostModel, type RunResult, TreeWalker, VM, type VMOptions } from "../src/index.ts";
import { SHARED_STRING_MAX } from "../src/memory.ts";
import { Rng } from "../src/rng.ts";
import { display, DISPLAY_STOPPED, MAX_KEY_LENGTH, RList } from "../src/values.ts";
import { compileOk } from "./support/run.ts";

/**
 * Regression tests for the defects found by the independent review of 2026-12-25 (VERIFICATION.md).
 * Each `describe` names the finding it guards.
 */

/** Builds a string of `n` copies of `ch` by doubling, as a script would. */
const BUILD = (name: string, n: number, ch = "x"): string =>
  `let ${name} = "${ch}"\nwhile len(${name}) < ${n} { ${name} = ${name} + ${name} }\n${name} = slice(${name}, 0, ${n})\n`;

function exactness(src: string, model: CostModel, options: VMOptions = {}): { need: number; full: RunResult } {
  const program = compileOk(src);
  const full = new VM(program, { ...options, fuel: 1e12, costModel: model }).run();
  const need = full.fuelUsed;
  const exact = new VM(program, { ...options, fuel: need, costModel: model }).run();
  assert.equal(exact.status, full.status, `budget N: ${exact.error?.message ?? ""}`);
  assert.equal(exact.fuelUsed, need);
  assert.deepEqual(exact.value, full.value);
  assert.equal(exact.error?.message, full.error?.message);
  const short = new VM(program, { ...options, fuel: need - 1, costModel: model }).run();
  assert.equal(short.status, "out_of_fuel", "one unit less must stop before the end");
  return { need, full };
}

describe("review R-1: equal long strings are counted once per reference", () => {
  it("stops a script that keeps separate copies of one long string (they used to count once)", () => {
    // Every iteration makes a new 8,192-character string equal to the last one.
    const src = `${BUILD("h", 4096)}let keep = []\nwhile true { push(keep, h + h) }`;
    const limit = 256 * 1024;
    const vm = new VM(compileOk(src), { memoryLimit: limit, fuel: 1e9 });
    const r = vm.run();
    assert.equal(r.status, "error");
    assert.equal(r.error!.kind, "out-of-memory");
    assert.ok(vm.measureMemory() <= limit, `reachable ${vm.measureMemory()} <= ${limit}`);
  });

  it("counts a long string held in three places three times, and a short one once", () => {
    const long = "y".repeat(SHARED_STRING_MAX + 1);
    const measure = (body: string): number => {
      const vm = new VM(compileOk(`let s = slice("${long}", 0, ${long.length})\n${body}`), { fuel: 1e6 });
      assert.equal(vm.run().status, "done");
      return vm.measureMemory();
    };
    const one = measure("let a = [s]");
    const three = measure("let a = [s, s, s]");
    assert.equal(three - one, 2 * (8 + 16 + 2 * long.length));
    // Short strings (and program constants) are counted once however often they are referenced.
    const shortOne = (n: number): number => {
      const vm = new VM(compileOk(`let a = []\nfor i in 0..${n} { push(a, "grass") }`), { fuel: 1e6 });
      assert.equal(vm.run().status, "done");
      return vm.measureMemory();
    };
    assert.equal(shortOne(4000) - shortOne(2000), 2000 * 8);
  });

  it("keeps a tile map of 4,000 shared short names inside a 64 KiB limit", () => {
    const vm = new VM(compileOk(`let grid = []\nfor i in 0..4000 { push(grid, "grass") }\nreturn len(grid)`), { memoryLimit: 64 * 1024, fuel: 1e7 });
    assert.equal(vm.run().value, 4000);
  });
});

describe("review R-2: map keys are at most 4,096 characters", () => {
  const key = (n: number): string => `${BUILD("k", n)}`;
  for (const engine of ["vm", "tree"] as const) {
    const run = (src: string): RunResult => {
      if (engine === "vm") return new VM(compileOk(src), { fuel: 1e8 }).run();
      const a = analyze(src);
      if (!a.ok) throw new Error(a.diagnostics[0]!.message);
      return new TreeWalker(a, { fuel: 1e8 }).run();
    };
    it(`${engine}: accepts a key of ${MAX_KEY_LENGTH} characters and refuses one more, with a short message`, () => {
      assert.equal(run(`${key(MAX_KEY_LENGTH)}let m = {}\nm[k] = 1\nreturn m[k]`).value, 1);
      const r = run(`${key(MAX_KEY_LENGTH + 1)}let m = {}\nm[k] = 1`);
      assert.equal(r.error?.kind, "value");
      assert.ok(r.error!.message.length < 120, r.error!.message);
    });
    it(`${engine}: a longer key can still be looked up (and is not there)`, () => {
      const r = run(`${key(20_000)}let m = {a: 1}\nreturn [has(m, k), get(m, k, 7)]`);
      assert.deepEqual(r.value, [false, 7]);
    });
  }

  it("refuses a map literal with a longer key at compile time", () => {
    const c = compile(`let m = {"${"z".repeat(MAX_KEY_LENGTH + 1)}": 1}`);
    assert.equal(c.ok, false);
    if (!c.ok) assert.equal(c.diagnostics[0]!.code, "key-too-long");
  });

  it("refuses a host map with a longer key", () => {
    const vm = new VM(compileOk("use get_data\nlet d = get_data()"), {
      capabilities: { get_data: { fn: () => ({ ["q".repeat(MAX_KEY_LENGTH + 1)]: 1 }) } },
    });
    const r = vm.run();
    assert.equal(r.error?.kind, "host");
    assert.match(r.error!.message, /map key of 4097 characters/);
  });

  it("escapes control characters of a duplicate literal key in the compile error", () => {
    const c = compile(`let m = {"\\u{1b}[2J": 1, "\\u{1b}[2J": 2}`);
    assert.equal(c.ok, false);
    if (!c.ok) {
      assert.equal(c.diagnostics[0]!.code, "duplicate-key");
      assert.ok(!c.diagnostics[0]!.message.includes("\u001b"), c.diagnostics[0]!.message);
    }
  });
});

describe("review R-3: str() is paid for as its text is built", () => {
  // 30 references to one list of 64 references to one list of 64 numbers: a small value, a long text.
  const DAG = `let l = []\nfor i in 0..64 { push(l, 0.12345678901234) }\nlet l2 = []\nfor i in 0..64 { push(l2, l) }\nlet l3 = []\nfor i in 0..12 { push(l3, l2) }\n`;

  it("display stops as soon as the caller's budget is passed", () => {
    const inner = new RList(Array.from({ length: 64 }, () => 0.12345678901234));
    const outer = new RList(Array.from({ length: 64 }, () => inner));
    const stats = { values: 0, numbers: 0, over: (length: number) => length > 1000 };
    assert.throws(() => display(outer, 1 << 20, false, stats), (e) => e === DISPLAY_STOPPED);
    assert.ok(stats.values < 100, `visited ${stats.values} values before stopping`);
  });

  for (const model of ["weighted", "flat"] as const) {
    it(`${model}: str() of shared lists needs exactly its fuel and stops with one unit less`, () => {
      exactness(`${DAG}return len(str(l3))`, model);
    });
    it(`${model}: a str() that is too long fails with exactly the fuel it reports`, () => {
      const { full } = exactness(`${DAG}for i in 0..40 { push(l3, l2) }\nreturn str(l3)`, model);
      assert.equal(full.error?.kind, "string-too-long");
    });
  }

  it("weighted: a str() the fuel cannot pay for pauses and resumes to the same text", () => {
    const src = `${DAG}return len(str(l3))`;
    const whole = new VM(compileOk(src), { fuel: 1e9 }).run();
    const vm = new VM(compileOk(src), { fuel: 5000 });
    let r = vm.run();
    let rounds = 0;
    while (r.status === "out_of_fuel" && rounds++ < 10_000) {
      vm.addFuel(5000);
      r = vm.run();
    }
    assert.equal(r.status, "done");
    assert.equal(r.value, whole.value);
    assert.equal(vm.fuelUsed, whole.fuelUsed);
  });

  it("weighted: fed one unit at a time, a long str() is retried a few times, not once per unit (D-021)", () => {
    // 93,272 units. Stopping exactly at the fuel left retries it once per unit fed, each retry building up to
    // the fuel so far: measured 9.7 s (606 ms at the fuel left plus 64). stopAt() doubles the fuel between
    // retries: 13 ms (2026-12-25, docs/DECISIONS.md D-021).
    const src = `${DAG.replace("0..12", "0..4")}return len(str(l3))`;
    const whole = new VM(compileOk(src), { fuel: 1e9 }).run();
    const vm = new VM(compileOk(src), { fuel: 1 });
    const started = performance.now();
    let r = vm.run();
    while (r.status === "out_of_fuel") {
      vm.addFuel(1);
      r = vm.run();
    }
    const ms = performance.now() - started;
    assert.equal(r.value, whole.value);
    assert.equal(vm.fuelUsed, whole.fuelUsed);
    assert.ok(ms < 2000, `took ${ms.toFixed(0)} ms`);
  });
});

describe("review R-4: split() counts its parts against the fuel before making them", () => {
  for (const model of ["weighted", "flat"] as const) {
    it(`${model}: a split into 100,001 parts needs exactly its fuel`, () => {
      exactness(`${BUILD("s", 100_000, ",")}return len(split(s, ","))`, model);
    });
  }
});

describe("review R-5: arguments for a capability are copied only as far as the fuel pays", () => {
  const src = `use see\nlet l = []\nfor i in 0..64 { push(l, i) }\nlet big = []\nfor i in 0..500 { push(big, l) }\nreturn see(big, big)`;
  const caps = (calls: { n: number }): VMOptions["capabilities"] => ({ see: { fn: () => { calls.n++; return 1; }, arity: 2 } });

  it("a copy stops with NEED_FUEL as soon as its work passes the meter", () => {
    const l = new RList(Array.from({ length: 64 }, (_, i) => i));
    const big = new RList(Array.from({ length: 500 }, () => l));
    const meter = { work: 0, max: 100 };
    assert.throws(() => toHostCounted(big, { maxDepth: 64, maxBytes: 1 << 20, maxStringLength: 1 << 20 }, "x", meter), (e) => e === NEED_FUEL);
    assert.equal(meter.work, 101);
  });

  it("weighted: with too little fuel the host is not called; resumed, it is called once", () => {
    const counted = { n: 0 };
    const program = compileOk(src);
    const full = new VM(program, { fuel: 1e9, capabilities: caps(counted) }).run();
    assert.equal(full.status, "done");
    assert.equal(counted.n, 1);
    counted.n = 0;
    // The budget minus 2: one unit short for the call (the final RETURN costs the other).
    const vm = new VM(program, { fuel: full.fuelUsed - 2, capabilities: caps(counted) });
    assert.equal(vm.run().status, "out_of_fuel");
    assert.equal(counted.n, 0);
    vm.addFuel(2);
    const resumed = vm.run();
    assert.equal(resumed.status, "done");
    assert.equal(counted.n, 1);
    assert.equal(vm.fuelUsed, full.fuelUsed);
  });

  for (const model of ["weighted", "flat"] as const) {
    it(`${model}: a refused argument fails with exactly the fuel it reports`, () => {
      const { full } = exactness(`use see\nlet l = []\nfor i in 0..64 { push(l, i) }\npush(l, fn() { return 1 })\nreturn see(l, l)`, model, {
        capabilities: { see: { fn: () => 1, arity: 2 } },
      });
      assert.equal(full.error?.kind, "type");
    });
  }
});

describe("review R-6: index_of over a list pays for the characters it compares", () => {
  it("charges a scan of every item as long as the needle", () => {
    const run = (needleLength: number): number => {
      const src = `${BUILD("b", 10_000)}let xs = []\nfor i in 0..10 { push(xs, slice(b, 0, 9999) + str(i)) }\nlet needle = slice(b, 0, ${needleLength})\nreturn index_of(xs, needle)`;
      return new VM(compileOk(src), { fuel: 1e9 }).run().fuelUsed;
    };
    // Same length: 10 items x 10,000 characters scanned, 128 per unit. A different length costs nothing
    // to compare, but building the 1-character-shorter needle costs the same as the longer one here.
    assert.equal(run(10_000) - run(9_999), Math.ceil(100_000 / 128));
  });
});

describe("review R-7: a capability that returns a promise cannot end the host process", () => {
  it("refuses the promise and handles its rejection", async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", listener);
    try {
      const vm = new VM(compileOk("use later\nlet x = later()"), {
        capabilities: { later: { fn: async () => { throw new Error("rejected inside the host"); } } },
      });
      const r = vm.run();
      assert.equal(r.error?.kind, "host");
      assert.match(r.error!.message, /returned a Promise/);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", listener);
    }
  });
});

describe("review R-8: a string search takes time linear in the text, and is paid for at search speed", () => {
  it("Finder agrees with indexOf around and above the 250-character switch", () => {
    const rng = new Rng(8);
    const word = (n: number, letters: string): string => {
      let s = "";
      for (let i = 0; i < n; i++) s += letters[rng.nextU32() % letters.length];
      return s;
    };
    for (let trial = 0; trial < 300; trial++) {
      const letters = trial % 3 === 0 ? "a" : trial % 3 === 1 ? "ab" : "abc\u0101";
      const text = word(1 + (rng.nextU32() % 3000), letters);
      const length = NATIVE_SEARCH_MAX - 10 + (rng.nextU32() % 400);
      // Half the needles are cut from the text, so that they are found.
      const at = rng.nextU32() % text.length;
      const needle = trial % 2 === 0 && at + length <= text.length ? text.slice(at, at + length) : word(length, letters);
      const finder = new Finder(needle);
      for (const from of [0, 1, at, text.length]) assert.equal(finder.find(text, from), text.indexOf(needle, from), `trial ${trial} from ${from}`);
    }
  });

  for (const engine of ["vm", "tree"] as const) {
    it(`${engine}: split() with a long separator gives the parts String.prototype.split gives`, () => {
      const sep = `${"ab".repeat(130)}c`;
      const parts = ["", "one", "", `${"ab".repeat(200)}`, "two", ""];
      const text = parts.join(sep);
      const src = `use text\nuse sep\nreturn split(text(), sep())`;
      const caps = { text: { fn: () => text }, sep: { fn: () => sep } };
      const program = compileOk(src);
      const analysis = analyze(src);
      if (!analysis.ok) throw new Error(analysis.diagnostics[0]!.message);
      const r = engine === "vm" ? new VM(program, { capabilities: caps }).run() : new TreeWalker(analysis, { capabilities: caps }).run();
      assert.equal(r.status, "done", r.error?.message);
      assert.deepEqual(r.value, text.split(sep));
    });
  }

  it("a 16,384-character needle in a 1,048,576-character text is found in linear time", () => {
    // V8's indexOf took 3.5 s for this search on the review machine; Knuth-Morris-Pratt takes milliseconds.
    const src = `${BUILD("h", 1 << 20)}let a = slice(h, 0, 8192)\nlet needle = a + "y" + slice(h, 0, 8191)\nreturn index_of(h, needle)`;
    const started = performance.now();
    const r = new VM(compileOk(src), { fuel: 1e9 }).run();
    const ms = performance.now() - started;
    assert.equal(r.value, -1);
    assert.ok(ms < 1000, `took ${ms.toFixed(0)} ms`);
  });

  for (const model of ["weighted", "flat"] as const) {
    it(`${model}: index_of with a long needle needs exactly its fuel`, () => {
      exactness(`${BUILD("h", 100_000)}let needle = slice(h, 0, 300) + "y"\nreturn index_of(h, needle)`, model);
    });
    it(`${model}: split with a long separator needs exactly its fuel`, () => {
      exactness(`${BUILD("h", 2000)}let sep = slice(h, 0, 300) + "y"\nlet s = ""\nfor i in 0..200 { s = s + "part" + sep }\nreturn len(split(s, sep))`, model);
    });
  }

  it("weighted: index_of on a string costs one unit per 8 characters (2 above 250-character needles)", () => {
    const run = (src: string): number => new VM(compileOk(src), { fuel: 1e9 }).run().fuelUsed;
    const base = `${BUILD("h", 80_000)}let short = slice(h, 0, 10) + "y"\nlet long = slice(h, 0, 300) + "y"\n`;
    const none = run(`${base}return 0`);
    // Two more instructions than `return 0` (two loads and the call instead of one constant), the call's
    // own unit, and the search.
    assert.equal(run(`${base}return index_of(h, short)`) - none, 2 + COSTS.BUILTIN + Math.ceil((80_000 + 11) / 8));
    assert.equal(run(`${base}return index_of(h, long)`) - none, 2 + COSTS.BUILTIN + Math.ceil((80_000 + 301) / 2));
  });
});
