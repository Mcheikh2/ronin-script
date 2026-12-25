# Results

Every number on this page was produced by `npm run experiments` and is stored, unrounded, in
[results/results.json](../results/results.json). Nothing here was typed in by hand: the page and the
three charts are written by [experiments/report.ts](../experiments/report.ts).

## Run

| | |
| --- | --- |
| Date | 2026-12-25T19:40:29.913Z |
| Commit | `8b0d1ba` |
| CPU | AMD Ryzen 9 7900X 12-Core Processor, 24 logical cores |
| Memory | 63.2 GiB |
| OS | Windows 11 Pro (Windows_NT 10.0.26300), x64 |
| Runtime | Node v24.21.0, V8 13.6.233.17-node.53 |
| Wall time | speed 12.4 s, exactness 29.6 s, memory 1.8 s, fuzz 6.7 s, differential 7.5 s, fuel-time 14.7 s, determinism 4.1 s |

The machine was not otherwise idle: other programs were running on it, as on any desktop. Timings are
medians so that a single slow run does not move them; the minimum and maximum are in the JSON file.

## Summary

- **Speed.** On 9 benchmark programs the bytecode VM was 1.30x to 4.24x as fast as the
  tree-walking interpreter that runs the same syntax tree (geometric mean 2.24x).
- **Fuel is exact.** 814 runs (429 programs under 2 cost models) were repeated with a budget equal to the fuel
  they used: 814 of 814 finished identically. With one unit less, 814 of 814 stopped with `out_of_fuel`
  within budget. 3175 runs cut into slices of 1, 7, 100, 4096 units: 3175 of 3175 gave the same output and the same total fuel.
  No violations.
- **Fuel as time.** With one unit per instruction, the slowest program took 322,581 ns per unit (`review-search-long`),
  8,946x the median program. With the weighted model the slowest took 23.2 ns per unit (`review-search-short`),
  2.9x the median. On 164 generated programs not used to set the costs, the weighted model's spread was 5.1x.
- **Memory.** The size model was within a factor of 5.29 of V8's heap for every kind of value measured.
- **Fuzzing.** 12,000 programs (4,217 of them compiled and ran on both engines): 0 exceptions reached the host,
  0 internal errors, 0 runs over their fuel budget, 0 over their memory limit.
- **Differential testing.** 1841 generated programs ran to completion on both engines; 1841 of 1841 agreed on everything a script
  can observe.
- **Determinism.** 4 of 4 separate Node processes (TypeScript source, node (no flags); TypeScript source, node --max-semi-space-size=1; JavaScript build, node (no flags); JavaScript build, node --jitless)
  computed the same hash over 300 program fingerprints as the parent process. 300 of 300 programs gave identical results when run in slices of 97 units.

## 1. Speed: bytecode VM against the tree-walker

**Question.** How much faster is compiling to bytecode and running a stack VM than walking the syntax tree?

**Method.** [experiments/a-throughput.ts](../experiments/a-throughput.ts). Both engines run the same resolved syntax tree of
the same source file, with the same built-ins, the same host functions (a deterministic mock world: [experiments/lib/hosts.ts](../experiments/lib/hosts.ts))
and the same error checks, and must return the same value. Each program ran 3 times per engine to warm up, then 10 times,
alternating engines so that drift affects both alike. Times are medians, in milliseconds, of `performance.now()` around `run()`
(compilation not included). "Instructions" is the fuel of a run under the flat model, which charges one unit per instruction.
"Debug" is the same VM running a debug build (line markers in the code for breakpoints), with no breakpoint set.

| program | what it does | instructions | VM ms | tree ms | speed-up | VM M instr/s | tree M nodes/s | debug build |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `agent` | A toy agent: each tick it reads its surroundings through the host and answers with a move. | 463,829 | 8.2 | 13.2 | 1.61x | 56 | 33 | 1.00x |
| `closures` | Higher-order functions: map, filter and reduce with closures. | 2,540,390 | 13.8 | 47.6 | 3.46x | 184 | 49 | 1.18x |
| `fib` | Recursive Fibonacci: function calls and integer arithmetic. | 2,670,636 | 13.2 | 55.9 | 4.24x | 203 | 48 | 1.11x |
| `loops` | Nested numeric loops: the interpreter's inner loop with locals and arithmetic. | 3,003,013 | 12.6 | 38.2 | 3.02x | 237 | 72 | 1.08x |
| `nbody` | A small n-body simulation: floating-point arithmetic, sqrt and map fields. | 3,939,765 | 30.9 | 62.4 | 2.02x | 128 | 51 | 1.13x |
| `records` | Records: maps used as structs with field reads and writes, as game entities are. | 2,572,433 | 18.1 | 30.5 | 1.69x | 142 | 64 | 1.04x |
| `sieve` | Sieve of Eratosthenes: list indexing and assignment. | 5,801,109 | 33.0 | 86.0 | 2.61x | 176 | 53 | 1.18x |
| `sort` | Sorting seeded random numbers: built-in heavy. | 560,453 | 16.5 | 21.4 | 1.30x | 34 | 22 | 1.02x |
| `strings` | Text: building, splitting, joining and counting words in a map. | 265,974 | 4.1 | 7.0 | 1.72x | 65 | 35 | 0.93x |

