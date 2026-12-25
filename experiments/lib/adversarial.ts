import type { Capabilities } from "../../src/index.ts";

/**
 * Programs written to take as much host time as possible per instruction: each spends its time in one
 * instruction or built-in whose work grows with the size of its operands. Under a flat cost model
 * (one unit per instruction) they are far slower per unit of fuel than ordinary programs; the weighted
 * model is meant to keep them in line. Experiment F measures both.
 *
 * The programs named `review-...` were added by the independent review of 2026-12-25 (VERIFICATION.md):
 * each repeats an attack that took far more time per unit than any program here before the review's
 * fixes (D-020 to D-024). The review chose the string-search costs while measuring the search cases.
 */
export interface Adversary {
  readonly name: string;
  readonly what: string;
  readonly source: string;
  readonly memoryLimit?: number;
  readonly capabilities?: Capabilities;
}

const BIG = "let a = \"x\"\nfor i in 0..16 { a = a + a }\n"; // a 65,536-character string

/** Builds a string of `n` copies of `ch` by doubling, as a script would. */
const BUILD = (name: string, n: number, ch = "x"): string =>
  `let ${name} = "${ch}"\nwhile len(${name}) < ${n} { ${name} = ${name} + ${name} }\n${name} = slice(${name}, 0, ${n})\n`;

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
  {
    name: "review-str-too-long",
    what: "str() of 64 references to a list of 64 references to one list of 64 numbers: stops at the 1,048,576-character limit",
    source: `let l = []\nfor i in 0..64 { push(l, 0.12345678901234) }\nlet l2 = []\nfor i in 0..64 { push(l2, l) }\nlet l3 = []\nfor i in 0..64 { push(l3, l2) }\nreturn len(str(l3))`,
  },
  {
    name: "review-index-of-list",
    what: "index_of() of a 100,002-character string in a list of 30 strings of that length, 200 times",
    source: `${BUILD("b", 100_000, "a")}let xs = []\nfor i in 0..30 { push(xs, b + str(10 + i)) }\nlet probe = b + "99"\nlet n = 0\nfor r in 0..200 { if index_of(xs, probe) < 0 { n += 1 } }\nreturn n`,
  },
  {
    name: "review-search-short",
    what: "index_of() of a 6-character needle that almost matches everywhere in a 1,048,576-character string, 20 times",
    source: `${BUILD("h", 1 << 20)}let needle = slice(h, 0, 5) + "y"\nlet n = 0\nfor r in 0..20 { n += index_of(h, needle) }\nreturn n`,
  },
  {
    name: "review-search-long",
    what: "index_of() of a 1,000-character needle that almost matches everywhere in a 1,048,576-character string, 20 times",
    source: `${BUILD("h", 1 << 20)}let needle = slice(h, 0, 499) + "y" + slice(h, 0, 500)\nlet n = 0\nfor r in 0..20 { n += index_of(h, needle) }\nreturn n`,
  },
  {
    name: "review-split-long",
    what: "split() of a 788,000-character string by a 1,000-character separator that almost matches everywhere, 20 times",
    source: `${BUILD("h", 1 << 18)}let sep = slice(h, 0, 499) + "y" + slice(h, 0, 500)\nlet t = h + sep + h + sep + h\nlet n = 0\nfor r in 0..20 { n += len(split(t, sep)) }\nreturn n`,
  },
  {
    name: "review-long-keys",
    what: "has() on a map of 150 keys of 4,096 characters (the longest allowed) that differ at the end, 20,000 times",
    source: `${BUILD("b", 4092, "a")}let m = {}\nfor i in 0..150 { m[b + str(1000 + i)] = i }\nlet probe = b + "9999"\nlet n = 0\nfor r in 0..20000 { if has(m, probe) { n += 1 } }\nreturn n`,
  },
  {
    name: "review-walk-long-strings",
    what: "allocating garbage next to 240 different 16,400-character strings with little headroom (many heap walks)",
    source: `${BUILD("b", 16_396, "a")}let keep = []\nfor i in 0..240 { push(keep, b + str(1000 + i)) }\nlet n = 0\nfor r in 0..20000 {\n  let tmp = [r, r, r, r]\n  n += len(tmp)\n}\nreturn n`,
    memoryLimit: 8_000_000,
  },
];
