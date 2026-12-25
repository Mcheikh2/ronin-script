import type { CaptureSource } from "./ast.ts";
import type { SourceFile, Span } from "./span.ts";
import type { Callable, Value } from "./values.ts";

/** Where a local variable is visible in a function's bytecode, for the debugger. */
export interface LocalRange {
  readonly name: string;
  readonly slot: number;
  /** First instruction at which the variable holds its value. */
  readonly startPc: number;
  /** First instruction after its scope ends. */
  readonly endPc: number;
}

/** One compiled function. */
export interface FunctionProto extends Callable {
  readonly index: number;
  /** `<main>` for the top level, the declared name, or `null` for an anonymous function. */
  readonly name: string | null;
  readonly arity: number;
  /** Parameters plus locals plus hidden loop slots. */
  readonly frameSize: number;
  /** Upper bound of operand-stack slots used above the frame. */
  readonly maxStack: number;
  readonly code: Int32Array;
  /** Source span of the instruction starting at each offset (other offsets hold -1). */
  readonly spanStart: Int32Array;
  readonly spanEnd: Int32Array;
  readonly captures: readonly CaptureSource[];
  readonly captureNames: readonly string[];
  readonly locals: readonly LocalRange[];
  readonly span: Span;
}

export interface GlobalInfo {
  readonly name: string;
  readonly kind: "let" | "fn";
  readonly span: Span;
}

export interface ImportInfo {
  readonly name: string;
  /** Where the script declared it with `use`. */
  readonly span: Span;
}

/** A compiled script, ready to be linked into a VM. Immutable; one program can back many VMs. */
export interface Program {
  readonly source: SourceFile;
  /** `protos[0]` is the top level. */
  readonly protos: readonly FunctionProto[];
  readonly constants: readonly Value[];
  /** Key lists of map literals, referenced by the MAP instruction. */
  readonly keyLists: readonly (readonly string[])[];
  readonly globals: readonly GlobalInfo[];
  /** Host capabilities the script declared with `use`, in declaration order. */
  readonly imports: readonly ImportInfo[];
  /** True when compiled with LINE instructions for the debugger. */
  readonly debug: boolean;
  /** Every string constant, so the memory walk can skip them (they belong to the program). */
  readonly stringConstants: ReadonlySet<string>;
}
