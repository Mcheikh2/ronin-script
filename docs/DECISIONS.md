# Decisions

Each entry: what was decided, why, and what it costs. Numbers quoted here were measured on the machine
described in [RESULTS.md](RESULTS.md) (AMD Ryzen 9 7900X, Windows 11, Node v24.21.0) unless the entry says
otherwise.

## D-001 TypeScript run directly by Node, no bundler, no runtime dependencies

**Decision.** The library, tests, experiments and playground server are TypeScript files that Node 24 runs
directly (type stripping). Only erasable syntax is used (no enums, no parameter properties, no namespaces),
and imports name `.ts` files. `tsc` (TypeScript 7.1.2, the native compiler) type-checks everything and
builds `dist/` with `rewriteRelativeImportExtensions`, so the published JavaScript imports `.js` files.
The library has no runtime dependencies.

**Why.** No build step between an edit and a test run; the browser playground loads the same compiled
modules as Node; nothing third-party runs inside the sandbox.

**Cost.** Requires a Node with type stripping on by default (22.18 or newer; only 24.21.0 was tested).
`--jitless` cannot run `.ts` files, because Node's TypeScript support needs WebAssembly (see D-015).

## D-002 A small dynamic language with familiar syntax

**Decision.** Curly braces, `let`, `fn`, `if`/`else`, `while`, `for x in ...`, lists, maps, closures,
`and`/`or`/`not`. Semicolons are inserted at line ends as in Go. Only `nil` and `false` are false.
No classes, no exceptions, no modules, no coroutines.

**Why.** The audience writes game mods and agent logic. Familiar syntax keeps the first script short; a
small surface keeps every feature testable on two engines.

**Cost.** No error handling inside scripts: a runtime error ends the run and goes to the host.

## D-003 Opcode dispatch with number literals in `case` labels

**Decision.** The VM's `switch` uses `case 7: // ADD`, not `case Op.ADD:`. A unit test
(`tests/opcodes.test.ts`) reads the VM source and checks that every label matches the opcode table.

**Why.** In a micro-benchmark ([experiments/micro/dispatch.ts](../experiments/micro/dispatch.ts)) three
copies of one small stack machine ran the same 20,000,000-iteration loop, 7 interleaved rounds each.
Run on 2026-12-25 (Node v24.21.0):

```
object-property cases  median 312.2 M ops/s  (min 216.3, max 324.5)
module const cases     median 318.6 M ops/s  (min 222.4, max 331.4)
literal cases          median 355.2 M ops/s  (min 264.5, max 383.0)
```

Literal labels were about 14% faster by median. An earlier, unrecorded run of the first version of the
script gave a larger gap; the figure above is the one kept.

**Cost.** Labels are numbers in the source; the test above stops them drifting from the table.

## D-004 Fuel is checked before each instruction, for its whole cost

**Decision.** An instruction first computes its whole cost (one unit plus any size-dependent part) and
compares it with the fuel left. If the fuel is short it changes nothing, the program counter stays on it,
and the run returns `out_of_fuel`. `addFuel` or `setFuel` and `run()` resume exactly there.

**Why.** Fuel used can never exceed the budget, and a run cut into slices gives the same result as one run
(measured: 3,133 of 3,133 sliced runs identical, RESULTS.md section 2).

**Cost.** Every size-dependent operation needs its cost before it starts, which shapes the built-ins (they
compute their cost from their arguments first).

## D-005 A weighted cost model by default, calibrated by measurement

**Decision.** Besides one unit per instruction, the default model charges for data-dependent work: a call
2, a built-in 1, one unit per 16 characters built, per 128 characters compared or searched, per 2 items
copied, per 16 slots shifted, 4 per object made by `split` or `str`, 2 per comparison in `sort`, and 10 per
host call unless the host sets another cost ([src/costs.ts](../src/costs.ts)). The flat model (one unit per
instruction, host calls included) stays available as `costModel: "flat"`.

**Why.** A budget counted in instructions is not a time budget: under the flat model one `split` of a long
string cost 150,125 ns per unit against a median of 26.7 ns. Under the weighted model the worst program
measured took 26.1 ns per unit, 3.1x the median (RESULTS.md section 3).

**Cost.** The divisors were tuned on this machine, partly on the programs used to evaluate them; the
validation set of 164 programs not used for tuning shows a spread of 4.1x. Host calls are the weak point:
a host that declares 1 unit for an expensive function lets a script stretch its budget.

