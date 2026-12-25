import { analyze, compile, formatDiagnostic, type Capabilities, type CompileOptions, type Program, type RunResult, TreeWalker, type TreeWalkOptions, VM, type VMOptions } from "../../src/index.ts";
import { fromHost } from "../../src/host.ts";
import { display } from "../../src/values.ts";

export interface Outcome {
  readonly result: RunResult;
  readonly out: string[];
}

/** Capabilities used by tests: `print` records lines; `sense` returns plain data. */
export function testCapabilities(out: string[]): Capabilities {
  return {
    print: {
      fn: (...args) => {
        out.push(args.map((a) => formatHost(a)).join(" "));
        return null;
      },
      cost: 2,
    },
    sense: {
      fn: (x) => ({ input: typeof x === "object" && x !== null ? (Array.isArray(x) ? "list" : "map") : String(x), ok: true, items: [1, 2] }),
      arity: 1,
      cost: 5,
    },
  };
}

const FORMAT_LIMITS = { maxDepth: 64, maxBytes: 1 << 26, maxStringLength: 1 << 20 };

/** Text of host data, exactly as the script's own `str()` would show it (strings at top level unquoted). */
export function formatHost(v: unknown): string {
  return display(fromHost(v, FORMAT_LIMITS, "the test").value, 1 << 22);
}

export function compileOk(src: string, options: CompileOptions = {}): Program {
  const c = compile(src, options);
  if (!c.ok) throw new Error(c.diagnostics.map((d) => formatDiagnostic(c.source, d)).join("\n"));
  return c.program;
}

export function runVM(src: string, options: VMOptions = {}, compileOptions: CompileOptions = {}): Outcome {
  const out: string[] = [];
  const vm = new VM(compileOk(src, compileOptions), { capabilities: testCapabilities(out), ...options });
  return { result: vm.run(), out };
}

export function runTree(src: string, options: TreeWalkOptions = {}): Outcome {
  const a = analyze(src);
  if (!a.ok) throw new Error(a.diagnostics.map((d) => formatDiagnostic(a.source, d)).join("\n"));
  const out: string[] = [];
  const tw = new TreeWalker(a, { capabilities: testCapabilities(out), ...options });
  return { result: tw.run(), out };
}

/** Run a script and return what it printed; fails on any status but `done`. */
export function printed(src: string, options: VMOptions = {}): string[] {
  const { result, out } = runVM(src, options);
  if (result.status !== "done") {
    throw new Error(`expected done, got ${result.status}: ${result.error ? result.error.message : ""}`);
  }
  return out;
}
