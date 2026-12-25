import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Capabilities, LinkError, type RunResult, VM } from "../src/index.ts";
import { compileOk } from "./support/run.ts";

function run(src: string, capabilities: Capabilities, options: { fuel?: number; memoryLimit?: number } = {}): { vm: VM; r: RunResult } {
  const vm = new VM(compileOk(src), { capabilities, ...options });
  return { vm, r: vm.run() };
}

function linkError(src: string, capabilities: Capabilities): LinkError {
  try {
    new VM(compileOk(src), { capabilities });
  } catch (e) {
    if (e instanceof LinkError) return e;
    throw e;
  }
  assert.fail("expected a link error");
}

describe("capabilities are explicit", () => {
  it("a script that calls an undeclared function does not compile", () => {
    assert.throws(() => compileOk("readFile(\"/etc/passwd\")"), /unknown name `readFile`/);
  });

  it("a declared capability the host does not grant stops the VM from being created", () => {
    const e = linkError("use read_file\nlet x = read_file(\"a\")", { print: { fn: () => null } });
    assert.equal(e.diagnostics[0]!.code, "missing-capability");
    assert.match(e.diagnostics[0]!.hint ?? "", /the host grants: print/);
  });

  it("suggests a granted capability with a close name", () => {
    const e = linkError("use prnt\nprnt(1)", { print: { fn: () => null } });
    assert.match(e.diagnostics[0]!.hint ?? "", /did you mean that/);
  });

  it("never links names inherited from Object.prototype", () => {
    for (const name of ["constructor", "toString", "hasOwnProperty", "valueOf", "__proto__", "__defineGetter__", "isPrototypeOf"]) {
      // `constructor` and `__proto__` are ordinary names in the script; the host grants nothing.
      const src = `use ${name}\n${name}()`;
      const e = linkError(src, {});
      assert.equal(e.diagnostics[0]!.code, "missing-capability", name);
    }
  });

  it("ignores capabilities inherited through the prototype of the grant object", () => {
    const inherited = Object.create({ secret: { fn: () => "leaked" } }) as Capabilities;
    const e = linkError("use secret\nlet x = secret()", inherited);
    assert.equal(e.diagnostics[0]!.code, "missing-capability");
  });

  it("refuses malformed capability definitions from the host", () => {
    const src = "use f\nf()";
    assert.throws(() => new VM(compileOk(src), { capabilities: { f: { fn: () => null, cost: Number.NaN } } }), RangeError);
    assert.throws(() => new VM(compileOk(src), { capabilities: { f: { fn: () => null, cost: Infinity } } }), RangeError);
    assert.throws(() => new VM(compileOk(src), { capabilities: { f: { fn: () => null, cost: 0 } } }), RangeError);
    assert.throws(() => new VM(compileOk(src), { capabilities: { f: { fn: () => null, arity: [2, 1] } } }), RangeError);
    assert.throws(() => new VM(compileOk(src), { capabilities: { f: { fn: () => null, arity: 1.5 } } }), RangeError);
    assert.equal(linkError(src, { f: { fn: "not a function" } as unknown as Capabilities[string] }).diagnostics[0]!.code, "missing-capability");
  });

  it("checks the argument count the host declared", () => {
    const { r } = run("use move\nmove(1, 2, 3)", { move: { fn: () => null, arity: [1, 2] } });
    assert.equal(r.error?.kind, "arity");
    assert.match(r.error!.message, /1 to 2 arguments/);
  });

  it("builtins and capabilities are not values, so they cannot be stored, passed or replaced", () => {
    assert.throws(() => compileOk("use print\nlet p = print"), /can only be called/);
    assert.throws(() => compileOk("use print\nprint = 1"), /cannot assign|not-assignable|cannot be assigned/);
    assert.throws(() => compileOk("let f = len"), /can only be called/);
  });
});

