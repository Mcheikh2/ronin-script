/**
 * Ronin Script: a small scripting language that is safe to embed.
 *
 * ```ts
 * import { compile, VM } from "ronin-script";
 * const c = compile("use print\nprint(\"hi\")");
 * if (!c.ok) throw new Error(c.diagnostics[0].message);
 * const vm = new VM(c.program, { fuel: 10_000, capabilities: { print: { fn: (s) => console.log(s) } } });
 * vm.run();
 * ```
 */
import type { Script } from "./ast.ts";
import { CodegenLimit, DEFAULT_CODEGEN_OPTIONS, generate } from "./compiler.ts";
import { type Diagnostic } from "./diagnostics.ts";
import { DEFAULT_PARSE_LIMITS, parse, type ParseLimits } from "./parser.ts";
import type { GlobalInfo, ImportInfo, Program } from "./program.ts";
import { DEFAULT_RESOLVE_LIMITS, resolve, type ResolveLimits } from "./resolver.ts";
import { SourceFile } from "./span.ts";

export type CompileLimits = ParseLimits & ResolveLimits;

export const DEFAULT_COMPILE_LIMITS: CompileLimits = { ...DEFAULT_PARSE_LIMITS, ...DEFAULT_RESOLVE_LIMITS };

export interface CompileOptions {
  /** Name used in messages, such as `robot.ronin`. Default `script`. */
  readonly name?: string;
  /** Add LINE instructions so the debugger can stop at statements. Default false. */
  readonly debug?: boolean;
  readonly limits?: Partial<CompileLimits>;
}

export type CompileResult =
  | { readonly ok: true; readonly program: Program }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[]; readonly source: SourceFile };

/** A parsed and resolved script: what the tree-walking interpreter runs. */
export interface Analysis {
  readonly source: SourceFile;
  readonly script: Script;
  readonly globals: readonly GlobalInfo[];
  readonly imports: readonly ImportInfo[];
}

export type AnalysisResult =
  | ({ readonly ok: true } & Analysis)
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[]; readonly source: SourceFile };

/** Lex, parse and resolve. Never throws for any input text. */
export function analyze(text: string, options: CompileOptions = {}): AnalysisResult {
  const source = new SourceFile(options.name ?? "script", text);
  const limits: CompileLimits = { ...DEFAULT_COMPILE_LIMITS, ...options.limits };
  const parsed = parse(source, limits);
  if (!parsed.ok) return { ok: false, diagnostics: [parsed.diagnostic], source };
  const resolved = resolve(parsed.script, source, limits);
  if (!resolved.ok) return { ok: false, diagnostics: resolved.diagnostics, source };
  return { ok: true, source, script: parsed.script, globals: resolved.globals, imports: resolved.imports };
}

/** Compile source text to a program for the VM. Never throws for any input text. */
export function compile(text: string, options: CompileOptions = {}): CompileResult {
  const a = analyze(text, options);
  if (!a.ok) return a;
  try {
    const program = generate(a.script, a.source, a.globals, a.imports, { ...DEFAULT_CODEGEN_OPTIONS, debug: options.debug ?? false });
    return { ok: true, program };
  } catch (e) {
    if (e instanceof CodegenLimit) {
      return { ok: false, source: a.source, diagnostics: [{ phase: "resolve", code: "program-too-large", message: e.message, span: e.span }] };
    }
    throw e;
  }
}

export { BUILTINS, type BuiltinDef } from "./builtins.ts";
export { disassemble } from "./disasm.ts";
export {
  CompileError, type Diagnostic, type ErrorKind, formatDiagnostic, formatRuntimeError, type Note, type Phase,
  type RuntimeError, type TraceFrame,
} from "./diagnostics.ts";
export { type Capabilities, type Capability, fromHost, type HostValue, LinkError, toHost } from "./host.ts";
export { SIZE } from "./memory.ts";
export { Op, OP_NAMES } from "./opcodes.ts";
export type { FunctionProto, GlobalInfo, ImportInfo, LocalRange, Program } from "./program.ts";
export { SourceFile, type Span } from "./span.ts";
export { TreeWalker, type TreeWalkOptions } from "./treewalk.ts";
export { display, formatNumber, type TypeName, typeName, type Value } from "./values.ts";
export {
  COSTS, type CostModel, type FrameView, type MemoryStats, type PauseInfo, type RunResult, type RunStatus, type Snapshot,
  type StepKind, type VariableView, VM, type VMOptions, type VMState,
} from "./vm.ts";
