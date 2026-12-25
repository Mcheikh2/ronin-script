import type * as A from "./ast.ts";
import { BUILTINS, type BuiltinContext } from "./builtins.ts";
import { type ErrorKind, NEED_FUEL, type RuntimeError, ScriptPanic, type TraceFrame } from "./diagnostics.ts";
import {
  arithError, arityError, callDepthError, compareError, concatTooLong, divisionByZero, fieldError, flooredMod,
  hostArityError, immutableString, indexError, iterTypeError, keyError, keyTooLong, mapKeyType, negError, normalIndex,
  notCallable, notIndexable, outOfMemory, rangeTypeError, uninitialized,
} from "./errors.ts";
import { type BoundaryLimits, type Capabilities, fromHost, hostErrorMessage, type HostValue, type LinkedCapability, linkCapabilities, toHost, toHostCounted } from "./host.ts";
import type { Analysis } from "./index.ts";
import { closureSize, listSize, mapSize, SIZE, stringSize } from "./memory.ts";
import { Rng } from "./rng.ts";
import type { Span } from "./span.ts";
import { type Callable, MAX_KEY_LENGTH, RClosure, RList, RMap, type Value } from "./values.ts";
import { buildCost, COSTS, itemCost, scanCost, stopAt } from "./costs.ts";
import type { CostModel, RunResult } from "./vm.ts";

export interface TreeWalkOptions {
  /** Fuel: one unit per evaluated node and statement, plus the same extra costs as the VM. */
  readonly fuel?: number;
  /** Model bytes the script may allocate in total (the tree-walker counts allocations; it does not walk the heap). */
  readonly memoryLimit?: number;
  readonly maxCallDepth?: number;
  readonly maxStringLength?: number;
  readonly seed?: number;
  readonly capabilities?: Capabilities;
  readonly costModel?: CostModel;
}

/** The function value of the tree-walker: an AST function node. */
class TreeFunction implements Callable {
  readonly name: string | null;
  readonly arity: number;
  readonly node: A.FunctionNode;
  constructor(node: A.FunctionNode) {
    this.node = node;
    this.name = node.name;
    this.arity = node.params.length;
  }
}

interface TreeFrame {
  readonly slots: Value[];
  readonly closure: RClosure | null;
}

const OUT_OF_FUEL: unique symbol = Symbol("out-of-fuel");
const NORMAL = 0;
const BREAK = 1;
const CONTINUE = 2;
const RETURN = 3;

/**
 * A tree-walking interpreter of the same resolved AST the compiler reads. It is the baseline the VM is
 * measured against and the oracle of the differential fuzz tests. It cannot pause: running out of fuel
 * ends the run.
 */
export class TreeWalker {
  readonly analysis: Analysis;
  readonly #globals: (Value | undefined)[];
  readonly #functions = new Map<A.FunctionNode, TreeFunction>();
  readonly #caps: readonly LinkedCapability[];
  readonly #boundary: BoundaryLimits;
  readonly #ctx: BuiltinContext;
  readonly #weighted: boolean;
  readonly #memoryLimit: number;
  readonly #maxCallDepth: number;
  readonly #maxStringLength: number;
  #fuel: number;
  #allocated = 0;
  #at: Span = { start: 0, end: 0 };
  #ret: Value = null;
  readonly #calls: { fn: string; span: Span }[] = [];
  #ranMain = false;
  /** Nodes and statements evaluated: the tree-walker's operation count. */
  nodes = 0;

