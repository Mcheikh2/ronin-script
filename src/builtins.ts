import { ScriptPanic } from "./diagnostics.ts";
import { buildCost, COSTS, itemCost, NATIVE_SEARCH_MAX, scanCost, searchCost, shiftCost, stopAt } from "./costs.ts";
import { listSize, SIZE, stringSize } from "./memory.ts";
import type { Rng } from "./rng.ts";
import { aType, display, DISPLAY_STOPPED, type DisplayStats, RList, RMap, typeName, type Value } from "./values.ts";

/**
 * What a built-in may ask of the engine running it. A built-in charges fuel for its work and reserves
 * memory for what it creates *before* it changes anything a script can see, so that an engine can undo
 * the whole call when the fuel left cannot pay for it. Work whose cost is known only while it is done
 * (the text of `str`, the parts of `split`) is stopped once its cost passes `stopAt(fuel left)`, so the
 * host never does more than about twice the unpaid work the fuel left would buy (D-021).
 */
export interface BuiltinContext {
  /** Charge extra fuel for work that grows with the input. May throw `NEED_FUEL`. */
  charge(units: number): void;
  /**
   * The most fuel `charge` can still take without throwing `NEED_FUEL` (`Infinity` when work is not
   * charged, as in the flat cost model).
   */
  affordable(): number;
  /** Account bytes about to be allocated. May throw `NEED_FUEL` or an `out-of-memory` panic. */
  reserve(bytes: number): void;
  readonly rng: Rng;
  readonly maxStringLength: number;
}

export interface BuiltinDef {
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly signature: string;
  readonly doc: string;
  /** Arguments beyond `argc` are `null`. */
  readonly call: (ctx: BuiltinContext, argc: number, a: Value, b: Value, c: Value) => Value;
}

// ----- argument helpers ------------------------------------------------------------------------

function wrongType(fn: string, which: string, expected: string, got: Value): ScriptPanic {
  return new ScriptPanic("type", `${fn}() expects ${expected} as its ${which} argument, got ${aType(got)}`);
}

function num(fn: string, which: string, v: Value): number {
  if (typeof v !== "number") throw wrongType(fn, which, "a number", v);
  return v;
}

function list(fn: string, which: string, v: Value): RList {
  if (!(v instanceof RList)) throw wrongType(fn, which, "a list", v);
  return v;
}

function map(fn: string, which: string, v: Value): RMap {
  if (!(v instanceof RMap)) throw wrongType(fn, which, "a map", v);
  return v;
}

function str(fn: string, which: string, v: Value): string {
  if (typeof v !== "string") throw wrongType(fn, which, "a string", v);
  return v;
}

/** An integer index into a sequence of `length` items; negative counts from the end. */
function seqIndex(fn: string, v: Value, length: number, allowEnd: boolean): number {
  if (typeof v !== "number" || !Number.isInteger(v)) {
    throw new ScriptPanic("index", `${fn}() needs a whole number as the index, got ${typeof v === "number" ? v : aType(v)}`);
  }
  const i = v < 0 ? v + length : v;
  const hi = allowEnd ? length : length - 1;
  if (i < 0 || i > hi) {
    throw new ScriptPanic("index", `${fn}(): index ${v} is out of range for a length of ${length}`);
  }
  return i;
}

/** A slice position: a whole number, negative counting from the end, clamped to [0, length] (as in Python). */
function sliceBound(v: Value, length: number): number {
  if (typeof v !== "number" || !Number.isInteger(v)) {
    throw new ScriptPanic("index", `slice() needs whole numbers as positions, got ${typeof v === "number" ? v : aType(v)}`);
  }
  const i = v < 0 ? v + length : v;
  return i < 0 ? 0 : i > length ? length : i;
}

function checkLength(ctx: BuiltinContext, length: number, what: string): void {
  if (length > ctx.maxStringLength) {
    throw new ScriptPanic("string-too-long", `${what} would be ${length} characters long; the limit is ${ctx.maxStringLength}`);
  }
}


