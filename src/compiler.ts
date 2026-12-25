import type * as A from "./ast.ts";
import { Op, OPERANDS } from "./opcodes.ts";
import type { FunctionProto, GlobalInfo, ImportInfo, LocalRange, Program } from "./program.ts";
import type { SourceFile, Span } from "./span.ts";
import type { Value } from "./values.ts";

export interface CodegenOptions {
  /** Emit LINE instructions at statement starts for the debugger. */
  readonly debug: boolean;
  readonly maxConstants: number;
  readonly maxCodeWords: number;
}

export const DEFAULT_CODEGEN_OPTIONS: CodegenOptions = { debug: false, maxConstants: 65536, maxCodeWords: 4_000_000 };

/** Raised for programs that exceed code-size limits; reported as a diagnostic by `compile`. */
export class CodegenLimit {
  readonly message: string;
  readonly span: Span;
  constructor(message: string, span: Span) {
    this.message = message;
    this.span = span;
  }
}

const ARITH: Record<A.ArithOp, number> = { "+": Op.ADD, "-": Op.SUB, "*": Op.MUL, "/": Op.DIV, "%": Op.MOD };
const COMPARE: Record<A.CompareOp, number> = { "==": Op.EQ, "!=": Op.NE, "<": Op.LT, "<=": Op.LE, ">": Op.GT, ">=": Op.GE };
const COMPOUND: Record<Exclude<A.AssignOp, "=">, number> = { "+=": Op.ADD, "-=": Op.SUB, "*=": Op.MUL, "/=": Op.DIV, "%=": Op.MOD };

/** Shared state for one program: constants, key lists and function prototypes. */
class ProgramBuilder {
  readonly source: SourceFile;
  readonly options: CodegenOptions;
  readonly constants: Value[] = [];
  readonly #constIndex = new Map<string, number>();
  readonly keyLists: string[][] = [];
  readonly protos: (FunctionProto | null)[] = [];
  readonly strings = new Set<string>();
  codeWords = 0;

  constructor(source: SourceFile, options: CodegenOptions) {
    this.source = source;
    this.options = options;
  }

  constant(v: number | string, span: Span): number {
    const key = typeof v === "number" ? `n${Object.is(v, -0) ? "-0" : String(v)}` : `s${v}`;
    let i = this.#constIndex.get(key);
    if (i === undefined) {
      i = this.constants.length;
      if (i >= this.options.maxConstants) throw new CodegenLimit(`more than ${this.options.maxConstants} distinct constants`, span);
      this.constants.push(v);
      this.#constIndex.set(key, i);
      if (typeof v === "string") this.strings.add(v);
    }
    return i;
  }

  keyList(keys: string[]): number {
    for (const k of keys) this.strings.add(k);
    this.keyLists.push(keys);
    return this.keyLists.length - 1;
  }
}

interface LoopLabels {
  readonly breaks: number[];
  readonly continueTarget: number;
}

interface OpenLocal {
  readonly name: string;
  readonly slot: number;
  readonly startPc: number;
}

class FunctionCompiler {
  readonly #b: ProgramBuilder;
  readonly #node: A.FunctionNode;
  readonly #index: number;
  readonly #code: number[] = [];
  readonly #spanStart: number[] = [];
  readonly #spanEnd: number[] = [];
  readonly #locals: LocalRange[] = [];
  readonly #blocks: OpenLocal[][] = [];
  readonly #loops: LoopLabels[] = [];
  #depth = 0;
  #maxDepth = 0;

  constructor(b: ProgramBuilder, node: A.FunctionNode, index: number) {
    this.#b = b;
    this.#node = node;
    this.#index = index;
  }

  // ----- emission ---------------------------------------------------------------------------------

