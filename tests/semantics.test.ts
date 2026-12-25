import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compileOk, runTree, runVM } from "./support/run.ts";

/**
 * Each case runs on the bytecode VM and on the tree-walking interpreter; both must print exactly the
 * expected lines. A disagreement between the engines is a bug in one of them.
 */
const CASES: readonly (readonly [string, string, readonly string[]])[] = [
  ["arithmetic precedence and floored modulo", `
use print
print(1 + 2 * 3, (1 + 2) * 3, 7 / 2, -7 % 3, 7 % -3, 2 * -3)
print(-2 - -2, 10 - 4 - 3, 2 * 3 % 4)`, ["7 9 3.5 2 -2 -6", "0 3 2"]],
  ["number formatting", `
use print
print(0.1 + 0.2, 1e21, 1 / 3, -0, 100, 1.5e-7, 0xff)
print(str(0 / 1), str(sqrt(2)))`, ["0.30000000000000004 1e+21 0.3333333333333333 0 100 1.5e-7 255", "0 1.4142135623730951"]],
  ["comparison, equality and truthiness", `
use print
print(1 < 2, 2 <= 2, "a" < "b", "B" < "a", 3 == 3, 3 != 3, nil == nil, "x" == "x")
let xs = [1]
let ys = [1]
print(xs == ys, xs == xs, 0 == false, "" == nil)
if 0 { print("0 is truthy") }
if "" { print("empty string is truthy") }
if not nil { print("nil is falsy") }
if not false { print("false is falsy") }`, ["true true true true true false true true", "false true false false", "0 is truthy", "empty string is truthy", "nil is falsy", "false is falsy"]],
  ["and/or short-circuit and return an operand", `
use print
fn loud(x) { print("eval", x)
 return x }
print(loud(nil) and loud(1))
print(loud(2) or loud(3))
print(nil or "default", false and 1, 1 and 2)`, ["eval nil", "nil", "eval 2", "2", "default false 2"]],
  ["strings: concatenation, indexing, slicing, split and join", `
use print
let s = "ronin"
print(s + "-" + "script", len(s), s[0], s[-1], slice(s, 1, 3), slice(s, -3))
print(join(split("a,b,,c", ","), "|"), index_of(s, "n"), index_of(s, "z"))
print(str(12) + "!", num("3.25") + 1, num("x1"), num(" 7 "), type(num("")))`, ["ronin-script 5 r n on nin", "a|b||c 2 -1", "12! 4.25 nil 7 nil"]],
  ["lists: push, pop, insert, remove, negative indexes", `
use print
let xs = [3, 1, 2]
push(xs, 9)
insert(xs, 0, 0)
print(xs, len(xs), xs[-1])
print(pop(xs), remove(xs, 1), xs)
xs[-1] = 20
xs[0] += 5
print(xs, slice(xs, 0, 2))`, ["[0, 3, 1, 2, 9] 5 9", "9 3 [0, 1, 2]", "[5, 1, 20] [5, 1]"]],
  ["maps: fields, keys in insertion order, has, get, delete", `
use print
let m = {hp: 10, name: "bot"}
m.ammo = 3
m["hp"] -= 4
print(m, keys(m), len(m))
print(has(m, "ammo"), has(m, "x"), get(m, "x", 0), get(m, "name"))
print(delete(m, "name"), delete(m, "name"), m)
m.name = "again"
print(keys(m))`, ["{hp: 6, name: \"bot\", ammo: 3} [\"hp\", \"name\", \"ammo\"] 3", "true false 0 bot", "true false {hp: 6, ammo: 3}", "[\"hp\", \"ammo\", \"name\"]"]],
  ["map keys that need quotes", `
use print
let m = {"two words": 1, "": 2, "__proto__": 3, constructor: 4}
print(m, m["__proto__"], len(m))`, ["{\"two words\": 1, \"\": 2, __proto__: 3, constructor: 4} 3 4"]],
  ["while, break and continue", `
use print
let i = 0
let out = []
while true {
  i += 1
  if i % 2 == 0 { continue }
  if i > 9 { break }
  push(out, i)
}
print(out)`, ["[1, 3, 5, 7, 9]"]],
  ["for over ranges, lists, strings and maps", `
use print
let acc = []
for i in 0..4 { push(acc, i) }
for i in 3..0 { push(acc, "never") }
for x in [10, 20] { push(acc, x) }
for c in "ab" { push(acc, c) }
for k in {x: 1, y: 2} { push(acc, k) }
print(acc)`, ["[0, 1, 2, 3, 10, 20, \"a\", \"b\", \"x\", \"y\"]"]],
  ["a range is evaluated once and the loop variable is a fresh copy", `
use print
let n = 3
let seen = []
for i in 0..n {
  n = 10
  push(seen, i)
  i = 100
}
print(seen, n)`, ["[0, 1, 2] 10"]],
  ["changing a list while iterating it sees the change", `
use print
let xs = [1, 2]
let seen = []
for x in xs {
  push(seen, x)
  if x == 1 { push(xs, 3) }
}
print(seen)`, ["[1, 2, 3]"]],
  ["functions, recursion and hoisting", `
use print
print(fib(15), fact(10))
fn fib(n) {
  if n < 2 { return n }
  return fib(n - 1) + fib(n - 2)
}
fn fact(n) { if n <= 1 { return 1 } else { return n * fact(n - 1) } }`, ["610 3628800"]],
  ["missing return gives nil", `
use print
fn f() { }
fn g(x) { if x { return 1 } }
print(f(), g(false), g(true))`, ["nil nil 1"]],
  ["closures capture values when created", `
use print
fn counter(start) {
  let n = start
  return fn(step) { return n + step }
}
let a = counter(10)
let b = counter(100)
print(a(1), b(1), a(5))
let fs = []
for i in 0..3 { push(fs, fn() { return i * i }) }
print(fs[0](), fs[1](), fs[2]())`, ["11 101 15", "0 1 4"]],
  ["closures share mutable lists and maps by reference", `
use print
fn make() {
  let state = {count: 0}
  return fn() {
    state.count += 1
    return state.count
  }
}
let tick = make()
tick()
tick()
print(tick())`, ["3"]],
  ["a nested named function can call itself", `
use print
fn outer() {
  fn walk(n) {
    if n == 0 { return "done" }
    return walk(n - 1)
  }
  return walk(50)
}
print(outer())`, ["done"]],
  ["higher-order functions", `
use print
fn map(xs, f) {
  let out = []
  for x in xs { push(out, f(x)) }
  return out
}
fn compose(f, g) { return fn(x) { return f(g(x)) } }
let inc = fn(x) { return x + 1 }
let dbl = fn(x) { return x * 2 }
print(map([1, 2, 3], compose(inc, dbl)), type(inc), str(map))`, ["[3, 5, 7] function <fn map>"]],
  ["builtins: math", `
use print
print(floor(-1.5), ceil(-1.5), round(2.5), round(-2.5), round(0.49999999999999994), abs(-3))
print(min(3, 1), max(3, 1), clamp(15, 0, 10), clamp(-1, 0, 10), sqrt(16))`, ["-2 -1 3 -2 0 3", "1 3 10 0 4"]],
  ["sort is stable and orders numbers or strings", `
use print
let xs = [3, 1, 2, 1]
sort(xs)
let ws = ["pear", "Apple", "fig"]
sort(ws)
print(xs, ws)`, ["[1, 1, 2, 3] [\"Apple\", \"fig\", \"pear\"]"]],
  ["type and str of every kind", `
use print
print(type(nil), type(true), type(1), type("s"), type([]), type({}), type(fn() {}))
print(str(nil), str(true), str([1, "a", [nil]]), str({k: "v"}), str(""))`, ["nil bool number string list map function", "nil true [1, \"a\", [nil]] {k: \"v\"} "]],
  ["a list that contains itself prints without looping", `
use print
let xs = [1]
push(xs, xs)
let m = {}
m.self = m
print(str(xs), str(m))`, ["[1, [...]] {self: {...}}"]],
  ["compound assignment evaluates the target once", `
use print
let calls = 0
let xs = [0, 0]
fn i() {
  calls += 1
  return 1
}
xs[i()] += 5
let m = {a: {b: 1}}
m.a.b *= 7
print(xs, calls, m)`, ["[0, 5] 1 {a: {b: 7}}"]],
  ["top-level return ends the script with a value", `
use print
print("before")
if true { return 42 }
print("after")`, ["before"]],
  ["the seeded random generator", `
use print
let a = []
for i in 0..5 { push(a, rand(100)) }
let f = rand()
print(len(a), f >= 0 and f < 1)`, ["5 true"]],
  ["shadowing in blocks", `
use print
let x = 1
if true {
  let x = 2
  print(x)
}
fn f(x) { return x * 10 }
print(x, f(3))`, ["2", "1 30"]],
];

