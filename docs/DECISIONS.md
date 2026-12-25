# Decisions

Each entry: what was decided, why, and what it costs. Numbers quoted here were measured on the machine
described in [RESULTS.md](RESULTS.md) (AMD Ryzen 9 7900X, Windows 11, Node v24.21.0) unless the entry says
otherwise. Figures that cite RESULTS.md are from its current run (commit 8b0d1ba, after the independent review of
2026-12-25). D-020 to D-024 were added by that review ([VERIFICATION.md](../VERIFICATION.md)).

## D-001 TypeScript run directly by Node, no bundler, no runtime dependencies

**Decision.** The library, tests, experiments and playground server are TypeScript files that Node 24 runs
directly (type stripping). Only erasable syntax is used (no enums, no parameter properties, no namespaces),
and imports name `.ts` files. `tsc` (TypeScript 7.1.2, the native compiler) type-checks everything and
builds `dist/` with `rewriteRelativeImportExtensions`, so the published JavaScript imports `.js` files.
The library has no runtime dependencies.

**Why.** No build step between an edit and a test run; the browser playground loads the same compiled
modules as Node; nothing third-party runs inside the sandbox.

**Cost.** Requires a Node with type stripping on by default (22.18 or newer; only 24.21.0 was tested).
`--jitless` cannot run `.ts` files, because Node's TypeScript support needs WebAssembly (see D-016).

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
(measured: 3,175 of 3,175 sliced runs identical, RESULTS.md section 2).

**Cost.** Every size-dependent operation needs its cost before it starts, which shapes the built-ins (they
compute their cost from their arguments first). Three cannot know it in advance (`str`, `split` and the copies made
for a capability call); they stop and pause before the instruction instead (D-021).

## D-005 A weighted cost model by default, calibrated by measurement

**Decision.** Besides one unit per instruction, the default model charges for data-dependent work: a call
2, a built-in 1, one unit per 16 characters built, per 128 characters compared, per 8 characters searched (per 2
when the needle is longer than 250 characters, D-022), per 2 items copied, per 16 slots shifted, 4 per object made
by `split` or `str`, 2 per comparison in `sort`, and 10 per host call unless the host sets another cost
([src/costs.ts](../src/costs.ts)). The flat model (one unit per
instruction, host calls included) stays available as `costModel: "flat"`.

**Why.** A budget counted in instructions is not a time budget: under the flat model one `split` of a long
string cost 180,235 ns per unit against a median of 36.1 ns, and one of the review's searches 322,581 ns. Under
the weighted model the worst program measured took 23.2 ns per unit, 2.9x the median (RESULTS.md section 3).

**Cost.** The divisors were tuned on this machine, partly on the programs used to evaluate them; the
validation set of 164 programs not used for tuning shows a spread of 5.1x (4.1x in the builder's run before the
review; the slowest validation programs vary a lot between runs on a machine that is doing other work). The search
rates were set by the review and charge ordinary searches far more than they take (the `index-of` adversary runs
at 0.2 ns per unit): the price of a bound on the worst search (D-022). Host calls are the weak point:
a host that declares 1 unit for an expensive function lets a script stretch its budget.

## D-006 Memory is a deterministic model, measured by a reachability walk

**Decision.** Values have fixed model sizes (string 16 + 2 per character, list 32 + 8 per slot, map
64 + 40 per entry, closure 32 + 8 per capture, numbers and the like 8 in their slot). Allocations are added
up; only when the total would pass the limit does the VM walk everything reachable from the stack and the
globals, iteratively and with an epoch mark, to get the exact reachable size. The script fails with
`out_of_memory` when reachable size plus the new allocation exceeds the limit.

**Why.** A heap reading from V8 differs between machines, versions and moments; a model does not. Cycles
and deep nesting cannot fool an iterative walk with marks.

**Cost.** The model is not V8's heap: it was between 0.19x and 3.44x of V8's measured bytes per value
(RESULTS.md section 4). The 0.19x is separate copies of a 12-character string (D-020).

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

