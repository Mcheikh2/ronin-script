import { Rng } from "../../src/rng.ts";

/**
 * A seeded generator of random Ronin Script programs for fuzzing, differential testing and benchmarks.
 * It tracks the type of every variable so most programs run to the end and exercise loops, calls,
 * closures, strings, lists, maps and host calls; with probability `hostility` it plants something
 * that should fail or run away (a type error, a bad index or key, endless loops and recursion, a
 * doubling string). Same seed, same program.
 */
export interface GeneratorOptions {
  /** Statements at the top level (default 14). */
  readonly statements?: number;
  /** Chance that a statement is a planted failure (0 to 1, default 0.04); an expression, a tenth of that. */
  readonly hostility?: number;
}

type T = "num" | "str" | "bool" | "list" | "map";

interface Var {
  readonly name: string;
  readonly type: T;
  /** Integer loop variable: safe as an index after `% len(...)`. */
  readonly int: boolean;
}

interface Fn {
  readonly name: string;
  readonly arity: number;
}

const TYPES: readonly T[] = ["num", "str", "bool", "list", "map"];
const MAP_KEYS = ["hp", "x", "y"] as const;
const WORDS = ["", "a", "ab", "ronin", "x y", "\\n", "\\\"q\\\"", "\\u{3ba}", "0", "-1.5"] as const;
const CMP = ["<", "<=", ">", ">=", "==", "!="] as const;

class Gen {
  readonly #rng: Rng;
  readonly #hostility: number;
  readonly #out: string[] = [];
  #indent = 0;
  #scopes: Var[][] = [[]];
  readonly #fns: Fn[] = [];
  #loopDepth = 0;
  #inFunction = false;
  #blockDepth = 0;
  #counter = 0;

  constructor(seed: number, hostility: number) {
    this.#rng = new Rng(seed);
    this.#hostility = hostility;
  }

