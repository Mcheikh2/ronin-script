# The Ronin Script language

A reference for script authors. Every rule on this page is exercised by the unit tests
(`tests/semantics.test.ts` runs each example on both engines; `tests/frontend.test.ts` covers the
compile errors).

## A whole script

```
// An agent's turn: two capabilities granted by the host.
use sense, act

let visits = {}

fn key(x, y) { return str(x) + "," + str(y) }

fn tick() {
  let view = sense()
  visits[key(view.x, view.y)] = get(visits, key(view.x, view.y), 0) + 1
  for d in ["north", "east", "south", "west"] {
    if not view[d].wall {
      act(d)
      return
    }
  }
}
```

The host runs the top level once, then calls `tick()` with a fuel budget each game tick
(see `examples/embed.ts`).

## Lexical structure

* Comments start with `//` and run to the end of the line.
* A line break ends a statement when the line ends with a name, a literal, `)`, `]`, `}`, `return`,
  `break` or `continue` (Go's rule). Inside `( )` and `[ ]` line breaks are ignored, so long calls and
  lists can span lines. `;` can also separate statements on one line.
* Names: letters, digits and `_`, not starting with a digit, at most 128 characters.
* Numbers: `42`, `3.25`, `1e6`, `2.5e-3`, `0xff`. All numbers are IEEE 754 doubles.
* Strings: double quotes only, with the escapes `\n \t \r \0 \\ \"` and `\u{1F600}`.
* Keywords: `let fn if else while for in return break continue true false nil and or not use`.
  Keywords may be used as field names (`m.in`).
* Refused anywhere, even in comments and strings: control characters other than tab, line feed and
  carriage return; DEL; a carriage return not followed by a line feed; the Unicode bidirectional controls
  U+202A to U+202E and U+2066 to U+2069. A string that needs one writes it as an escape.
* Common characters from other languages get a hint: `&&` (use `and`), `!` (use `not`), single quotes
  (use double quotes), `#` (comments start with `//`).

## Values

| Type | Literal | Notes |
|---|---|---|
| nil | `nil` | Nothing. A function without `return` gives `nil`. |
| bool | `true`, `false` | |
| number | `7`, `-0.5`, `1e21` | `/` never rounds (`7 / 2` is `3.5`); `%` is floored (`-7 % 3` is `2`). |
| string | `"ronin"` | Immutable. `+` joins two strings; `s[0]` and `s[-1]` read one character. |
| list | `[1, "a", nil]` | Indexes start at 0; negative indexes count from the end. |
| map | `{hp: 10, "two words": 1}` | Keys are strings of at most 4,096 characters, kept in insertion order. `m.hp` and `m["hp"]` are the same. |
| function | `fn(x) { return x * 2 }` | Named with `fn name() {}` or anonymous. |

Only `nil` and `false` are false in a condition; `0` and `""` are true.

Equality: numbers, strings, bools and nil compare by value; lists, maps and functions by identity
(`[1] == [1]` is `false`). Values of different types are never equal (`0 == false` is `false`). `<`,
`<=`, `>` and `>=` compare two numbers or two strings.

There are no implicit conversions: `"a" + 1` is a type error; write `"a" + str(1)`.

## Operators

From loosest to tightest:

| Level | Operators | Notes |
|---|---|---|
| 1 | `or` | Returns the first true operand, or the last one: `nil or "default"` is `"default"`. |
| 2 | `and` | Returns the first false operand, or the last one. |
| 3 | `not` | `not a == b` is `not (a == b)`. |
| 4 | `== != < <= > >=` | Not chainable: `a < b < c` is an error with a hint. |
| 5 | `+ -` | |
| 6 | `* / %` | |
| 7 | unary `-` | `-a * b` is `(-a) * b`. |
| 8 | call `f(x)`, index `xs[i]`, field `m.name` | |

Assignment is a statement, not an expression: `=`, `+=`, `-=`, `*=`, `/=`, `%=` on a variable, an index
or a field. A compound assignment evaluates its target once (`xs[i()] += 5` calls `i` once).

## Statements

```
let x = 1                      // declare; every variable must be declared before use
x = x + 1                      // assign
if x > 1 { ... } else if x == 1 { ... } else { ... }
while cond { ... }
for i in 0..10 { ... }         // 0 to 9; a range is evaluated once; 3..0 runs zero times
for item in list { ... }       // sees items added during the loop
for ch in "text" { ... }       // one-character strings
for key in map { ... }         // keys in insertion order (the loop iterates a copy of the keys)
break
continue
return value                   // at the top level, ends the script with a value
{ ... }                        // a block with its own scope
```

The loop variable is a fresh variable on each iteration. A block may shadow a variable of an outer block;
declaring the same name twice in one block is an error. An expression statement must do something (a call
or an assignment): `x == 1` on its own line is refused with the hint that `=` assigns.

## Functions and closures

```
fn fib(n) {
  if n < 2 { return n }
  return fib(n - 1) + fib(n - 2)
}
let double = fn(x) { return x * 2 }
```

Top-level functions are hoisted: they can be called before their declaration, and they can read top-level
variables declared later (at run time the variable must be set by then). Functions take at most 16
parameters, and a call must pass exactly as many arguments as the function takes.

A closure copies the values of the outer locals it uses when it is created. A local cannot be assigned
after a closure captured it, and a closure cannot assign an outer local; the compiler says so:

```
error[assign-captured]: cannot assign to `n` here: it belongs to an enclosing function
 --> c.ronin:4:5
  |
4 |     n += 1
  |     ^
  = hint: a closure receives a copy of the values it uses; keep shared state in a list or a map, or in a top-level variable
  = note: `n` is declared here (line 2)
```

Shared state lives in a list or a map (`let state = {count: 0}`), which closures share by reference, or in
a top-level variable.

## Capabilities

`use name, other` at the top of a script, before any other statement, declares the host functions the
script calls. The host must grant every one when it creates the VM, or the script does not start (a link
error lists what is missing). Capabilities and built-ins can only be called; they cannot be stored in a
variable, list or map, or passed as values. Arguments go to the host as copies (no functions, no cycles,
limited depth and size), and results come back as copies. A capability must return its result at once: one that
returns a Promise (an `async` function) gives a `host` error.

## Built-in functions

Built-in names are reserved: a script cannot declare a variable or function with one of these names.

| Function | What it does |
|---|---|
| `len(x)` | Number of items in a list or map, or characters in a string. |
| `push(list, value)` | Append a value to the end of a list. Returns nil. |
| `pop(list)` | Remove and return the last item of a list. |
| `insert(list, index, value)` | Insert a value before position index (`len(list)` appends). |
| `remove(list, index)` | Remove and return the item at index. |
| `keys(map)` | A new list of the map's keys, in insertion order. |
| `has(map, key)` | `true` if the map has the key. |
| `get(map, key, default)` | The value for key, or default (`nil` if omitted) when the key is missing. |
| `delete(map, key)` | Remove a key. Returns `true` if it was there. |
| `str(value)` | Text form of any value. |
| `num(text)` | The number written in a string, or `nil` if it is not a number. |
| `type(value)` | `"nil"`, `"bool"`, `"number"`, `"string"`, `"list"`, `"map"` or `"function"`. |
| `floor(x)` | Largest whole number not above x. |
| `ceil(x)` | Smallest whole number not below x. |
| `round(x)` | Nearest whole number; halves round up. |
| `abs(x)` | Absolute value. |
| `sqrt(x)` | Square root (IEEE 754, correctly rounded). x must not be negative. |
| `min(a, b)` | The smaller of two numbers. |
| `max(a, b)` | The larger of two numbers. |
| `clamp(x, lo, hi)` | x limited to the range [lo, hi]. |
| `rand()`, `rand(n)` | Seeded random: a number in [0, 1), or a whole number in [0, n). |
| `slice(seq, start, end)` | A new list or string from start up to (not including) end. Negative positions count from the end; positions past either end are clamped. |
| `join(list, separator)` | Join a list of strings with a separator (`""` if omitted). |
| `split(text, separator)` | A list of the parts of text between separators. |
| `index_of(seq, value)` | Position of the first match in a list or string, or -1. |
| `sort(list)` | Sort a list of numbers or of strings in place (stable). Returns nil. |

There is no `print` built-in: printing is a capability the host may grant (`use print`). There is no
clock, file, network or trigonometry function: a host that wants them grants them as capabilities.

## Errors

Compile errors and runtime errors carry a kind, a message, a source span and often a hint:

```
error[unknown-name]: unknown name `helth`
  --> typo.ronin:12:7
   |
12 | print(helth - damage(30))
   |       ^^^^^
   = hint: did you mean `health`?
```

Runtime error kinds: `type`, `arity`, `index`, `key`, `division-by-zero`, `value`, `uninitialized`,
`call-depth`, `stack-overflow`, `string-too-long`, `out-of-memory`, `host` (a capability failed or
returned something a script cannot hold), and `internal` (a bug in the engine, reported instead of
thrown; the fuzz campaigns in docs/RESULTS.md produced none). A runtime error includes a stack trace, innermost call first.
Running out of fuel is not an error: it is the `out_of_fuel` status, and the host may add fuel and resume.

## Limits

| Limit | Default | Set by |
|---|---|---|
| Fuel | 1,000,000 units | `VMOptions.fuel` |
| Memory (model bytes of reachable data) | 8 MiB | `VMOptions.memoryLimit` |
| Nested calls | 256 | `VMOptions.maxCallDepth` |
| Value-stack slots | 65,536 | `VMOptions.maxStackSlots` |
| Longest string built at run time | 1,048,576 characters | `VMOptions.maxStringLength` |
| One value crossing the host boundary | 1 MiB (model bytes) | `VMOptions.maxHostValueBytes` |
| Map key length | 4,096 characters | fixed: a longer key in a map literal is the compile error `key-too-long`; adding one at run time is a `value` error |
| Source length / tokens | 1,000,000 characters / 250,000 | `CompileOptions.limits` |
| Name length | 128 characters | `CompileOptions.limits` |
| Nesting of blocks and brackets / expression height | 64 / 256 | `CompileOptions.limits` |
| Parameters / call arguments | 16 / 64 | `CompileOptions.limits` |
| Locals per function / globals / imports / captures | 1,024 / 4,096 / 64 / 255 | `CompileOptions.limits` |
