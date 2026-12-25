import type * as A from "./ast.ts";
import { BUILTIN_INDEX, BUILTINS } from "./builtins.ts";
import { type Diagnostic, type Note, suggest } from "./diagnostics.ts";
import type { GlobalInfo, ImportInfo } from "./program.ts";
import type { SourceFile, Span } from "./span.ts";

export interface ResolveLimits {
  readonly maxLocals: number;
  readonly maxGlobals: number;
  readonly maxImports: number;
  readonly maxCaptures: number;
}

export const DEFAULT_RESOLVE_LIMITS: ResolveLimits = { maxLocals: 1024, maxGlobals: 4096, maxImports: 64, maxCaptures: 255 };

export type ResolveResult =
  | { readonly ok: true; readonly globals: readonly GlobalInfo[]; readonly imports: readonly ImportInfo[] }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

type Loop = A.WhileStmt | A.ForRangeStmt | A.ForEachStmt;

interface Site {
  readonly span: Span;
  /** Loops of the declaring function around this site, outermost first. */
  readonly loops: readonly Loop[];
}

interface LocalVar {
  readonly name: string;
  readonly slot: number;
  readonly declSpan: Span;
  /** The nested function this variable holds, when it was declared with `fn name()`. */
  readonly selfOf: A.FunctionNode | null;
  /** Loops of the declaring function around the declaration. */
  readonly declLoops: number;
  readonly assignments: Site[];
  /** Where closures that capture it are created. */
  readonly captures: Site[];
}

interface FnScope {
  readonly node: A.FunctionNode;
  readonly parent: FnScope | null;
  readonly blocks: Map<string, LocalVar>[];
  readonly loops: Loop[];
  readonly captureKeys: Map<string, number>;
  readonly isMain: boolean;
  nextSlot: number;
}

interface GlobalEntry {
  readonly index: number;
  readonly kind: "let" | "fn";
  readonly span: Span;
  declared: boolean;
}

interface Found {
  readonly ref: A.Ref;
  readonly variable: LocalVar | null;
}

const MAX_DIAGNOSTICS = 20;

class TooManyErrors {}

class Resolver {
  readonly #source: SourceFile;
  readonly #limits: ResolveLimits;
  readonly diagnostics: Diagnostic[] = [];
  readonly #globals = new Map<string, GlobalEntry>();
  readonly globalList: GlobalInfo[] = [];
  readonly #imports = new Map<string, number>();
  readonly importList: ImportInfo[] = [];
  readonly #allLocals: LocalVar[] = [];

  constructor(source: SourceFile, limits: ResolveLimits) {
    this.#source = source;
    this.#limits = limits;
  }