  #int(n: number): number {
    return this.#rng.nextBelow(n);
  }
  #chance(p: number): boolean {
    return this.#rng.nextFloat() < p;
  }
  #hostile(): boolean {
    return this.#chance(this.#hostility);
  }
  /** Expressions are many, so each is planted wrong ten times less often than a statement. */
  #hostileExpr(): boolean {
    return this.#chance(this.#hostility / 10);
  }
  #pick<U>(xs: readonly U[]): U {
    return xs[this.#int(xs.length)]!;
  }
  #fresh(prefix: string): string {
    return `${prefix}${this.#counter++}`;
  }
  #line(s: string): void {
    this.#out.push(`${"  ".repeat(this.#indent)}${s}`);
  }
  #vars(type?: T): Var[] {
    const all = this.#scopes.flat();
    return type === undefined ? all : all.filter((v) => v.type === type);
  }
  #declare(v: Var): void {
    this.#scopes[this.#scopes.length - 1]!.push(v);
  }

  program(statements: number): string {
    this.#line("use print, sense");
    for (const type of TYPES) {
      if (type === "bool" && this.#chance(0.5)) continue;
      const name = this.#fresh("g");
      this.#line(`let ${name} = ${this.#expr(type, 2)}`);
      this.#declare({ name, type, int: false });
    }
    if (this.#chance(0.5)) this.#recursiveFn();
    const fns = this.#int(4);
    for (let i = 0; i < fns; i++) this.#functionDecl();
    for (let i = 0; i < statements; i++) this.#statement();
    for (const v of this.#scopes[0]!.slice(0, 3)) this.#line(`print(${v.name})`);
    return `${this.#out.join("\n")}\n`;
  }

  /** A bounded recursive function (Fibonacci-like), or with hostility an endless one. */
  #recursiveFn(): void {
    const name = this.#fresh("rec");
    const endless = this.#hostile();
    this.#line(`fn ${name}(n) {`);
    this.#indent++;
    if (!endless) this.#line("if n < 2 { return n }");
    this.#line(`return ${name}(n - 1) + ${name}(n - 2)`);
    this.#indent--;
    this.#line("}");
    this.#fns.push({ name, arity: 1 });
  }

  #functionDecl(): void {
    const name = this.#fresh("f");
    const arity = this.#int(3);
    const params: Var[] = Array.from({ length: arity }, () => ({ name: this.#fresh("p"), type: "num", int: false }));
    this.#line(`fn ${name}(${params.map((p) => p.name).join(", ")}) {`);
    this.#indent++;
    const saved = this.#scopes;
    this.#scopes = [this.#scopes[0]!.slice(), params];
    const wasIn = this.#inFunction;
    this.#inFunction = true;
    const n = 1 + this.#int(4);
    for (let i = 0; i < n; i++) this.#statement();
    this.#line(`return ${this.#expr("num", 2)}`);
    this.#inFunction = wasIn;
    this.#scopes = saved;
    this.#indent--;
    this.#line("}");
    // Declared after its body, so it only calls earlier functions: no unplanned recursion.
    this.#fns.push({ name, arity });
  }

  #block(body: () => void, declare?: Var): void {
    this.#indent++;
    this.#scopes.push(declare !== undefined ? [declare] : []);
    this.#blockDepth++;
    body();
    this.#blockDepth--;
    this.#scopes.pop();
    this.#indent--;
  }

  #statements(n: number): void {
    for (let i = 0; i < n; i++) this.#statement();
  }

  #statement(): void {
    const roll = this.#int(100);
    if (roll < 16) {
      const type = this.#pick(TYPES);
      const name = this.#fresh("v");
      this.#line(`let ${name} = ${this.#expr(type, 3)}`);
      this.#declare({ name, type, int: false });
    } else if (roll < 30) {
      const v = this.#pick(this.#vars());
      if (v.int) {
        this.#line(`print(${v.name})`);
      } else if (v.type === "num" && this.#chance(0.6)) {
        this.#line(`${v.name} ${this.#pick(["+=", "-=", "*="])} ${this.#expr("num", 1)}`);
      } else if (v.type === "str" && this.#chance(0.5)) {
        this.#line(`${v.name} += ${this.#expr("str", 1)}`);
      } else {
        this.#line(`${v.name} = ${this.#expr(v.type, 2)}`);
      }
    } else if (roll < 40) {
      this.#line(`print(${this.#expr(this.#pick(TYPES), 3)})`);
    } else if (roll < 48 && this.#blockDepth < 3) {
      this.#line(`if ${this.#expr("bool", 2)} {`);
      this.#block(() => this.#statements(1 + this.#int(3)));
      if (this.#chance(0.5)) {
        this.#line("} else {");
        this.#block(() => this.#statements(1 + this.#int(2)));
      }
      this.#line("}");
    } else if (roll < 57 && this.#blockDepth < 3) {
      const i: Var = { name: this.#fresh("i"), type: "num", int: true };
      const to = this.#hostile() ? "1e9" : String(this.#int(10));
      this.#line(`for ${i.name} in ${this.#int(3)}..${to} {`);
      this.#loopDepth++;
      this.#block(() => {
        this.#statements(1 + this.#int(3));
        if (this.#chance(0.2)) this.#line(`if ${i.name} > ${this.#int(8)} { break }`);
        if (this.#chance(0.15)) this.#line(`if ${i.name} % 2 == 0 { continue }`);
      }, i);
      this.#loopDepth--;
      this.#line("}");
    } else if (roll < 63 && this.#blockDepth < 3) {
      const x: Var = { name: this.#fresh("x"), type: "num", int: false };
      // Loop over a copy, so pushing to the list inside the loop cannot make it endless.
      const lists = this.#vars("list");
      const seq = lists.length > 0 && this.#chance(0.7) ? `slice(${this.#pick(lists).name}, 0)` : this.#listLiteral(2);
      this.#line(`for ${x.name} in ${seq} {`);
      this.#loopDepth++;
      this.#block(() => this.#statements(1 + this.#int(2)), x);
      this.#loopDepth--;
      this.#line("}");
    } else if (roll < 67 && this.#blockDepth < 3) {
      const w = this.#fresh("w");
      this.#line(`let ${w} = 0`);
      const endless = this.#hostile();
      this.#line(`while ${endless ? "true" : `${w} < ${this.#int(8)}`} {`);
      this.#loopDepth++;
      // No `continue` here: it would skip the increment. `break` is fine.
      this.#block(() => {
        this.#statements(1 + this.#int(2));
        this.#line(`${w} += 1`);
      });
      this.#loopDepth--;
      this.#line("}");
    } else if (roll < 74) {
      const lists = this.#vars("list");
      if (lists.length === 0) return this.#statement();
      const xs = this.#pick(lists).name;
      if (this.#hostile()) this.#line(`print(pop(${xs}))`);
      else if (this.#chance(0.8)) this.#line(`push(${xs}, ${this.#expr("num", 2)})`);
      else this.#line(`${xs}[${this.#index(xs)}] = ${this.#expr("num", 1)}`);
    } else if (roll < 79) {
      const maps = this.#vars("map");
      if (maps.length === 0) return this.#statement();
      const m = this.#pick(maps).name;
      if (this.#chance(0.5)) this.#line(`${m}.${this.#pick(MAP_KEYS)} ${this.#pick(["=", "+="])} ${this.#expr("num", 1)}`);
      else this.#line(`${m}["k" + str(${this.#int(5)})] = ${this.#expr("num", 1)}`);
    } else if (roll < 84 && this.#fns.length > 0) {
      this.#line(`print(${this.#call()})`);
    } else if (roll < 87) {
      const s = this.#fresh("s");
      this.#line(`let ${s} = "ab"`);
      const rounds = this.#hostile() ? 40 : 1 + this.#int(6);
      this.#line(`for k in 0..${rounds} { ${s} = ${s} + ${s} }`);
      this.#declare({ name: s, type: "str", int: false });
    } else if (roll < 91) {
      this.#line(`print(sense(${this.#expr(this.#pick(TYPES), 1)}).ok)`);
    } else if (roll < 94 && this.#loopDepth > 0) {
      this.#line("break");
    } else if (roll < 97 && this.#inFunction) {
      this.#line(`return ${this.#expr("num", 2)}`);
    } else if (this.#hostile()) {
      this.#line(this.#pick([
        `print(${this.#expr("str", 1)} + ${this.#expr("num", 1)})`,
        `print(${this.#expr("map", 1)}.missing)`,
        `print(${this.#expr("list", 1)}[99])`,
        `print(1 / (${this.#expr("num", 1)} * 0))`,
        `print(len(${this.#expr("num", 1)}))`,
      ]));
    } else {
      this.#line(`print(str(${this.#expr(this.#pick(TYPES), 2)}))`);
    }
  }

  /** A call of a declared function with number arguments; with hostility, the wrong count. */
  #call(): string {
    const f = this.#pick(this.#fns);
    const n = this.#hostile() ? f.arity + 1 : f.arity;
    const args = Array.from({ length: n }, () => (f.name.startsWith("rec") ? `${this.#intExpr()} % 14` : this.#expr("num", 1)));
    return `${f.name}(${args.join(", ")})`;
  }

  /** An index into the list named `xs` that is in range while the list is not empty. */
  #index(xs: string): string {
    return `${this.#intExpr()} % len(${xs})`;
  }

  /** An expression that always gives a whole number. */
  #intExpr(): string {
    const ints = this.#vars("num").filter((v) => v.int);
    const roll = this.#int(4);
    if (roll === 0 && ints.length > 0) return this.#pick(ints).name;
    if (roll === 1) {
      const lists = this.#vars("list");
      if (lists.length > 0) return `len(${this.#pick(lists).name})`;
    }
    return String(this.#int(9));
  }

  #listLiteral(depth: number): string {
    const n = 1 + this.#int(4);
    return `[${Array.from({ length: n }, () => this.#expr("num", depth - 1)).join(", ")}]`;
  }

  #mapLiteral(depth: number): string {
    return `{${MAP_KEYS.map((k) => `${k}: ${this.#expr("num", depth - 1)}`).join(", ")}}`;
  }

  #leaf(type: T): string {
    const vars = this.#vars(type);
    if (vars.length > 0 && this.#chance(0.5)) return this.#pick(vars).name;
    switch (type) {
      case "num": return this.#pick(["0", "1", "2", "3", "7", "10", "-4", "0.5", "-2.25", "1e3", "0x1F"]);
      case "str": return `"${this.#pick(WORDS)}"`;
      case "bool": return this.#pick(["true", "false"]);
      case "list": return this.#listLiteral(1);
      case "map": return this.#mapLiteral(1);
    }
  }

  #expr(type: T, depth: number): string {
    if (this.#hostileExpr()) {
      // A wrong type where `type` is expected.
      return this.#leaf(this.#pick(TYPES.filter((t) => t !== type)));
    }
    if (depth <= 0 || this.#chance(0.3)) return this.#leaf(type);
    const sub = (t: T): string => this.#expr(t, depth - 1);
    const roll = this.#int(10);
    switch (type) {
      case "num": {
        if (roll < 3) return `(${sub("num")} ${this.#pick(["+", "-", "*"])} ${sub("num")})`;
        if (roll < 4) return `(${sub("num")} / (abs(${sub("num")}) + 1))`;
        if (roll < 5) return `(${sub("num")} % (abs(${sub("num")}) + 1))`;
        if (roll < 6) return `len(${sub(this.#pick(["str", "list", "map"] as const))})`;
        if (roll < 7) {
          const lists = this.#vars("list");
          if (lists.length > 0) {
            const xs = this.#pick(lists).name;
            return `${xs}[${this.#index(xs)}]`;
          }
          return `${this.#listLiteral(depth)}[0]`;
        }
        if (roll < 8) {
          const maps = this.#vars("map");
          return maps.length > 0 ? `${this.#pick(maps).name}.${this.#pick(MAP_KEYS)}` : `get(${sub("map")}, "hp", 0)`;
        }
        if (roll < 9 && this.#fns.length > 0) return this.#call();
        if (roll < 9) return `(fn(z) { return z * 2 })(${sub("num")})`;
        return this.#pick([
          `abs(${sub("num")})`, `floor(${sub("num")})`, `round(${sub("num")})`, `min(${sub("num")}, ${sub("num")})`,
          `max(${sub("num")}, ${sub("num")})`, `clamp(${sub("num")}, 0, 10)`, `rand(${1 + this.#int(10)})`,
          `index_of(${sub("str")}, "a")`, `(-${sub("num")})`, `get(${sub("map")}, "k1", 0)`,
        ]);
      }
      case "str": {
        if (roll < 4) return `(${sub("str")} + ${sub("str")})`;
        if (roll < 6) return `str(${sub(this.#pick(TYPES))})`;
        if (roll < 7) return `slice(${sub("str")}, ${this.#int(3)})`;
        if (roll < 8) return `join(split(${sub("str")}, " "), "-")`;
        if (roll < 9) return `type(${sub(this.#pick(TYPES))})`;
        return `join(keys(${sub("map")}), ",")`;
      }
      case "bool": {
        if (roll < 4) return `(${sub("num")} ${this.#pick(CMP)} ${sub("num")})`;
        if (roll < 5) return `(${sub("str")} ${this.#pick(CMP)} ${sub("str")})`;
        if (roll < 7) return `(${sub("bool")} ${this.#pick(["and", "or"])} ${sub("bool")})`;
        if (roll < 8) return `(not ${sub("bool")})`;
        if (roll < 9) return `has(${sub("map")}, "${this.#pick(["hp", "k1", "zz"])}")`;
        return `(${sub("list")} == ${sub("list")})`;
      }
      case "list": {
        if (roll < 5) return this.#listLiteral(depth);
        const lists = this.#vars("list");
        if (roll < 8 && lists.length > 0) return `slice(${this.#pick(lists).name}, 0, ${1 + this.#int(4)})`;
        return `[len(${sub("str")}), ${sub("num")}]`;
      }
      case "map": {
        if (roll < 7) return this.#mapLiteral(depth);
        const maps = this.#vars("map");
        if (maps.length > 0) return this.#pick(maps).name;
        return this.#mapLiteral(depth);
      }
    }
  }
}