  get #pc(): number {
    return this.#code.length;
  }

  #emit(op: number, span: Span, ...operands: number[]): number {
    const at = this.#code.length;
    if (operands.length !== OPERANDS[op]) throw new Error(`internal: opcode ${op} takes ${OPERANDS[op]} operands`);
    this.#code.push(op, ...operands);
    this.#spanStart[at] = span.start;
    this.#spanEnd[at] = span.end;
    for (let i = 1; i <= operands.length; i++) {
      this.#spanStart[at + i] = -1;
      this.#spanEnd[at + i] = -1;
    }
    this.#b.codeWords += 1 + operands.length;
    if (this.#b.codeWords > this.#b.options.maxCodeWords) {
      throw new CodegenLimit(`the compiled program is larger than ${this.#b.options.maxCodeWords} words`, span);
    }
    this.#depth += stackEffect(op, operands);
    if (this.#depth > this.#maxDepth) this.#maxDepth = this.#depth;
    return at;
  }

  /** Emit a jump with a placeholder target; returns the operand offset to patch. */
  #emitJump(op: number, span: Span): number {
    return this.#emit(op, span, -1) + 1;
  }

  #patch(operandAt: number, target = this.#pc): void {
    this.#code[operandAt] = target;
  }

  #line(span: Span): void {
    if (this.#b.options.debug) this.#emit(Op.LINE, span, this.#b.source.lineCol(span.start).line);
  }

  // ----- functions --------------------------------------------------------------------------------

  compile(hoisted: readonly A.FnDeclStmt[]): FunctionProto {
    const node = this.#node;
    this.#blocks.push([]);
    node.params.forEach((p, slot) => this.#blocks[0]!.push({ name: p.name, slot, startPc: 0 }));
    for (const d of hoisted) {
      const p = compileFunction(this.#b, d.fn, []);
      this.#emit(Op.CLOSURE, d.span, p);
      if (d.target?.kind === "global") this.#emit(Op.SET_GLOBAL, d.span, d.target.index);
    }
    for (const s of node.body) this.#statement(s);
    const end = { start: Math.max(node.span.start, node.span.end - 1), end: node.span.end };
    this.#emit(Op.RETURN_NIL, end);
    this.#closeBlock();
    return {
      index: this.#index,
      name: node.name,
      arity: node.params.length,
      frameSize: node.frameSize,
      maxStack: this.#maxDepth + 1,
      code: Int32Array.from(this.#code),
      spanStart: Int32Array.from(this.#spanStart),
      spanEnd: Int32Array.from(this.#spanEnd),
      captures: node.captures,
      captureNames: node.captureNames,
      locals: this.#locals,
      span: node.span,
    };
  }

  #closeBlock(): void {
    const open = this.#blocks.pop() ?? [];
    for (const l of open) this.#locals.push({ name: l.name, slot: l.slot, startPc: l.startPc, endPc: this.#pc });
  }

  #openLocal(name: string, slot: number): void {
    this.#blocks[this.#blocks.length - 1]!.push({ name, slot, startPc: this.#pc });
  }

  // ----- statements -------------------------------------------------------------------------------

  #block(b: A.BlockStmt): void {
    this.#blocks.push([]);
    for (const s of b.body) this.#statement(s);
    this.#closeBlock();
  }

  #statement(s: A.Stmt): void {
    switch (s.kind) {
      case "let": {
        this.#line(s.span);
        if (s.init) this.#expr(s.init);
        else this.#emit(Op.NIL, s.span);
        const t = s.target!;
        if (t.kind === "global") this.#emit(Op.SET_GLOBAL, s.nameSpan, t.index);
        else if (t.kind === "local") {
          this.#emit(Op.SET_LOCAL, s.nameSpan, t.slot);
          this.#openLocal(s.name, t.slot);
        }
        return;
      }
      case "fn-decl": {
        const t = s.target!;
        if (t.kind === "global") return; // hoisted to the start of the top level
        this.#line(s.span);
        const p = compileFunction(this.#b, s.fn, []);
        this.#emit(Op.CLOSURE, s.nameSpan, p);
        if (t.kind === "local") {
          this.#emit(Op.SET_LOCAL, s.nameSpan, t.slot);
          this.#openLocal(s.fn.name!, t.slot);
        }
        return;
      }
      case "assign":
        this.#line(s.span);
        return this.#assign(s);
      case "expr":
        this.#line(s.span);
        this.#expr(s.expr);
        this.#emit(Op.POP, s.span);
        return;
      case "if": {
        this.#line(s.span);
        this.#expr(s.cond);
        const toElse = this.#emitJump(Op.JUMP_IF_FALSE, s.cond.span);
        this.#block(s.then);
        if (s.otherwise) {
          const toEnd = this.#emitJump(Op.JUMP, s.then.span);
          this.#patch(toElse);
          if (s.otherwise.kind === "block") this.#block(s.otherwise);
          else this.#statement(s.otherwise);
          this.#patch(toEnd);
        } else {
          this.#patch(toElse);
        }
        return;
      }
      case "while": {
        const top = this.#pc;
        this.#line(s.span);
        this.#expr(s.cond);
        const exit = this.#emitJump(Op.JUMP_IF_FALSE, s.cond.span);
        this.#loop(s.body, top);
        this.#patch(exit);
        this.#endLoop();
        return;
      }
      case "for-range": {
        this.#expr(s.from);
        this.#expr(s.to);
        this.#emit(Op.RANGE_INIT, { start: s.from.span.start, end: s.to.span.end }, s.hiddenSlot);
        const top = this.#pc;
        this.#line(s.span);
        const exit = this.#emit(Op.RANGE_NEXT, s.nameSpan, s.hiddenSlot, s.varSlot, -1) + 3;
        this.#blocks.push([{ name: s.name, slot: s.varSlot, startPc: this.#pc }]);
        this.#loop(s.body, top);
        this.#closeBlock();
        this.#patch(exit);
        this.#endLoop();
        return;
      }
      case "for-each": {
        this.#expr(s.iterable);
        this.#emit(Op.ITER_INIT, s.iterable.span, s.hiddenSlot);
        const top = this.#pc;
        this.#line(s.span);
        const exit = this.#emit(Op.ITER_NEXT, s.nameSpan, s.hiddenSlot, s.varSlot, -1) + 3;
        this.#blocks.push([{ name: s.name, slot: s.varSlot, startPc: this.#pc }]);
        this.#loop(s.body, top);
        this.#closeBlock();
        this.#patch(exit);
        this.#endLoop();
        return;
      }
      case "return":
        this.#line(s.span);
        if (s.value) {
          this.#expr(s.value);
          this.#emit(Op.RETURN, s.span);
        } else {
          this.#emit(Op.RETURN_NIL, s.span);
        }
        return;
      case "break": {
        this.#line(s.span);
        const loop = this.#loops[this.#loops.length - 1]!;
        loop.breaks.push(this.#emitJump(Op.JUMP, s.span));
        return;
      }
      case "continue": {
        this.#line(s.span);
        const loop = this.#loops[this.#loops.length - 1]!;
        this.#emit(Op.JUMP, s.span, loop.continueTarget);
        return;
      }
      case "block": return this.#block(s);
      case "use": return;
    }
  }

  /** Compile a loop body that jumps back to `top`; `break`s are patched by `#endLoop`. */
  #loop(body: A.BlockStmt, top: number): void {
    this.#loops.push({ breaks: [], continueTarget: top });
    this.#block(body);
    this.#emit(Op.JUMP, body.span, top);
  }

  #endLoop(): void {
    const loop = this.#loops.pop()!;
    for (const at of loop.breaks) this.#patch(at);
  }

  #assign(s: A.AssignStmt): void {
    const t = s.target;
    const compound = s.op === "=" ? null : COMPOUND[s.op];
    if (t.kind === "name") {
      const ref = t.ref!;
      if (compound !== null) this.#load(ref, t.span);
      this.#expr(s.value);
      if (compound !== null) this.#emit(compound, s.span);
      if (ref.kind === "local") this.#emit(Op.SET_LOCAL, t.span, ref.slot);
      else if (ref.kind === "global") this.#emit(Op.SET_GLOBAL, t.span, ref.index);
      else throw new Error("internal: the resolver allows assignment only to locals and globals");
      return;
    }
    if (t.kind === "index") {
      this.#expr(t.object);
      this.#expr(t.index);
      if (compound !== null) {
        this.#emit(Op.DUP2, t.span);
        this.#emit(Op.GET_INDEX, t.span);
        this.#expr(s.value);
        this.#emit(compound, s.span);
      } else {
        this.#expr(s.value);
      }
      this.#emit(Op.SET_INDEX, t.span);
      return;
    }
    const key = this.#b.constant(t.name, t.nameSpan);
    this.#expr(t.object);
    if (compound !== null) {
      this.#emit(Op.DUP, t.span);
      this.#emit(Op.GET_FIELD, t.span, key);
      this.#expr(s.value);
      this.#emit(compound, s.span);
    } else {
      this.#expr(s.value);
    }
    this.#emit(Op.SET_FIELD, t.span, key);
  }

  // ----- expressions ------------------------------------------------------------------------------

  #load(ref: A.Ref, span: Span): void {
    switch (ref.kind) {
      case "local": this.#emit(Op.GET_LOCAL, span, ref.slot); return;
      case "capture": this.#emit(Op.GET_CAPTURE, span, ref.index); return;
      case "global": this.#emit(Op.GET_GLOBAL, span, ref.index); return;
      case "self": this.#emit(Op.GET_SELF, span); return;
    }
  }

  #expr(e: A.Expr): void {
    switch (e.kind) {
      case "number":
      case "string":
        this.#emit(Op.CONST, e.span, this.#b.constant(e.value, e.span));
        return;
      case "bool": this.#emit(e.value ? Op.TRUE : Op.FALSE, e.span); return;
      case "nil": this.#emit(Op.NIL, e.span); return;
      case "name": this.#load(e.ref!, e.span); return;
      case "unary":
        this.#expr(e.operand);
        this.#emit(e.op === "-" ? Op.NEG : Op.NOT, e.span);
        return;
      case "binary":
        this.#expr(e.left);
        this.#expr(e.right);
        this.#emit(e.op in ARITH ? ARITH[e.op as A.ArithOp] : COMPARE[e.op as A.CompareOp], e.span);
        return;
      case "logical": {
        this.#expr(e.left);
        const end = this.#emitJump(e.op === "and" ? Op.AND : Op.OR, e.span);
        this.#expr(e.right);
        this.#patch(end);
        return;
      }
      case "call": {
        const t = e.target!;
        if (t.kind === "value") {
          this.#expr(e.callee);
          for (const a of e.args) this.#expr(a);
          this.#emit(Op.CALL, e.span, e.args.length);
        } else {
          for (const a of e.args) this.#expr(a);
          this.#emit(t.kind === "builtin" ? Op.CALL_BUILTIN : Op.CALL_HOST, e.span, t.id, e.args.length);
        }
        return;
      }
      case "index":
        this.#expr(e.object);
        this.#expr(e.index);
        this.#emit(Op.GET_INDEX, e.span);
        return;
      case "field":
        this.#expr(e.object);
        this.#emit(Op.GET_FIELD, e.span, this.#b.constant(e.name, e.nameSpan));
        return;
      case "list":
        for (const item of e.items) this.#expr(item);
        this.#emit(Op.LIST, e.span, e.items.length);
        return;
      case "map":
        for (const entry of e.entries) this.#expr(entry.value);
        this.#emit(Op.MAP, e.span, this.#b.keyList(e.entries.map((x) => x.key)));
        this.#depth += 1 - e.entries.length; // MAP pops one value per key and pushes the map
        if (this.#depth > this.#maxDepth) this.#maxDepth = this.#depth;
        return;
      case "fn":
        this.#emit(Op.CLOSURE, e.span, compileFunction(this.#b, e.fn, []));
        return;
    }
  }
}

