import type { Capabilities } from "../../src/index.ts";

/**
 * Programs written to take as much host time as possible per instruction: each spends its time in one
 * instruction or built-in whose work grows with the size of its operands. Under a flat cost model
 * (one unit per instruction) they are far slower per unit of fuel than ordinary programs; the weighted
 * model is meant to keep them in line. Experiment F measures both.
 */
export interface Adversary {
  readonly name: string;
  readonly what: string;
  readonly source: string;
  readonly memoryLimit?: number;
  readonly capabilities?: Capabilities;
}

const BIG = "let a = \"x\"\nfor i in 0..16 { a = a + a }\n"; // a 65,536-character string

export const ADVERSARIES: readonly Adversary[] = [
  {
    name: "string-compare",
    what: "== on two equal 65,537-character strings built separately",
    // Two separate concatenations, so V8 cannot answer by comparing pointers (slice(a, 0) returns `a` itself).
    source: `${BIG}let b = a + "z"\nlet c = a + "z"\nlet n = 0\nfor i in 0..3000 { if b == c { n += 1 } }\nreturn n`,
  },
  {
    name: "string-order",
    what: "< on two 65,536-character strings that differ at the end",
    source: `${BIG}let b = a + "x"\nlet c = a + "y"\nlet n = 0\nfor i in 0..3000 { if b < c { n += 1 } }\nreturn n`,
  },
  {
    name: "sort-strings",
    what: "sort() of 1,000 strings of 1,000 characters with a long common prefix",
    source: `let p = "q"\nfor i in 0..10 { p = p + p }\nlet n = 0\nfor r in 0..10 {\n  let xs = []\n  for i in 0..1000 { push(xs, p + str((i * 7919) % 1000)) }\n  sort(xs)\n  n += len(xs)\n}\nreturn n`,
  },
  {
    name: "split",
    what: "split() of a 200,000-character string",
    source: `let s = "ab,"\nfor i in 0..16 { s = s + s }\nlet n = 0\nfor r in 0..20 { n += len(split(s, ",")) }\nreturn n`,
  },
  {
    name: "join",
    what: "join() of 10,000 strings",
    source: `let xs = []\nfor i in 0..10000 { push(xs, "item") }\nlet n = 0\nfor r in 0..60 { n += len(join(xs, ",")) }\nreturn n`,
  },
  {
    name: "str-of-list",
    what: "str() of a list of 5,000 numbers",
    source: `let xs = []\nfor i in 0..5000 { push(xs, i * 1.5) }\nlet n = 0\nfor r in 0..40 { n += len(str(xs)) }\nreturn n`,
  },
  {
    name: "index-of",
    what: "index_of() searching a 65,536-character string",
    source: `${BIG}let b = a + "needle"\nlet n = 0\nfor r in 0..300 { n += index_of(b, "needle") }\nreturn n`,
  },
  {
    name: "map-keys",
    what: "keys() of a 5,000-key map",
    source: `let m = {}\nfor i in 0..5000 { m["k" + str(i)] = i }\nlet n = 0\nfor r in 0..100 { n += len(keys(m)) }\nreturn n`,
  },
  {
    name: "map-loop",
    what: "for over a 5,000-key map (the loop copies the keys first)",
    source: `let m = {}\nfor i in 0..5000 { m["k" + str(i)] = i }\nlet n = 0\nfor r in 0..100 {\n  for k in m { if k == "k1" { n += 1 } }\n}\nreturn n`,
  },
  {
    name: "slice-list",
    what: "slice() copying a 50,000-item list",
    source: `let xs = []\nfor i in 0..50000 { push(xs, i) }\nlet n = 0\nfor r in 0..60 { n += len(slice(xs, 1)) }\nreturn n`,
  },
  {
    name: "host-copy",
    what: "passing a 5,000-item list to a host capability (copied out each call)",
    source: `use see\nlet xs = []\nfor i in 0..5000 { push(xs, i) }\nfor r in 0..300 { see(xs) }\nreturn 0`,
    capabilities: { see: { fn: () => null, arity: 1, cost: 10 } },
  },
  {
    name: "memory-walks",
    what: "allocating garbage next to a 60,000-item live list with little headroom (many heap walks)",
    source: `let keep = []\nfor i in 0..60000 { push(keep, i) }\nlet n = 0\nfor r in 0..20000 {\n  let tmp = [r, r, r, r]\n  n += len(tmp)\n}\nreturn n`,
    memoryLimit: 600 * 1024,
  },
  {
    name: "insert-front",
    what: "insert() at the front of a 20,000-item list (shifts every item)",
    source: `let xs = []\nfor i in 0..20000 { push(xs, i) }\nfor r in 0..300 {\n  insert(xs, 0, r)\n  let x = pop(xs)\n}\nreturn len(xs)`,
  },
];
