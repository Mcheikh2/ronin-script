import type * as A from "./ast.ts";
import { type Diagnostic, printable } from "./diagnostics.ts";
import { DEFAULT_LEX_LIMITS, KEYWORDS, lex, type LexLimits, type Token, type TokenKind } from "./lexer.ts";
import type { SourceFile, Span } from "./span.ts";
import { MAX_KEY_LENGTH } from "./values.ts";

export interface ParseLimits extends LexLimits {
  /** Nested blocks, function bodies and bracketed expressions. */
  readonly maxNesting: number;
  /** Height of one expression tree (operators chained in a row count one level each). */
  readonly maxExprHeight: number;
  readonly maxParams: number;
  readonly maxArgs: number;
}

export const DEFAULT_PARSE_LIMITS: ParseLimits = {
  ...DEFAULT_LEX_LIMITS,
  maxNesting: 64,
  maxExprHeight: 256,
  maxParams: 16,
  maxArgs: 64,
};

export type ParseResult =
  | { readonly ok: true; readonly script: A.Script }
  | { readonly ok: false; readonly diagnostic: Diagnostic };

/** Infix binding powers for the Pratt loop. Higher binds tighter. */
const INFIX_BP: Partial<Record<TokenKind, number>> = {
  or: 10,
  and: 20,
  "==": 30, "!=": 30, "<": 30, "<=": 30, ">": 30, ">=": 30,
  "+": 40, "-": 40,
  "*": 50, "/": 50, "%": 50,
  "(": 70, "[": 70, ".": 70,
};
const NOT_OPERAND_BP = 25; // `not a == b` is `not (a == b)`; `not a and b` is `(not a) and b`
const NEG_OPERAND_BP = 60; // `-a * b` is `(-a) * b`; `-a.b` is `-(a.b)`

const COMPARISONS: ReadonlySet<TokenKind> = new Set<TokenKind>(["==", "!=", "<", "<=", ">", ">="]);
/** Keywords may follow `.` as field names (`m.in`), since nothing else can appear there. */
const KEYWORD_KINDS: ReadonlySet<TokenKind> = new Set<TokenKind>(KEYWORDS);
const ASSIGN_OPS: ReadonlySet<TokenKind> = new Set<TokenKind>(["=", "+=", "-=", "*=", "/=", "%="]);

class ParseFailure {
  readonly diagnostic: Diagnostic;
  constructor(diagnostic: Diagnostic) {
    this.diagnostic = diagnostic;
  }
}

function describe(t: Token): string {
  switch (t.kind) {
    case "eof": return "the end of the script";
    case ";": return t.implicit ? "the end of the line" : "`;`";
    case "name": return `the name \`${printable(String(t.value), 40)}\``;
    case "number": return `the number ${String(t.value)}`;
    case "string": return "a string";
    default: return `\`${t.kind}\``;
  }
}

class Parser {
  readonly #tokens: readonly Token[];
  readonly #limits: ParseLimits;
  #pos = 0;
  #nesting = 0;
  /** End offset of the last real (not implicit) token consumed. */
  #lastEnd = 0;
  readonly #heights = new Map<A.Expr, number>();
  readonly #parenthesized = new Set<A.Expr>();

  constructor(tokens: readonly Token[], limits: ParseLimits) {
    this.#tokens = tokens;
    this.#limits = limits;
  }

  // ----- token helpers --------------------------------------------------------------------------

  #peek(offset = 0): Token {
    const i = Math.min(this.#pos + offset, this.#tokens.length - 1);
    return this.#tokens[i]!;
  }