**Cost.** Copying costs time (measured: 58 ns for a call with no arguments, 434 ns for a call that returns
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

**Cost.** A debug build without breakpoints took 0.93x to 1.18x the time of a release build (RESULTS.md section 1;
a figure under 1.00x is timing noise).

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
engines is a bug in code generation or the VM (measured: 1,841 of 1,841 programs agreed, RESULTS.md
section 6).

**Cost.** The baseline is not an independently optimised tree-walker; the speed-up it shows is against this
baseline only.

## D-020 Strings longer than 12 characters count once per reference

**Decision.** The reachability walk counts a string of up to 12 characters once per distinct value, as before, and
a longer string once for every slot that holds it (`SHARED_STRING_MAX` in [src/memory.ts](../src/memory.ts)).

**Why.** The walk used to count each distinct string value once, so equal strings held in many places cost the
model nothing extra. In V8 equal strings are usually separate objects: `let t = h + h` makes a rope, and reading
`t[0]` makes V8 flatten it into a full copy. The review kept 300 separate copies of one 1,048,576-character string
in a list: on the reviewed commit the run finished under an 8 MiB limit while V8's heap grew by 298 MiB
([review-attacks-before.png](screenshots/review-attacks-before.png)). Now it stops with `out-of-memory`. The
threshold comes from V8: a concatenation or slice shorter than 13 characters is copied flat (ConsString and
SlicedString have a minimum length of 13), so short equal strings are small, and scripts use many of them as keys
and labels; counting each of those per reference would overcount them. A threshold of 16 left 16-character flat
copies at 74 V8 bytes against 8 model bytes; 12 leaves 42 against 8. The change also removed a slow walk: the
walk kept the strings it had seen in a Set, and V8 hashes strings over 16,383 characters by length alone, so
walks over many different long strings of one length were quadratic (the `review-walk-long-strings` adversary:
252 ns per unit on the reviewed commit, 2.6 after, whole runs).

**Cost.** A script cannot tell two equal strings apart, so the walk cannot know whether two slots hold one V8
object or two copies; it now assumes copies. A long string held in many slots counts many times even when V8
holds one object, and that includes function arguments and locals: the review passed one 1,048,576-character
string (2 MiB in the model) down two calls, then made garbage until a walk ran, and the script stopped with
`out-of-memory` under the default 8 MiB limit, where the reviewed commit finished (a 262,144-character string
fails at 16 calls deep, passes at 12). The real memory was one copy. A script that handles very long strings
needs a larger limit or must keep them in few places. Copying a reference allocates nothing, so between two
walks the model can pass the limit without an error (`measureMemory()` read after such a run can exceed the
limit); the next walk fails. Separate copies of strings of up to 12 characters are still undercounted: 8 model
bytes against 42 V8 bytes each in experiment C (0.19x), so a script can hold about 5 times its limit in such
copies. Counting exactly would need string identity, for example wrapping long strings in objects. The
tree-walker never walks: it counts every allocation, garbage included, so it was not affected.

## D-021 Work whose size is known only while it is done stops at twice the fuel left

**Decision.** `str` (the length of the text), `split` (the number of parts) and the copies of a capability's
arguments (the size of a shared structure once copied) cannot compute their cost before they start. In the
weighted model they count their work as they go and stop once it passes `2 x fuel left + 64` units (`stopAt` in
[src/costs.ts](../src/costs.ts)). The instruction then pauses as if it had been refused at the start: nothing
changes, the partial result is dropped, and the VM records that it needs at least the cost reached (D-014). Work
that finishes within the limit is charged as before; a `str` that reaches the string length limit is charged the
cost it reached (D-015).

**Why.** Before, these three charged only part of their work. On the reviewed commit `str()` of 64 references to
a list of 64 references to one list of 64 numbers did about 3 ms of work for 3 units (about a million ns per unit,
against about 20 for ordinary programs), and a capability call with 16 shared lists as arguments and 400 units of
fuel copied for 17 ms before it stopped. Now the first is charged 327,681 units for the same work (16 ns per unit)
and the second stops after 0.13 ms ([review-attacks-after.png](screenshots/review-attacks-after.png)).
Twice the fuel left, rather than the fuel left, keeps a host that feeds fuel in small slices from paying for the
same work again and again: every pause asks for at least the cost reached, which is above twice the fuel of the
attempt, so the fuel of the attempts doubles. Fed one unit at a time, a `str()` of 93,272 units finished in 13 ms;
with a limit of the fuel left plus 64 it took 606 ms, and with exactly the fuel left 9.7 s (`tests/review.test.ts`
holds it under 2 s).

**Cost.** A run that stops inside one of these did up to twice its remaining fuel of unpaid work first: 0.13 ms
for the capability call above, stopped with 400 units left. The flat model has no work-based fuel to compare with,
so it does not stop these early.

## D-022 String search is linear and paid for by length

**Decision.** `index_of` on a string and `split` charge one unit per 8 characters of text and needle before they
search, and one unit per 2 when the needle is longer than 250 characters, which is then searched with
Knuth-Morris-Pratt (`Finder` in [src/builtins.ts](../src/builtins.ts)) instead of V8's `indexOf`. `index_of` on
a list also pays for the characters it compares in string items of the probe's length.

**Why.** Searching used to be charged at the comparison rate, one unit per 128 characters of text and needle, and
V8's search is not linear: for a needle longer than 250 characters it builds its skip tables from the last 250
only, and a needle that almost matches everywhere costs text length x needle length. The review measured 3.3 s for
one search of a 16,384-character needle in 1,048,576 characters, and 33,008 ns per unit for a 1,000-character
needle on the reviewed commit, 15 ns after the change. Even a 6-character needle reached 600 ns per unit (23 after).
Measured worst cases: V8 about 4 ns per character for needles of up to 250 characters, Knuth-Morris-Pratt up to
about 10. `index_of` over a list compared strings of equal length in full for one unit per 2 items: 3,948 ns per
unit before, 4 after.

**Cost.** Ordinary searches, which V8 does far faster than its worst case, are overcharged (the `index-of`
adversary runs at 0.2 ns per unit). Long needles are searched in JavaScript, slower than V8 on easy input.

## D-023 Map keys are at most 4,096 characters

**Decision.** A map key can be at most 4,096 characters (`MAX_KEY_LENGTH` in [src/values.ts](../src/values.ts)).
A longer key in a map literal is the compile error `key-too-long`; assigning a new longer key (`m[k] = v`) is a
`value` error; a map from a capability with a longer key is a `host` error. Looking up a longer key is allowed
and finds nothing.

**Why.** V8 hashes a string longer than 16,383 characters by its length alone, so long keys of one length all
collide, and each lookup compares the probe with every one of them, character by character. On the reviewed
commit `has()` on a map of 150 keys of 20,004 characters that differ at the end took 12,440 ns per unit; with
keys of 4,096 characters the same loop takes 18. The limit leaves a wide margin under 16,383 and is far longer
than the names and labels scripts use as keys.

**Cost.** A script that wants a long text as a key must shorten it or hash it first.

## D-024 A capability that returns a Promise is refused

**Decision.** When a capability returns a Promise, the boundary attaches a handler that ignores its rejection, then
refuses the value with a `host` error that says a capability must return its result synchronously.

**Why.** The boundary already refused a Promise (it is not plain data), but nothing handled it. When it rejected
later, Node's default rule for unhandled rejections ended the host process: a script calling an `async`
capability could crash the server that granted it. On the reviewed commit a capability that rejects after 10 ms
ended Node with exit code 1; now the script gets the error and the process carries on.

**Cost.** Capabilities are synchronous. A host with asynchronous work does it between runs and hands the result
to the script through a synchronous capability or the arguments of `call()`.
