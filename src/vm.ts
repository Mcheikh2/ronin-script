import { BUILTINS, type BuiltinContext } from "./builtins.ts";
import { buildCost, COSTS, itemCost, scanCost, stopAt } from "./costs.ts";
import {
  type ErrorKind, NEED_FUEL, type RuntimeError, ScriptPanic, type TraceFrame,
} from "./diagnostics.ts";
import {
  type BoundaryLimits, type Capabilities, fromHost, hostErrorMessage, type HostValue, type LinkedCapability,
  linkCapabilities, toHost, toHostCounted,
} from "./host.ts";
import { closureSize, listSize, mapSize, measureReachable, SIZE, stringSize } from "./memory.ts";
import type { FunctionProto, Program } from "./program.ts";
import { Rng } from "./rng.ts";
import type { Span } from "./span.ts";
import {
  arithError, arityError, callDepthError, compareError, concatTooLong, divisionByZero, fieldError, flooredMod,
  hostArityError, immutableString, indexError, iterTypeError, keyError, keyTooLong, mapKeyType, negError, notCallable,
  notIndexable, outOfMemory, rangeTypeError, uninitialized,
} from "./errors.ts";
import { MAX_KEY_LENGTH, preview, RClosure, RList, RMap, typeName, type TypeName, type Value } from "./values.ts";

/** `weighted`: costs grow with the work an instruction does. `flat`: one unit per instruction. */
export type CostModel = "weighted" | "flat";

export interface VMOptions {
  /** Fuel available before the VM pauses with `out_of_fuel` (default 1,000,000). */
  readonly fuel?: number;
  /** Model bytes the script's reachable data may occupy (default 8 MiB). */
  readonly memoryLimit?: number;
  /** Nested function calls, the top level included (default 256). */
  readonly maxCallDepth?: number;
  /** Value-stack slots for locals and temporaries (default 65,536). */
  readonly maxStackSlots?: number;
  /** Longest string a script may build (default 1,048,576 characters). */
  readonly maxStringLength?: number;
  /** Seed of `rand()` (default 0). */
  readonly seed?: number;
  /** Host functions the script may call. Every `use` in the script must be granted here. */
  readonly capabilities?: Capabilities;
  readonly costModel?: CostModel;
  /** Model bytes of one value crossing the host boundary (default 1 MiB). */
  readonly maxHostValueBytes?: number;
}

export { COSTS } from "./costs.ts";

export type VMState = "ready" | "suspended" | "running" | "idle";
export type RunStatus = "done" | "out_of_fuel" | "paused" | "error";
export type StepKind = "into" | "over" | "out";

export interface PauseInfo {
  readonly reason: "breakpoint" | "step";
  readonly line: number;
  readonly span: Span;
  readonly fn: string;
}

export interface RunResult {
  readonly status: RunStatus;
  /** Fuel consumed by this call of `run`, `call` or a step. */
  readonly fuelUsed: number;
  /** For `done`: a copy of the returned value, or `undefined` if it cannot leave the VM (a function). */
  readonly value?: HostValue;
  readonly error?: RuntimeError;
  readonly pause?: PauseInfo;
}

export interface VariableView {
  readonly name: string;
  readonly type: TypeName;
  readonly value: string;
}

export interface FrameView {
  readonly fn: string;
  readonly line: number;
  readonly col: number;
  readonly span: Span;
  readonly locals: readonly VariableView[];
  readonly captures: readonly VariableView[];
}

export interface Snapshot {
  readonly state: VMState;
  /** Innermost frame first. */
  readonly frames: readonly FrameView[];
  readonly globals: readonly VariableView[];
  readonly fuelLeft: number;
  readonly fuelUsed: number;
  readonly memory: MemoryStats;
  readonly stackDepth: number;
}

export interface MemoryStats {
  /** Reachable model bytes found by the last walk. */
  readonly live: number;
  /** Model bytes allocated since the last walk. */
  readonly allocatedSinceWalk: number;
  readonly limit: number;
  readonly walks: number;
  readonly walkWork: number;
}

interface Frame {
  proto: FunctionProto;
  closure: RClosure | null;
  base: number;
  /** Next instruction; for a caller, the return address. */
  pc: number;
}

const NO_CAPTURES: Value[] = [];
const EXIT_FUEL = 1;
const EXIT_PAUSE = 2;
const EXIT_DONE = 3;

function positiveInt(name: string, v: number | undefined, fallback: number): number {
  if (v === undefined) return fallback;
  if (!Number.isFinite(v) || v < 0 || Math.floor(v) !== v) throw new RangeError(`${name} must be a whole number >= 0, got ${v}`);
  return v;
}

function fnLabel(p: FunctionProto): string {
  return p.name ?? "anonymous function";
}

/**
 * A stack virtual machine for one program instance. Executes on explicit frame and value stacks (no
 * host recursion), pauses on fuel exhaustion, breakpoints and steps, and resumes exactly where it
 * stopped.
 */
export class VM {
  readonly program: Program;
  readonly #protos: readonly FunctionProto[];
  readonly #consts: readonly Value[];
  readonly #keyLists: readonly (readonly string[])[];
  readonly #globals: (Value | undefined)[];
  readonly #stack: Value[] = [];
  #sp = 0;
  readonly #frames: Frame[] = [];
  #frameCount = 0;
  #state: VMState = "ready";
  #fuel: number;
  #fuelUsed = 0;
  /**
   * After an out_of_fuel pause: the fuel the paused instruction needs before it can get further than
   * where it stopped, and the amount it was short there. A resumed run with less fuel than `#need`
   * returns at once instead of redoing the instruction's checks (which can be O(n) for a built-in).
   */
  #need = 0;
  #short = 1;
  readonly #weighted: boolean;
  readonly #memoryLimit: number;
  #live = 0;
  #allocSince = 0;
  #epoch = 0;
  #walks = 0;
  #walkWork = 0;
  readonly #maxCallDepth: number;
  readonly #maxStackSlots: number;
  readonly #maxStringLength: number;
  readonly #boundary: BoundaryLimits;
  readonly #caps: readonly LinkedCapability[];
  readonly #rng: Rng;
  readonly #ctx: BuiltinContext;
  readonly #breakpoints = new Set<number>();
  #step: { kind: StepKind; depth: number } | null = null;
  #debugging = false;
  #skipLine = false;
  #pause: PauseInfo | null = null;
  #result: Value = null;