Geometric mean of the speed-ups: **2.24x**. The flat cost model ran at a median of
1.00x the speed of the weighted model (weighted time over flat time).

![Speed-up of the VM over the tree-walker](charts/speedup.svg)

**Reading.** The gap is smallest where the time goes to work both engines share (built-ins such as `sort`, host calls, map
lookups) and largest for calls and arithmetic in tight loops, where the tree-walker pays for recursion over nodes and the VM does not.

## 2. Fuel accuracy: is the budget exact?

**Question.** Does a script ever run past its budget, and is the fuel it reports exactly what it needed?

**Method.** [experiments/b-fuel-exact.ts](../experiments/b-fuel-exact.ts). For each program and each cost model, one run with a large
budget (20,000,000 units) measures the fuel N it needs; programs that do not finish within that are skipped
(44 runs). Then: a run with budget N must finish with the same status, value, output and fuel; a run with N - 1 must stop
with `out_of_fuel` having spent at most N - 1; and runs that start with S units and get S more each time they stop
(S = 1, 7, 100, 4096; slice sizes that would need more than 200,000 resumptions are skipped) must give the same output and total N.
Programs: the 9 benchmarks, the 20 adversarial programs, and generated programs with seeds
1 to 400 ([tests/support/generator.ts](../tests/support/generator.ts), memory limit 64 KiB so that heap walks happen often).

| check | passed | of | rate |
| --- | ---: | ---: | ---: |
| budget N finishes identically | 814 | 814 | 100.0% |
| budget N - 1 stops within budget | 814 | 814 | 100.0% |
| sliced runs identical | 3,175 | 3,175 | 100.0% |

No violations.

**Why it holds.** Every instruction checks its whole cost before doing anything; an instruction whose cost is larger than the fuel
left does not start, and the program counter stays on it (see [docs/EXPLANATION.md](EXPLANATION.md)). Built-ins that do work proportional
to their input compute that cost before they start; the three whose cost is known only while they work (`str`, `split` and the copies
made for a capability call) stop once their work passes twice the fuel left and pause before the instruction (D-021). A heap walk is
charged its worst case before it begins, so the charge does not depend on what the walk finds.

## 3. Fuel as time

**Question.** If a host gives a script one million units, how long can that take? This is what a game engine needs to know to set a
per-frame budget.

**Method.** [experiments/f-fuel-time.ts](../experiments/f-fuel-time.ts). For every program, wall time divided by the fuel it used, under
the flat model (one unit per instruction) and the weighted model (the default: [src/costs.ts](../src/costs.ts)). Median of 5 runs after
one warm-up run. The adversarial programs ([experiments/lib/adversarial.ts](../experiments/lib/adversarial.ts)) are written to make
one instruction or built-in do as much work as possible; the ones named `review-...` were added by the independent review of 2026-12-25
([VERIFICATION.md](../VERIFICATION.md)) for the attacks it found and fixed (D-020 to D-024); VERIFICATION.md gives their times before and after.
**The weighted model's divisors were chosen while looking at the benchmark and adversarial programs** (the string-search ones by the
review, while measuring the search cases), so those rows are not an independent test of it. The validation set is 164 generated
programs (seeds 500000 to 500599, those that finish and use at least 2,000 units), which were not looked at
when the costs were chosen; each sample repeats the program until at least 4 ms have passed.