export function generateProgram(seed: number, options: GeneratorOptions = {}): string {
  return new Gen(seed, options.hostility ?? 0.04).program(options.statements ?? 14);
}

/** Character-level mutations of a program: insert, delete, replace and duplicate slices. */
export function mutate(source: string, seed: number, edits = 3): string {
  const rng = new Rng(seed);
  // Includes a control character, a non-ASCII letter and both halves of a surrogate pair, so
  // mutations can produce lone surrogates.
  const alphabet = "(){}[],.:;=+-*/%<>!\"\\ \n\tabcxyz019_#'&|^~`$@?\u00e9\ud834\udd1e\u0000";
  let s = source;
  for (let i = 0; i < edits; i++) {
    const at = s.length === 0 ? 0 : rng.nextBelow(s.length + 1);
    switch (rng.nextBelow(4)) {
      case 0: s = s.slice(0, at) + alphabet[rng.nextBelow(alphabet.length)]! + s.slice(at); break;
      case 1: s = s.slice(0, at) + s.slice(at + 1 + rng.nextBelow(4)); break;
      case 2: s = s.slice(0, at) + alphabet[rng.nextBelow(alphabet.length)]! + s.slice(at + 1); break;
      default: {
        const len = rng.nextBelow(12);
        s = s.slice(0, at) + s.slice(at, at + len) + s.slice(at);
      }
    }
  }
  return s;
}

