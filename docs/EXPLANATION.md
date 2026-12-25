# How Ronin Script works

This page explains the engine for someone who wants to change it or embed it. The module map is in
[ARCHITECTURE.md](../ARCHITECTURE.md), the reasons for each choice in [DECISIONS.md](DECISIONS.md), the
language itself in [LANGUAGE.md](LANGUAGE.md), and every measurement in [RESULTS.md](RESULTS.md).

## 1. The problem

A game that accepts mods, or an agent host that runs logic written by users or by a model, has to run code
it does not trust. Four things can go wrong:

1. **The code never stops** (`while true {}`), or does a little too much every frame.
2. **The code eats memory** (`s = s + s` in a loop).
3. **The code reaches the host**: files, network, the game's own objects, prototypes.
4. **The code behaves differently on another machine**, which breaks replays, lockstep multiplayer and
   tests.

Ronin Script answers each with a mechanism inside the virtual machine, not with a timer or a process
boundary around it: a fuel counter checked before every instruction, a deterministic memory model,
capabilities declared in the source and granted by the host, and a language with no clock and no
unspecified arithmetic.

## 2. From text to bytecode

```
source text -> lexer -> tokens -> Pratt parser -> AST -> resolver -> compiler -> Program
                                                          \-> tree-walker (baseline)
```

**Lexer** ([src/lexer.ts](../src/lexer.ts)). A single linear pass. Every token keeps its start and end
offsets (UTF-16 code units, end exclusive); line and column are computed only when a message needs them.
A line break becomes an implicit `;` after a token that can end a statement, except inside `( )` and
`[ ]` (Go's rule). The lexer refuses characters that can make source text display differently from what
it is: control characters, DEL, a lone carriage return, and the bidirectional controls of the "Trojan
Source" attack (Boucher and Anderson, 2021). Strings may still contain them through `\u{...}` escapes.

**Pratt parser** ([src/parser.ts](../src/parser.ts)). Statements are parsed by recursive descent;
expressions by top-down operator precedence (Pratt, 1973). Each infix token has a binding power:

| Tokens | Binding power |
|---|---|
| `or` | 10 |
| `and` | 20 |
| `not` (prefix, binds its operand at 25) | |
| `== != < <= > >=` | 30 |
| `+ -` | 40 |
| `* / %` | 50 |
| unary `-` (binds its operand at 60) | |
| `(` call, `[` index, `.` field | 70 |

The loop is the classic one: parse a prefix ("nud"), then, while the next token's binding power is
higher than the current minimum, consume it and parse its right side ("led"). Comparisons are not
associative: `a < b < c` is reported with a hint instead of silently meaning `(a < b) < c`. The parser
counts nesting depth and the height of the expression tree and stops with a diagnostic at 64 and 256, so
later recursive passes (the resolver, the compiler, the tree-walker) can never overflow the host's stack,
whatever the input.

**Resolver** ([src/resolver.ts](../src/resolver.ts)). Turns names into places: a local slot in the
current frame, a capture index, a global index, a built-in or an imported capability. It enforces the
language's static rules (declare before use, no duplicate names in a block, `break` only in loops, `use`
only at the top) and the closure rule: a local that a closure captured cannot be assigned afterwards.
Errors carry a span, a message, often a hint ("did you mean `health`?", found by edit distance) and notes
that point at related code. It reports several independent errors at once.

**Compiler** ([src/compiler.ts](../src/compiler.ts)). One `Int32Array` per function: an opcode followed by
its operands. Alongside: a constant pool, the span of every instruction (for errors), the live range of
every local (for the debugger), and the maximum operand-stack depth (so a call can reserve its frame in
one check). With `debug: true` it adds a `LINE` instruction at the start of every statement.

```
fn <main>  (params 0, frame 0, stack 3, captures 0)
  0000  L4    LINE          4          ; line 4
  0002  L4    CONST         0          ; 0
  0004  L4    SET_GLOBAL    0          ; n
  0006  L5    LINE          5          ; line 5
  0008  L5    TRUE
  0009  L5    JUMP_IF_FALSE 22         ; -> 22
  0011  L6    LINE          6          ; line 6
  0013  L6    GET_GLOBAL    0          ; n
  0015  L6    CONST         1          ; 1
  0017  L6    ADD
  0018  L6    SET_GLOBAL    0          ; n
  0020  L5    JUMP          6          ; -> 6
  0022  L7    RETURN_NIL
```