| program | group | what it does | flat ns/unit | weighted ns/unit |
| --- | --- | --- | ---: | ---: |
| `agent` | benchmark | A toy agent: each tick it reads its surroundings through the host and answers with a move. | 31.9 | 13.9 |
| `closures` | benchmark | Higher-order functions: map, filter and reduce with closures. | 5.9 | 5.3 |
| `fib` | benchmark | Recursive Fibonacci: function calls and integer arithmetic. | 5.3 | 4.5 |
| `loops` | benchmark | Nested numeric loops: the interpreter's inner loop with locals and arithmetic. | 4.7 | 5.0 |
| `nbody` | benchmark | A small n-body simulation: floating-point arithmetic, sqrt and map fields. | 7.0 | 6.7 |
| `records` | benchmark | Records: maps used as structs with field reads and writes, as game entities are. | 6.6 | 8.3 |
| `sieve` | benchmark | Sieve of Eratosthenes: list indexing and assignment. | 5.2 | 5.1 |
| `sort` | benchmark | Sorting seeded random numbers: built-in heavy. | 36.1 | 6.3 |
| `strings` | benchmark | Text: building, splitting, joining and counting words in a map. | 16.1 | 9.8 |
| `string-compare` | adversarial | == on two equal 65,537-character strings built separately | 217.4 | 4.0 |
| `string-order` | adversarial | < on two 65,536-character strings that differ at the end | 288.4 | 4.0 |
| `sort-strings` | adversarial | sort() of 1,000 strings of 1,000 characters with a long common prefix | 106.0 | 8.8 |
| `split` | adversarial | split() of a 200,000-character string | 180234.5 | 8.0 |
| `join` | adversarial | join() of 10,000 strings | 77.2 | 8.0 |
| `str-of-list` | adversarial | str() of a list of 5,000 numbers | 467.1 | 17.6 |
| `index-of` | adversarial | index_of() searching a 65,536-character string | 230.7 | 0.2 |
| `map-keys` | adversarial | keys() of a 5,000-key map | 52.8 | 9.1 |
| `map-loop` | adversarial | for over a 5,000-key map (the loop copies the keys first) | 5.4 | 8.9 |
| `slice-list` | adversarial | slice() copying a 50,000-item list | 25.0 | 3.8 |
| `host-copy` | adversarial | passing a 5,000-item list to a host capability (copied out each call) | 582.2 | 22.7 |
| `memory-walks` | adversarial | allocating garbage next to a 60,000-item live list with little headroom (many heap walks) | 8.7 | 7.8 |
| `insert-front` | adversarial | insert() at the front of a 20,000-item list (shifts every item) | 13.0 | 3.0 |
| `review-str-too-long` | adversarial | str() of 64 references to a list of 64 references to one list of 64 numbers: stops at the 1,048,576-character limit | 2614.6 | 8.4 |
| `review-index-of-list` | adversarial | index_of() of a 100,002-character string in a list of 30 strings of that length, 200 times | 5778.8 | 3.5 |
| `review-search-short` | adversarial | index_of() of a 6-character needle that almost matches everywhere in a 1,048,576-character string, 20 times | 166048.1 | 23.2 |
| `review-search-long` | adversarial | index_of() of a 1,000-character needle that almost matches everywhere in a 1,048,576-character string, 20 times | 322581.4 | 11.9 |
| `review-split-long` | adversarial | split() of a 788,000-character string by a 1,000-character separator that almost matches everywhere, 20 times | 284371.4 | 14.8 |
| `review-long-keys` | adversarial | has() on a map of 150 keys of 4,096 characters (the longest allowed) that differ at the end, 20,000 times | 13.0 | 9.3 |
| `review-walk-long-strings` | adversarial | allocating garbage next to 240 different 16,400-character strings with little headroom (many heap walks) | 9.9 | 1.1 |

![Nanoseconds per fuel unit, flat and weighted](charts/fuel-time.svg)

Spread of nanoseconds per unit (worst over median shows how far one program can stretch a budget):

| set | min | median | p95 | max | max / median |
| --- | ---: | ---: | ---: | ---: | ---: |
| benchmarks + adversarial, flat | 4.7 | 36.1 | 242716.6 | 322581.4 | 8945.7x |
| benchmarks + adversarial, weighted | 0.2 | 8.0 | 20.7 | 23.2 | 2.9x |
| validation (164 generated), flat | 5.2 | 16.2 | 63.8 | 197.8 | 12.2x |
| validation (164 generated), weighted | 4.7 | 13.3 | 39.0 | 67.0 | 5.1x |

Worst measured time for one million units: **322,581 ms** with the flat model, **67.0 ms** with the weighted
model. Cost constants in force: `CALL` 2, `HOST_CALL` 10, one unit per 16 characters built,
per 128 characters compared, per 8 characters searched (per 2 for needles over 250 characters), per 2 items copied, per 16 slots shifted, 4 per object made by `split` or `str`, 2 per comparison in `sort`.

