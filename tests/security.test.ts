import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Capabilities, compile, COSTS, formatDiagnostic, formatRuntimeError, VM } from "../src/index.ts";
import { compileOk } from "./support/run.ts";

/** Attacks on the boundaries that are not about capabilities: source text, messages and hidden costs. */
describe("source text that displays differently from what it means is refused", () => {
  const refused = (src: string): string => {
    const c = compile(src);
    assert.equal(c.ok, false, JSON.stringify(src));
    if (c.ok) return "";
    return c.diagnostics[0]!.code;
  };

  it("bidirectional overrides and isolates, in strings, comments and code", () => {
    for (const ch of ["\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069"]) {
      assert.equal(refused(`let s = "admin${ch}"`), "unsafe-character");
      assert.equal(refused(`// note ${ch} here\nlet x = 1`), "unsafe-character");
      assert.equal(refused(`let x = 1 ${ch}`), "unexpected-character");
    }
  });

  it("control characters and a lone carriage return", () => {
    assert.equal(refused("let s = \"\u001b[2J\""), "unsafe-character");
    assert.equal(refused("let x = 1 // \u0007"), "unsafe-character");
    assert.equal(refused("let x = 1\rlet y = 2"), "unsafe-character");
    assert.equal(refused("let s = \"a\rb\""), "unsafe-character");
    assert.ok(compile("let x = 1\r\nlet y = 2\r\n").ok, "CRLF line breaks are fine");
    assert.ok(compile("let s = \"tab\there\"").ok, "a tab is fine");
  });

  it("a string can still hold those characters through escapes", () => {
    const vm = new VM(compileOk("return \"\\u{202e}\\u{1b}\""));
    assert.equal(vm.run().value, "\u202e\u001b");
  });
});

describe("messages never carry raw control characters or unbounded text", () => {
  it("a missing key made of escape sequences is shown escaped", () => {
    const vm = new VM(compileOk("let m = {}\nlet k = \"\\u{1b}[2J\\u{202e}\"\nlet x = m[k]"));
    const r = vm.run();
    assert.equal(r.error?.kind, "key");
    assert.doesNotMatch(r.error!.message, /[\u0000-\u001f\u202e]/);
    assert.match(r.error!.message, /\\u\{1b\}\[2J\\u\{202e\}/);
  });

  it("a huge missing key gives a short message, quickly (no suggestion search over huge keys)", () => {
    // Keys are at most 4,096 characters (review 2026-12-25); a huge key can still be looked up.
    const src = `let a = "x"
for i in 0..17 { a = a + a }
let m = {}
m[slice(a, 0, 4000) + "1"] = 1
m[slice(a, 0, 4000) + "2"] = 2
let x = m[a + "3"]`;
    const start = performance.now();
    const r = new VM(compileOk(src), { fuel: 1e9 }).run();
    const ms = performance.now() - start;
    assert.equal(r.error?.kind, "key");
    assert.ok(r.error!.message.length < 200, `length ${r.error!.message.length}`);
    assert.ok(ms < 2000, `took ${ms} ms`);
  });

  it("an error on a very long line shows a window of it, not the whole line", () => {
    const long = `let x = [${"1, ".repeat(30_000)}nil + 1]`;
    const c = compile(long);
    assert.ok(c.ok);
    const r = new VM(c.program).run();
    assert.equal(r.error?.kind, "type");
    const text = formatRuntimeError(c.program.source, r.error!);
    assert.ok(text.length < 600, `length ${text.length}`);
    const lines = text.split("\n");
    const caretAt = lines[4]!.indexOf("^");
    assert.equal(lines[3]!.slice(caretAt, caretAt + 3), "nil");
  });

  it("names have a length limit, so messages that quote them stay short", () => {
    const name = "n".repeat(100_000);
    const c = compile(`let ${name} = 1\nlet x = ${name}x`);
    assert.equal(c.ok, false);
    if (!c.ok) {
      assert.equal(c.diagnostics[0]!.code, "name-too-long");
      assert.ok(formatDiagnostic(c.source, c.diagnostics[0]!).length < 600);
    }
    const ok = compile(`let ${"n".repeat(128)} = 1`);
    assert.ok(ok.ok);
  });

  it("a program too big for the value stack fails with an error result, not an exception", () => {
    const r = new VM(compileOk(`let x = [${"1, ".repeat(100_000)}1]`)).run();
    assert.equal(r.status, "error");
    assert.equal(r.error?.kind, "stack-overflow");
  });

  it("similar long names do not make the suggestion search slow", () => {
    const a = "v".repeat(200_000);
    const start = performance.now();
    const c = compile(`let ${a}1 = 1\nlet ${a}2 = 2\nlet x = ${a}3`);
    assert.equal(c.ok, false);
    assert.ok(performance.now() - start < 2000);
  });
});

describe("work that takes host time is paid for in fuel (weighted model)", () => {
  const fuelOf = (src: string, capabilities: Capabilities = {}): number =>
    new VM(compileOk(src), { fuel: 1e9, capabilities }).run().fuelUsed;

  it("comparing long strings", () => {
    const setup = "let a = \"x\"\nfor i in 0..16 { a = a + a }\nlet b = slice(a, 0)\nlet c = slice(a, 0)\n";
    for (const op of ["==", "!=", "<", ">="]) {
      const extra = fuelOf(`${setup}for i in 0..100 { let t = b ${op} c }`) - fuelOf(`${setup}for i in 0..100 { let t = 1 ${op} 1 }`);
      assert.ok(extra >= 100 * (65536 / COSTS.SCAN_CHARS_PER_UNIT), `${op}: ${extra}`);
    }
  });

  it("copying arguments out to a capability", () => {
    const caps: Capabilities = { see: { fn: () => null, cost: 1 } };
    const setup = "use see\nlet xs = []\nfor i in 0..1000 { push(xs, i) }\n";
    const big = fuelOf(`${setup}for i in 0..10 { see(xs) }`, caps);
    const small = fuelOf(`${setup}for i in 0..10 { see(0) }`, caps);
    assert.ok(big - small >= 10 * (1000 / COSTS.ITEMS_PER_UNIT), `big ${big}, small ${small}`);
  });

  it("sorting long strings", () => {
    const mk = (len: number): string => `let s = "${"y".repeat(len)}"\nlet xs = []\nfor i in 0..200 { push(xs, s + str(i)) }\nsort(xs)`;
    assert.ok(fuelOf(mk(2000)) > fuelOf(mk(1)) + (200 * 2000) / COSTS.SCAN_CHARS_PER_UNIT);
  });
});