const MUTANT_NUMBERS = ["0", "1", "-1", "2", "0.5", "1e9", "1e308", "-0", "65536"] as const;
const MUTANT_STRINGS = ["\"\"", "\"x\"", "\"hp\"", `"${"long".repeat(40)}"`] as const;
const MUTANT_OPS = ["+", "-", "*", "/", "%", "<", "<=", ">", ">=", "==", "!="] as const;
/** Names the generator makes: a prefix and a counter. Built-ins and capabilities are left alone. */
const GENERATED_NAME = /^(?:g|v|f|p|i|x|w|s|q|rec)\d+$/;

/**
 * Token-level mutations that mostly keep a program well-formed, so the mutant reaches the engines:
 * numbers, strings and binary operators are swapped for others, generated names for other generated
 * names, and now and then a line is dropped or repeated.
 */
export function mutateTokens(source: string, seed: number, edits = 2): string {
  const rng = new Rng(seed);
  let s = source;
  for (let e = 0; e < edits; e++) {
    if (rng.nextBelow(8) === 0) {
      const lines = s.split("\n");
      const at = rng.nextBelow(lines.length);
      if (rng.nextBelow(2) === 0) lines.splice(at, 1);
      else lines.splice(at, 0, lines[at]!);
      s = lines.join("\n");
      continue;
    }
    // Hex numbers and compound assignments are matched so that they are never split.
    const re = /0x[0-9A-Fa-f]+|[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?(?:e\d+)?| (?:==|!=|<=|>=|[-+*\/%<>]) |[-+*\/%]=|"(?:[^"\\\n]|\\.)*"/g;
    const tokens: { text: string; index: number }[] = [];
    const names = new Set<string>();
    for (let m = re.exec(s); m !== null; m = re.exec(s)) {
      const text = m[0];
      if (GENERATED_NAME.test(text)) names.add(text);
      if (/^\d|^"|^ /.test(text) || GENERATED_NAME.test(text)) tokens.push({ text, index: m.index });
    }
    if (tokens.length === 0) break;
    const t = tokens[rng.nextBelow(tokens.length)]!;
    let replacement: string;
    if (/^\d/.test(t.text)) replacement = MUTANT_NUMBERS[rng.nextBelow(MUTANT_NUMBERS.length)]!;
    else if (t.text.startsWith("\"")) replacement = MUTANT_STRINGS[rng.nextBelow(MUTANT_STRINGS.length)]!;
    else if (t.text.startsWith(" ")) replacement = ` ${MUTANT_OPS[rng.nextBelow(MUTANT_OPS.length)]!} `;
    else {
      const pool = [...names];
      replacement = pool[rng.nextBelow(pool.length)]!;
    }
    s = s.slice(0, t.index) + replacement + s.slice(t.index + t.text.length);
  }
  return s;
}