## D-006 Memory is a deterministic model, measured by a reachability walk

**Decision.** Values have fixed model sizes (string 16 + 2 per character, list 32 + 8 per slot, map
64 + 40 per entry, closure 32 + 8 per capture, numbers and the like 8 in their slot). Allocations are added
up; only when the total would pass the limit does the VM walk everything reachable from the stack and the
globals, iteratively and with an epoch mark, to get the exact reachable size. The script fails with
`out_of_memory` when reachable size plus the new allocation exceeds the limit.

**Why.** A heap reading from V8 differs between machines, versions and moments; a model does not. Cycles
and deep nesting cannot fool an iterative walk with marks.

**Cost.** The model is not V8's heap: it was between 0.30x and 3.39x of V8's measured bytes per value
(RESULTS.md section 4).

## D-007 A heap walk is charged its worst case before it starts

**Decision.** In the weighted model a walk costs `ceil((stack slots + globals + (live + allocated) / 8) /
16)` units, charged before walking. That bound is never below the work the walk can do (every object the
walk visits occupies at least 8 model bytes).

**Why.** Charging what the walk found would make the charge depend on the walk's result after the fact,
and a script with too little fuel could not be stopped before the work.

**Cost.** Walks are slightly over-charged.

## D-008 Capabilities are imports: declared, linked, called directly, never stored

**Decision.** A script lists the host functions it uses (`use sense, act`). The compiled program records
them; `new VM` throws a `LinkError` with a diagnostic if the host did not grant one. Built-ins and
capabilities can be called but not stored in variables, lists or maps. Arguments and results cross the
boundary as fresh copies with limits on depth, size and string length; functions and cycles are refused,
and a key named `__proto__` becomes an ordinary property.

**Why.** Authority is visible in the source, checked before anything runs, and cannot be passed around
inside the script. No host object, prototype or function ever enters the VM.

**Cost.** Copying costs time (measured: 74 ns for a call with no arguments, 579 ns for a call that returns
a map of three fields, RESULTS.md section 3).

## D-009 Closures capture values; a captured local cannot be reassigned

**Decision.** A closure copies the current values of the outer locals it uses. The resolver rejects any
assignment to a local after a closure captured it, and any assignment to an outer local from inside a
closure. Shared mutable state lives in lists, maps or top-level variables.

**Why.** No upvalue closing in the VM, and no surprise when a closure sees an old value. Loop variables
are fresh per iteration, so `for i in 0..3 { push(fs, fn() { return i }) }` captures 0, 1 and 2.

**Cost.** Counters written as `let n = 0; return fn() { n += 1 }` are refused with a hint; they use a map
(`let state = {n: 0}`) instead.

## D-010 Deterministic by construction

**Decision.** No clock, no host randomness: `rand` is xoshiro128\*\* (Blackman and Vigna) seeded through
splitmix32 from `VMOptions.seed`, using only 32-bit integer operations. Maps iterate in insertion order.
The math built-ins are the exactly specified ones (`floor`, `ceil`, `round`, `abs`, `min`, `max`, `clamp`,
and `sqrt`, which IEEE 754 rounds correctly); there is no `sin` or `cos`, because JavaScript does not
specify their results exactly. Numbers become text by ECMAScript's shortest round-trip rule.

**Why.** Replays, lockstep multiplayer and tests need the same output for the same script and seed.

**Cost.** Scripts that need trigonometry must get it from the host or approximate it themselves.
Determinism was measured across 4 Node processes and V8 settings on one machine only (RESULTS.md
section 7).

## D-011 The debugger lives in the VM and costs nothing when unused

**Decision.** Programs compiled with `debug: true` carry a `LINE` instruction at every statement start.
`LINE` costs no fuel. Breakpoints, step into, over and out all stop at `LINE`; `inspect()` reads frames,
locals (by their live ranges) and captures without changing anything.

**Why.** A debug build spends the same fuel and prints the same output as a release build, so what one sees
in the debugger is what runs. Release builds have no `LINE` instructions at all.

**Cost.** A debug build runs 1.01x to 1.22x slower without breakpoints (RESULTS.md section 1).

## D-012 Limits on source shape: nesting, expression height, name length, unsafe characters

