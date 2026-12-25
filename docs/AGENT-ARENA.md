# Could Ronin Script replace or inform Agent Arena's robot language?

The brief asked for this comparison. Agent Arena (`games/ronin-agent-arena` in the RONIN Labs studio) is a
Godot 4 game in which players program robots in **Playbook**, a small language with its own lexer, parser,
compiler and virtual machine written in GDScript (`src/lang/`, 2,231 lines). I read its source and
documentation at commit `fd164ac518480497cd9e426305eacfc1cd2fef85` (2026-12-25) without changing anything.
Facts about Playbook below come from that reading; numbers about Playbook are that project's own, not
measured here.

## Short answer

**Replace: no. Inform: yes, in four specific places.** Ronin Script is a TypeScript library for JavaScript
hosts; Agent Arena runs inside Godot, whose scripting language is GDScript. Using Ronin Script there would
mean embedding a JavaScript engine in the game (a native extension Godot does not ship), changing the robot
language's syntax under existing players, and replacing a VM that already meets the game's needs. None of
that is justified. What transfers are the techniques, which can be ported to GDScript one at a time.

## Side by side

| | Playbook (Agent Arena) | Ronin Script |
|---|---|---|
| Host | Godot 4, GDScript | Any JavaScript host (Node, browsers) |
| Syntax | `func ... end`, `var`, `#` comments, `elif` | braces, `let`, `fn`, `//` comments |
| Values | number, string, bool, nil, list, read-only records from sensors | the same plus maps and closures |
| Budget | 500 instructions per tick, 5,000 at start-up; built-ins cost more than 1 | any budget; flat or weighted cost model (`src/costs.ts`) |
| Out of budget | `tick()` stops, the tick's actions are dropped, the robot shows STALL with the line; the next tick starts `tick()` again from the top | the run pauses before the instruction; the host can add fuel and resume exactly there, or abort |
| Memory | 4,096 "cells" (a list of n items is 2 + n); garbage reclaimed by a recursive walk from the globals after a run, only when live data passes half the cap; data nested deeper than 8 or containing itself is never reclaimed | model bytes; an iterative walk with marks, from the stack and the globals, when an allocation would pass the limit; any depth and cycles are measured exactly |
| Host access | a fixed table of robot functions (`pb_api.gd`) | capabilities declared with `use` and granted by the host; link error if missing |
| Determinism | `DetMath` and a seeded `DetRng` in `src/core/` | no trigonometry in the core; seeded xoshiro128\*\*; measured across processes and V8 settings |
| Errors | message and line number | message, span (line and column, start and end), hint, notes, stack trace |
| Debugger | workbench: run, pause, step one tick, trace, watch, budget graph; line breakpoints are on its roadmap | breakpoints, step into, over and out, frames with locals and captures, in the VM |
| Speed | 4.92 million instructions per second (its `docs/PERFORMANCE.md`, a tight loop in GDScript) | 27 to 193 million instructions per second on the benchmarks here (RESULTS.md section 1); not comparable: different runtime, different programs |

Playbook's tight limits are a feature for a game: they keep matches fair and fast, and a stall is a
legible penalty. Nothing here argues against them.

## What Playbook could take from this experiment

1. **Line breakpoints and stepping at no fuel cost.** Ronin Script's `LINE` instruction (D-011) costs
   no fuel, so a debug build spends exactly what a release build spends and the budget graph stays
   truthful. Playbook already keeps a source line for every code word (`pb_program.gd`), so a `LINE`
   opcode emitted at statement starts would give line breakpoints, step over and step out in the
   workbench, the item on its roadmap. Stepping over and out needs only the frame depth at the moment of
   the request.

2. **An exact, cycle-safe memory walk.** Playbook's `measure_live()` recurses at most 8 levels and treats
   deeper or self-containing data as "over the cap", so a robot that builds a cyclic or deep structure
   permanently loses that memory (its own message says so). An iterative walk with an explicit work list
   and a visited mark ([src/memory.ts](../src/memory.ts)) measures any depth and any cycle exactly.
   Porting cost to note: GDScript arrays and dictionaries are reference types without a cheap identity
   mark; the walk would need a visited `Dictionary` keyed by identity or a wrapper object per list.
   Not prototyped here.

3. **Spans and hints in error messages.** Storing a start and end offset per instruction (not only a line)
   lets the editor underline the exact operator that failed, and the resolver's "did you mean" (edit
   distance over names in scope) helps beginners most. Playbook's records already list their fields in a
   missing-field error; the same idea applies to unknown names.

4. **A differential and fuzz harness.** The program generator with a hostility knob and a second engine as
   an oracle ([tests/support/generator.ts](../tests/support/generator.ts),
   [tests/differential.test.ts](../tests/differential.test.ts)) found real bugs here (D-015 came from the
   exactness campaign). A GDScript port of the generator, run against Playbook's VM under
   `tests/test_language.gd`, would test its limits the same way. Without a second Playbook engine, the
   invariants alone (no engine error, budget never exceeded, memory never above the cap) are still worth
   checking on random programs.

Two further ideas are weaker:

* **Resumable budgets** would let a robot think across ticks instead of stalling. That changes the game's
  rules, not just the engine; it is a design question for Agent Arena, not a fix.
* **Declared capabilities** (`use radar, fire`) would let the arena show which sensors a robot uses before
  a match. Playbook's fixed API already prevents any other access, so this is presentation, not safety.

## What Ronin Script learned from Playbook

Playbook caps strings at 200 characters at run time and string literals at 120. With strings that short,
size-dependent string costs barely matter, which is why a flat instruction budget works for it. Ronin
Script allows strings up to 1,048,576 characters by default and therefore needs the weighted model:
under the flat model one `split` of a 200,000-character string took 180,235 ns per unit (RESULTS.md section 3). An embedder who adopts
Playbook-like limits could use the flat model safely; one who allows large data should not.
