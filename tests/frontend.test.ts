import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze, compile, formatDiagnostic } from "../src/index.ts";
import { lex } from "../src/lexer.ts";
import { SourceFile } from "../src/span.ts";

function kinds(text: string): string[] {
  const r = lex(new SourceFile("t", text));
  assert.ok(r.ok, "lexing should succeed");
  return r.tokens.map((t) => (t.kind === ";" && t.implicit ? "⏎" : t.kind));
}

function firstError(text: string): { code: string; message: string; hint?: string; line: number; col: number; text: string } {
  const c = compile(text, { name: "t.ronin" });
  assert.equal(c.ok, false, "expected a compile error");
  if (c.ok) throw new Error("unreachable");
  const d = c.diagnostics[0]!;
  const at = c.source.lineCol(d.span.start);
  return { code: d.code, message: d.message, ...(d.hint !== undefined ? { hint: d.hint } : {}), line: at.line, col: at.col, text: formatDiagnostic(c.source, d) };
}

describe("lexer", () => {
  it("inserts a semicolon at line ends only after tokens that can end a statement", () => {
    assert.deepEqual(kinds("let x = 1\nlet y = x +\n  2\n"), ["let", "name", "=", "number", "⏎", "let", "name", "=", "name", "+", "number", "⏎", "eof"]);
  });

  it("does not insert semicolons inside parentheses and brackets", () => {
    assert.deepEqual(kinds("f(1,\n 2)\n[3,\n4]"), ["name", "(", "number", ",", "number", ")", "⏎", "[", "number", ",", "number", "]", "⏎", "eof"]);
  });

  it("reads numbers: integers, decimals, exponents, hex, and a range between integers", () => {
    const r = lex(new SourceFile("t", "12 3.5 1e3 2.5e-2 0xff 1..5"));
    assert.ok(r.ok);
    assert.deepEqual(r.tokens.filter((t) => t.kind === "number").map((t) => t.value), [12, 3.5, 1000, 0.025, 255, 1, 5]);
    assert.ok(r.tokens.some((t) => t.kind === ".."));
  });

  it("decodes string escapes, including Unicode", () => {
    const r = lex(new SourceFile("t", String.raw`"a\n\t\"q\"\\ \u{1F600}"`));
    assert.ok(r.ok);
    assert.equal(r.tokens[0]!.value, "a\n\t\"q\"\\ \u{1F600}");
  });

  it("reports an unterminated string with a span on its line", () => {
    const e = firstError("let s = \"abc\nlet t = 1");
    assert.equal(e.code, "unterminated-string");
    assert.equal(e.line, 1);
    assert.equal(e.col, 9);
  });

  it("explains operators from other languages", () => {
    assert.match(firstError("if a && b { }").hint ?? "", /use `and`/);
    assert.match(firstError("let x = !y").hint ?? "", /use `not`/);
    assert.match(firstError("let s = 'a'").hint ?? "", /double quotes/);
  });

  it("refuses sources over the length limit", () => {
    const c = compile("let x = 1\n".repeat(50), { limits: { maxSourceLength: 100 } });
    assert.equal(c.ok, false);
    if (!c.ok) assert.equal(c.diagnostics[0]!.code, "source-too-long");
  });

  it("refuses bad escapes and malformed numbers", () => {
    assert.equal(firstError("let s = \"\\q\"").code, "bad-escape");
    assert.equal(firstError("let n = 12abc").code, "bad-number");
    assert.equal(firstError("let n = 1e").code, "bad-number");
  });
});

describe("parser", () => {
  it("accepts every operator form (evaluation order is checked in the vm tests)", () => {
    for (const e of ["1 + 2 * 3", "-a.b", "not a == b", "a or b and c", "(1 + 2) * 3", "f(1)(2)[3].x"]) {
      const c = compile(`let a = 1\nlet b = 2\nlet c = 3\nfn f(x) { return x }\nlet r = fn() { return ${e} }`);
      if (!c.ok) assert.fail(`${e}: ${c.diagnostics[0]!.message}`);
    }
  });

  it("rejects chained comparisons with a hint", () => {
    const e = firstError("let a = 1\nlet b = 2\nlet c = 3\nlet x = a < b < c");
    assert.equal(e.code, "chained-comparison");
    assert.match(e.hint ?? "", /a < b and b < c/);
  });

  it("accepts `else` on the line after `}`", () => {
    const c = compile("let x = 1\nif x > 0 {\n  x = 2\n}\nelse {\n  x = 3\n}\n");
    assert.ok(c.ok);
  });

  it("allows maps and lists to span lines with trailing commas", () => {
    const c = compile("let m = {\n  hp: 10,\n  \"two words\": 2,\n}\nlet xs = [\n 1,\n 2,\n]\n");
    assert.ok(c.ok);
  });

  it("rejects an expression statement that does nothing, and hints at == versus =", () => {
    const e = firstError("let x = 1\nx == 2\n");
    assert.equal(e.code, "unused-expression");
    assert.match(e.hint ?? "", /did you mean `=`/);
  });

  it("rejects assignment to something that is not a place", () => {
    assert.equal(firstError("let x = 1\nx + 1 = 2").code, "bad-assignment");
  });

  it("rejects duplicate map keys", () => {
    assert.equal(firstError("let m = {a: 1, a: 2}").code, "duplicate-key");
  });

  it("stops very long operator chains with a clear error instead of overflowing the host stack", () => {
    const chain = Array.from({ length: 20000 }, () => "1").join(" + ");
    const e = firstError(`let x = ${chain}`);
    assert.equal(e.code, "expression-too-long");
  });

  it("stops deep nesting with a clear error", () => {
    const deep = `${"[".repeat(5000)}${"]".repeat(5000)}`;
    assert.equal(firstError(`let x = ${deep}`).code, "too-deep");
    let blocks = "";
    for (let i = 0; i < 200; i++) blocks += "if true {\n";
    for (let i = 0; i < 200; i++) blocks += "}\n";
    assert.equal(firstError(blocks).code, "too-deep");
  });

  it("allows keywords as field names", () => {
    assert.ok(compile("let m = {in: 1}\nlet v = m.in").ok);
  });
});

