import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { VM } from "../src/index.ts";
import { compileOk, testCapabilities } from "./support/run.ts";

const SOURCE = `use print
fn add(a, b) {
  let s = a + b
  return s
}
let total = 0
for i in 0..3 {
  total = add(total, i)
}
print(total)
`;

function debugVM(src = SOURCE, fuel = 1_000_000): { vm: VM; out: string[] } {
  const out: string[] = [];
  const vm = new VM(compileOk(src, { debug: true }), { capabilities: testCapabilities(out), fuel });
  return { vm, out };
}

function local(vm: VM, name: string, frame = 0): string | undefined {
  return vm.inspect().frames[frame]?.locals.find((l) => l.name === name)?.value;
}

describe("debugger", () => {
  it("stops at a breakpoint on every pass and shows the loop variable", () => {
    const { vm, out } = debugVM();
    vm.setBreakpoints([8]);
    const seen: string[] = [];
    for (let k = 0; k < 3; k++) {
      const r = vm.run();
      assert.equal(r.status, "paused");
      assert.equal(r.pause!.reason, "breakpoint");
      assert.equal(r.pause!.line, 8);
      assert.equal(r.pause!.fn, "<main>");
      seen.push(local(vm, "i")!);
    }
    assert.deepEqual(seen, ["0", "1", "2"]);
    const end = vm.run();
    assert.equal(end.status, "done");
    assert.deepEqual(out, ["3"]);
  });

  it("shows locals in scope, the frames innermost first, and globals", () => {
    const { vm } = debugVM();
    vm.setBreakpoints([4]);
    vm.run();
    const snap = vm.inspect();
    assert.equal(snap.state, "suspended");
    assert.deepEqual(snap.frames.map((f) => [f.fn, f.line]), [["add", 4], ["<main>", 8]]);
    assert.deepEqual(snap.frames[0]!.locals.map((l) => `${l.name}=${l.value}`), ["a=0", "b=0", "s=0"]);
    assert.deepEqual(snap.globals.map((g) => `${g.name}=${g.value}`), ["add=<fn add>", "total=0"]);
  });

  it("does not show a local before its declaration", () => {
    const { vm } = debugVM();
    vm.setBreakpoints([3]);
    vm.run();
    assert.deepEqual(vm.inspect().frames[0]!.locals.map((l) => l.name), ["a", "b"]);
  });

  it("step into enters a call, step over does not, step out returns to the caller", () => {
    const { vm } = debugVM();
    vm.setBreakpoints([8]);
    vm.run();
    vm.setBreakpoints([]);
    const into = vm.stepInto();
    assert.equal(into.status, "paused");
    assert.equal(into.pause!.reason, "step");
    assert.equal(into.pause!.fn, "add");
    assert.equal(into.pause!.line, 3);
    const over = vm.stepOver();
    assert.equal(over.pause!.line, 4);
    assert.equal(over.pause!.fn, "add");
    const out = vm.stepOut();
    assert.equal(out.pause!.fn, "<main>");
    assert.ok([7, 8].includes(out.pause!.line), `line ${out.pause!.line}`);
    // Stepping over line 8 stays in <main>.
    let r = vm.stepOver();
    while (r.status === "paused" && r.pause!.line !== 8) r = vm.stepOver();
    const again = vm.stepOver();
    assert.equal(again.pause!.fn, "<main>");
  });

  it("step into walks every statement and finishes", () => {
    const { vm, out } = debugVM();
    const lines: number[] = [];
    let r = vm.stepInto();
    while (r.status === "paused") {
      lines.push(r.pause!.line);
      r = vm.stepInto();
    }
    assert.equal(r.status, "done");
    assert.deepEqual(out, ["3"]);
    assert.deepEqual(lines.slice(0, 6), [6, 7, 8, 3, 4, 7]);
    assert.equal(lines[lines.length - 1], 10);
  });

  it("pausing costs no fuel: the same total as an undisturbed run of a release build", () => {
    const release = new VM(compileOk(SOURCE), { capabilities: testCapabilities([]) });
    const whole = release.run().fuelUsed;
    const { vm } = debugVM();
    vm.setBreakpoints([3, 4, 8]);
    let total = 0;
    let r = vm.run();
    total += r.fuelUsed;
    let pauses = 0;
    while (r.status === "paused") {
      pauses++;
      r = vm.run();
      total += r.fuelUsed;
    }
    assert.equal(pauses, 9);
    assert.equal(total, whole);
  });

  it("breakpoints and fuel pauses mix", () => {
    const { vm, out } = debugVM(SOURCE, 7);
    vm.setBreakpoints([4]);
    const statuses = new Set<string>();
    let r = vm.run();
    let guard = 0;
    while (r.status !== "done" && guard++ < 10_000) {
      statuses.add(r.status);
      if (r.status === "out_of_fuel") vm.addFuel(7);
      r = vm.run();
    }
    assert.deepEqual([...statuses].sort(), ["out_of_fuel", "paused"]);
    assert.deepEqual(out, ["3"]);
  });

  it("shows captured variables of a closure", () => {
    const src = "fn make(k) {\n  return fn(x) {\n    return x * k\n  }\n}\nlet f = make(7)\nlet y = f(2)\n";
    const { vm } = debugVM(src);
    vm.setBreakpoints([3]);
    vm.run();
    const top = vm.inspect().frames[0]!;
    assert.equal(top.fn, "anonymous function");
    assert.deepEqual(top.captures.map((c) => `${c.name}=${c.value}`), ["k=7"]);
    assert.deepEqual(top.locals.map((c) => `${c.name}=${c.value}`), ["x=2"]);
  });

  it("refuses breakpoints on a release build", () => {
    const vm = new VM(compileOk(SOURCE), { capabilities: testCapabilities([]) });
    assert.throws(() => vm.setBreakpoints([3]), /compiled without debug information/);
    assert.throws(() => vm.stepInto(), /compiled without debug information/);
  });

  it("can inspect before the run and after an error", () => {
    const { vm } = debugVM("let a = 1\nlet b = a + nil\n");
    assert.deepEqual(vm.inspect().globals.map((g) => g.value), ["(not yet set)", "(not yet set)"]);
    const r = vm.run();
    assert.equal(r.error?.kind, "type");
    assert.equal(vm.inspect().frames.length, 0);
    assert.deepEqual(vm.inspect().globals.map((g) => g.value), ["1", "(not yet set)"]);
  });

  it("previews long values without failing", () => {
    const { vm } = debugVM("let xs = []\nfor i in 0..1000 { push(xs, \"item number \" + str(i)) }\nlet done = true\n");
    vm.setBreakpoints([3]);
    vm.run();
    const xs = vm.inspect().globals.find((g) => g.name === "xs")!;
    assert.equal(xs.type, "list");
    assert.ok(xs.value.length <= 200, xs.value);
  });
});