What a capability call adds to a loop iteration, beyond the loop itself (200,000 calls, median of 5 timings; the host
function itself does nothing):

| capability | ns per call |
| --- | ---: |
| no arguments, returns nil | 58 |
| one number argument, returns nil | 83 |
| no arguments, returns a map of three fields (one a two-item list) | 434 |

**Reading.** Under the flat model a single instruction can hide a large amount of work (comparing or splitting long strings,
copying data to the host), so a budget counted in instructions is not a time budget. The weighted model is not a time model either:
it charges work, not nanoseconds, and the ratio still varies between programs and machines. It bounds the variation instead of
leaving it open. Weighted costs are calibrated on one machine and one V8 version.

In the validation set, the quarter of programs that call the host most (median 30.0 calls per 1,000 units) ran at a
median of 27.0 ns per unit under the weighted model; the quarter that call it least (2.4 per 1,000 units), at
7.0 ns. The test host used there declares
`print` at 2 units and `sense` at 5, below what those calls take (`print` formats its argument; `sense` returns a map that
the VM converts into script values, a conversion the VM does not charge by size). A capability's declared cost is the embedder's
estimate of its time; the default, 10 units, is about the cost of crossing the boundary measured above at the median
nanoseconds per unit. A host that declares 1 unit for an expensive function lets a script stretch its budget by that ratio.

## 4. Memory per value

**Question.** How close is the size model that the memory limit counts to what the values occupy on V8's heap?

**Method.** [experiments/c-memory-child.ts](../experiments/c-memory-child.ts), run in its own process with `--expose-gc`. A script
creates K values of one kind and keeps them all in a list. Heap use (`process.memoryUsage().heapUsed`) is read after two forced
collections before and after the run; the model figure is `measureMemory()` (reachable bytes in the model) minus the same for a
script that makes an empty list. Both are divided by K. Median of 3 repetitions, each in a fresh VM.
Model sizes ([src/memory.ts](../src/memory.ts)): string 16 + 2 per character, list 32 + 8 per slot, map 64 + 40 per
entry, closure 32 + 8 per capture; numbers, booleans and nil occupy only their 8-byte slot.

| value | K | model bytes | V8 bytes | model / V8 |
| --- | ---: | ---: | ---: | ---: |
| integer | 200,000 | 8.0 | 10.4 | 0.77 |
| fractional number | 200,000 | 8.0 | 26.3 | 0.30 |
| nil | 200,000 | 8.0 | 10.3 | 0.78 |
| string, 2-7 chars | 200,000 | 36.9 | 34.4 | 1.07 |
| string, ~100 chars | 50,000 | 221.6 | 64.3 | 3.44 |
| empty list | 100,000 | 40.0 | 73.0 | 0.55 |
| list of 10 numbers | 50,000 | 120.0 | 167.8 | 0.72 |
| map with 3 keys | 50,000 | 192.0 | 224.0 | 0.86 |
| closure, 1 capture | 100,000 | 48.0 | 105.7 | 0.45 |
| string, 12 chars, copies | 200,000 | 8.0 | 42.3 | 0.19 |
| string, 32 chars, copies | 200,000 | 88.0 | 59.5 | 1.48 |

![Bytes per value, model against V8](charts/memory.svg)

**Reading.** The model is a budget, not a profiler: it is deterministic (the same on every machine and every V8 version, which a
heap reading is not) and it must never let a script hold much more real memory than its limit suggests. It undercounts most where
V8 boxes a number (fractions are heap objects; small integers are not) and where a closure carries V8's function object; it
overcounts long strings built by concatenation, which V8 stores as ropes that share their parts. Strings of up to 12 characters
with equal contents are counted once per reachability walk; longer strings once per reference (D-020, from the independent review:
equal long strings used to count once, so a script could hold hundreds of separate copies under one limit). The two `copies` rows
are separate strings equal to each other, each made a flat copy by indexing it: the 12-character row is the largest undercount left,
the 32-character row is counted per reference.

## 5. Fuzzing: random programs never crash the host or escape their budgets