describe("resolver", () => {
  it("suggests a close name for a typo", () => {
    const e = firstError("let health = 10\nlet x = helth + 1");
    assert.equal(e.code, "unknown-name");
    assert.match(e.hint ?? "", /did you mean `health`/);
    assert.equal(e.line, 2);
    assert.equal(e.col, 9);
  });

  it("points an unknown call at `use` when no name is close", () => {
    const e = firstError("teleport(3)");
    assert.match(e.hint ?? "", /use teleport/);
  });

  it("rejects top-level code that reads a variable before its declaration", () => {
    assert.equal(firstError("let a = b\nlet b = 1").code, "used-before-declaration");
  });

  it("lets functions read later top-level variables and call later functions", () => {
    assert.ok(compile("fn f() { return later + g() }\nfn g() { return 1 }\nlet later = 2").ok);
  });

  it("rejects duplicates in one block but allows shadowing in an inner block", () => {
    assert.equal(firstError("fn f() { let a = 1\nlet a = 2 }").code, "duplicate");
    assert.ok(compile("fn f() { let a = 1\nif true { let a = 2 } }").ok);
  });

  it("reserves built-in names", () => {
    assert.equal(firstError("let len = 3").code, "reserved-name");
    assert.equal(firstError("fn f(push) { }").code, "reserved-name");
  });

  it("refuses built-ins as values and checks their arity", () => {
    assert.equal(firstError("let f = len").code, "not-a-value");
    const e = firstError("let n = len(1, 2)");
    assert.equal(e.code, "arity");
    assert.match(e.hint ?? "", /len\(x\)/);
  });

  it("allows assigning a variable before a closure captures it", () => {
    assert.ok(compile("fn f(xs) {\n let total = 0\n for x in xs { total += x }\n return fn() { return total }\n}").ok);
  });

  it("rejects assigning a captured variable after the closure", () => {
    const e = firstError("fn f() {\n let n = 0\n let g = fn() { return n }\n n = 5\n return g\n}");
    assert.equal(e.code, "assign-captured");
    assert.equal(e.line, 4);
    assert.match(e.text, /captured by the function at line 3/);
  });

  it("rejects assigning a captured variable in a loop that also creates the closure", () => {
    const e = firstError("fn f() {\n let n = 0\n let fs = []\n while n < 3 {\n  push(fs, fn() { return n })\n  n += 1\n }\n return fs\n}");
    assert.equal(e.code, "assign-captured");
  });

  it("allows a loop variable to be captured on each iteration", () => {
    assert.ok(compile("fn f() {\n let fs = []\n for i in 0..3 { push(fs, fn() { return i }) }\n return fs\n}").ok);
  });

  it("rejects assigning an outer variable from inside a closure", () => {
    const e = firstError("fn f() {\n let n = 0\n let g = fn() { n = 1 }\n}");
    assert.equal(e.code, "assign-captured");
  });

  it("rejects break and continue outside loops, and `use` after other statements", () => {
    assert.equal(firstError("break").code, "outside-loop");
    assert.equal(firstError("let x = 1\nuse print").code, "use-position");
  });

  it("reports several independent errors at once, in source order", () => {
    const c = compile("let a = nope1\nlet b = nope2\nlet c = nope3");
    assert.equal(c.ok, false);
    if (!c.ok) assert.deepEqual(c.diagnostics.map((d) => d.code), ["unknown-name", "unknown-name", "unknown-name"]);
  });

  it("analyze() and compile() accept exactly the same programs", () => {
    for (const src of ["let x = 1", "let x = y", "fn f( { }", "use print\nprint(1)"]) {
      assert.equal(analyze(src).ok, compile(src).ok, src);
    }
  });

  it("renders a code frame with a caret under the span", () => {
    const e = firstError("let health = 10\nlet x = helth + 1");
    assert.equal(e.text, [
      "error[unknown-name]: unknown name `helth`",
      " --> t.ronin:2:9",
      "  |",
      "2 | let x = helth + 1",
      "  |         ^^^^^",
      "  = hint: did you mean `health`?",
    ].join("\n"));
  });
});