describe("language semantics, run on both engines", () => {
  for (const [name, source, expected] of CASES) {
    it(name, () => {
      const vm = runVM(source);
      assert.equal(vm.result.status, "done", vm.result.error?.message);
      assert.deepEqual(vm.out, expected, "bytecode VM output");
      const tree = runTree(source);
      assert.equal(tree.result.status, "done", tree.result.error?.message);
      assert.deepEqual(tree.out, expected, "tree-walker output");
    });
  }

  it("returns the top-level result to the host as a copy", () => {
    const r = runVM("return {xs: [1, 2, {deep: true}], s: \"t\", n: nil}");
    assert.deepEqual(r.result.value, { xs: [1, 2, { deep: true }], s: "t", n: null });
    assert.deepEqual(runTree("return [1, \"a\"]").result.value, [1, "a"]);
  });

  it("returns no value for a function result, which cannot leave the VM", () => {
    const r = runVM("return fn() { }");
    assert.equal(r.result.status, "done");
    assert.equal(r.result.value, undefined);
  });

  it("compiles each case without warnings in debug mode too, with the same output", () => {
    for (const [, source, expected] of CASES) {
      compileOk(source, { debug: true });
      const vm = runVM(source, {}, { debug: true });
      assert.deepEqual(vm.out, expected);
    }
  });
});