**Decision.** The parser stops at 64 nested blocks or brackets and at an expression tree 256 levels high;
names are at most 128 characters; sources at most 1,000,000 characters and 250,000 tokens. The lexer
refuses C0 control characters other than tab, line feed and carriage return, DEL, a carriage return not
followed by a line feed, and the Unicode bidirectional controls.

**Why.** The resolver and compiler recurse over the tree; bounding its height bounds host stack use, so no
input can overflow it. Bidirectional controls can make code look different from what it is
("Trojan Source", CVE-2021-42574). Long names would make error messages unreadable.

**Cost.** Some generated code may need to be split into functions.

## D-013 `slice` clamps positions; negative positions count from the end

**Decision.** `slice(seq, start, end)` accepts any whole numbers: negative ones count from the end, and
positions past either end are clamped, as in Python. Indexing (`xs[i]`) is strict: an index out of range
is an error with the list's length in the message.

**Why.** Slicing is used to take "at most n" items, where clamping is what the script means; an index out
of range is almost always a bug.

## D-014 A paused instruction remembers how much fuel it needs

**Decision.** When an instruction stops for fuel, the VM records how much it was short. A resumed run with
less fuel than that returns `out_of_fuel` at once, without redoing the instruction's checks.

**Why.** Some checks are O(n) (a built-in computing its cost over a long list). A host feeding fuel in
small slices would redo them on every resume. [experiments/micro/resume-cost.ts](../experiments/micro/resume-cost.ts)
feeds `sort()` of 3,000 long strings one unit at a time (613,226 resumes, 613,227 units, the same total
as one uninterrupted run). Run on 2026-12-25 (Node v24.21.0): 19 ms with the rule, 1,025 ms on a copy of
`src/` with only the rule's early return removed. `tests/limits.test.ts` holds the same program to under
500 ms.

**Cost.** One field and one comparison per resume.

## D-015 Charges made before an error stay charged

**Decision.** Work charged directly against the fuel counter (a heap walk, a built-in's cost, a host call)
is kept when the instruction then fails with an error.

**Why.** Without this, an exact budget N reproduced an error only with more fuel than the run reported:
the exactness experiment found 4 generated programs where a budget equal to the reported fuel stopped
short. Regression tests in `tests/limits.test.ts` cover concatenation and `join` running out of memory and
a type error inside a built-in, under both cost models.

## D-016 `--jitless` determinism runs a JavaScript build

**Decision.** The determinism experiment compiles the sources with `tsc` into a scratch folder and runs that
JavaScript under `node --jitless`; the folder is removed afterwards.

**Why.** `--jitless` disables WebAssembly, which Node's TypeScript loader needs, so the TypeScript sources
cannot run under it.

## D-017 The playground is a static site with a strict policy, bound to 127.0.0.1

**Decision.** `playground/server.ts` serves only files under `dist/`, answers only GET and HEAD, accepts only
`Host: 127.0.0.1:<port>` or `localhost:<port>` (421 otherwise, against DNS rebinding), refuses dotfiles,
control characters, backslashes, drive letters and `..` (also when percent-encoded) and links that point
outside `dist/`, and sends a Content-Security-Policy that allows only same-origin
scripts, styles, fonts and images, with no inline script, no framing and no form targets. Scripts run in
the page's VM, never on the server.

**Why.** The playground runs untrusted script text by design; the server must not add any other way in.

## D-018 The art direction: a printed language manual

**Decision.** Cream paper (#f5f0e3), black ink, one ink blue (#1f3d8a) used only for keywords, the current
line, breakpoints and the primary data series; a two-column page with margin notes; Libertinus Serif for
text and Inconsolata for code, both under the SIL Open Font License 1.1 and served from the build (no
font CDN). No gradients, shadows or rounded cards.

**Why.** The brief asks for a printed manual. One accent colour keeps the meaning of blue unambiguous.

## D-019 One front end, two engines

**Decision.** The tree-walking interpreter evaluates the same resolved syntax tree the compiler reads and
uses the same built-ins and checks.

**Why.** A fair baseline for the speed comparison, and a differential oracle: any disagreement between the
engines is a bug in code generation or the VM (measured: 1,842 of 1,842 programs agreed, RESULTS.md
section 6).

**Cost.** The baseline is not an independently optimised tree-walker; the speed-up it shows is against this
baseline only.
