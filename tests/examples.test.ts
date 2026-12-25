import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { compile, LinkError, type RunResult, VM } from "../src/index.ts";
import { GridWorld } from "../examples/world.ts";

/** The examples shipped in examples/ (also the playground's examples) behave as their comments say. */
function runExample(file: string, breakpoints: number[] = []): { result: RunResult | null; out: string[]; link: LinkError | null; compileCode: string | null } {
  const src = readFileSync(new URL(`../examples/${file}`, import.meta.url), "utf8");
  const c = compile(src, { name: file, debug: true });
  if (!c.ok) return { result: null, out: [], link: null, compileCode: c.diagnostics[0]!.code };
  const out: string[] = [];
  try {
    const vm = new VM(c.program, {
      fuel: 1_000_000,
      memoryLimit: 1 << 20,
      capabilities: { print: { fn: (...a) => { out.push(a.map(String).join(" ")); return null; } }, ...new GridWorld(1).capabilities() },
    });
    vm.setBreakpoints(breakpoints);
    return { result: vm.run(), out, link: null, compileCode: null };
  } catch (e) {
    if (e instanceof LinkError) return { result: null, out, link: e, compileCode: null };
    throw e;
  }
}

describe("examples", () => {
  it("hello.ronin prints the party summary", () => {
    const r = runExample("hello.ronin");
    assert.equal(r.result?.status, "done");
    assert.deepEqual(r.out, ["party of 3 with 95 hit points", "first to act: Mori", "Ayame, Kenji, Mori"]);
  });

  it("agent.ronin walks the mock world and eats food", () => {
    const r = runExample("agent.ronin");
    assert.equal(r.result?.status, "done");
    assert.match(r.out.at(-1) ?? "", /^food eaten: \d+ in 30 turns$/);
  });

  it("debugger.ronin stops at its breakpoint on line 10", () => {
    const r = runExample("debugger.ronin", [10]);
    assert.equal(r.result?.status, "paused");
    assert.equal(r.result?.pause?.line, 10);
  });

  it("runaway.ronin runs out of fuel at exactly the budget", () => {
    const r = runExample("runaway.ronin");
    assert.deepEqual([r.result?.status, r.result?.fuelUsed], ["out_of_fuel", 1_000_000]);
  });

  it("memory-bomb.ronin stops with out-of-memory at the doubling line", () => {
    const r = runExample("memory-bomb.ronin");
    assert.deepEqual([r.result?.status, r.result?.error?.kind, r.result?.error?.line], ["error", "out-of-memory", 8]);
  });

  it("missing-capability.ronin is refused at link time", () => {
    const r = runExample("missing-capability.ronin");
    assert.ok(r.link);
    assert.equal(r.link.diagnostics[0]?.code, "missing-capability");
  });

  it("typo.ronin is rejected with an unknown-name error", () => {
    assert.equal(runExample("typo.ronin").compileCode, "unknown-name");
  });

  it("stack-trace.ronin fails with a type error and a three-frame trace", () => {
    const r = runExample("stack-trace.ronin");
    assert.equal(r.result?.error?.kind, "type");
    assert.deepEqual(r.result?.error?.trace.map((f) => f.fn), ["label", "roster", "<main>"]);
  });

  it("embed.ts runs in Node and reports the ticks", () => {
    const file = fileURLToPath(new URL("../examples/embed.ts", import.meta.url));
    const text = execFileSync(process.execPath, [file], { encoding: "utf8", timeout: 60_000 });
    assert.match(text, /40 ticks of 400 fuel: \d+ moves, \d+ food eaten, \d+ turns lost to the budget\./);
  });
});