  #next(): Token {
    const t = this.#tokens[this.#pos]!;
    if (t.kind !== "eof") this.#pos++;
    if (!t.implicit) this.#lastEnd = t.end;
    return t;
  }

  #at(kind: TokenKind): boolean {
    return this.#peek().kind === kind;
  }

  #fail(code: string, message: string, at: Span, hint?: string): never {
    throw new ParseFailure({ phase: "parse", code, message, span: at, ...(hint !== undefined ? { hint } : {}) });
  }

  #expect(kind: TokenKind, what: string, hint?: string): Token {
    const t = this.#peek();
    if (t.kind !== kind) this.#fail("expected-token", `expected ${what}, found ${describe(t)}`, this.#spanOf(t), hint);
    return this.#next();
  }

  #spanOf(t: Token): Span {
    // Zero-width tokens (implicit semicolons, the end of the script) keep their zero width: the code
    // frame still draws one caret, and the span never reaches past the end of the source.
    return { start: t.start, end: t.end };
  }

  #skipSemicolons(): void {
    while (this.#at(";")) this.#next();
  }

  #skipImplicitSemicolons(): void {
    while (this.#peek().kind === ";" && this.#peek().implicit) this.#next();
  }

  #enter(at: Token): void {
    if (++this.#nesting > this.#limits.maxNesting) {
      this.#fail("too-deep", `nesting is deeper than ${this.#limits.maxNesting} levels`, this.#spanOf(at),
        "split the code into smaller functions");
    }
  }

  #leave(): void {
    this.#nesting--;
  }

  #height(e: A.Expr): number {
    return this.#heights.get(e) ?? 1;
  }

  #node<T extends A.Expr>(e: T, ...children: A.Expr[]): T {
    let h = 0;
    for (const c of children) h = Math.max(h, this.#height(c));
    h += 1;
    if (h > this.#limits.maxExprHeight) {
      this.#fail("expression-too-long", `this expression is more than ${this.#limits.maxExprHeight} operations deep`,
        e.span, "split it into several statements with intermediate variables");
    }
    if (h > 1) this.#heights.set(e, h);
    return e;
  }

  // ----- statements -----------------------------------------------------------------------------

  parseScript(): A.Script {
    const body = this.#statements("eof");
    const end = this.#peek().end;
    const main: A.FunctionNode = {
      name: "<main>", params: [], body, span: { start: 0, end },
      frameSize: 0, captures: [], captureNames: [], locals: [],
    };
    return { main };
  }

  #statements(until: "eof" | "}"): A.Stmt[] {
    const out: A.Stmt[] = [];
    for (;;) {
      this.#skipSemicolons();
      const t = this.#peek();
      if (t.kind === until) break;
      if (t.kind === "eof") this.#fail("expected-token", "expected `}` to close this block, found the end of the script", this.#spanOf(t));
      out.push(this.#statement());
    }
    return out;
  }

  #terminator(): void {
    const t = this.#peek();
    if (t.kind === ";") {
      this.#next();
      return;
    }
    if (t.kind === "}" || t.kind === "eof") return;
    this.#fail("expected-token", `expected the end of the statement, found ${describe(t)}`, this.#spanOf(t),
      "put each statement on its own line, or separate statements with `;`");
  }

  #statement(): A.Stmt {
    const t = this.#peek();
    switch (t.kind) {
      case "let": return this.#let();
      case "fn":
        if (this.#peek(1).kind === "name") return this.#fnDecl();
        break;
      case "if": return this.#if();
      case "while": return this.#while();
      case "for": return this.#for();
      case "return": return this.#return();
      case "break": {
        this.#next();
        this.#terminator();
        return { kind: "break", span: { start: t.start, end: t.end } };
      }
      case "continue": {
        this.#next();
        this.#terminator();
        return { kind: "continue", span: { start: t.start, end: t.end } };
      }
      case "use": return this.#use();
      case "{": return this.#block();
      default: break;
    }
    return this.#exprStatement();
  }

  #let(): A.LetStmt {
    const kw = this.#next();
    const name = this.#expect("name", "a variable name after `let`");
    let init: A.Expr | null = null;
    if (this.#at("=")) {
      this.#next();
      init = this.#expr(0);
    } else if (ASSIGN_OPS.has(this.#peek().kind)) {
      this.#fail("expected-token", `expected \`=\`, found ${describe(this.#peek())}`, this.#spanOf(this.#peek()));
    }
    const span = { start: kw.start, end: this.#lastEnd };
    this.#terminator();
    return { kind: "let", name: String(name.value), nameSpan: { start: name.start, end: name.end }, init, span, target: null };
  }

  #params(): A.Param[] {
    this.#expect("(", "`(` to start the parameter list");
    const params: A.Param[] = [];
    while (!this.#at(")")) {
      const p = this.#expect("name", "a parameter name");
      params.push({ name: String(p.value), span: { start: p.start, end: p.end } });
      if (params.length > this.#limits.maxParams) {
        this.#fail("too-many-params", `a function can take at most ${this.#limits.maxParams} parameters`, { start: p.start, end: p.end });
      }
      if (!this.#at(")")) this.#expect(",", "`,` or `)` in the parameter list");
    }
    this.#next();
    return params;
  }

  #functionBody(name: string | null, start: number): A.FunctionNode {
    const params = this.#params();
    const body = this.#block();
    return {
      name, params, body: body.body, span: { start, end: body.span.end },
      frameSize: 0, captures: [], captureNames: [], locals: [],
    };
  }

  #fnDecl(): A.FnDeclStmt {
    const kw = this.#next();
    const name = this.#next();
    const fn = this.#functionBody(String(name.value), kw.start);
    return { kind: "fn-decl", fn, nameSpan: { start: name.start, end: name.end }, span: fn.span, target: null };
  }

  #block(): A.BlockStmt {
    const open = this.#expect("{", "`{` to start a block");
    this.#enter(open);
    const body = this.#statements("}");
    const close = this.#next();
    this.#leave();
    return { kind: "block", body, span: { start: open.start, end: close.end } };
  }

  #if(): A.IfStmt {
    const kw = this.#next();
    const cond = this.#expr(0);
    const then = this.#block();
    // A line break between `}` and `else` inserted an implicit `;`; allow that layout.
    if (this.#peek().kind === ";" && this.#peek().implicit && this.#peek(1).kind === "else") this.#next();
    let otherwise: A.BlockStmt | A.IfStmt | null = null;
    if (this.#at("else")) {
      this.#next();
      otherwise = this.#at("if") ? this.#if() : this.#block();
    }
    return { kind: "if", cond, then, otherwise, span: { start: kw.start, end: this.#lastEnd } };
  }

  #while(): A.WhileStmt {
    const kw = this.#next();
    const cond = this.#expr(0);
    const body = this.#block();
    return { kind: "while", cond, body, span: { start: kw.start, end: body.span.end } };
  }

  #for(): A.ForRangeStmt | A.ForEachStmt {
    const kw = this.#next();
    const name = this.#expect("name", "a loop variable name after `for`");
    this.#expect("in", "`in` after the loop variable", "write `for i in 0..10 { }` or `for item in list { }`");
    const first = this.#expr(0);
    const nameSpan = { start: name.start, end: name.end };
    if (this.#at("..")) {
      this.#next();
      const to = this.#expr(0);
      const body = this.#block();
      return {
        kind: "for-range", name: String(name.value), nameSpan, from: first, to, body,
        span: { start: kw.start, end: body.span.end }, varSlot: -1, hiddenSlot: -1,
      };
    }
    const body = this.#block();
    return {
      kind: "for-each", name: String(name.value), nameSpan, iterable: first, body,
      span: { start: kw.start, end: body.span.end }, varSlot: -1, hiddenSlot: -1,
    };
  }

  #return(): A.ReturnStmt {
    const kw = this.#next();
    let value: A.Expr | null = null;
    const t = this.#peek();
    if (t.kind !== ";" && t.kind !== "}" && t.kind !== "eof") value = this.#expr(0);
    const span = { start: kw.start, end: this.#lastEnd };
    this.#terminator();
    return { kind: "return", value, span };
  }

  #use(): A.UseStmt {
    const kw = this.#next();
    const names: A.Param[] = [];
    do {
      if (names.length > 0) this.#next();
      const n = this.#expect("name", "a capability name after `use`");
      names.push({ name: String(n.value), span: { start: n.start, end: n.end } });
    } while (this.#at(","));
    const span = { start: kw.start, end: this.#lastEnd };
    this.#terminator();
    return { kind: "use", names, span };
  }

  #exprStatement(): A.Stmt {
    const start = this.#peek().start;
    const expr = this.#expr(0);
    const t = this.#peek();
    if (ASSIGN_OPS.has(t.kind)) {
      if (expr.kind !== "name" && expr.kind !== "index" && expr.kind !== "field") {
        this.#fail("bad-assignment", "cannot assign to this expression", expr.span,
          "only variables, list items (`xs[i]`) and map entries (`m.key`, `m[\"key\"]`) can be assigned");
      }
      const opTok = this.#next();
      const value = this.#expr(0);
      const span = { start, end: this.#lastEnd };
      this.#terminator();
      return {
        kind: "assign", target: expr, op: opTok.kind as A.AssignOp, value, span,
        opSpan: { start: opTok.start, end: opTok.end },
      };
    }
    if (expr.kind !== "call") {
      const hint = expr.kind === "binary" && expr.op === "=="
        ? "did you mean `=` (assignment) instead of `==` (comparison)?"
        : "a statement must do something: call a function or assign a value";
      this.#fail("unused-expression", "this expression's value is never used", expr.span, hint);
    }
    const span = { start, end: this.#lastEnd };
    this.#terminator();
    return { kind: "expr", expr, span };
  }

  // ----- expressions (Pratt) --------------------------------------------------------------------

  #expr(minBp: number): A.Expr {
    const first = this.#peek();
    this.#enter(first);
    let left = this.#prefix();
    for (;;) {
      const t = this.#peek();
      const bp = INFIX_BP[t.kind];
      if (bp === undefined || bp <= minBp) break;
      if (t.kind === "(") left = this.#call(left);
      else if (t.kind === "[") left = this.#index(left);
      else if (t.kind === ".") left = this.#field(left);
      else if (t.kind === "and" || t.kind === "or") {
        this.#next();
        const right = this.#expr(bp);
        left = this.#node<A.LogicalExpr>(
          { kind: "logical", op: t.kind, left, right, span: { start: left.span.start, end: right.span.end } },
          left, right);
      } else {
        if (COMPARISONS.has(t.kind) && left.kind === "binary" && COMPARISONS.has(left.op) && !this.#parenthesized.has(left)) {
          this.#fail("chained-comparison", "comparisons cannot be chained", { start: left.span.start, end: t.end },
            "write `a < b and b < c`");
        }
        this.#next();
        const right = this.#expr(bp);
        left = this.#node<A.BinaryExpr>({
          kind: "binary", op: t.kind as A.BinaryOp, left, right,
          span: { start: left.span.start, end: right.span.end }, opSpan: { start: t.start, end: t.end },
        }, left, right);
      }
    }
    this.#leave();
    return left;
  }

  #call(callee: A.Expr): A.CallExpr {
    this.#next();
    const args: A.Expr[] = [];
    while (!this.#at(")")) {
      args.push(this.#expr(0));
      if (args.length > this.#limits.maxArgs) {
        this.#fail("too-many-args", `a call can pass at most ${this.#limits.maxArgs} arguments`, args[args.length - 1]!.span);
      }
      if (!this.#at(")")) this.#expect(",", "`,` or `)` in the argument list");
    }
    const close = this.#next();
    return this.#node<A.CallExpr>(
      { kind: "call", callee, args, span: { start: callee.span.start, end: close.end }, target: null },
      callee, ...args);
  }

  #index(object: A.Expr): A.IndexExpr {
    this.#next();
    const index = this.#expr(0);
    const close = this.#expect("]", "`]` to close the index");
    return this.#node<A.IndexExpr>(
      { kind: "index", object, index, span: { start: object.span.start, end: close.end } }, object, index);
  }

  #field(object: A.Expr): A.FieldExpr {
    this.#next();
    const t = this.#peek();
    const isWord = t.kind === "name" || KEYWORD_KINDS.has(t.kind);
    if (!isWord) this.#fail("expected-token", `expected a field name after \`.\`, found ${describe(t)}`, this.#spanOf(t));
    this.#next();
    const name = t.kind === "name" ? String(t.value) : t.kind;
    return this.#node<A.FieldExpr>({
      kind: "field", object, name, nameSpan: { start: t.start, end: t.end },
      span: { start: object.span.start, end: t.end },
    }, object);
  }

  #prefix(): A.Expr {
    const t = this.#next();
    const span = { start: t.start, end: t.end };
    switch (t.kind) {
      case "number": return { kind: "number", value: t.value as number, span };
      case "string": return { kind: "string", value: t.value as string, span };
      case "true": return { kind: "bool", value: true, span };
      case "false": return { kind: "bool", value: false, span };
      case "nil": return { kind: "nil", span };
      case "name": return { kind: "name", name: String(t.value), span, ref: null };
      case "(": {
        const inner = this.#expr(0);
        this.#expect(")", "`)` to close the parenthesis");
        this.#parenthesized.add(inner);
        return inner;
      }
      case "-": {
        const operand = this.#expr(NEG_OPERAND_BP);
        return this.#node<A.UnaryExpr>({ kind: "unary", op: "-", operand, span: { start: t.start, end: operand.span.end } }, operand);
      }
      case "not": {
        const operand = this.#expr(NOT_OPERAND_BP);
        return this.#node<A.UnaryExpr>({ kind: "unary", op: "not", operand, span: { start: t.start, end: operand.span.end } }, operand);
      }
      case "[": {
        const items: A.Expr[] = [];
        while (!this.#at("]")) {
          items.push(this.#expr(0));
          if (!this.#at("]")) this.#expect(",", "`,` or `]` in the list");
        }
        const close = this.#next();
        return this.#node<A.ListExpr>({ kind: "list", items, span: { start: t.start, end: close.end } }, ...items);
      }
      case "{": return this.#map(t);
      case "fn": {
        const fn = this.#functionBody(null, t.start);
        return { kind: "fn", fn, span: fn.span };
      }
      default: {
        const hint = t.kind === "=" ? "`=` assigns; use `==` to compare" : undefined;
        return this.#fail("expected-expression", `expected an expression, found ${describe(t)}`, this.#spanOf(t), hint);
      }
    }
  }

  #map(open: Token): A.MapExpr {
    const entries: A.MapEntry[] = [];
    const seen = new Set<string>();
    for (;;) {
      this.#skipImplicitSemicolons();
      if (this.#at("}")) break;
      const k = this.#next();
      if (k.kind !== "name" && k.kind !== "string" && !KEYWORD_KINDS.has(k.kind)) {
        this.#fail("expected-token", `expected a key (a name or a string), found ${describe(k)}`, this.#spanOf(k));
      }
      // A keyword is a valid bare key, as it is a valid field name: `{in: 1}` and `m.in`.
      const key = k.kind === "name" || k.kind === "string" ? String(k.value) : k.kind;
      const keySpan = { start: k.start, end: k.end };
      if (key.length > MAX_KEY_LENGTH) {
        this.#fail("key-too-long", `a map key can be at most ${MAX_KEY_LENGTH} characters long; this one has ${key.length}`, keySpan);
      }
      // A string key can hold escaped control characters: show it escaped and cut short.
      if (seen.has(key)) this.#fail("duplicate-key", `the key \`${printable(key, 60)}\` appears twice in this map`, keySpan);
      seen.add(key);
      this.#expect(":", "`:` after the key");
      const value = this.#expr(0);
      entries.push({ key, keySpan, value });
      this.#skipImplicitSemicolons();
      if (this.#at(",")) {
        this.#next();
        continue;
      }
      if (!this.#at("}")) this.#fail("expected-token", `expected \`,\` or \`}\` in the map, found ${describe(this.#peek())}`, this.#spanOf(this.#peek()));
    }
    const close = this.#next();
    return this.#node<A.MapExpr>({ kind: "map", entries, span: { start: open.start, end: close.end } },
      ...entries.map((e) => e.value));
  }
}

export function parse(source: SourceFile, limits: ParseLimits = DEFAULT_PARSE_LIMITS): ParseResult {
  const lexed = lex(source, limits);
  if (!lexed.ok) return lexed;
  const parser = new Parser(lexed.tokens, limits);
  try {
    return { ok: true, script: parser.parseScript() };
  } catch (e) {
    if (e instanceof ParseFailure) return { ok: false, diagnostic: e.diagnostic };
    throw e;
  }
}
