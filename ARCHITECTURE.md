# Architecture

Ronin Script is a library (`src/`) with two engines for one language, a browser playground
(`playground/`) and experiment scripts (`experiments/`) that produce `docs/RESULTS.md`.

```mermaid
flowchart LR
  SRC[source text] --> LEX[lexer.ts<br/>tokens + spans,<br/>implicit semicolons]
  LEX --> PAR[parser.ts<br/>Pratt parser]
  PAR --> AST[(AST)]
  AST --> RES[resolver.ts<br/>scopes, slots, captures,<br/>imports, diagnostics]
  RES --> COMP[compiler.ts<br/>bytecode + line table<br/>+ local ranges]
  RES --> TW[treewalk.ts<br/>baseline interpreter]
  COMP --> PROG[(Program<br/>protos, constants,<br/>imports)]
  PROG --> VM[vm.ts<br/>stack VM: fuel, memory,<br/>calls, debugger]
  HOST[host capabilities] -- link check --> VM
  VM -- converted copies --> HOST
  VM --> RESULT[RunResult<br/>done / out_of_fuel /<br/>paused / error]
```

## Modules

| File | Role |
|---|---|
| `src/span.ts` | `SourceFile` (text, line starts) and `Span` (UTF-16 offsets, end exclusive). Line and column are computed only when a message needs them. |
| `src/diagnostics.ts` | `Diagnostic` (kind, message, span, hint, notes) and the code-frame renderer used for compile, link and runtime errors. |
| `src/lexer.ts` | Hand-written, linear-time lexer. Inserts an implicit `;` at a line end after a token that can end a statement (Go's rule), except inside `( )` and `[ ]`. |
| `src/ast.ts` | AST node types. The resolver annotates nodes in place (`ref`, `slot`, `captures`). |
| `src/parser.ts` | Recursive-descent statements and a Pratt (top-down operator precedence) expression parser. Limits nesting depth and tree depth so no later pass can overflow the host stack. |
| `src/resolver.ts` | Scopes, local slots, globals, captures, `use` imports, built-in calls; "did you mean" suggestions; the rule that captured locals are never reassigned. Shared by both engines, so they accept exactly the same programs. |
| `src/opcodes.ts` | Opcode numbers, operand counts and names. |
| `src/program.ts` | The compiled `Program`: function prototypes, constants, globals, imports, local ranges. |
| `src/compiler.ts` | Emits bytecode per function (`Int32Array`), a constant pool, a span per instruction, local-variable ranges for the debugger, and the maximum operand-stack depth. With `debug: true` it adds a `LINE` instruction at every statement start. |
| `src/values.ts` | Value representation: `null`, `boolean`, `number`, `string` are JavaScript primitives; `RList`, `RMap` and `RClosure` are classes. Formatting, equality, type names. |
| `src/memory.ts` | The deterministic size model and the reachability walk (strings over 12 characters count once per reference, D-020). |
| `src/costs.ts` | The weighted cost model: the extra fuel for work that grows with the data, and `stopAt`, the point where work that cannot be priced first stops (D-021). |
| `src/rng.ts` | xoshiro128\*\* seeded by splitmix32, for `rand`. |
| `src/errors.ts` | Runtime error messages shared by both engines, so the differential tests can compare them. |
| `src/builtins.ts` | Pure built-in functions with a cost function that is evaluated before the call (`str` and `split` also count as they work, D-021), and `Finder`, the linear string search used for needles over 250 characters (D-022). |
| `src/host.ts` | Capability definitions and the conversion of values between the script and the host: copies out are counted so the engines can charge them (D-021); a Promise or a map key over 4,096 characters coming in is refused (D-023, D-024). |
| `src/vm.ts` | The interpreter loop, fuel, frames, errors with stack traces, and the debugger (breakpoints, step, inspect). |
| `src/treewalk.ts` | A tree-walking interpreter of the same resolved AST: the measured baseline and the differential oracle. |
| `src/disasm.ts` | Bytecode listing for the playground and for tests. |
| `src/index.ts` | Public API: `compile`, `analyze`, `VM`, `TreeWalker`, `formatDiagnostic`, `formatRuntimeError`, `disassemble`, types. |

Outside the library:

| Path | Role |
|---|---|
| `playground/app.ts`, `index.html`, `style.css` | The browser workbench. It runs the VM in the page, at most 250,000 units of fuel per animation frame. |
| `playground/server.ts` | Static server for `dist/` on 127.0.0.1 only: Host check, GET and HEAD only, no dotfiles or traversal, strict Content-Security-Policy. A file that fails while it is read ends that reply only, not the server. |
| `experiments/` | Experiments A to G and `run-all.ts`, which writes `results/results.json`, `docs/RESULTS.md` and `docs/charts/`. |
| `tests/support/generator.ts` | Seeded random program generator with a hostility setting, used by the fuzz, differential and exactness checks. |
| `scripts/build.ts`, `scripts/release.ts` | Build `dist/` (library as JavaScript, playground site with fonts and licences); write release archives with checksums. |

## Key decisions

1. **One front end, two engines.** The tree-walker evaluates the same resolved AST that the compiler
   reads, so differences between the engines can only come from code generation or the VM. Random
   programs are run on both and compared.
2. **Fuel is atomic per instruction.** Before an instruction changes anything it checks that the remaining
   fuel covers its whole cost (base cost plus work-dependent cost: string length, list size, memory walk).
   If not, the VM stops *before* the instruction with status `out_of_fuel`; adding fuel and calling `run()`
   resumes exactly there. Fuel used therefore never exceeds the budget, and running in slices gives the
   same result as one run. Two refinements keep this exact and cheap: a paused instruction records how
   much fuel it lacked, so a resume with less returns at once instead of redoing its checks (D-014); and
   fuel charged inside a built-in, a memory reservation or a host call stays charged if the instruction
   then fails, so the fuel reported for an error is exactly the budget that reproduces it (D-015).
   The weighted cost model (`src/costs.ts`) prices work that grows with the data; the flat model charges
   one unit per instruction. Three operations learn their size only while they work (`str`, `split`,
   copies of a capability's arguments): in the weighted model they stop at twice the fuel left and pause
   the instruction as if it had been refused, needing at least the cost reached (D-021).
3. **Memory is a model, accounted deterministically.** Each list, map, closure and string created at run
   time has a fixed size in the model. Allocations add to `allocSince`. Only when `live + allocSince`
   would pass the limit does the VM walk everything reachable from the stack and globals (iteratively,
   with an epoch mark, so cycles and depth do not matter) to get the exact reachable size; a string over
   12 characters counts once for every slot that holds it, a shorter one once per distinct value. The script
   fails with `out_of_memory` exactly when reachable size plus the new allocation exceeds the limit. In
   the weighted cost model the walk is charged as fuel, with the bound checked before walking.
4. **Capabilities are imports.** `use print, move` declares the host functions a script calls. The compiled
   program lists them; creating a VM fails with a link error if the host does not grant one. Built-ins
   and capabilities can only be called directly, never stored, so a script cannot smuggle a host function
   anywhere. Values cross the boundary as converted copies (no shared objects, no prototypes, no
   functions, no cycles, no Promises, bounded size).
5. **Closures capture values.** A function captures the current value of the outer locals it uses. To
   keep that unsurprising, the compiler rejects any assignment to a captured local; shared mutable state
   lives in lists, maps or top-level variables. This removes upvalue closing from the VM.
6. **The VM never recurses on the host stack.** Calls push frames on explicit arrays, so script recursion is
   limited by `maxCallDepth`, not by JavaScript's stack. The parser limits nesting so the recursive
   compiler and resolver are bounded too.
7. **Deterministic by construction.** No clock, no host randomness (a seeded xoshiro128\*\* generator
   backs `rand`), maps iterate in insertion order, numbers are IEEE doubles with only exactly specified
   operations (`+ - * / %`, `floor`, `sqrt` and friends; no `sin`/`cos` in the core), and number-to-text
   follows ECMAScript's exact algorithm.
8. **The debugger costs nothing when unused.** Debug builds add `LINE` instructions at statement starts;
   `LINE` costs zero fuel, so a debug build uses the same fuel and gives the same output as a release
   build. Breakpoints, step into/over/out and pausing all happen at `LINE`.
9. **Opcode dispatch uses literal `case` labels** (`case 7: // ADD`). In a micro-benchmark here they ran
   about 14% faster by median than `case Op.ADD:` (355 against 312 million operations per second;
   docs/DECISIONS.md, D-003). A unit test checks every label against the opcode table.

## Data flow of one run

1. `compile(source, options)` lexes, parses, resolves and compiles, or returns diagnostics.
2. `new VM(program, { capabilities, fuel, memoryLimit, seed })` links the imports.
3. `vm.run()` executes the top level. It returns `done`, `out_of_fuel` (resumable), `paused` (debugger)
   or `error` (with kind, message, span and stack trace).
4. After the top level is done, `vm.call("tick", args)` runs any top-level function: the pattern for
   per-frame agent logic with a fuel budget per tick.