describe("data crosses the boundary as copies", () => {
  it("the host receives copies: changing them does not change the script's data", () => {
    const { r } = run("use poke\nlet xs = [1, 2]\nlet m = {a: [3]}\npoke(xs, m)\nreturn [xs, m]", {
      poke: {
        fn: (xs, m) => {
          (xs as number[]).push(99);
          ((m as Record<string, number[]>).a!).push(99);
          return null;
        },
      },
    });
    assert.deepEqual(r.value, [[1, 2], { a: [3] }]);
  });

  it("the script receives copies: changing them does not change the host's data", () => {
    const hostData = { items: [1, 2], nested: { n: 1 } };
    const { r } = run("use data\nlet d = data()\npush(d.items, 3)\nd.nested.n = 2\nd.extra = true\nreturn len(d.items)", { data: { fn: () => hostData } });
    assert.equal(r.value, 3);
    assert.deepEqual(hostData, { items: [1, 2], nested: { n: 1 } });
  });

  it("refuses to pass functions to the host", () => {
    const { r } = run("use print\nprint(fn() { return 1 })", { print: { fn: () => null } });
    assert.equal(r.error?.kind, "type");
    assert.match(r.error!.message, /cannot pass a function to `print`/);
  });

  it("refuses to pass self-containing data, but allows shared data", () => {
    let seen: unknown;
    const caps: Capabilities = { see: { fn: (x) => { seen = x; return null; } } };
    const cyc = run("use see\nlet xs = []\npush(xs, xs)\nsee(xs)", caps).r;
    assert.equal(cyc.error?.kind, "value");
    const shared = run("use see\nlet a = [1]\nsee([a, a])", caps).r;
    assert.equal(shared.status, "done");
    assert.deepEqual(seen, [[1], [1]]);
  });

  it("refuses data nested deeper than the boundary allows", () => {
    const { r } = run("use see\nlet x = []\nfor i in 0..100 { x = [x] }\nsee(x)", { see: { fn: () => null } });
    assert.equal(r.error?.kind, "value");
    assert.match(r.error!.message, /nested more than 64 levels/);
  });

  it("refuses host values a script cannot hold", () => {
    const cases: [string, unknown][] = [
      ["a Date", new Date(0)],
      ["a Map", new Map()],
      ["a function", () => 1],
      ["a symbol", Symbol("s")],
      ["a bigint", 10n],
      ["a class instance", new (class Secret { key = "k"; })()],
      ["a nested function", { ok: [1, { f: () => 1 }] }],
    ];
    for (const [label, value] of cases) {
      const { r } = run("use fetch_data\nlet x = fetch_data()", { fetch_data: { fn: () => value } });
      assert.equal(r.status, "error", label);
      assert.equal(r.error!.kind, "host", label);
    }
  });

  it("refuses self-containing host data", () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    const { r } = run("use fetch_data\nlet x = fetch_data()", { fetch_data: { fn: () => loop } });
    assert.match(r.error!.message, /contains itself/);
  });

  it("keeps a `__proto__` key as data in both directions", () => {
    let received: Record<string, unknown> | undefined;
    const { r } = run(`use fetch_data, put
let m = fetch_data()
put(m)
let n = {}
n["__proto__"] = "x"
put(n)
return [m["__proto__"], keys(m)]`, {
      fetch_data: { fn: () => JSON.parse("{\"__proto__\": {\"polluted\": true}, \"a\": 1}") as unknown },
      put: { fn: (x) => { received = x as Record<string, unknown>; return null; } },
    });
    assert.equal(r.status, "done", r.error?.message);
    assert.deepEqual(r.value, [{ polluted: true }, ["__proto__", "a"]]);
    assert.ok(received !== undefined);
    assert.equal(Object.getPrototypeOf(received), Object.prototype);
    assert.ok(Object.prototype.hasOwnProperty.call(received, "__proto__"));
    assert.equal(({} as Record<string, unknown>).polluted, undefined, "Object.prototype is untouched");
  });

  it("maps have no inherited members a script could reach", () => {
    for (const key of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      const { r } = run(`let m = {}\nlet x = m.${key}`, {});
      assert.equal(r.error?.kind, "key", key);
      const { r: r2 } = run(`let m = {}\nreturn has(m, "${key}")`, {});
      assert.equal(r2.value, false, key);
    }
  });

  it("strings and lists have no fields", () => {
    assert.equal(run("let s = \"abc\"\nlet x = s.length", {}).r.error?.kind, "type");
    assert.equal(run("let xs = [1]\nlet x = xs.constructor", {}).r.error?.kind, "type");
  });

  it("a host exception becomes a script error with a cleaned, short message", () => {
    const { r } = run("use boom\nboom()", { boom: { fn: () => { throw new Error(`bad\u001b[31m\nthing${"!".repeat(500)}`); } } });
    assert.equal(r.error?.kind, "host");
    assert.doesNotMatch(r.error!.message, /[\u0000-\u001f]/);
    assert.ok(r.error!.message.length < 260, `length ${r.error!.message.length}`);
    const odd = run("use boom\nboom()", { boom: { fn: () => { throw 42; } } }).r;
    assert.match(odd.error!.message, /a thrown value of type number/);
  });

  it("a misbehaving exception or getter in host data is still contained", () => {
    const evilError = new Proxy({}, { getPrototypeOf: () => { throw new Error("trap"); } });
    const r1 = run("use boom\nboom()", { boom: { fn: () => { throw evilError; } } }).r;
    assert.equal(r1.error?.kind, "host");
    const getter = { get x(): number { throw new Error("getter says no"); } };
    const r2 = run("use fetch_data\nlet v = fetch_data()", { fetch_data: { fn: () => getter } }).r;
    assert.equal(r2.error?.kind, "host");
    assert.match(r2.error!.message, /getter says no/);
    const lying = new Proxy([1, 2], { get: (t, k) => (k === "length" ? { evil: true } : Reflect.get(t, k)) });
    const r3 = run("use fetch_data\nlet v = fetch_data()", { fetch_data: { fn: () => lying } }).r;
    assert.equal(r3.error?.kind, "host");
  });

  it("a capability cannot re-enter the VM", () => {
    let vm: VM | undefined;
    const caps: Capabilities = { again: { fn: () => { vm!.run(); return null; } } };
    vm = new VM(compileOk("use again\nagain()"), { capabilities: caps });
    const r = vm.run();
    assert.equal(r.error?.kind, "host");
    assert.match(r.error!.message, /already running/);
  });

  it("a capability may add fuel while it runs", () => {
    let vm: VM | undefined;
    vm = new VM(compileOk("use refill\nrefill()\nlet i = 0\nwhile i < 1000 { i += 1 }\nreturn i"), {
      fuel: 50,
      capabilities: { refill: { fn: () => { vm!.addFuel(1_000_000); return null; }, cost: 1 } },
    });
    const r = vm.run();
    assert.equal(r.status, "done");
    assert.equal(r.value, 1000);
  });

  it("calls a top-level function with host arguments, as a per-tick entry point", () => {
    const vm = new VM(compileOk("let memory = {ticks: 0}\nfn tick(state) {\n  memory.ticks += 1\n  return {move: state.x + 1, ticks: memory.ticks}\n}"));
    assert.equal(vm.run().status, "done");
    assert.deepEqual(vm.call("tick", [{ x: 1 }]).value, { move: 2, ticks: 1 });
    assert.deepEqual(vm.call("tick", [{ x: 5 }]).value, { move: 6, ticks: 2 });
    assert.equal(vm.call("tick", []).error?.kind, "arity");
    assert.throws(() => vm.call("nope"), /no top-level function/);
    assert.equal(vm.call("tick", [new Date()]).error?.kind, "host");
  });
});
