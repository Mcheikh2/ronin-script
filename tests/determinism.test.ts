import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { VM } from "../src/index.ts";
import { Rng } from "../src/rng.ts";
import { campaignHash, runFingerprint } from "./support/fingerprint.ts";
import { generateProgram } from "./support/generator.ts";
import { compileOk, testCapabilities } from "./support/run.ts";

const RANDOM = `use print
let xs = []
for i in 0..20 { push(xs, rand(1000)) }
let f = rand()
let m = {}
for i in 0..50 { m["k" + str(rand(10))] = i }
print(xs, f, keys(m))`;

function output(src: string, seed: number): string[] {
  const out: string[] = [];
  const r = new VM(compileOk(src), { capabilities: testCapabilities(out), seed }).run();
  assert.equal(r.status, "done");
  return out;
}

describe("determinism", () => {
  it("the same seed gives the same output; another seed gives another", () => {
    assert.deepEqual(output(RANDOM, 42), output(RANDOM, 42));
    assert.notDeepEqual(output(RANDOM, 42), output(RANDOM, 43));
  });

  it("the random sequence for a seed is fixed (values recorded from this implementation, as a regression guard)", () => {
    assert.deepEqual(output("use print\nprint(rand(1000), rand(1000), rand(1000))", 1), ["158 751 871"]);
  });

  it("the generator is xoshiro128**: it matches an independent BigInt implementation of the published algorithm", () => {
    const M = (1n << 32n) - 1n;
    const rotl = (x: bigint, k: bigint): bigint => ((x << k) | (x >> (32n - k))) & M;
    for (const seed of [0, 1, 42, 0xdeadbeef]) {
      const rng = new Rng(seed);
      let [s0, s1, s2, s3] = rng.state().map(BigInt) as [bigint, bigint, bigint, bigint];
      for (let i = 0; i < 1000; i++) {
        const expected = (rotl((s1 * 5n) & M, 7n) * 9n) & M;
        const t = (s1 << 9n) & M;
        s2 ^= s0;
        s3 ^= s1;
        s1 ^= s2;
        s0 ^= s3;
        s2 ^= t;
        s3 = rotl(s3, 11n);
        assert.equal(rng.nextU32(), Number(expected), `seed ${seed}, output ${i}`);
      }
    }
  });

  it("generated programs give identical fingerprints on repeated runs", () => {
    for (let seed = 1; seed <= 40; seed++) assert.equal(runFingerprint(seed, 5), runFingerprint(seed, 5), `seed ${seed}`);
  });

  it("a separate Node process computes the same results", () => {
    const child = fileURLToPath(new URL("./support/fingerprint.ts", import.meta.url));
    const there = execFileSync(process.execPath, [child, "1", "60", "9"], { encoding: "utf8", timeout: 60_000 });
    assert.equal(there, campaignHash(1, 60, 9));
  });

  it("debug and release builds compute the same output and fuel", () => {
    for (let seed = 1; seed <= 60; seed++) {
      const src = generateProgram(seed);
      const a: string[] = [];
      const b: string[] = [];
      const ra = new VM(compileOk(src), { capabilities: testCapabilities(a), fuel: 200_000 }).run();
      const rb = new VM(compileOk(src, { debug: true }), { capabilities: testCapabilities(b), fuel: 200_000 }).run();
      assert.deepEqual([rb.status, rb.fuelUsed, b], [ra.status, ra.fuelUsed, a], `seed ${seed}`);
    }
  });

  it("running in slices gives the same result as one run", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const src = generateProgram(seed);
      const a: string[] = [];
      const whole = new VM(compileOk(src), { capabilities: testCapabilities(a), fuel: 300_000, memoryLimit: 1 << 18 }).run();
      if (whole.status === "out_of_fuel") continue;
      const b: string[] = [];
      const vm = new VM(compileOk(src), { capabilities: testCapabilities(b), fuel: 97, memoryLimit: 1 << 18 });
      let r = vm.run();
      let total = r.fuelUsed;
      while (r.status === "out_of_fuel") {
        vm.addFuel(97);
        r = vm.run();
        total += r.fuelUsed;
      }
      assert.deepEqual([r.status, total, b, r.error?.message], [whole.status, whole.fuelUsed, a, whole.error?.message], `seed ${seed}`);
    }
  });
});