  constructor(program: Program, options: VMOptions = {}) {
    this.program = program;
    this.#protos = program.protos;
    this.#consts = program.constants;
    this.#keyLists = program.keyLists;
    this.#globals = new Array<Value | undefined>(program.globals.length).fill(undefined);
    this.#fuel = positiveInt("fuel", options.fuel, 1_000_000);
    this.#memoryLimit = positiveInt("memoryLimit", options.memoryLimit, 8 * 1024 * 1024);
    this.#maxCallDepth = Math.max(1, positiveInt("maxCallDepth", options.maxCallDepth, 256));
    this.#maxStackSlots = positiveInt("maxStackSlots", options.maxStackSlots, 65536);
    this.#maxStringLength = positiveInt("maxStringLength", options.maxStringLength, 1 << 20);
    const costModel = options.costModel ?? "weighted";
    if (costModel !== "weighted" && costModel !== "flat") throw new RangeError(`unknown cost model ${String(costModel)}`);
    this.#weighted = costModel === "weighted";
    this.#boundary = {
      maxDepth: 64,
      maxBytes: positiveInt("maxHostValueBytes", options.maxHostValueBytes, 1 << 20),
      maxStringLength: this.#maxStringLength,
    };
    this.#caps = linkCapabilities(program.imports, options.capabilities ?? {});
    this.#rng = new Rng(options.seed ?? 0);
    this.#ctx = {
      charge: (units: number): void => {
        if (!this.#weighted || units <= 0) return;
        if (this.#fuel < units) {
          this.#short = units - this.#fuel;
          throw NEED_FUEL;
        }
        this.#fuel -= units;
      },
      affordable: (): number => (this.#weighted ? this.#fuel : Infinity),
      reserve: (bytes: number): void => {
        if (!this.#reserve(bytes, true)) throw NEED_FUEL;
      },
      rng: this.#rng,
      maxStringLength: this.#maxStringLength,
    };
  }

  // ----- public API ---------------------------------------------------------------------------

  get state(): VMState {
    return this.#state;
  }

  /** Fuel left. */
  get fuel(): number {
    return this.#fuel;
  }

  /** Fuel consumed over the VM's whole life. */
  get fuelUsed(): number {
    return this.#fuelUsed;
  }

  /** Add fuel. A paused instruction runs once the fuel left covers its whole cost. */
  addFuel(units: number): void {
    this.#fuel += positiveInt("units", units, 0);
  }

  setFuel(units: number): void {
    this.#fuel = positiveInt("units", units, 0);
  }

  /** Run the top level, or resume a paused call. */
  run(): RunResult {
    this.#guard();
    if (this.#state === "ready") {
      const failed = this.#startMain();
      if (failed !== null) return failed;
    }
    else if (this.#state === "idle") return { status: "done", fuelUsed: 0 };
    return this.#loop();
  }

  /**
   * Call a top-level function with copies of `args`, after the top level has run. This is how a host
   * drives per-tick logic: `vm.call("tick", [state])` with some fuel each tick.
   */
  call(name: string, args: readonly unknown[] = []): RunResult {
    this.#guard();
    if (this.#state === "ready") throw new Error("run the top level first with run()");
    if (this.#state === "suspended") throw new Error("a call is in progress: resume it with run() or discard it with abort()");
    const gi = this.program.globals.findIndex((g) => g.name === name);
    if (gi < 0) throw new Error(`the script has no top-level function named ${JSON.stringify(name)}`);
    const fnValue = this.#globals[gi];
    if (!(fnValue instanceof RClosure)) throw new Error(`the top-level name ${JSON.stringify(name)} does not hold a function`);
    const proto = fnValue.fn as FunctionProto;
    const before = this.#fuel;
    try {
      if (args.length !== proto.arity) {
        throw new ScriptPanic("arity", `\`${fnLabel(proto)}\` takes ${proto.arity} argument${proto.arity === 1 ? "" : "s"}, but the host passed ${args.length}`);
      }
      const stack = this.#stack;
      const need = 1 + proto.frameSize + proto.maxStack;
      if (need > this.#maxStackSlots) throw new ScriptPanic("stack-overflow", `the value stack would need more than ${this.#maxStackSlots} slots`);
      while (stack.length < need) stack.push(null);
      stack[0] = fnValue;
      this.#sp = 1;
      for (let i = 0; i < args.length; i++) {
        const conv = fromHost(args[i], this.#boundary, "the host");
        stack[1 + i] = conv.value;
        this.#sp = 2 + i;
        this.#reserve(conv.bytes, false);
      }
      for (let i = 1 + args.length; i < 1 + proto.frameSize; i++) stack[i] = null;
      this.#sp = 1 + proto.frameSize;
      this.#pushFrame(proto, fnValue, 1);
      this.#state = "suspended";
    } catch (e) {
      this.#reset();
      const error = this.#toError(e, { start: proto.span.start, end: proto.span.start + 1 }, []);
      return { status: "error", fuelUsed: before - this.#fuel, error };
    }
    return this.#loop();
  }

  /** Discard a paused call. Globals keep their values. */
  abort(): void {
    this.#guard();
    if (this.#state === "suspended") this.#reset();
  }

  /** A copy of a top-level variable, or `undefined` if it is unset or cannot leave the VM. */
  global(name: string): HostValue | undefined {
    const gi = this.program.globals.findIndex((g) => g.name === name);
    if (gi < 0) return undefined;
    const v = this.#globals[gi];
    if (v === undefined) return undefined;
    try {
      return toHost(v, this.#boundary, "the host");
    } catch {
      return undefined;
    }
  }

  // ----- debugger -----------------------------------------------------------------------------

  /** Replace the breakpoints (1-based line numbers). Requires a program compiled with `debug: true`. */
  setBreakpoints(lines: Iterable<number>): void {
    this.#requireDebug();
    this.#breakpoints.clear();
    for (const l of lines) this.#breakpoints.add(l);
    this.#debugging = this.#breakpoints.size > 0 || this.#step !== null;
  }

  get breakpoints(): number[] {
    return [...this.#breakpoints].sort((a, b) => a - b);
  }

  /** Run until the next statement in any function. */
  stepInto(): RunResult {
    return this.#stepRun("into");
  }

  /** Run until the next statement in this function or a caller. */
  stepOver(): RunResult {
    return this.#stepRun("over");
  }

  /** Run until the current function returns, then stop at the caller's next statement. */
  stepOut(): RunResult {
    return this.#stepRun("out");
  }

  /** Why and where the VM last paused, if it is paused. */
  get pause(): PauseInfo | null {
    return this.#state === "suspended" ? this.#pause : null;
  }

  inspect(): Snapshot {
    const frames: FrameView[] = [];
    for (let i = this.#frameCount - 1; i >= 0; i--) {
      const f = this.#frames[i]!;
      const pc = i === this.#frameCount - 1 ? f.pc : Math.max(0, f.pc - 2);
      const span = this.#spanAt(f.proto, pc);
      const at = this.program.source.lineCol(span.start);
      const locals: VariableView[] = [];
      for (const l of f.proto.locals) {
        if (l.name.startsWith("(") || pc < l.startPc || pc >= l.endPc) continue;
        locals.push(this.#view(l.name, this.#stack[f.base + l.slot] ?? null));
      }
      const captures = f.closure === null ? [] : f.proto.captureNames.map((n, k) => this.#view(n, f.closure!.captures[k] ?? null));
      frames.push({ fn: fnLabel(f.proto), line: at.line, col: at.col, span, locals, captures });
    }
    const globals = this.program.globals.map((g, i) => {
      const v = this.#globals[i];
      return v === undefined ? { name: g.name, type: "nil" as TypeName, value: "(not yet set)" } : this.#view(g.name, v);
    });
    return {
      state: this.#state, frames, globals, fuelLeft: this.#fuel, fuelUsed: this.#fuelUsed,
      memory: this.memoryStats(), stackDepth: this.#sp,
    };
  }

  memoryStats(): MemoryStats {
    return { live: this.#live, allocatedSinceWalk: this.#allocSince, limit: this.#memoryLimit, walks: this.#walks, walkWork: this.#walkWork };
  }

  /** Walk the heap now (no fuel charged) and return the exact reachable model bytes. */
  measureMemory(): number {
    const r = measureReachable(this.#roots(), ++this.#epoch, this.program.stringConstants);
    return r.bytes;
  }

  // ----- internals ----------------------------------------------------------------------------

  #view(name: string, v: Value): VariableView {
    return { name, type: typeName(v), value: preview(v, 160) };
  }

  #requireDebug(): void {
    if (!this.program.debug) throw new Error("the program was compiled without debug information: compile with { debug: true }");
  }

  #guard(): void {
    if (this.#state === "running") throw new Error("the VM is already running (a capability may not call back into the VM)");
  }

  #stepRun(kind: StepKind): RunResult {
    this.#guard();
    this.#requireDebug();
    if (this.#state === "idle") return { status: "done", fuelUsed: 0 };
    if (this.#state === "ready") {
      const failed = this.#startMain();
      if (failed !== null) return failed;
    }
    this.#step = { kind, depth: this.#frameCount };
    this.#debugging = true;
    try {
      return this.#loop();
    } finally {
      this.#step = null;
      this.#debugging = this.#breakpoints.size > 0;
    }
  }

  /** Set up the top-level frame; returns an error result if the program cannot start. */
  #startMain(): RunResult | null {
    const main = this.#protos[0]!;
    const need = main.frameSize + main.maxStack;
    if (need > this.#maxStackSlots) {
      // A script can need this much (a list literal of 100,000 items does), so it is a script error, not a host exception.
      const panic = new ScriptPanic("stack-overflow", `the top level needs ${need} value-stack slots; the limit is ${this.#maxStackSlots}`,
        "split very large list or map literals, or raise maxStackSlots");
      this.#state = "idle";
      return { status: "error", fuelUsed: 0, error: this.#toError(panic, { start: main.span.start, end: main.span.start }, []) };
    }
    while (this.#stack.length < need) this.#stack.push(null);
    for (let i = 0; i < main.frameSize; i++) this.#stack[i] = null;
    this.#sp = main.frameSize;
    this.#pushFrame(main, null, 0);
    this.#state = "suspended";
    return null;
  }

  #pushFrame(proto: FunctionProto, closure: RClosure | null, base: number): void {
    const frame = this.#frames[this.#frameCount];
    if (frame) {
      frame.proto = proto;
      frame.closure = closure;
      frame.base = base;
      frame.pc = 0;
    } else {
      this.#frames.push({ proto, closure, base, pc: 0 });
    }
    this.#frameCount++;
  }

  #reset(): void {
    this.#stack.fill(null, 0, this.#sp);
    this.#sp = 0;
    this.#frameCount = 0;
    this.#state = "idle";
    this.#skipLine = false;
    this.#pause = null;
    this.#need = 0;
  }

  #roots(): { values: readonly Value[]; length: number }[] {
    return [
      { values: this.#stack, length: this.#sp },
      { values: this.#globals as readonly Value[], length: this.#globals.length },
    ];
  }

  /**
   * Account `bytes` about to be allocated. When the reachable data might no longer fit, walk the heap to
   * find out exactly. In the weighted model the walk is charged its worst case, computed before it starts
   * (see walkCost), so its price does not depend on how much garbage it finds and an instruction is
   * either fully paid or not started. Returns false when the fuel left cannot pay for the walk (the
   * caller then pauses before the instruction). Throws an `out-of-memory` panic when the reachable data
   * plus `bytes` exceeds the limit.
   */
  #reserve(bytes: number, chargeWalk: boolean): boolean {
    if (this.#live + this.#allocSince + bytes <= this.#memoryLimit) {
      this.#allocSince += bytes;
      return true;
    }
    const charge = chargeWalk && this.#weighted;
    if (charge) {
      const cost = this.#walkCost();
      if (this.#fuel < cost) {
        this.#short = cost - this.#fuel;
        return false;
      }
      this.#fuel -= cost;
    }
    const r = measureReachable(this.#roots(), ++this.#epoch, this.program.stringConstants);
    this.#walks++;
    this.#walkWork += r.work;
    this.#live = r.bytes;
    this.#allocSince = 0;
    if (r.bytes + bytes > this.#memoryLimit) {
      throw outOfMemory(r.bytes, bytes, this.#memoryLimit);
    }
    this.#allocSince = bytes;
    return true;
  }

  /**
   * Fuel for a memory walk: its worst-case work in units of WALK_WORK_PER_UNIT. The walk visits each root
   * slot once and each reachable object, slot and string once; every one of those occupies at least 8
   * model bytes, and the reachable data is at most what the last walk found plus everything allocated
   * since, so the work is at most roots + (live + allocated) / 8.
   */
  #walkCost(): number {
    const bound = this.#sp + this.#globals.length + Math.ceil((this.#live + this.#allocSince) / 8);
    return Math.ceil(bound / COSTS.WALK_WORK_PER_UNIT);
  }

  #spanAt(p: FunctionProto, pc: number): Span {
    let at = pc;
    while (at > 0 && p.spanStart[at] === -1) at--;
    return { start: p.spanStart[at] ?? 0, end: p.spanEnd[at] ?? 0 };
  }

  #toError(e: unknown, span: Span, trace: TraceFrame[]): RuntimeError {
    let kind: ErrorKind;
    let message: string;
    let hint: string | undefined;
    if (e instanceof ScriptPanic) {
      kind = e.kind;
      message = e.message;
      hint = e.hint;
    } else {
      kind = "internal";
      message = `internal error in the VM: ${e instanceof Error ? e.message : String(e)}`;
    }
    const at = this.program.source.lineCol(span.start);
    return { kind, message, span, line: at.line, col: at.col, ...(hint !== undefined ? { hint } : {}), trace };
  }

  #trace(topPc: number): TraceFrame[] {
    const out: TraceFrame[] = [];
    for (let i = this.#frameCount - 1; i >= 0; i--) {
      const f = this.#frames[i]!;
      const pc = i === this.#frameCount - 1 ? topPc : Math.max(0, f.pc - 2);
      const span = this.#spanAt(f.proto, pc);
      const at = this.program.source.lineCol(span.start);
      out.push({ fn: fnLabel(f.proto), span, line: at.line, col: at.col });
    }
    return out;
  }

  #loop(): RunResult {
    // Same outcome as retrying the paused instruction, which would stop at the same check again.
    if (this.#fuel < this.#need) return { status: "out_of_fuel", fuelUsed: 0 };
    this.#need = 0;
    this.#short = 1;
    const before = this.#fuel;
    this.#state = "running";
    this.#pause = null;
    let exit: number;
    try {
      exit = this.#execute();
    } catch (e) {
      // #execute stored the faulting pc in the top frame before rethrowing.
      const top = this.#frames[this.#frameCount - 1];
      const pc = top ? top.pc : 0;
      const trace = top ? this.#trace(pc) : [];
      const span = top ? this.#spanAt(top.proto, pc) : { start: 0, end: 0 };
      const error = this.#toError(e, span, trace);
      this.#reset();
      const used = before - this.#fuel;
      this.#fuelUsed += used;
      return { status: "error", fuelUsed: used, error };
    }
    const used = before - this.#fuel;
    this.#fuelUsed += used;
    if (exit === EXIT_DONE) {
      const result = this.#result;
      this.#result = null;
      this.#reset();
      let value: HostValue | undefined;
      try {
        value = toHost(result, this.#boundary, "the host");
      } catch {
        value = undefined;
      }
      return value === undefined ? { status: "done", fuelUsed: used } : { status: "done", fuelUsed: used, value };
    }
    this.#state = "suspended";
    if (exit === EXIT_PAUSE) {
      this.#skipLine = true;
      return { status: "paused", fuelUsed: used, pause: this.#pause! };
    }
    // Any instruction that stops for fuel needs at least one unit more than it had, so `#short` is at least 1.
    this.#need = this.#fuel + this.#short;
    return { status: "out_of_fuel", fuelUsed: used };
  }

  #shouldPause(line: number, depth: number, f: Frame, pc: number): boolean {
    let reason: PauseInfo["reason"] | null = null;
    if (this.#breakpoints.has(line)) reason = "breakpoint";
    else if (this.#step !== null) {
      const s = this.#step;
      if (s.kind === "into" || (s.kind === "over" && depth <= s.depth) || (s.kind === "out" && depth < s.depth)) reason = "step";
    }
    if (reason === null) return false;
    this.#pause = { reason, line, span: this.#spanAt(f.proto, pc), fn: fnLabel(f.proto) };
    return true;
  }

  /**
   * The interpreter loop. Hot state lives in locals; every exit path stores it back. Each case checks
   * types and charges fuel and memory before it changes anything, so an instruction that cannot be paid
   * for is not started (`pc` stays on it).
   */
  #execute(): number {
    const stack = this.#stack;
    const consts = this.#consts;
    const protos = this.#protos;
    const frames = this.#frames;
    const globals = this.#globals;
    const weighted = this.#weighted;
    const maxStr = this.#maxStringLength;
    let frameCount = this.#frameCount;
    let frame = frames[frameCount - 1]!;
    let code = frame.proto.code;
    let captures: Value[] = frame.closure !== null ? frame.closure.captures : NO_CAPTURES;
    let base = frame.base;
    let pc = frame.pc;
    let sp = this.#sp;
    let fuel = this.#fuel;
    let f0 = 0;
    let exit = 0;
    // True while a call that charges this.#fuel directly (a memory reservation, a built-in, a host call)
    // is running: if it throws, what it charged before throwing stays charged, so the fuel reported
    // for an error is exactly the budget needed to reach that error.
    let ext = false;
    try {
      dispatch: for (;;) {
        if (fuel <= 0) {
          exit = EXIT_FUEL;
          break;
        }
        fuel -= 1;
        switch (code[pc]) {
          case 0: // GET_LOCAL
            stack[sp++] = stack[base + code[pc + 1]!]!;
            pc += 2;
            continue;
          case 1: // SET_LOCAL
            stack[base + code[pc + 1]!] = stack[--sp]!;
            pc += 2;
            continue;
          case 2: // CONST
            stack[sp++] = consts[code[pc + 1]!]!;
            pc += 2;
            continue;
          case 3: { // GET_GLOBAL
            const v = globals[code[pc + 1]!];
            if (v === undefined) {
              throw uninitialized(this.program.globals[code[pc + 1]!]!.name);
            }
            stack[sp++] = v;
            pc += 2;
            continue;
          }
          case 4: // SET_GLOBAL
            globals[code[pc + 1]!] = stack[--sp]!;
            pc += 2;
            continue;
          case 5: { // ADD
            const b = stack[sp - 1]!;
            const a = stack[sp - 2]!;
            if (typeof a === "number" && typeof b === "number") {
              stack[sp - 2] = a + b;
              sp--;
              pc++;
              continue;
            }
            if (typeof a === "string" && typeof b === "string") {
              const len = a.length + b.length;
              if (len > maxStr) throw concatTooLong(len, maxStr);
              f0 = fuel + 1;
              if (weighted) {
                const extra = buildCost(len);
                if (fuel < extra) {
                  this.#short = extra - fuel;
                  fuel = f0;
                  exit = EXIT_FUEL;
                  break dispatch;
                }
                fuel -= extra;
              }
              this.#sp = sp;
              this.#fuel = fuel;
              ext = true;
              if (!this.#reserve(stringSize(len), true)) {
                fuel = f0;
                exit = EXIT_FUEL;
                break dispatch;
              }
              fuel = this.#fuel;
              ext = false;
              stack[sp - 2] = a + b;
              sp--;
              pc++;
              continue;
            }
            throw arithError("+", a, b);
          }
          case 6: { // SUB
            const b = stack[sp - 1]!;
            const a = stack[sp - 2]!;
            if (typeof a !== "number" || typeof b !== "number") throw arithError("-", a, b);
            stack[sp - 2] = a - b;
            sp--;
            pc++;
            continue;
          }
          case 7: { // MUL
            const b = stack[sp - 1]!;
            const a = stack[sp - 2]!;
            if (typeof a !== "number" || typeof b !== "number") throw arithError("*", a, b);
            stack[sp - 2] = a * b;
            sp--;
            pc++;
            continue;
          }
          case 8: { // DIV
            const b = stack[sp - 1]!;
            const a = stack[sp - 2]!;
            if (typeof a !== "number" || typeof b !== "number") throw arithError("/", a, b);
            if (b === 0) throw divisionByZero("/");
            stack[sp - 2] = a / b;
            sp--;
            pc++;
            continue;
          }
          case 9: { // MOD
            const b = stack[sp - 1]!;
            const a = stack[sp - 2]!;
            if (typeof a !== "number" || typeof b !== "number") throw arithError("%", a, b);
            if (b === 0) throw divisionByZero("%");
            stack[sp - 2] = flooredMod(a, b);
            sp--;
            pc++;
            continue;
          }
          case 10: { // LT
            const b = stack[sp - 1]!;
            const a = stack[sp - 2]!;
            if (typeof a === "number" && typeof b === "number") {
              stack[sp - 2] = a < b;
              sp--;
              pc++;
              continue;
            }
            if (typeof a === "string" && typeof b === "string") {
              if (weighted) {
                const extra = scanCost(a.length < b.length ? a.length : b.length);
                if (fuel < extra) {
                  this.#short = extra - fuel;
                  fuel += 1;
                  exit = EXIT_FUEL;
                  break dispatch;
                }
                fuel -= extra;
              }
              stack[sp - 2] = a < b;
              sp--;
              pc++;
              continue;
            }
            throw compareError("<", a, b);
          }
          case 11: { // LE
            const b = stack[sp - 1]!;
            const a = stack[sp - 2]!;
            if (typeof a === "number" && typeof b === "number") {
              stack[sp - 2] = a <= b;
              sp--;
              pc++;
              continue;
            }
            if (typeof a === "string" && typeof b === "string") {
              if (weighted) {
                const extra = scanCost(a.length < b.length ? a.length : b.length);
                if (fuel < extra) {
                  this.#short = extra - fuel;
                  fuel += 1;
                  exit = EXIT_FUEL;
                  break dispatch;
                }
                fuel -= extra;
              }
              stack[sp - 2] = a <= b;
              sp--;
              pc++;
              continue;
            }
            throw compareError("<=", a, b);
          }
          case 12: { // GT
            const b = stack[sp - 1]!;
            const a = stack[sp - 2]!;
            if (typeof a === "number" && typeof b === "number") {
              stack[sp - 2] = a > b;
              sp--;
              pc++;
              continue;
            }
            if (typeof a === "string" && typeof b === "string") {
              if (weighted) {
                const extra = scanCost(a.length < b.length ? a.length : b.length);
                if (fuel < extra) {
                  this.#short = extra - fuel;
                  fuel += 1;
                  exit = EXIT_FUEL;
                  break dispatch;
                }
                fuel -= extra;
              }
              stack[sp - 2] = a > b;
              sp--;
              pc++;
              continue;
            }
            throw compareError(">", a, b);
          }
          case 13: { // GE
            const b = stack[sp - 1]!;
            const a = stack[sp - 2]!;
            if (typeof a === "number" && typeof b === "number") {
              stack[sp - 2] = a >= b;
              sp--;
              pc++;
              continue;
            }
            if (typeof a === "string" && typeof b === "string") {
              if (weighted) {
                const extra = scanCost(a.length < b.length ? a.length : b.length);
                if (fuel < extra) {
                  this.#short = extra - fuel;
                  fuel += 1;
                  exit = EXIT_FUEL;
                  break dispatch;
                }
                fuel -= extra;
              }
              stack[sp - 2] = a >= b;
              sp--;
              pc++;
              continue;
            }
            throw compareError(">=", a, b);
          }
          case 14: { // EQ
            const b = stack[sp - 1]!;
            const a = stack[sp - 2]!;
            if (weighted && typeof a === "string" && typeof b === "string") {
              // Comparing two strings reads their characters.
              const extra = scanCost(a.length < b.length ? a.length : b.length);
              if (fuel < extra) {
                this.#short = extra - fuel;
                fuel += 1;
                exit = EXIT_FUEL;
                break dispatch;
              }
              fuel -= extra;
            }
            stack[sp - 2] = a === b;
            sp--;
            pc++;
            continue;
          }
          case 15: { // NE
            const b = stack[sp - 1]!;
            const a = stack[sp - 2]!;
            if (weighted && typeof a === "string" && typeof b === "string") {
              // Comparing two strings reads their characters.
              const extra = scanCost(a.length < b.length ? a.length : b.length);
              if (fuel < extra) {
                this.#short = extra - fuel;
                fuel += 1;
                exit = EXIT_FUEL;
                break dispatch;
              }
              fuel -= extra;
            }
            stack[sp - 2] = a !== b;
            sp--;
            pc++;
            continue;
          }
          case 16: // JUMP
            pc = code[pc + 1]!;
            continue;
          case 17: { // JUMP_IF_FALSE
            const v = stack[--sp];
            pc = v === null || v === false ? code[pc + 1]! : pc + 2;
            continue;
          }
          case 18: { // CALL
            const argc = code[pc + 1]!;
            const callee = stack[sp - argc - 1]!;
            if (!(callee instanceof RClosure)) throw notCallable(callee);
            const p = callee.fn as FunctionProto;
            if (argc !== p.arity) throw arityError(fnLabel(p), p.arity, argc);
            if (weighted) {
              if (fuel < COSTS.CALL) {
                this.#short = COSTS.CALL - fuel;
                fuel += 1;
                exit = EXIT_FUEL;
                break dispatch;
              }
              fuel -= COSTS.CALL;
            }
            if (frameCount >= this.#maxCallDepth) {
              throw callDepthError(this.#maxCallDepth, fnLabel(p));
            }
            const nb = sp - argc;
            const need = nb + p.frameSize + p.maxStack;
            if (need > this.#maxStackSlots) throw new ScriptPanic("stack-overflow", `the value stack would need more than ${this.#maxStackSlots} slots`);
            while (stack.length < need) stack.push(null);
            for (let i = nb + argc, end = nb + p.frameSize; i < end; i++) stack[i] = null;
            frame.pc = pc + 2;
            if (frameCount === frames.length) frames.push({ proto: p, closure: callee, base: nb, pc: 0 });
            else {
              const fr = frames[frameCount]!;
              fr.proto = p;
              fr.closure = callee;
              fr.base = nb;
              fr.pc = 0;
            }
            frame = frames[frameCount]!;
            frameCount++;
            code = p.code;
            captures = callee.captures;
            base = nb;
            pc = 0;
            sp = nb + p.frameSize;
            continue;
          }
          case 19: { // RETURN
            const result = stack[sp - 1]!;
            frameCount--;
            if (frameCount === 0) {
              this.#result = result;
              exit = EXIT_DONE;
              break dispatch;
            }
            sp = base - 1;
            stack[sp++] = result;
            frame = frames[frameCount - 1]!;
            code = frame.proto.code;
            captures = frame.closure !== null ? frame.closure.captures : NO_CAPTURES;
            base = frame.base;
            pc = frame.pc;
            continue;
          }
          case 20: { // GET_INDEX
            const idx = stack[sp - 1]!;
            const obj = stack[sp - 2]!;
            if (obj instanceof RList) {
              const items = obj.items;
              if (typeof idx === "number") {
                const i = idx < 0 ? idx + items.length : idx;
                if ((i | 0) === i && i >= 0 && i < items.length) {
                  stack[sp - 2] = items[i]!;
                  sp--;
                  pc++;
                  continue;
                }
              }
              throw indexError(items.length, idx, "list");
            }
            if (obj instanceof RMap) {
              if (typeof idx !== "string") throw mapKeyType(idx);
              const v = obj.entries.get(idx);
              if (v === undefined) throw keyError(obj, idx);
              stack[sp - 2] = v;
              sp--;
              pc++;
              continue;
            }
            if (typeof obj === "string") {
              if (typeof idx === "number") {
                const i = idx < 0 ? idx + obj.length : idx;
                if ((i | 0) === i && i >= 0 && i < obj.length) {
                  f0 = fuel + 1;
                  this.#sp = sp;
                  this.#fuel = fuel;
                  ext = true;
                  if (!this.#reserve(stringSize(1), true)) {
                    fuel = f0;
                    exit = EXIT_FUEL;
                    break dispatch;
                  }
                  fuel = this.#fuel;
                  ext = false;
                  stack[sp - 2] = obj[i]!;
                  sp--;
                  pc++;
                  continue;
                }
              }
              throw indexError(obj.length, idx, "string");
            }
            throw notIndexable(obj);
          }
          case 21: { // SET_INDEX
            const val = stack[sp - 1]!;
            const idx = stack[sp - 2]!;
            const obj = stack[sp - 3]!;
            if (obj instanceof RList) {
              const items = obj.items;
              if (typeof idx === "number") {
                const i = idx < 0 ? idx + items.length : idx;
                if ((i | 0) === i && i >= 0 && i < items.length) {
                  items[i] = val;
                  sp -= 3;
                  pc++;
                  continue;
                }
              }
              throw indexError(items.length, idx, "list");
            }
            if (obj instanceof RMap) {
              if (typeof idx !== "string") throw mapKeyType(idx);
              if (!obj.entries.has(idx)) {
                if (idx.length > MAX_KEY_LENGTH) throw keyTooLong(idx.length, MAX_KEY_LENGTH);
                f0 = fuel + 1;
                this.#sp = sp;
                this.#fuel = fuel;
                ext = true;
                if (!this.#reserve(SIZE.MAP_ENTRY + stringSize(idx.length), true)) {
                  fuel = f0;
                  exit = EXIT_FUEL;
                  break dispatch;
                }
                fuel = this.#fuel;
                ext = false;
              }
              obj.entries.set(idx, val);
              sp -= 3;
              pc++;
              continue;
            }
            if (typeof obj === "string") throw immutableString();
            throw notIndexable(obj);
          }
          case 22: { // GET_FIELD
            const obj = stack[sp - 1]!;
            const key = consts[code[pc + 1]!] as string;
            if (obj instanceof RMap) {
              const v = obj.entries.get(key);
              if (v === undefined) throw keyError(obj, key);
              stack[sp - 1] = v;
              pc += 2;
              continue;
            }
            throw fieldError(obj, key);
          }
          case 23: { // SET_FIELD
            const val = stack[sp - 1]!;
            const obj = stack[sp - 2]!;
            const key = consts[code[pc + 1]!] as string;
            if (!(obj instanceof RMap)) throw fieldError(obj, key);
            if (!obj.entries.has(key)) {
              f0 = fuel + 1;
              this.#sp = sp;
              this.#fuel = fuel;
              ext = true;
              if (!this.#reserve(SIZE.MAP_ENTRY + stringSize(key.length), true)) {
                fuel = f0;
                exit = EXIT_FUEL;
                break dispatch;
              }
              fuel = this.#fuel;
              ext = false;
            }
            obj.entries.set(key, val);
            sp -= 2;
            pc += 2;
            continue;
          }
          case 24: { // CALL_BUILTIN
            const def = BUILTINS[code[pc + 1]!]!;
            const argc = code[pc + 2]!;
            f0 = fuel + 1;
            if (weighted) {
              if (fuel < COSTS.BUILTIN) {
                this.#short = COSTS.BUILTIN - fuel;
                fuel = f0;
                exit = EXIT_FUEL;
                break dispatch;
              }
              fuel -= COSTS.BUILTIN;
            }
            const a0 = argc > 0 ? stack[sp - argc]! : null;
            const a1 = argc > 1 ? stack[sp - argc + 1]! : null;
            const a2 = argc > 2 ? stack[sp - argc + 2]! : null;
            this.#sp = sp;
            this.#fuel = fuel;
            ext = true;
            let r: Value;
            try {
              r = def.call(this.#ctx, argc, a0, a1, a2);
            } catch (e) {
              if (e === NEED_FUEL) {
                fuel = f0;
                exit = EXIT_FUEL;
                break dispatch;
              }
              throw e;
            }
            fuel = this.#fuel;
            ext = false;
            sp -= argc;
            stack[sp++] = r;
            pc += 3;
            continue;
          }
          case 25: { // RANGE_NEXT
            const h = base + code[pc + 1]!;
            const c = stack[h] as number;
            if (c < (stack[h + 1] as number)) {
              stack[base + code[pc + 2]!] = c;
              stack[h] = c + 1;
              pc += 4;
            } else {
              pc = code[pc + 3]!;
            }
            continue;
          }
          case 26: { // ITER_NEXT
            const h = base + code[pc + 1]!;
            const seq = stack[h]!;
            const i = stack[h + 1] as number;
            if (seq instanceof RList) {
              if (i < seq.items.length) {
                stack[base + code[pc + 2]!] = seq.items[i]!;
                stack[h + 1] = i + 1;
                pc += 4;
              } else {
                pc = code[pc + 3]!;
              }
              continue;
            }
            const s = seq as string;
            if (i < s.length) {
              f0 = fuel + 1;
              this.#sp = sp;
              this.#fuel = fuel;
              ext = true;
              if (!this.#reserve(stringSize(1), true)) {
                fuel = f0;
                exit = EXIT_FUEL;
                break dispatch;
              }
              fuel = this.#fuel;
              ext = false;
              stack[base + code[pc + 2]!] = s[i]!;
              stack[h + 1] = i + 1;
              pc += 4;
            } else {
              pc = code[pc + 3]!;
            }
            continue;
          }
          case 27: // POP
            sp--;
            pc++;
            continue;
          case 28: // NIL
            stack[sp++] = null;
            pc++;
            continue;
          case 29: // TRUE
            stack[sp++] = true;
            pc++;
            continue;
          case 30: // FALSE
            stack[sp++] = false;
            pc++;
            continue;
          case 31: { // NEG
            const v = stack[sp - 1]!;
            if (typeof v !== "number") throw negError(v);
            stack[sp - 1] = -v;
            pc++;
            continue;
          }
          case 32: { // NOT
            const v = stack[sp - 1];
            stack[sp - 1] = v === null || v === false;
            pc++;
            continue;
          }
          case 33: { // AND
            const v = stack[sp - 1];
            if (v === null || v === false) pc = code[pc + 1]!;
            else {
              sp--;
              pc += 2;
            }
            continue;
          }
          case 34: { // OR
            const v = stack[sp - 1];
            if (v !== null && v !== false) pc = code[pc + 1]!;
            else {
              sp--;
              pc += 2;
            }
            continue;
          }
          case 35: // GET_CAPTURE
            stack[sp++] = captures[code[pc + 1]!]!;
            pc += 2;
            continue;
          case 36: // GET_SELF
            stack[sp++] = frame.closure;
            pc++;
            continue;
          case 37: { // CLOSURE
            const p = protos[code[pc + 1]!]!;
            const srcs = p.captures;
            const n = srcs.length;
            f0 = fuel + 1;
            this.#sp = sp;
            this.#fuel = fuel;
            ext = true;
            if (!this.#reserve(closureSize(n), true)) {
              fuel = f0;
              exit = EXIT_FUEL;
              break dispatch;
            }
            fuel = this.#fuel;
            ext = false;
            const caps: Value[] = n === 0 ? NO_CAPTURES : new Array<Value>(n);
            for (let i = 0; i < n; i++) {
              const s = srcs[i]!;
              caps[i] = s.from === "local" ? stack[base + s.slot]! : s.from === "capture" ? captures[s.index]! : frame.closure;
            }
            stack[sp++] = new RClosure(p, caps);
            pc += 2;
            continue;
          }
          case 38: { // LIST
            const n = code[pc + 1]!;
            f0 = fuel + 1;
            if (weighted) {
              const extra = itemCost(n);
              if (fuel < extra) {
                this.#short = extra - fuel;
                fuel = f0;
                exit = EXIT_FUEL;
                break dispatch;
              }
              fuel -= extra;
            }
            this.#sp = sp;
            this.#fuel = fuel;
            ext = true;
            if (!this.#reserve(listSize(n), true)) {
              fuel = f0;
              exit = EXIT_FUEL;
              break dispatch;
            }
            fuel = this.#fuel;
            ext = false;
            const items = stack.slice(sp - n, sp);
            sp -= n;
            stack[sp++] = new RList(items);
            pc += 2;
            continue;
          }
          case 39: { // MAP
            const keys = this.#keyLists[code[pc + 1]!]!;
            const n = keys.length;
            f0 = fuel + 1;
            if (weighted) {
              const extra = itemCost(n);
              if (fuel < extra) {
                this.#short = extra - fuel;
                fuel = f0;
                exit = EXIT_FUEL;
                break dispatch;
              }
              fuel -= extra;
            }
            this.#sp = sp;
            this.#fuel = fuel;
            ext = true;
            if (!this.#reserve(mapSize(n), true)) {
              fuel = f0;
              exit = EXIT_FUEL;
              break dispatch;
            }
            fuel = this.#fuel;
            ext = false;
            const entries = new Map<string, Value>();
            for (let i = 0; i < n; i++) entries.set(keys[i]!, stack[sp - n + i]!);
            sp -= n;
            stack[sp++] = new RMap(entries);
            pc += 2;
            continue;
          }
          case 40: { // CALL_HOST
            const cap = this.#caps[code[pc + 1]!]!;
            const argc = code[pc + 2]!;
            if (argc < cap.min || argc > cap.max) throw hostArityError(cap.name, cap.min, cap.max, argc);
            const what = `\`${cap.name}\``;
            // Copy the arguments out first (no side effects), then pay for the call and the copying before
            // the host runs. If the fuel is short, the copies are dropped and the call is not started. In the
            // weighted model the copying stops once its own cost passes stopAt(fuel left) (D-021), so a call the
            // fuel cannot cover pauses after a bounded amount of copying, needing at least the cost reached.
            // A copy that is refused (a function, a cycle, a value too big) keeps the copying done charged,
            // so the fuel reported for the error is the budget that reproduces it (D-015); when the fuel left
            // cannot pay for that copying, the instruction pauses instead. A pause records only the copying
            // reached as its shortfall: a lower bound whether the copy would end in the call or a refusal.
            const args: HostValue[] = new Array<HostValue>(argc);
            const meter = { work: 0, max: weighted ? stopAt(fuel) * COSTS.ITEMS_PER_UNIT : Infinity };
            try {
              for (let i = 0; i < argc; i++) args[i] = toHostCounted(stack[sp - argc + i]!, this.#boundary, what, meter);
            } catch (e) {
              if (e === NEED_FUEL || (weighted && itemCost(meter.work) > fuel)) {
                this.#short = itemCost(meter.work) - fuel;
                fuel += 1;
                exit = EXIT_FUEL;
                break dispatch;
              }
              if (weighted) fuel -= itemCost(meter.work);
              throw e;
            }
            const work = meter.work;
            if (weighted) {
              const extra = cap.cost - 1 + itemCost(work);
              if (fuel < extra) {
                this.#short = extra - fuel;
                fuel += 1;
                exit = EXIT_FUEL;
                break dispatch;
              }
              fuel -= extra;
            }
            this.#sp = sp;
            this.#fuel = fuel;
            ext = true;
            frame.pc = pc;
            this.#frameCount = frameCount;
            let raw: unknown;
            try {
              raw = cap.fn(...args);
            } catch (err) {
              throw new ScriptPanic("host", `${what} failed: ${hostErrorMessage(err)}`);
            }
            const conv = fromHost(raw, this.#boundary, what);
            this.#reserve(conv.bytes, false);
            // The host may have added fuel while it ran (addFuel from inside a capability).
            fuel = this.#fuel;
            ext = false;
            sp -= argc;
            stack[sp++] = conv.value;
            pc += 3;
            continue;
          }
          case 41: { // RETURN_NIL
            frameCount--;
            if (frameCount === 0) {
              this.#result = null;
              exit = EXIT_DONE;
              break dispatch;
            }
            sp = base - 1;
            stack[sp++] = null;
            frame = frames[frameCount - 1]!;
            code = frame.proto.code;
            captures = frame.closure !== null ? frame.closure.captures : NO_CAPTURES;
            base = frame.base;
            pc = frame.pc;
            continue;
          }
          case 42: { // RANGE_INIT
            const to = stack[sp - 1]!;
            const from = stack[sp - 2]!;
            if (typeof from !== "number" || typeof to !== "number") throw rangeTypeError(from, to);
            const h = base + code[pc + 1]!;
            stack[h] = from;
            stack[h + 1] = to;
            sp -= 2;
            pc += 2;
            continue;
          }
          case 43: { // ITER_INIT
            const v = stack[sp - 1]!;
            const h = base + code[pc + 1]!;
            if (v instanceof RList || typeof v === "string") {
              stack[h] = v;
            } else if (v instanceof RMap) {
              const n = v.entries.size;
              f0 = fuel + 1;
              if (weighted) {
                const extra = itemCost(n);
                if (fuel < extra) {
                  this.#short = extra - fuel;
                  fuel = f0;
                  exit = EXIT_FUEL;
                  break dispatch;
                }
                fuel -= extra;
              }
              this.#sp = sp;
              this.#fuel = fuel;
              ext = true;
              if (!this.#reserve(listSize(n), true)) {
                fuel = f0;
                exit = EXIT_FUEL;
                break dispatch;
              }
              fuel = this.#fuel;
              ext = false;
              stack[h] = new RList([...v.entries.keys()]);
            } else {
              throw iterTypeError(v);
            }
            stack[h + 1] = 0;
            sp--;
            pc += 2;
            continue;
          }
          case 44: // DUP
            stack[sp] = stack[sp - 1]!;
            sp++;
            pc++;
            continue;
          case 45: // DUP2
            stack[sp] = stack[sp - 2]!;
            stack[sp + 1] = stack[sp - 1]!;
            sp += 2;
            pc++;
            continue;
          case 46: // LINE
            fuel += 1;
            if (this.#debugging) {
              if (this.#skipLine) this.#skipLine = false;
              else if (this.#shouldPause(code[pc + 1]!, frameCount, frame, pc)) {
                exit = EXIT_PAUSE;
                break dispatch;
              }
            }
            pc += 2;
            continue;
          default:
            throw new Error(`unknown opcode ${code[pc]} at ${pc}`);
        }
      }
    } catch (e) {
      frame.pc = pc;
      this.#frameCount = frameCount;
      this.#sp = sp;
      if (!ext) this.#fuel = fuel;
      throw e;
    }
    frame.pc = pc;
    this.#frameCount = frameCount;
    this.#sp = sp;
    this.#fuel = fuel;
    return exit;
  }
}