/** Net change of the operand stack for one instruction on its fall-through path. */
function stackEffect(op: number, operands: readonly number[]): number {
  switch (op) {
    case Op.GET_LOCAL: case Op.CONST: case Op.GET_GLOBAL: case Op.NIL: case Op.TRUE: case Op.FALSE:
    case Op.GET_CAPTURE: case Op.GET_SELF: case Op.CLOSURE: case Op.DUP:
      return 1;
    case Op.DUP2: return 2;
    case Op.SET_LOCAL: case Op.SET_GLOBAL: case Op.POP: case Op.JUMP_IF_FALSE: case Op.RETURN:
    case Op.AND: case Op.OR: case Op.GET_INDEX: case Op.ITER_INIT:
    case Op.ADD: case Op.SUB: case Op.MUL: case Op.DIV: case Op.MOD:
    case Op.LT: case Op.LE: case Op.GT: case Op.GE: case Op.EQ: case Op.NE:
      return -1;
    case Op.SET_FIELD: case Op.RANGE_INIT: return -2;
    case Op.SET_INDEX: return -3;
    case Op.CALL: return -operands[0]!;
    case Op.CALL_BUILTIN: case Op.CALL_HOST: return 1 - operands[1]!;
    case Op.LIST: return 1 - operands[0]!;
    default: return 0; // JUMP, NEG, NOT, GET_FIELD, RANGE_NEXT, ITER_NEXT, RETURN_NIL, LINE; MAP: see the map case
  }
}

function compileFunction(b: ProgramBuilder, node: A.FunctionNode, hoisted: readonly A.FnDeclStmt[]): number {
  const index = b.protos.length;
  b.protos.push(null);
  const proto = new FunctionCompiler(b, node, index).compile(hoisted);
  b.protos[index] = proto;
  return index;
}

/** Generate bytecode for a resolved script. */
export function generate(
  script: A.Script,
  source: SourceFile,
  globals: readonly GlobalInfo[],
  imports: readonly ImportInfo[],
  options: CodegenOptions = DEFAULT_CODEGEN_OPTIONS,
): Program {
  const b = new ProgramBuilder(source, options);
  const hoisted = script.main.body.filter((s): s is A.FnDeclStmt => s.kind === "fn-decl");
  compileFunction(b, script.main, hoisted);
  return {
    source,
    protos: b.protos as FunctionProto[],
    constants: b.constants,
    keyLists: b.keyLists,
    globals,
    imports,
    debug: options.debug,
    stringConstants: b.strings,
  };
}
