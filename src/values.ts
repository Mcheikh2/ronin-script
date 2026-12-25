import { ScriptPanic } from "./diagnostics.ts";

/** Anything a function value can point at: a bytecode prototype or an AST function. */
export interface Callable {
  readonly name: string | null;
  readonly arity: number;
}

/**
 * Script values. `nil`, booleans, numbers and strings are JavaScript primitives, so arithmetic needs no
 * boxing; lists, maps and functions are small classes with a `mark` field for the memory walk.
 */
export type Value = null | boolean | number | string | RList | RMap | RClosure;

export class RList {
  items: Value[];
  mark = 0;
  constructor(items: Value[]) {
    this.items = items;
  }
}

export class RMap {
  readonly entries: Map<string, Value>;
  mark = 0;
  constructor(entries: Map<string, Value>) {
    this.entries = entries;
  }
}

export class RClosure {
  readonly fn: Callable;
  readonly captures: Value[];
  mark = 0;
  constructor(fn: Callable, captures: Value[]) {
    this.fn = fn;
    this.captures = captures;
  }
}

export type TypeName = "nil" | "bool" | "number" | "string" | "list" | "map" | "function";

export function typeName(v: Value): TypeName {
  if (v === null) return "nil";
  switch (typeof v) {
    case "boolean": return "bool";
    case "number": return "number";
    case "string": return "string";
    default:
      if (v instanceof RList) return "list";
      if (v instanceof RMap) return "map";
      return "function";
  }
}

/** The type name with an article, for error messages: "a number", "nil". */
export function aType(v: Value): string {
  const t = typeName(v);
  return t === "nil" ? "nil" : `a ${t}`;
}

export function isTruthy(v: Value): boolean {
  return v !== null && v !== false;
}

/** Number to text: ECMAScript's exactly specified shortest round-trip form, with readable specials. */
export function formatNumber(n: number): string {
  if (n !== n) return "nan";
  if (n === Infinity) return "inf";
  if (n === -Infinity) return "-inf";
  return String(n);
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function quote(s: string): string {
  let out = "\"";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 34) out += "\\\"";
    else if (c === 92) out += "\\\\";
    else if (c === 10) out += "\\n";
    else if (c === 9) out += "\\t";
    else if (c === 13) out += "\\r";
    else if (c < 32 || c === 127) out += `\\u{${c.toString(16)}}`;
    else out += s[i];
  }
  return out + "\"";
}

/**
 * Longest map key, in UTF-16 code units. V8 hashes a string longer than 16,383 characters by its length
 * alone, so long keys of one length all collide and every lookup compares them in full: the 2026-12-25
 * review measured about 12,000 ns per unit of fuel for lookups among 150 keys of 20,004 characters.
 * Keys up to this length are hashed by their contents. Both engines, the parser (map literals) and the
 * host boundary refuse longer keys; looking a longer key up is allowed and simply finds nothing.
 */
export const MAX_KEY_LENGTH = 4096;

/** Nesting deeper than this prints as `[...]` or `{...}`, like a cycle. */
export const DISPLAY_DEPTH = 32;

/** Counts of the work `display` did, for fuel accounting. */
export interface DisplayStats {
  /** Values visited. */
  values: number;
  /** Numbers formatted: the expensive part of turning data into text. */
  numbers: number;
  /**
   * Called after each piece of text with the length so far (the counts above are already updated).
   * Returning true stops `display` with DISPLAY_STOPPED, so that a caller that pays for the work can stop
   * it as soon as the work done exceeds what it can pay for, instead of after building the whole text.
   */
  readonly over?: (length: number) => boolean;
}

/** Thrown by `display` when `stats.over` returns true. */
export const DISPLAY_STOPPED: unique symbol = Symbol("display-stopped");

/**
 * Text form of a value, as `str()` and the debugger show it. Strings inside lists and maps are quoted;
 * a top-level string is shown as is unless `quoteTop` is set. Throws `string-too-long` past `maxLength`.
 */
export function display(v: Value, maxLength: number, quoteTop = false, stats?: DisplayStats): string {
  const parts: string[] = [];
  let length = 0;
  const path = new Set<RList | RMap>();
  const over = stats?.over;
  const tooLong = (): ScriptPanic =>
    new ScriptPanic("string-too-long", `the text form of this value is longer than ${maxLength} characters`);
  const emit = (s: string): void => {
    length += s.length;
    if (length > maxLength) throw tooLong();
    parts.push(s);
    if (over !== undefined && over(length)) throw DISPLAY_STOPPED;
  };
  const go = (x: Value, depth: number, quoted: boolean): void => {
    if (stats !== undefined) {
      stats.values++;
      if (typeof x === "number") stats.numbers++;
    }
    if (x === null) emit("nil");
    else if (typeof x === "boolean") emit(x ? "true" : "false");
    else if (typeof x === "number") emit(formatNumber(x));
    else if (typeof x === "string") {
      if (quoted) {
        // Quoting copies the string, and its text is at least two characters longer: check both limits
        // before doing that work, so a long string is neither quoted for nothing nor quoted unpaid.
        if (length + x.length + 2 > maxLength) throw tooLong();
        if (over !== undefined && over(length + x.length + 2)) throw DISPLAY_STOPPED;
        emit(quote(x));
      } else {
        emit(x);
      }
    }
    else if (x instanceof RList) {
      if (path.has(x) || depth >= DISPLAY_DEPTH) {
        emit("[...]");
        return;
      }
      path.add(x);
      emit("[");
      for (let i = 0; i < x.items.length; i++) {
        if (i > 0) emit(", ");
        go(x.items[i]!, depth + 1, true);
      }
      emit("]");
      path.delete(x);
    } else if (x instanceof RMap) {
      if (path.has(x) || depth >= DISPLAY_DEPTH) {
        emit("{...}");
        return;
      }
      path.add(x);
      emit("{");
      let first = true;
      for (const [k, val] of x.entries) {
        if (!first) emit(", ");
        first = false;
        emit(NAME_RE.test(k) ? k : quote(k));
        emit(": ");
        go(val, depth + 1, true);
      }
      emit("}");
      path.delete(x);
    } else {
      emit(`<fn ${x.fn.name ?? "anonymous"}>`);
    }
  };
  go(v, 0, quoteTop);
  return parts.join("");
}

/** Equality: primitives by value (IEEE for numbers, so `nan != nan`), lists, maps and functions by identity. */
export function valuesEqual(a: Value, b: Value): boolean {
  return a === b;
}

/** Like `display`, but never throws: long values are cut short, for debugger panels and traces. */
export function preview(v: Value, maxLength: number): string {
  try {
    return display(v, maxLength, true);
  } catch {
    if (v instanceof RList) return `[list of ${v.items.length} items]`;
    if (v instanceof RMap) return `{map of ${v.entries.size} keys}`;
    if (typeof v === "string") return `${quote(v.slice(0, Math.max(0, maxLength - 3)))}...`;
    return "...";
  }
}