/** Runtime errors: kind, line and message must match on both engines. */
const ERRORS: readonly (readonly [string, string, string, number, RegExp])[] = [
  ["adding a number to a string", "let x = 1 + \"a\"", "type", 1, /cannot apply `\+` to a number and a string/],
  ["comparing different types", "let x = 1 < \"a\"", "type", 1, /compare/],
  ["division by zero", "let a = 0\nlet x = 1 / a", "division-by-zero", 2, /division by zero/],
  ["modulo by zero", "let x = 5 % 0", "division-by-zero", 1, /zero/],
  ["index out of range", "let xs = [1, 2]\nlet y = xs[2]", "index", 2, /index 2 is out of range/],
  ["fractional index", "let xs = [1, 2]\nlet y = xs[0.5]", "index", 2, /whole number/],
  ["missing map key with a suggestion", "let m = {health: 1}\nlet y = m.helth", "key", 2, /no key `helth`/],
  ["calling a number", "let f = 3\nlet y = f()", "type", 2, /cannot call a number/],
  ["wrong argument count", "fn f(a, b) { }\nf(1)", "arity", 2, /takes 2 arguments/],
  ["a builtin given the wrong type", "let n = len(5)", "type", 1, /len/],
  ["popping an empty list", "let xs = []\nlet y = pop(xs)", "index", 2, /empty/],
  ["assigning into a string", "let s = \"abc\"\ns[0] = \"x\"", "type", 2, /strings cannot be changed/],
  ["iterating a number", "for x in 5 { }", "type", 1, /cannot loop over a number/],
  ["a range of non-numbers", "for i in 0..\"3\" { }", "type", 1, /range/],
  ["a function called before its variable is set", "fn f() { return later }\nlet x = f()\nlet later = 1", "uninitialized", 1, /later/],
  ["sqrt of a negative number", "let x = sqrt(-1)", "value", 1, /negative/],
  ["deep recursion", "fn f(n) { return f(n + 1) }\nf(0)", "call-depth", 1, /more than 256 nested calls/],
  ["map keys must be strings", "let m = {}\nm[1] = 2", "type", 2, /key/],
];

describe("runtime errors, on both engines", () => {
  for (const [name, source, kind, line, message] of ERRORS) {
    it(name, () => {
      for (const [engine, outcome] of [["vm", runVM(source)], ["tree", runTree(source)]] as const) {
        const r = outcome.result;
        assert.equal(r.status, "error", `${engine}: expected an error`);
        assert.equal(r.error!.kind, kind, `${engine}: ${r.error!.message}`);
        assert.equal(r.error!.line, line, `${engine}: line of ${r.error!.message}`);
        assert.match(r.error!.message, message, engine);
      }
    });
  }

  it("suggests the closest map key", () => {
    const r = runVM("let m = {health: 1}\nlet y = m.helth").result;
    assert.match(r.error!.hint ?? "", /did you mean `health`/);
  });

  it("gives a stack trace, innermost frame first, with the call sites", () => {
    const src = "fn inner(x) {\n  return x + nil\n}\nfn outer() {\n  return inner(1)\n}\nouter()";
    const r = runVM(src).result;
    assert.equal(r.status, "error");
    assert.deepEqual(r.error!.trace.map((f) => [f.fn, f.line]), [["inner", 2], ["outer", 5], ["<main>", 7]]);
    const t = runTree(src).result;
    assert.deepEqual(t.error!.trace.map((f) => [f.fn, f.line]), [["inner", 2], ["outer", 5], ["<main>", 7]]);
  });

  it("points the span at the failing operator", () => {
    const src = "let a = 1\nlet x = a +   \"s\"";
    const r = runVM(src).result;
    assert.equal(r.error!.col, 9);
    const text = src.slice(r.error!.span.start, r.error!.span.end);
    assert.equal(text, "a +   \"s\"");
  });
});