/** A total order: NaN sorts after every other number, so the comparator stays consistent. */
function sortCompare(a: Value, b: Value): number {
  if (typeof a === "number" && typeof b === "number") {
    if (a !== a) return b !== b ? 0 : 1;
    if (b !== b) return -1;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  throw new ScriptPanic("type", `sort() can only order numbers with numbers or strings with strings, got ${aType(a)} and ${aType(b)}`);
}

// ----- the table -------------------------------------------------------------------------------

/**
 * Finds a needle in a text in time linear in the text, whatever the needle: `text.indexOf(needle, from)`.
 * Needles of up to NATIVE_SEARCH_MAX characters are searched by V8, which is linear for them; longer ones
 * by Knuth-Morris-Pratt, because V8's own search can take text length x needle length for them (D-022).
 */
export class Finder {
  readonly #needle: string;
  readonly #table: Int32Array | null;

  constructor(needle: string) {
    this.#needle = needle;
    this.#table = needle.length > NATIVE_SEARCH_MAX ? failureTable(needle) : null;
  }

  /** Position of the first match at or after `from` (0 <= from <= text.length), or -1. */
  find(text: string, from: number): number {
    const p = this.#needle;
    const t = this.#table;
    if (t === null) return text.indexOf(p, from);
    const m = p.length;
    let k = 0;
    for (let i = from; i < text.length; i++) {
      const c = text.charCodeAt(i);
      while (k > 0 && p.charCodeAt(k) !== c) k = t[k - 1]!;
      if (p.charCodeAt(k) === c) {
        k++;
        if (k === m) return i - m + 1;
      }
    }
    return -1;
  }
}

/** For each prefix of `p`, the length of its longest proper prefix that is also its suffix. */
function failureTable(p: string): Int32Array {
  const t = new Int32Array(p.length);
  for (let i = 1, k = 0; i < p.length; i++) {
    const c = p.charCodeAt(i);
    while (k > 0 && p.charCodeAt(k) !== c) k = t[k - 1]!;
    if (p.charCodeAt(k) === c) k++;
    t[i] = k;
  }
  return t;
}

const DEFS: BuiltinDef[] = [
  {
    name: "len", min: 1, max: 1, signature: "len(x)", doc: "Number of items in a list or map, or characters in a string.",
    call: (_ctx, _n, a) => {
      if (typeof a === "string") return a.length;
      if (a instanceof RList) return a.items.length;
      if (a instanceof RMap) return a.entries.size;
      throw wrongType("len", "first", "a list, map or string", a);
    },
  },
  {
    name: "push", min: 2, max: 2, signature: "push(list, value)", doc: "Append a value to the end of a list. Returns nil.",
    call: (ctx, _n, a, b) => {
      const xs = list("push", "first", a);
      ctx.reserve(SIZE.SLOT);
      xs.items.push(b);
      return null;
    },
  },
  {
    name: "pop", min: 1, max: 1, signature: "pop(list)", doc: "Remove and return the last item of a list.",
    call: (_ctx, _n, a) => {
      const xs = list("pop", "first", a);
      if (xs.items.length === 0) throw new ScriptPanic("index", "pop() on an empty list");
      return xs.items.pop()!;
    },
  },
  {
    name: "insert", min: 3, max: 3, signature: "insert(list, index, value)", doc: "Insert a value before position index (len(list) appends).",
    call: (ctx, _n, a, b, c) => {
      const xs = list("insert", "first", a);
      const i = seqIndex("insert", b, xs.items.length, true);
      ctx.charge(shiftCost(xs.items.length - i));
      ctx.reserve(SIZE.SLOT);
      xs.items.splice(i, 0, c);
      return null;
    },
  },
  {
    name: "remove", min: 2, max: 2, signature: "remove(list, index)", doc: "Remove and return the item at index.",
    call: (ctx, _n, a, b) => {
      const xs = list("remove", "first", a);
      const i = seqIndex("remove", b, xs.items.length, false);
      ctx.charge(shiftCost(xs.items.length - i));
      return xs.items.splice(i, 1)[0]!;
    },
  },
  {
    name: "keys", min: 1, max: 1, signature: "keys(map)", doc: "A new list of the map's keys, in insertion order.",
    call: (ctx, _n, a) => {
      const m = map("keys", "first", a);
      ctx.charge(itemCost(m.entries.size));
      ctx.reserve(listSize(m.entries.size));
      return new RList([...m.entries.keys()]);
    },
  },
  {
    name: "has", min: 2, max: 2, signature: "has(map, key)", doc: "true if the map has the key.",
    call: (_ctx, _n, a, b) => map("has", "first", a).entries.has(str("has", "second", b)),
  },
  {
    name: "get", min: 2, max: 3, signature: "get(map, key, default)", doc: "The value for key, or default (nil if omitted) when the key is missing.",
    call: (_ctx, _n, a, b, c) => {
      const m = map("get", "first", a);
      const k = str("get", "second", b);
      const v = m.entries.get(k);
      return v === undefined ? c : v;
    },
  },
  {
    name: "delete", min: 2, max: 2, signature: "delete(map, key)", doc: "Remove a key. Returns true if it was there.",
    call: (_ctx, _n, a, b) => map("delete", "first", a).entries.delete(str("delete", "second", b)),
  },
  {
    name: "str", min: 1, max: 1, signature: "str(value)", doc: "Text form of any value.",
    call: (ctx, _n, a) => {
      if (typeof a === "string") return a;
      // The cost is known only as the text is built (shared sub-lists can make the text far longer than
      // the value's size), so the text is built against the fuel left and stops once the work done passes
      // stopAt(fuel left); the charge below then pauses the engine before the instruction, needing at least
      // the cost reached (D-021). A finished text is charged exactly what it was charged before this check.
      const limit = stopAt(ctx.affordable());
      let cost = 0;
      const stats: DisplayStats = {
        values: 0, numbers: 0,
        over: (length) => (cost = buildCost(length) + itemCost(stats.values) + COSTS.OBJECT * stats.numbers) > limit,
      };
      let s: string;
      try {
        s = display(a, ctx.maxStringLength, false, stats);
      } catch (e) {
        // Stopped for fuel: this charge exceeds the fuel left and pauses the engine. Too long: the work
        // done before the error stays charged, so the error's fuel reproduces it (D-015).
        if (e === DISPLAY_STOPPED || (e instanceof ScriptPanic && e.kind === "string-too-long")) ctx.charge(cost);
        throw e;
      }
      ctx.charge(buildCost(s.length) + itemCost(stats.values) + COSTS.OBJECT * stats.numbers);
      ctx.reserve(stringSize(s.length));
      return s;
    },
  },
  {
    name: "num", min: 1, max: 1, signature: "num(text)", doc: "The number written in a string, or nil if it is not a number.",
    call: (ctx, _n, a) => {
      if (typeof a === "number") return a;
      const s = str("num", "first", a);
      ctx.charge(buildCost(s.length));
      const t = s.trim();
      if (!/^[+-]?(\d+(\.\d+)?([eE][+-]?\d+)?|0[xX][0-9a-fA-F]+)$/.test(t)) return null;
      const v = t.startsWith("0x") || t.startsWith("0X") ? parseInt(t.slice(2), 16) : Number(t);
      return Number.isFinite(v) ? v : null;
    },
  },
  {
    name: "type", min: 1, max: 1, signature: "type(value)", doc: "\"nil\", \"bool\", \"number\", \"string\", \"list\", \"map\" or \"function\".",
    call: (_ctx, _n, a) => typeName(a),
  },
  { name: "floor", min: 1, max: 1, signature: "floor(x)", doc: "Largest whole number not above x.", call: (_c, _n, a) => Math.floor(num("floor", "first", a)) },
  { name: "ceil", min: 1, max: 1, signature: "ceil(x)", doc: "Smallest whole number not below x.", call: (_c, _n, a) => Math.ceil(num("ceil", "first", a)) },
  {
    name: "round", min: 1, max: 1, signature: "round(x)", doc: "Nearest whole number; halves round up.",
    call: (_c, _n, a) => Math.round(num("round", "first", a)),
  },
  { name: "abs", min: 1, max: 1, signature: "abs(x)", doc: "Absolute value.", call: (_c, _n, a) => Math.abs(num("abs", "first", a)) },
  {
    name: "sqrt", min: 1, max: 1, signature: "sqrt(x)", doc: "Square root (IEEE 754, correctly rounded). x must not be negative.",
    call: (_c, _n, a) => {
      const x = num("sqrt", "first", a);
      if (x < 0) throw new ScriptPanic("value", `sqrt() of a negative number (${x})`);
      return Math.sqrt(x);
    },
  },
  {
    name: "min", min: 2, max: 2, signature: "min(a, b)", doc: "The smaller of two numbers.",
    call: (_c, _n, a, b) => {
      const x = num("min", "first", a), y = num("min", "second", b);
      return y < x ? y : x;
    },
  },
  {
    name: "max", min: 2, max: 2, signature: "max(a, b)", doc: "The larger of two numbers.",
    call: (_c, _n, a, b) => {
      const x = num("max", "first", a), y = num("max", "second", b);
      return y > x ? y : x;
    },
  },
  {
    name: "clamp", min: 3, max: 3, signature: "clamp(x, lo, hi)", doc: "x limited to the range [lo, hi].",
    call: (_c, _n, a, b, c) => {
      const x = num("clamp", "first", a), lo = num("clamp", "second", b), hi = num("clamp", "third", c);
      return x < lo ? lo : x > hi ? hi : x;
    },
  },
  {
    name: "rand", min: 0, max: 1, signature: "rand() / rand(n)", doc: "Seeded random: a number in [0, 1), or a whole number in [0, n).",
    call: (ctx, argc, a) => {
      if (argc === 0) return ctx.rng.nextFloat();
      const n = num("rand", "first", a);
      if (!Number.isInteger(n) || n < 1 || n > 4294967296) {
        throw new ScriptPanic("value", `rand(n) needs a whole number n between 1 and 2^32, got ${n}`);
      }
      return ctx.rng.nextBelow(n);
    },
  },
  {
    name: "slice", min: 2, max: 3, signature: "slice(seq, start, end)", doc: "A new list or string with the items from start up to (not including) end. Negative positions count from the end; positions past either end are clamped.",
    call: (ctx, argc, a, b, c) => {
      if (typeof a !== "string" && !(a instanceof RList)) throw wrongType("slice", "first", "a list or a string", a);
      const length = typeof a === "string" ? a.length : a.items.length;
      const from = sliceBound(b, length);
      const to = argc < 3 || c === null ? length : sliceBound(c, length);
      const n = Math.max(0, to - from);
      ctx.charge(typeof a === "string" ? buildCost(n) : itemCost(n));
      if (typeof a === "string") {
        ctx.reserve(stringSize(n));
        return a.slice(from, Math.max(from, to));
      }
      ctx.reserve(listSize(n));
      return new RList(a.items.slice(from, Math.max(from, to)));
    },
  },
  {
    name: "join", min: 1, max: 2, signature: "join(list, separator)", doc: "Join a list of strings with a separator (\"\" if omitted).",
    call: (ctx, argc, a, b) => {
      const xs = list("join", "first", a);
      const sep = argc < 2 ? "" : str("join", "second", b);
      let total = Math.max(0, xs.items.length - 1) * sep.length;
      for (const item of xs.items) {
        if (typeof item !== "string") {
          throw new ScriptPanic("type", `join() needs a list of strings, but it holds ${aType(item)}`, "convert items with str() first");
        }
        total += item.length;
      }
      checkLength(ctx, total, "the joined string");
      ctx.charge(buildCost(total) + itemCost(xs.items.length));
      ctx.reserve(stringSize(total));
      return (xs.items as string[]).join(sep);
    },
  },
  {
    name: "split", min: 2, max: 2, signature: "split(text, separator)", doc: "A list of the parts of text between separators.",
    call: (ctx, _n, a, b) => {
      const s = str("split", "first", a);
      const sep = str("split", "second", b);
      if (sep.length === 0) throw new ScriptPanic("value", "split() needs a separator that is not empty");
      // The search is paid for before it runs (D-022). Creating each part costs too, so the parts are paid
      // for as they are made: once they pass stopAt(fuel left), the charge below (more than the fuel left,
      // so it always throws) pauses the engine before the instruction (D-021). A finished split is charged
      // its search and OBJECT per part. Same parts as String.prototype.split with a string separator.
      ctx.charge(searchCost(s.length, sep.length));
      const most = Math.floor(stopAt(ctx.affordable()) / COSTS.OBJECT);
      const finder = new Finder(sep);
      const parts: string[] = [];
      let start = 0;
      for (let at = finder.find(s, 0); at >= 0; at = finder.find(s, start)) {
        // This separator makes at least two parts: the one before it and the one after it.
        if (parts.length + 2 > most) ctx.charge(COSTS.OBJECT * (parts.length + 2));
        parts.push(s.slice(start, at));
        start = at + sep.length;
      }
      parts.push(s.slice(start));
      ctx.charge(COSTS.OBJECT * parts.length);
      let bytes = listSize(parts.length);
      for (const p of parts) bytes += stringSize(p.length);
      ctx.reserve(bytes);
      return new RList(parts);
    },
  },
  {
    name: "index_of", min: 2, max: 2, signature: "index_of(seq, value)", doc: "Position of the first match in a list or string, or -1.",
    call: (ctx, _n, a, b) => {
      if (typeof a === "string") {
        const needle = str("index_of", "second", b);
        ctx.charge(searchCost(a.length, needle.length));
        return new Finder(needle).find(a, 0);
      }
      const xs = list("index_of", "first", a);
      // Comparing a string with an item of the same length reads their characters (as == does).
      let chars = 0;
      if (typeof b === "string") {
        for (const v of xs.items) if (typeof v === "string" && v.length === b.length) chars += b.length;
      }
      ctx.charge(itemCost(xs.items.length) + scanCost(chars));
      return xs.items.indexOf(b);
    },
  },
  {
    name: "sort", min: 1, max: 1, signature: "sort(list)", doc: "Sort a list of numbers or of strings in place (stable). Returns nil.",
    call: (ctx, _n, a) => {
      const xs = list("sort", "first", a);
      const n = xs.items.length;
      // Check the element types first, so a failing sort leaves the list untouched.
      let chars = 0;
      if (n > 1) {
        const kind = typeof xs.items[0];
        for (const v of xs.items) {
          if (typeof v !== kind || (kind !== "number" && kind !== "string")) sortCompare(xs.items[0]!, v);
          if (typeof v === "string") chars += v.length;
        }
      }
      // About log2(n) comparisons per item; comparing strings also reads their characters.
      const depth = Math.max(1, Math.ceil(Math.log2(n + 1)));
      ctx.charge(COSTS.COMPARE * n * depth + scanCost(chars * depth));
      xs.items.sort(sortCompare);
      return null;
    },
  },
];

export const BUILTINS: readonly BuiltinDef[] = DEFS;

/** Name to index in `BUILTINS`. */
export const BUILTIN_INDEX: ReadonlyMap<string, number> = new Map(DEFS.map((d, i) => [d.name, i]));