  constructor(analysis: Analysis, options: TreeWalkOptions = {}) {
    this.analysis = analysis;
    this.#globals = new Array<Value | undefined>(analysis.globals.length).fill(undefined);
    this.#fuel = options.fuel ?? 1_000_000;
    this.#memoryLimit = options.memoryLimit ?? 8 * 1024 * 1024;
    this.#maxCallDepth = options.maxCallDepth ?? 256;
    this.#maxStringLength = options.maxStringLength ?? 1 << 20;
    this.#weighted = (options.costModel ?? "weighted") === "weighted";
    this.#boundary = { maxDepth: 64, maxBytes: 1 << 20, maxStringLength: this.#maxStringLength };
    this.#caps = linkCapabilities(analysis.imports, options.capabilities ?? {});
    const rng = new Rng(options.seed ?? 0);
    this.#ctx = {
      charge: (units: number): void => this.#charge(units),
      affordable: (): number => (this.#weighted ? Math.max(0, this.#fuel) : Infinity),
      reserve: (bytes: number): void => this.#reserve(bytes),
      rng,
      maxStringLength: this.#maxStringLength,
    };
  }

  get fuel(): number {
    return this.#fuel;
  }

  /** Run the top level. */
  run(): RunResult {
    if (this.#ranMain) return { status: "done", fuelUsed: 0 };
    this.#ranMain = true;
    const main = this.analysis.script.main;
    return this.#guarded(() => {
      const frame: TreeFrame = { slots: new Array<Value>(main.frameSize).fill(null), closure: null };
      this.#calls.push({ fn: "<main>", span: { start: 0, end: 0 } });
      for (const s of main.body) {
        if (s.kind === "fn-decl" && s.target?.kind === "global") {
          this.#globals[s.target.index] = this.#closure(s.fn, frame, s.span);
        }
      }
      const r = this.#statements(main.body, frame);
      this.#calls.pop();
      return r === RETURN ? this.#ret : null;
    });
  }

  /** Call a top-level function after `run()`. */
  call(name: string, args: readonly unknown[] = []): RunResult {
    const gi = this.analysis.globals.findIndex((g) => g.name === name);
    if (gi < 0) throw new Error(`the script has no top-level function named ${JSON.stringify(name)}`);
    const fnValue = this.#globals[gi];
    if (!(fnValue instanceof RClosure)) throw new Error(`the top-level name ${JSON.stringify(name)} does not hold a function`);
    return this.#guarded(() => {
      const values = args.map((a) => {
        const c = fromHost(a, this.#boundary, "the host");
        this.#reserve(c.bytes);
        return c.value;
      });
      const fn = fnValue.fn as TreeFunction;
      if (values.length !== fn.arity) throw new ScriptPanic("arity", `\`${fn.name ?? "anonymous function"}\` takes ${fn.arity} argument${fn.arity === 1 ? "" : "s"}, but the host passed ${values.length}`);
      return this.#invoke(fnValue, values, fn.node.span);
    });
  }

  #guarded(body: () => Value): RunResult {
    const before = this.#fuel;
    this.#calls.length = 0;
    try {
      const v = body();
      let value: HostValue | undefined;
      try {
        value = toHost(v, this.#boundary, "the host");
      } catch {
        value = undefined;
      }
      const used = before - this.#fuel;
      return value === undefined ? { status: "done", fuelUsed: used } : { status: "done", fuelUsed: used, value };
    } catch (e) {
      const used = before - Math.max(0, this.#fuel);
      if (e === OUT_OF_FUEL) {
        this.#fuel = 0;
        this.#calls.length = 0;
        return { status: "out_of_fuel", fuelUsed: used };
      }
      const error = this.#toError(e);
      this.#calls.length = 0;
      return { status: "error", fuelUsed: used, error };
    }
  }

  #toError(e: unknown): RuntimeError {
    let kind: ErrorKind;
    let message: string;
    let hint: string | undefined;
    if (e instanceof ScriptPanic) {
      kind = e.kind;
      message = e.message;
      hint = e.hint;
    } else if (e instanceof RangeError && /call stack/i.test(e.message)) {
      kind = "stack-overflow";
      message = "the host's own call stack overflowed (tree-walker recursion)";
    } else {
      kind = "internal";
      message = `internal error in the tree-walker: ${e instanceof Error ? e.message : String(e)}`;
    }
    const src = this.analysis.source;
    const trace: TraceFrame[] = [];
    let span = this.#at;
    for (let i = this.#calls.length - 1; i >= 0; i--) {
      const c = this.#calls[i]!;
      const at = src.lineCol(span.start);
      trace.push({ fn: c.fn, span, line: at.line, col: at.col });
      span = c.span;
    }
    const at = src.lineCol(this.#at.start);
    return { kind, message, span: this.#at, line: at.line, col: at.col, ...(hint !== undefined ? { hint } : {}), trace };
  }

  // ----- resources ------------------------------------------------------------------------------

  #tick(): void {
    this.nodes++;
    if (--this.#fuel < 0) throw OUT_OF_FUEL;
  }

  #charge(units: number): void {
    if (!this.#weighted || units <= 0) return;
    this.#fuel -= units;
    if (this.#fuel < 0) throw OUT_OF_FUEL;
  }

  #reserve(bytes: number): void {
    if (this.#allocated + bytes > this.#memoryLimit) throw outOfMemory(this.#allocated, bytes, this.#memoryLimit);
    this.#allocated += bytes;
  }

  // ----- statements -----------------------------------------------------------------------------

  #statements(list: readonly A.Stmt[], f: TreeFrame): number {
    for (const s of list) {
      const r = this.#runStatement(s, f);
      if (r !== NORMAL) return r;
    }
    return NORMAL;
  }

  #runStatement(s: A.Stmt, f: TreeFrame): number {
    this.#tick();
    switch (s.kind) {
      case "let": {
        const v = s.init ? this.#evaluate(s.init, f) : null;
        const t = s.target!;
        if (t.kind === "global") this.#globals[t.index] = v;
        else if (t.kind === "local") f.slots[t.slot] = v;
        return NORMAL;
      }
      case "fn-decl": {
        const t = s.target!;
        if (t.kind === "local") f.slots[t.slot] = this.#closure(s.fn, f, s.nameSpan);
        return NORMAL;
      }
      case "assign":
        this.#assign(s, f);
        return NORMAL;
      case "expr":
        this.#evaluate(s.expr, f);
        return NORMAL;
      case "if": {
        const c = this.#evaluate(s.cond, f);
        if (c !== null && c !== false) return this.#statements(s.then.body, f);
        if (s.otherwise === null) return NORMAL;
        return s.otherwise.kind === "block" ? this.#statements(s.otherwise.body, f) : this.#runStatement(s.otherwise, f);
      }
      case "while": {
        for (;;) {
          const c = this.#evaluate(s.cond, f);
          if (c === null || c === false) return NORMAL;
          const r = this.#statements(s.body.body, f);
          if (r === BREAK) return NORMAL;
          if (r === RETURN) return r;
          this.#tick();
        }
      }
      case "for-range": {
        const from = this.#evaluate(s.from, f);
        const to = this.#evaluate(s.to, f);
        this.#at = { start: s.from.span.start, end: s.to.span.end };
        if (typeof from !== "number" || typeof to !== "number") throw rangeTypeError(from, to);
        let c = from;
        for (;;) {
          this.#tick();
          if (!(c < to)) return NORMAL;
          f.slots[s.varSlot] = c;
          c = c + 1;
          const r = this.#statements(s.body.body, f);
          if (r === BREAK) return NORMAL;
          if (r === RETURN) return r;
        }
      }
      case "for-each": {
        const v = this.#evaluate(s.iterable, f);
        this.#at = s.iterable.span;
        let seq: RList | string;
        if (v instanceof RList || typeof v === "string") seq = v;
        else if (v instanceof RMap) {
          this.#charge(itemCost(v.entries.size));
          this.#reserve(listSize(v.entries.size));
          seq = new RList([...v.entries.keys()]);
        } else throw iterTypeError(v);
        for (let i = 0; ; i++) {
          this.#tick();
          if (typeof seq === "string") {
            if (i >= seq.length) return NORMAL;
            this.#at = s.nameSpan;
            this.#reserve(stringSize(1));
            f.slots[s.varSlot] = seq[i]!;
          } else {
            if (i >= seq.items.length) return NORMAL;
            f.slots[s.varSlot] = seq.items[i]!;
          }
          const r = this.#statements(s.body.body, f);
          if (r === BREAK) return NORMAL;
          if (r === RETURN) return r;
        }
      }
      case "return":
        this.#ret = s.value ? this.#evaluate(s.value, f) : null;
        return RETURN;
      case "break": return BREAK;
      case "continue": return CONTINUE;
      case "block": return this.#statements(s.body, f);
      case "use": return NORMAL;
    }
  }

  #assign(s: A.AssignStmt, f: TreeFrame): void {
    const t = s.target;
    const op = s.op === "=" ? null : (s.op[0] as A.ArithOp);
    if (t.kind === "name") {
      const ref = t.ref!;
      let v: Value;
      if (op === null) v = this.#evaluate(s.value, f);
      else {
        const cur = this.#load(ref, f, t.span, t.name);
        const rhs = this.#evaluate(s.value, f);
        this.#at = s.span;
        v = this.#arith(op, cur, rhs);
      }
      if (ref.kind === "local") f.slots[ref.slot] = v;
      else if (ref.kind === "global") this.#globals[ref.index] = v;
      return;
    }
    const obj = this.#evaluate(t.object, f);
    if (t.kind === "index") {
      const idx = this.#evaluate(t.index, f);
      let v: Value;
      if (op === null) v = this.#evaluate(s.value, f);
      else {
        this.#at = t.span;
        const cur = this.#getIndex(obj, idx);
        const rhs = this.#evaluate(s.value, f);
        this.#at = s.span;
        v = this.#arith(op, cur, rhs);
      }
      this.#at = t.span;
      this.#setIndex(obj, idx, v);
      return;
    }
    let v: Value;
    if (op === null) v = this.#evaluate(s.value, f);
    else {
      this.#at = t.span;
      const cur = this.#getField(obj, t.name);
      const rhs = this.#evaluate(s.value, f);
      this.#at = s.span;
      v = this.#arith(op, cur, rhs);
    }
    this.#at = t.span;
    if (!(obj instanceof RMap)) throw fieldError(obj, t.name);
    if (!obj.entries.has(t.name)) this.#reserve(SIZE.MAP_ENTRY + stringSize(t.name.length));
    obj.entries.set(t.name, v);
  }

  // ----- expressions ----------------------------------------------------------------------------

  #load(ref: A.Ref, f: TreeFrame, span: Span, name: string): Value {
    switch (ref.kind) {
      case "local": return f.slots[ref.slot]!;
      case "capture": return f.closure!.captures[ref.index]!;
      case "self": return f.closure;
      case "global": {
        const v = this.#globals[ref.index];
        if (v === undefined) {
          this.#at = span;
          throw uninitialized(name);
        }
        return v;
      }
    }
  }

  #evaluate(e: A.Expr, f: TreeFrame): Value {
    this.#tick();
    switch (e.kind) {
      case "number":
      case "string":
      case "bool":
        return e.value;
      case "nil": return null;
      case "name": return this.#load(e.ref!, f, e.span, e.name);
      case "unary": {
        const v = this.#evaluate(e.operand, f);
        if (e.op === "not") return v === null || v === false;
        this.#at = e.span;
        if (typeof v !== "number") throw negError(v);
        return -v;
      }
      case "binary": {
        const a = this.#evaluate(e.left, f);
        const b = this.#evaluate(e.right, f);
        this.#at = e.span;
        switch (e.op) {
          case "==": this.#chargeStrings(a, b); return a === b;
          case "!=": this.#chargeStrings(a, b); return a !== b;
          case "<": case "<=": case ">": case ">=": return this.#compare(e.op, a, b);
          default: return this.#arith(e.op, a, b);
        }
      }
      case "logical": {
        const a = this.#evaluate(e.left, f);
        const falsy = a === null || a === false;
        if (e.op === "and") return falsy ? a : this.#evaluate(e.right, f);
        return falsy ? this.#evaluate(e.right, f) : a;
      }
      case "call": return this.#call(e, f);
      case "index": {
        const obj = this.#evaluate(e.object, f);
        const idx = this.#evaluate(e.index, f);
        this.#at = e.span;
        return this.#getIndex(obj, idx);
      }
      case "field": {
        const obj = this.#evaluate(e.object, f);
        this.#at = e.span;
        return this.#getField(obj, e.name);
      }
      case "list": {
        const items = e.items.map((x) => this.#evaluate(x, f));
        this.#at = e.span;
        this.#charge(itemCost(items.length));
        this.#reserve(listSize(items.length));
        return new RList(items);
      }
      case "map": {
        const values = e.entries.map((x) => this.#evaluate(x.value, f));
        this.#at = e.span;
        this.#charge(itemCost(values.length));
        this.#reserve(mapSize(values.length));
        const entries = new Map<string, Value>();
        e.entries.forEach((x, i) => entries.set(x.key, values[i]!));
        return new RMap(entries);
      }
      case "fn": return this.#closure(e.fn, f, e.span);
    }
  }

  #arith(op: A.ArithOp, a: Value, b: Value): Value {
    if (op === "+" && typeof a === "string" && typeof b === "string") {
      const len = a.length + b.length;
      if (len > this.#maxStringLength) throw concatTooLong(len, this.#maxStringLength);
      this.#charge(buildCost(len));
      this.#reserve(stringSize(len));
      return a + b;
    }
    if (typeof a !== "number" || typeof b !== "number") throw arithError(op, a, b);
    switch (op) {
      case "+": return a + b;
      case "-": return a - b;
      case "*": return a * b;
      case "/":
        if (b === 0) throw divisionByZero("/");
        return a / b;
      case "%":
        if (b === 0) throw divisionByZero("%");
        return flooredMod(a, b);
    }
  }

  /** The same charge as the VM for comparing two strings. */
  #chargeStrings(a: Value, b: Value): void {
    if (typeof a === "string" && typeof b === "string") this.#charge(scanCost(a.length < b.length ? a.length : b.length));
  }

  #compare(op: "<" | "<=" | ">" | ">=", a: Value, b: Value): boolean {
    if ((typeof a === "number" && typeof b === "number") || (typeof a === "string" && typeof b === "string")) {
      this.#chargeStrings(a, b);
      switch (op) {
        case "<": return a < b;
        case "<=": return a <= b;
        case ">": return a > b;
        case ">=": return a >= b;
      }
    }
    throw compareError(op, a, b);
  }

  #getIndex(obj: Value, idx: Value): Value {
    if (obj instanceof RList) {
      const i = typeof idx === "number" ? normalIndex(idx, obj.items.length) : -1;
      if (i < 0) throw indexError(obj.items.length, idx, "list");
      return obj.items[i]!;
    }
    if (obj instanceof RMap) {
      if (typeof idx !== "string") throw mapKeyType(idx);
      const v = obj.entries.get(idx);
      if (v === undefined) throw keyError(obj, idx);
      return v;
    }
    if (typeof obj === "string") {
      const i = typeof idx === "number" ? normalIndex(idx, obj.length) : -1;
      if (i < 0) throw indexError(obj.length, idx, "string");
      this.#reserve(stringSize(1));
      return obj[i]!;
    }
    throw notIndexable(obj);
  }

  #setIndex(obj: Value, idx: Value, v: Value): void {
    if (obj instanceof RList) {
      const i = typeof idx === "number" ? normalIndex(idx, obj.items.length) : -1;
      if (i < 0) throw indexError(obj.items.length, idx, "list");
      obj.items[i] = v;
      return;
    }
    if (obj instanceof RMap) {
      if (typeof idx !== "string") throw mapKeyType(idx);
      if (!obj.entries.has(idx)) {
        if (idx.length > MAX_KEY_LENGTH) throw keyTooLong(idx.length, MAX_KEY_LENGTH);
        this.#reserve(SIZE.MAP_ENTRY + stringSize(idx.length));
      }
      obj.entries.set(idx, v);
      return;
    }
    if (typeof obj === "string") throw immutableString();
    throw notIndexable(obj);
  }

  #getField(obj: Value, key: string): Value {
    if (obj instanceof RMap) {
      const v = obj.entries.get(key);
      if (v === undefined) throw keyError(obj, key);
      return v;
    }
    throw fieldError(obj, key);
  }

  #function(node: A.FunctionNode): TreeFunction {
    let fn = this.#functions.get(node);
    if (!fn) {
      fn = new TreeFunction(node);
      this.#functions.set(node, fn);
    }
    return fn;
  }

  #closure(node: A.FunctionNode, f: TreeFrame, span: Span): RClosure {
    this.#at = span;
    const n = node.captures.length;
    this.#reserve(closureSize(n));
    const caps: Value[] = new Array<Value>(n);
    for (let i = 0; i < n; i++) {
      const src = node.captures[i]!;
      caps[i] = src.from === "local" ? f.slots[src.slot]! : src.from === "capture" ? f.closure!.captures[src.index]! : f.closure;
    }
    return new RClosure(this.#function(node), caps);
  }

  #call(e: A.CallExpr, f: TreeFrame): Value {
    const t = e.target!;
    if (t.kind === "value") {
      const callee = this.#evaluate(e.callee, f);
      const args = e.args.map((a) => this.#evaluate(a, f));
      this.#at = e.span;
      if (!(callee instanceof RClosure)) throw notCallable(callee);
      const fn = callee.fn as TreeFunction;
      if (args.length !== fn.arity) throw arityError(fn.name ?? "anonymous function", fn.arity, args.length);
      this.#charge(COSTS.CALL);
      if (this.#calls.length >= this.#maxCallDepth) throw callDepthError(this.#maxCallDepth, fn.name ?? "anonymous function");
      return this.#invoke(callee, args, e.span);
    }
    const args = e.args.map((a) => this.#evaluate(a, f));
    this.#at = e.span;
    if (t.kind === "builtin") {
      this.#charge(COSTS.BUILTIN);
      const argc = args.length;
      try {
        return BUILTINS[t.id]!.call(this.#ctx, argc, argc > 0 ? args[0]! : null, argc > 1 ? args[1]! : null, argc > 2 ? args[2]! : null);
      } catch (err) {
        if (err === NEED_FUEL) throw OUT_OF_FUEL;
        throw err;
      }
    }
    const cap = this.#caps[t.id]!;
    if (args.length < cap.min || args.length > cap.max) throw hostArityError(cap.name, cap.min, cap.max, args.length);
    const what = `\`${cap.name}\``;
    // As in the VM: copy no more than the fuel left pays for, and keep a refused copy's work charged.
    const meter = { work: 0, max: this.#weighted ? stopAt(this.#fuel) * COSTS.ITEMS_PER_UNIT : Infinity };
    let hostArgs: HostValue[];
    try {
      hostArgs = args.map((a) => toHostCounted(a, this.#boundary, what, meter));
    } catch (err) {
      if (err === NEED_FUEL) throw OUT_OF_FUEL;
      this.#charge(itemCost(meter.work));
      throw err;
    }
    this.#charge(cap.cost - 1 + itemCost(meter.work));
    let raw: unknown;
    try {
      raw = cap.fn(...hostArgs);
    } catch (err) {
      throw new ScriptPanic("host", `${what} failed: ${hostErrorMessage(err)}`);
    }
    const conv = fromHost(raw, this.#boundary, what);
    this.#reserve(conv.bytes);
    return conv.value;
  }

  #invoke(closure: RClosure, args: Value[], callSpan: Span): Value {
    const fn = closure.fn as TreeFunction;
    const node = fn.node;
    const slots = new Array<Value>(node.frameSize).fill(null);
    for (let i = 0; i < args.length; i++) slots[i] = args[i]!;
    this.#calls.push({ fn: fn.name ?? "anonymous function", span: callSpan });
    const r = this.#statements(node.body, { slots, closure });
    this.#calls.pop();
    if (r === RETURN) {
      const v = this.#ret;
      this.#ret = null;
      return v;
    }
    return null;
  }
}