  #error(code: string, message: string, span: Span, hint?: string, notes?: Note[]): void {
    this.diagnostics.push({
      phase: "resolve", code, message, span,
      ...(hint !== undefined ? { hint } : {}),
      ...(notes !== undefined && notes.length > 0 ? { notes } : {}),
    });
    if (this.diagnostics.length >= MAX_DIAGNOSTICS) throw new TooManyErrors();
  }

  #line(span: Span): number {
    return this.#source.lineCol(span.start).line;
  }

  // ----- declarations ---------------------------------------------------------------------------

  #reservedName(name: string, span: Span): boolean {
    if (BUILTIN_INDEX.has(name)) {
      this.#error("reserved-name", `\`${name}\` is a built-in function`, span, "choose another name");
      return true;
    }
    if (this.#imports.has(name)) {
      this.#error("reserved-name", `\`${name}\` is a host capability declared with \`use\``, span, "choose another name");
      return true;
    }
    return false;
  }

  #declareImport(p: A.Param): void {
    if (BUILTIN_INDEX.has(p.name)) {
      this.#error("reserved-name", `\`${p.name}\` is built in and needs no \`use\``, p.span);
      return;
    }
    if (this.#imports.has(p.name)) {
      this.#error("duplicate", `\`${p.name}\` is already declared with \`use\``, p.span);
      return;
    }
    if (this.importList.length >= this.#limits.maxImports) {
      this.#error("too-many-imports", `a script can use at most ${this.#limits.maxImports} capabilities`, p.span);
      return;
    }
    this.#imports.set(p.name, this.importList.length);
    this.importList.push({ name: p.name, span: p.span });
  }

  #declareGlobal(name: string, kind: "let" | "fn", span: Span): void {
    if (this.#reservedName(name, span)) return;
    const prev = this.#globals.get(name);
    if (prev) {
      this.#error("duplicate", `\`${name}\` is already defined`, span, undefined,
        [{ message: "first defined here", span: prev.span }]);
      return;
    }
    if (this.globalList.length >= this.#limits.maxGlobals) {
      this.#error("too-many-globals", `a script can define at most ${this.#limits.maxGlobals} top-level names`, span);
      return;
    }
    this.#globals.set(name, { index: this.globalList.length, kind, span, declared: false });
    this.globalList.push({ name, kind, span });
  }

  #declareLocal(scope: FnScope, name: string, span: Span, selfOf: A.FunctionNode | null): LocalVar {
    this.#reservedName(name, span);
    const block = scope.blocks[scope.blocks.length - 1]!;
    const prev = block.get(name);
    if (prev) {
      this.#error("duplicate", `\`${name}\` is already declared in this block`, span, "choose another name, or assign to it with `=`",
        [{ message: "declared here", span: prev.declSpan }]);
    }
    const v: LocalVar = {
      name, slot: this.#allocSlots(scope, 1, span), declSpan: span, selfOf,
      declLoops: scope.loops.length, assignments: [], captures: [],
    };
    block.set(name, v);
    scope.node.locals.push({ name, slot: v.slot, declSpan: span, hidden: false });
    this.#allLocals.push(v);
    return v;
  }

  #allocSlots(scope: FnScope, count: number, span: Span): number {
    const slot = scope.nextSlot;
    if (slot + count > this.#limits.maxLocals) {
      this.#error("too-many-locals", `a function can have at most ${this.#limits.maxLocals} local variables`, span);
    }
    scope.nextSlot += count;
    return slot;
  }

  #hidden(scope: FnScope, labels: readonly string[], span: Span): number {
    const first = this.#allocSlots(scope, labels.length, span);
    labels.forEach((label, i) => scope.node.locals.push({ name: label, slot: first + i, declSpan: span, hidden: true }));
    return first;
  }

  // ----- lookup ---------------------------------------------------------------------------------

  #lookupLocal(scope: FnScope, name: string): Found | null {
    for (let i = scope.blocks.length - 1; i >= 0; i--) {
      const v = scope.blocks[i]!.get(name);
      if (v) return { ref: { kind: "local", slot: v.slot }, variable: v };
    }
    const parent = scope.parent;
    if (parent === null) return null;
    const outer = this.#lookupLocal(parent, name);
    if (outer === null) return null;
    if (outer.ref.kind === "local" && outer.variable?.selfOf === scope.node) return { ref: { kind: "self" }, variable: outer.variable };
    const source: A.CaptureSource =
      outer.ref.kind === "local" ? { from: "local", slot: outer.ref.slot }
        : outer.ref.kind === "capture" ? { from: "capture", index: outer.ref.index }
          : { from: "self" };
    const key = source.from === "local" ? `l${source.slot}` : source.from === "capture" ? `c${source.index}` : "s";
    let index = scope.captureKeys.get(key);
    if (index === undefined) {
      index = scope.node.captures.length;
      if (index >= this.#limits.maxCaptures) {
        this.#error("too-many-captures", `a function can capture at most ${this.#limits.maxCaptures} variables`, scope.node.span);
      }
      scope.node.captures.push(source);
      scope.node.captureNames.push(name);
      scope.captureKeys.set(key, index);
      // The closure for `scope.node` is created in `parent`: record that site against the variable.
      if (outer.ref.kind === "local" && outer.variable) {
        outer.variable.captures.push({ span: scope.node.span, loops: parent.loops.slice() });
      }
    }
    return { ref: { kind: "capture", index }, variable: outer.variable };
  }

  #lookup(scope: FnScope, name: string, span: Span): Found | null {
    const local = this.#lookupLocal(scope, name);
    if (local) return local;
    const g = this.#globals.get(name);
    if (!g) return null;
    if (scope.isMain && g.kind === "let" && !g.declared) {
      this.#error("used-before-declaration", `\`${name}\` is used before its declaration`, span, undefined,
        [{ message: "declared here", span: g.span }]);
    }
    return { ref: { kind: "global", index: g.index }, variable: null };
  }

  #visibleNames(scope: FnScope): Set<string> {
    const names = new Set<string>();
    for (let s: FnScope | null = scope; s; s = s.parent) {
      for (const b of s.blocks) for (const k of b.keys()) names.add(k);
    }
    for (const k of this.#globals.keys()) names.add(k);
    for (const b of BUILTINS) names.add(b.name);
    for (const k of this.#imports.keys()) names.add(k);
    return names;
  }

  #unknown(scope: FnScope, name: string, span: Span, asCallee: boolean): void {
    const guess = suggest(name, this.#visibleNames(scope));
    let hint: string | undefined;
    if (guess !== undefined) hint = `did you mean \`${guess}\`?`;
    else if (asCallee) hint = `if the host provides \`${name}\`, declare it at the top with \`use ${name}\``;
    this.#error("unknown-name", `unknown name \`${name}\``, span, hint);
  }

  // ----- the walk -------------------------------------------------------------------------------

  run(script: A.Script): void {
    const main = script.main;
    let seenOther = false;
    for (const s of main.body) {
      if (s.kind === "use") {
        if (seenOther) {
          this.#error("use-position", "`use` must come before every other statement", s.span);
          continue;
        }
        for (const n of s.names) this.#declareImport(n);
      } else {
        seenOther = true;
        if (s.kind === "let") this.#declareGlobal(s.name, "let", s.nameSpan);
        else if (s.kind === "fn-decl") this.#declareGlobal(s.fn.name!, "fn", s.nameSpan);
      }
    }
    const scope = this.#newScope(main, null);
    this.#statements(main.body, scope, true);
    main.frameSize = scope.nextSlot;
    this.#checkCapturedAssignments();
  }

  #newScope(node: A.FunctionNode, parent: FnScope | null): FnScope {
    return {
      node, parent, blocks: [new Map()], loops: [], captureKeys: new Map(),
      isMain: parent === null, nextSlot: 0,
    };
  }

  #function(node: A.FunctionNode, parent: FnScope): void {
    const scope = this.#newScope(node, parent);
    for (const p of node.params) this.#declareLocal(scope, p.name, p.span, null);
    this.#statements(node.body, scope, false);
    node.frameSize = scope.nextSlot;
  }

  #statements(list: readonly A.Stmt[], scope: FnScope, top: boolean): void {
    for (const s of list) this.#statement(s, scope, top);
  }

  #block(b: A.BlockStmt, scope: FnScope): void {
    scope.blocks.push(new Map());
    this.#statements(b.body, scope, false);
    scope.blocks.pop();
  }

  #loopBody(loop: Loop, scope: FnScope, declare?: () => void): void {
    scope.loops.push(loop);
    scope.blocks.push(new Map());
    declare?.();
    this.#block(loop.body, scope);
    scope.blocks.pop();
    scope.loops.pop();
  }

  #statement(s: A.Stmt, scope: FnScope, top: boolean): void {
    switch (s.kind) {
      case "let": {
        if (s.init) this.#expr(s.init, scope);
        if (top) {
          const g = this.#globals.get(s.name);
          if (g) {
            s.target = { kind: "global", index: g.index };
            g.declared = true;
          }
        } else {
          s.target = { kind: "local", slot: this.#declareLocal(scope, s.name, s.nameSpan, null).slot };
        }
        return;
      }
      case "fn-decl": {
        if (top) {
          const g = this.#globals.get(s.fn.name!);
          if (g) s.target = { kind: "global", index: g.index };
        } else {
          s.target = { kind: "local", slot: this.#declareLocal(scope, s.fn.name!, s.nameSpan, s.fn).slot };
        }
        this.#function(s.fn, scope);
        return;
      }
      case "assign": return this.#assign(s, scope);
      case "expr": return this.#expr(s.expr, scope);
      case "if": {
        this.#expr(s.cond, scope);
        this.#block(s.then, scope);
        if (s.otherwise?.kind === "block") this.#block(s.otherwise, scope);
        else if (s.otherwise) this.#statement(s.otherwise, scope, false);
        return;
      }
      case "while": {
        this.#expr(s.cond, scope);
        this.#loopBody(s, scope);
        return;
      }
      case "for-range": {
        this.#expr(s.from, scope);
        this.#expr(s.to, scope);
        s.hiddenSlot = this.#hidden(scope, ["(range counter)", "(range limit)"], s.nameSpan);
        this.#loopBody(s, scope, () => {
          s.varSlot = this.#declareLocal(scope, s.name, s.nameSpan, null).slot;
        });
        return;
      }
      case "for-each": {
        this.#expr(s.iterable, scope);
        s.hiddenSlot = this.#hidden(scope, ["(loop sequence)", "(loop index)"], s.nameSpan);
        this.#loopBody(s, scope, () => {
          s.varSlot = this.#declareLocal(scope, s.name, s.nameSpan, null).slot;
        });
        return;
      }
      case "return":
        if (s.value) this.#expr(s.value, scope);
        return;
      case "break":
      case "continue":
        if (scope.loops.length === 0) this.#error("outside-loop", `\`${s.kind}\` outside a loop`, s.span);
        return;
      case "block": return this.#block(s, scope);
      case "use":
        if (!top) this.#error("use-position", "`use` is only allowed at the top level of the script", s.span);
        return;
    }
  }

  #assign(s: A.AssignStmt, scope: FnScope): void {
    this.#expr(s.value, scope);
    const t = s.target;
    if (t.kind === "index") {
      this.#expr(t.object, scope);
      this.#expr(t.index, scope);
      return;
    }
    if (t.kind === "field") {
      this.#expr(t.object, scope);
      return;
    }
    const found = this.#lookup(scope, t.name, t.span);
    if (found === null) {
      if (BUILTIN_INDEX.has(t.name) || this.#imports.has(t.name)) {
        this.#error("not-assignable", `cannot assign to the function \`${t.name}\``, t.span);
      } else {
        this.#unknown(scope, t.name, t.span, false);
      }
      return;
    }
    t.ref = found.ref;
    switch (found.ref.kind) {
      case "capture":
        this.#error("assign-captured", `cannot assign to \`${t.name}\` here: it belongs to an enclosing function`, t.span,
          "a closure receives a copy of the values it uses; keep shared state in a list or a map, or in a top-level variable",
          found.variable ? [{ message: `\`${t.name}\` is declared here`, span: found.variable.declSpan }] : undefined);
        return;
      case "self":
        this.#error("not-assignable", `cannot assign to the function \`${t.name}\` inside its own body`, t.span);
        return;
      case "local": {
        const v = found.variable!;
        if (v.selfOf) {
          this.#error("not-assignable", `\`${t.name}\` is a function declaration and cannot be reassigned`, t.span);
          return;
        }
        v.assignments.push({ span: s.span, loops: scope.loops.slice() });
        return;
      }
      case "global": {
        const g = this.#globals.get(t.name)!;
        if (g.kind === "fn") this.#error("not-assignable", `\`${t.name}\` is a function declaration and cannot be reassigned`, t.span);
        return;
      }
    }
  }

  /**
   * Closures capture values. Reject an assignment that could run after a closure captured the
   * variable: one written after the closure, or one inside a loop that also creates the closure.
   */
  #checkCapturedAssignments(): void {
    for (const v of this.#allLocals) {
      if (v.captures.length === 0 || v.assignments.length === 0) continue;
      outer: for (const a of v.assignments) {
        for (const c of v.captures) {
          let problem: string | null = null;
          if (c.span.start < a.span.start) {
            problem = `cannot assign to \`${v.name}\` after a closure captured it`;
          } else {
            let common = 0;
            while (common < a.loops.length && common < c.loops.length && a.loops[common] === c.loops[common]) common++;
            if (common > v.declLoops) problem = `cannot assign to \`${v.name}\` in a loop that also creates a closure capturing it`;
          }
          if (problem !== null) {
            this.#error("assign-captured", problem, a.span,
              "a closure keeps the value a variable had when the closure was created; keep shared state in a list or a map, or in a top-level variable",
              [{ message: `captured by the function at line ${this.#line(c.span)}`, span: c.span }]);
            break outer;
          }
        }
      }
    }
  }

  #expr(e: A.Expr, scope: FnScope): void {
    switch (e.kind) {
      case "number":
      case "string":
      case "bool":
      case "nil":
        return;
      case "name": {
        const found = this.#lookup(scope, e.name, e.span);
        if (found) {
          e.ref = found.ref;
          return;
        }
        if (BUILTIN_INDEX.has(e.name) || this.#imports.has(e.name)) {
          this.#error("not-a-value", `\`${e.name}\` is a function provided by the ${BUILTIN_INDEX.has(e.name) ? "language" : "host"} and can only be called`,
            e.span, `call it directly, as in \`${e.name}(...)\``);
        } else {
          this.#unknown(scope, e.name, e.span, false);
        }
        return;
      }
      case "unary": return this.#expr(e.operand, scope);
      case "binary":
      case "logical":
        this.#expr(e.left, scope);
        this.#expr(e.right, scope);
        return;
      case "call": return this.#call(e, scope);
      case "index":
        this.#expr(e.object, scope);
        this.#expr(e.index, scope);
        return;
      case "field": return this.#expr(e.object, scope);
      case "list":
        for (const item of e.items) this.#expr(item, scope);
        return;
      case "map":
        for (const entry of e.entries) this.#expr(entry.value, scope);
        return;
      case "fn": return this.#function(e.fn, scope);
    }
  }

  #call(e: A.CallExpr, scope: FnScope): void {
    for (const a of e.args) this.#expr(a, scope);
    const callee = e.callee;
    if (callee.kind === "name") {
      const found = this.#lookup(scope, callee.name, callee.span);
      if (found === null) {
        const b = BUILTIN_INDEX.get(callee.name);
        if (b !== undefined) {
          const def = BUILTINS[b]!;
          if (e.args.length < def.min || e.args.length > def.max) {
            const expected = def.min === def.max ? `${def.min}` : `${def.min} to ${def.max}`;
            this.#error("arity", `\`${def.name}\` takes ${expected} argument${def.max === 1 ? "" : "s"}, but ${e.args.length} ${e.args.length === 1 ? "was" : "were"} given`,
              e.span, `usage: ${def.signature}`);
          }
          e.target = { kind: "builtin", id: b };
          return;
        }
        const h = this.#imports.get(callee.name);
        if (h !== undefined) {
          e.target = { kind: "host", id: h };
          return;
        }
        this.#unknown(scope, callee.name, callee.span, true);
        return;
      }
      callee.ref = found.ref;
      e.target = { kind: "value" };
      return;
    }
    this.#expr(callee, scope);
    e.target = { kind: "value" };
  }
}

/** Bind every name in a parsed script, in place. Both engines run only resolved scripts. */
export function resolve(script: A.Script, source: SourceFile, limits: ResolveLimits = DEFAULT_RESOLVE_LIMITS): ResolveResult {
  const r = new Resolver(source, limits);
  try {
    r.run(script);
  } catch (e) {
    if (!(e instanceof TooManyErrors)) throw e;
  }
  if (r.diagnostics.length > 0) {
    const sorted = [...r.diagnostics].sort((a, b) => a.span.start - b.span.start);
    return { ok: false, diagnostics: sorted };
  }
  return { ok: true, globals: r.globalList, imports: r.importList };
}