(`disassemble()` of `examples/runaway.ronin`, `let n = 0; while true { n += 1 }`, compiled with
`debug: true`. The playground's Bytecode tab shows the same listing.)

## 3. The stack machine

[src/vm.ts](../src/vm.ts) runs one program instance. Values are JavaScript primitives for `nil`, booleans,
numbers and strings, and three classes for lists, maps and closures ([src/values.ts](../src/values.ts)).
Frames live on an explicit array, so a script's recursion is bounded by `maxCallDepth`, never by the host's
call stack. The interpreter loop keeps the program counter, stack pointer and fuel in local variables and
writes them back only when it leaves.

### Fuel

Fuel is the heart of the design. The loop looks like this (simplified):

```ts
for (;;) {
  if (fuel <= 0) { exit = OUT_OF_FUEL; break; }
  fuel -= 1;                              // every instruction costs one unit
  switch (code[pc]) {
    case 5: { // ADD
      // ... numbers: add and continue ...
      // strings: the result's length is known before any work is done
      const extra = weighted ? buildCost(a.length + b.length) : 0;
      if (fuel < extra) {                 // not enough for the whole instruction:
        fuel += 1;                        // give back the unit, change nothing,
        exit = OUT_OF_FUEL; break;        // and stop with pc still on ADD
      }
      fuel -= extra;
      // ... now do the work ...
    }
  }
}
```

Every instruction computes its full cost before it changes anything. If the fuel left does not cover it,
the instruction does not start and the program counter stays on it. The host sees `out_of_fuel`, may add
fuel, and calls `run()` again; execution resumes at that instruction as if nothing had happened. Three
properties follow, and experiment B measures all three (RESULTS.md section 2):

* **Never over budget.** The fuel a run uses is at most what it was given.
* **Exact.** A run that used N units finishes identically with a budget of exactly N, and stops with
  `out_of_fuel` given N - 1.
* **Slicing is invisible.** A run fed 1, 7, 100 or 4,096 units at a time gives the same output and the
  same total as one uninterrupted run.

Two details make this hold in corner cases:

* **A paused instruction remembers what it lacked.** Some checks are expensive (a built-in computing the
  cost of sorting a long list). When an instruction stops for fuel, the VM records how much it was short;
  a resume with less fuel than that returns at once instead of redoing the check. Feeding fuel one unit at
  a time then costs nothing extra (D-014).
* **Charges before an error stay charged.** A built-in may charge fuel, then fail (a type error deep in its
  arguments, a string too long). The charge is kept, so the fuel reported for an error is exactly the
  budget needed to reach that error (D-015).
* **Work that cannot be priced first stops early.** Three operations learn their size only while they work:
  the text of `str`, the parts of `split` and the copies of a capability's arguments. In the weighted model
  they stop once their work passes twice the fuel left (plus 64 units), drop what they made, and pause the
  instruction as if it had been refused at the start, recording the cost reached. A run fed fuel in small
  slices therefore retries them with at least double the fuel each time: the number of retries grows with
  the logarithm of the cost, not with the number of slices (D-021).

### What a unit costs

With the **flat** model every instruction costs one unit. That is simple and it is not a time budget: one
`split` of a 200,000-character string is one instruction. Experiment F found the flat model's worst program
8,946 times slower per unit than the median.

The **weighted** model (the default, [src/costs.ts](../src/costs.ts)) charges extra for work that grows
with the data: characters built (1 unit per 16), characters compared (per 128), characters searched by
`index_of` and `split` (per 8 of text and needle, or per 2 for a needle over 250 characters, which is searched
in linear time by Knuth-Morris-Pratt because V8's own search is not linear for long needles, D-022), items
copied (per 2), items shifted by `insert` and `remove` (per 16), objects made by `split` and `str` (4 each),
comparisons in `sort` (2 each, n times ceil(log2(n + 1)) of them), function calls (2), heap walks, and host
calls (10 by default, or the cost the host declares). Almost all of these are computable from the arguments
before the work starts, which is what keeps the fuel check atomic; the three that are not stop early, as
described above. Under this model the worst program measured was 2.9 times slower per unit than the median,
and 5.1 times on a validation set that was not used to set the costs.

### Memory

Scripts allocate strings, lists, maps and closures. Each has a fixed size in a model
([src/memory.ts](../src/memory.ts)): a string 16 bytes plus 2 per character, a list 32 plus 8 per slot, a
map 64 plus 40 per entry, a closure 32 plus 8 per captured value. Numbers, booleans and `nil` live in their
8-byte slot.

The VM adds every allocation to a running total. As long as `live + allocated since the last walk + new`
stays under the limit, nothing else happens. When it would pass the limit, the VM walks everything
reachable from the value stack and the globals to find the exact live size: iteratively (an explicit work
list, no recursion), with an epoch mark on each object (so shared and cyclic data count once), counting
each distinct string of up to 12 characters once and a longer string once for every slot that holds it (in
V8, equal long strings are usually separate copies; a script cannot tell, so the walk assumes copies and
a long string passed down several calls counts several times, D-020), and skipping program constants. If the
reachable size plus the new allocation still exceeds the limit, the script fails with `out_of_memory`; otherwise the total is reset to the
measured size and the script continues. Garbage therefore never counts against a script, and the moment of
failure depends only on the script, not on V8's collector.

A walk is work the host does for the script, so in the weighted model it is charged as fuel, and charged
its worst case before it starts (one unit per 16 slots and objects it could visit). Experiment C compares
the model with V8's real heap: within a factor of 5.29 for every kind of value measured, the largest gap
being separate copies of 12-character strings, which the model counts once.

### Capabilities and the boundary

`use print, sense` compiles into the program's import list. `new VM(program, { capabilities })` links them:
a capability the host did not grant is a `LinkError` with a diagnostic pointing at the `use` line, before
any code runs. In the bytecode, a capability call is a `CALL_HOST` instruction with the import's index and the argument
count;
capabilities and built-ins are not values, so a script cannot store one, pass it, or reach any other
host function.

Arguments cross into the host as fresh plain data (`toHost` in [src/host.ts](../src/host.ts)): numbers,
strings, booleans, `null`, arrays and plain objects. Functions are refused, as are cycles, nesting deeper
than the limit and values larger than `maxHostValueBytes`. Object keys are defined with
`Object.defineProperty`, so a key named `__proto__` is an ordinary property and cannot reach a prototype.
Results come back the same way (`fromHost`), and their size is reserved against the memory limit; a map
key longer than 4,096 characters is refused, as in scripts (D-023). A host function that throws becomes a
`host` runtime error in the script; the exception does not propagate. A host function that returns a Promise
is refused the same way, and the Promise gets a handler so that its later rejection cannot end the host
process (D-024). The arguments' copies are charged by the items copied (D-021); the copy of a run's final
value for `run()` or `call()` is not charged, but it is bounded by `maxHostValueBytes`.

### Determinism

The same program, seed and fuel give the same result on every run, because nothing in the VM depends on
the outside world:

* no clock and no host randomness: `rand()` is xoshiro128\*\* seeded through splitmix32, using only 32-bit
  integer arithmetic (`Math.imul`, `>>> 0`);
* maps keep insertion order, and every iteration is over that order;
* arithmetic is IEEE 754 doubles with operations whose results are fully specified (`+ - * / %`, `floor`,
  `sqrt` and friends); there is no `sin` or `cos`, whose results JavaScript leaves to the engine;
* numbers become text by ECMAScript's shortest round-trip algorithm;
* memory failures come from the model, not from the host's heap.

Experiment G checks it: 4 separate Node processes, including one with every JIT tier off (`--jitless`) and
one with a tiny young generation (so the collector runs constantly), computed the same hash over 300
programs, and slicing every program into 97-unit runs changed nothing.

## 4. The debugger

A program compiled with `debug: true` has a `LINE` instruction at the start of every statement. `LINE` costs
no fuel, so a debug build uses exactly the fuel of a release build and gives the same output. When the
debugger is active (breakpoints set or a step requested), `LINE` checks:

* **breakpoint**: is this line in the set?
* **step into**: stop at the next `LINE` anywhere;
* **step over**: stop at the next `LINE` in this frame or a caller (frame depth at most the starting depth);
* **step out**: stop at the next `LINE` after the current frame returned.

A stop returns `{ status: "paused", pause: { reason, line, span, fn } }`. `inspect()` then returns every
frame, innermost first, with its function name, position, the locals whose live range covers the current
instruction, and the captured values; plus the globals, fuel and memory figures. Values are shown as
bounded previews (a list that contains itself prints as `[1, [...]]`). The release build has no `LINE`
instructions, so debugging support costs nothing when it is not compiled in; with it compiled in but no
breakpoint set, a debug build took 0.93x to 1.18x the time of a release build (RESULTS.md section 1; under
1.00x is timing noise).

## 5. Errors with source spans

Every diagnostic and runtime error carries a span. `formatDiagnostic` and `formatRuntimeError` render a
code frame in the style of rustc:

```
error[unknown-name]: unknown name `helth`
  --> typo.ronin:12:7
   |
12 | print(helth - damage(30))
   |       ^^^^^
   = hint: did you mean `health`?
```

Runtime errors point at the operator or call that failed (the span of the faulting instruction, kept by the
compiler) and add a stack trace with the call site in every frame. Names and values quoted in messages pass
through `printable()`, which escapes control characters and shortens long text.

## 6. The baseline and the tests

[src/treewalk.ts](../src/treewalk.ts) is a second engine: a tree-walking interpreter over the same resolved
syntax tree, with the same built-ins and the same checks. It exists for two reasons. It is the baseline
for the speed comparison (experiment A: the VM was 1.30x to 4.24x as fast, geometric mean 2.24x). And it is
an oracle: random programs run on both engines must agree on status, value, error kind, message, position
and every printed line ([tests/differential.test.ts](../tests/differential.test.ts), experiment E).

The program generator ([tests/support/generator.ts](../tests/support/generator.ts)) writes well-formed
programs from a seed, with a "hostility" knob that plants faults: type errors, bad indexes, endless loops,
runaway recursion, strings that double. The fuzz campaigns ([tests/fuzz.test.ts](../tests/fuzz.test.ts),
experiment D) also mutate tokens and characters of generated programs and feed random text, then check the
host's invariants: no exception reaches the host, no `internal` error, fuel never above the budget, memory
never above the limit.

## 7. The playground

The playground ([playground/app.ts](../playground/app.ts)) runs the VM in the page. It never blocks the
page: a run gets at most 250,000 units of fuel per animation frame, and when it stops for fuel before its
total budget is spent the page gives it the next slice on the next frame. This is the same resumable fuel a
game would use per tick. The page shows the fuel and memory meters, the output, the frames of a paused run
and the disassembly. The grid world in the "agent" examples is a mock written for the examples
([examples/world.ts](../examples/world.ts)).

The server ([playground/server.ts](../playground/server.ts)) only serves the built files, on 127.0.0.1,
with a strict Content-Security-Policy (D-017). Scripts never reach the server.

## References

* Vaughan R. Pratt. "Top Down Operator Precedence." POPL 1973. https://doi.org/10.1145/512927.512931
* Robert Nystrom. *Crafting Interpreters.* Genever Benning, 2021. https://craftinginterpreters.com/
* Roberto Ierusalimschy, Luiz Henrique de Figueiredo, Waldemar Celes. "The Implementation of Lua 5.0."
  Journal of Universal Computer Science 11(7), 2005. https://www.lua.org/doc/jucs05.pdf
* Yunhe Shi, Kevin Casey, M. Anton Ertl, David Gregg. "Virtual Machine Showdown: Stack Versus Registers."
  ACM TACO 4(4), 2008. https://doi.org/10.1145/1328195.1328197
* Daniel Perez, Benjamin Livshits. "Broken Metre: Attacking Resource Metering in EVM." NDSS 2020.
  https://arxiv.org/abs/1909.07220
* Mark S. Miller. *Robust Composition: Towards a Unified Approach to Access Control and Concurrency
  Control.* PhD thesis, Johns Hopkins University, 2006. http://www.erights.org/talks/thesis/
* Xuejun Yang, Yang Chen, Eric Eide, John Regehr. "Finding and Understanding Bugs in C Compilers." PLDI
  2011. https://doi.org/10.1145/1993498.1993532
* David Blackman, Sebastiano Vigna. "Scrambled Linear Pseudorandom Number Generators." ACM TOMS 47(4),
  2021. https://doi.org/10.1145/3460772
* Nicholas Boucher, Ross Anderson. "Trojan Source: Invisible Vulnerabilities." 2021 (CVE-2021-42574).
  https://arxiv.org/abs/2111.00169