**Method.** [experiments/d-fuzz.ts](../experiments/d-fuzz.ts). Four sources, 3,000 programs each: generated programs with a 30% chance per statement of
planting a fault (type errors, bad indexes, endless loops and recursion, doubling strings), generated programs with three tokens
changed at random, generated programs with one to four characters changed, and random text over the language's characters
(including a NUL and a lone UTF-16 surrogate). Each source that compiles runs on the VM and on the tree-walker with
100,000 units of fuel and a 256 KiB memory limit. Checked: no exception reaches the host (every failure must be a
result), no `internal` error, fuel used never above the budget, reachable memory after the run never above the limit. The memory check
reads the model itself, so it cannot find a script that holds more real memory than the model counts (the review found one by measuring
V8's heap instead: D-020).

| source | programs | ran | rejected by compiler | most fuel used | most memory held |
| --- | ---: | ---: | ---: | ---: | ---: |
| generated, hostile (hostility 0.3) | 3,000 | 3,000 | 0 | 100.0% | 100.0% |
| token mutations of generated programs | 3,000 | 1,082 | 1,918 | 100.0% | 64.9% |
| character mutations of generated programs | 3,000 | 117 | 2,883 | 100.0% | 45.0% |
| random text | 3,000 | 18 | 2,982 | 0.0% | 0.0% |

How the VM runs ended:

| source | arity | call-depth | division-by-zero | done | index | key | out-of-memory | out_of_fuel | string-too-long | type | uninitialized | value |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| generated, hostile (hostility 0.3) | 459 | 95 | 93 | 19 | 151 | 68 | 1 | 339 | 218 | 1,557 | 0 | 0 |
| token mutations of generated programs | 60 | 14 | 33 | 370 | 29 | 6 | 0 | 73 | 40 | 442 | 10 | 5 |
| character mutations of generated programs | 8 | 3 | 3 | 74 | 0 | 0 | 0 | 11 | 3 | 15 | 0 | 0 |
| random text | 0 | 0 | 0 | 18 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

Invariant violations: **0** host exceptions, **0** internal errors, **0** runs over budget, **0** over the memory limit
(6.7 s).

The unit tests run a smaller version of the same campaign on every `npm test` ([tests/fuzz.test.ts](../tests/fuzz.test.ts)).

## 6. Differential testing: the two engines agree

**Method.** 2000 generated programs (seeds 400000 to 401999, 4% hostility) run on both engines with the
same random seed; compared: status, returned value, error kind, message, line and column, and every line printed. Runs that ran out
of fuel on either engine are not compared (159), because the two engines count fuel in different units.

Result: **1841 of 1841** agreed.

## 7. Determinism

**Method.** [experiments/g-determinism.ts](../experiments/g-determinism.ts). The fingerprint of a run is its status, fuel, value, error, printed
lines and memory figures. One SHA-256 over the fingerprints of generated programs 1 to 300 (random seed 7) was computed in the
experiment process and again in separate Node processes. `--jitless` turns off every JIT tier; it runs on a JavaScript build made by
`tsc` for this purpose, because Node's TypeScript support needs WebAssembly, which `--jitless` disables. A 1 MiB young generation
(`--max-semi-space-size=1`) makes the garbage collector run far more often.

| process | hash | same |
| --- | --- | --- |
| this process | `7b59179c190ae485f2495439...` | - |
| TypeScript source, node (no flags) | `7b59179c190ae485f2495439...` | yes |
| TypeScript source, node --max-semi-space-size=1 | `7b59179c190ae485f2495439...` | yes |
| JavaScript build, node (no flags) | `7b59179c190ae485f2495439...` | yes |
| JavaScript build, node --jitless | `7b59179c190ae485f2495439...` | yes |

Running each program in slices of 97 units (adding fuel each time it stops) gave results identical to one uninterrupted run, memory
figures included, for **300 of 300** programs.

Not tested: other operating systems, other CPU architectures and other JavaScript engines. Arithmetic is IEEE 754 double
precision; the math built-ins are `floor`, `ceil`, `round`, `abs`, `min`, `max`, `clamp` (exact) and `sqrt` (correctly
rounded under IEEE 754), and numbers become text by ECMAScript's shortest round-trip rule. Results should therefore not depend on
the platform, but that is a reasoned expectation, not a measurement.

## Limitations of these measurements

- One machine, one Node version, one run of the suite. Timings on a desktop that is doing other work vary by several percent between runs.
- The benchmark programs are small and written for this experiment; they are not a standard suite, and they are not real game mods.
- The weighted cost model was tuned on the same machine and partly on the same programs it is evaluated on (see section 3).
- The tree-walker is a baseline written for this comparison by the same author, sharing the built-ins and checks; a tree-walker
  optimised on its own (closure compilation, caching) would be faster.
- The memory model's V8 figures depend on V8's object layout and pointer compression, which change between versions.
