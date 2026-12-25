import { printable, ScriptPanic, suggest } from "./diagnostics.ts";
import { aType, RList, RMap, type Value } from "./values.ts";

/**
 * Run-time error messages, shared by the VM and the tree-walker so that both engines report the same
 * error for the same program (the differential tests compare them).
 */

export function arithError(op: string, a: Value, b: Value): ScriptPanic {
  const hint = op === "+" && (typeof a === "string" || typeof b === "string")
    ? "to join text with a value, convert the value first: \"hp \" + str(hp)"
    : undefined;
  return new ScriptPanic("type", `cannot apply \`${op}\` to ${aType(a)} and ${aType(b)}`, hint);
}

export function compareError(op: string, a: Value, b: Value): ScriptPanic {
  return new ScriptPanic("type", `cannot compare ${aType(a)} with ${aType(b)} using \`${op}\``,
    "only numbers with numbers and strings with strings can be ordered");
}

export function negError(v: Value): ScriptPanic {
  return new ScriptPanic("type", `cannot negate ${aType(v)}`);
}

export function divisionByZero(op: "/" | "%"): ScriptPanic {
  return new ScriptPanic("division-by-zero", op === "/" ? "division by zero" : "modulo by zero");
}

export function concatTooLong(length: number, max: number): ScriptPanic {
  return new ScriptPanic("string-too-long", `the joined string would be ${length} characters long; the limit is ${max}`);
}

export function indexError(length: number, idx: Value, what: "list" | "string"): ScriptPanic {
  if (typeof idx !== "number") return new ScriptPanic("type", `${what} index must be a number, got ${aType(idx)}`);
  if (!Number.isInteger(idx)) return new ScriptPanic("index", `${what} index must be a whole number, got ${idx}`);
  return new ScriptPanic("index", `index ${idx} is out of range for a ${what} of length ${length}`,
    length === 0 ? "it is empty" : `valid indexes are 0 to ${length - 1}, or -1 to -${length} from the end`);
}

export function mapKeyType(key: Value): ScriptPanic {
  return new ScriptPanic("type", `map keys are strings, got ${aType(key)}`, "convert the key with str()");
}

/** A new map key longer than MAX_KEY_LENGTH (values.ts). */
export function keyTooLong(length: number, max: number): ScriptPanic {
  return new ScriptPanic("value", `a map key can be at most ${max} characters long; this one has ${length}`,
    "use a shorter key, for example a name or a number made into text with str()");
}

export function keyError(m: RMap, key: string): ScriptPanic {
  const guess = m.entries.size <= 1000 ? suggest(key, m.entries.keys()) : undefined;
  // The key is script data: escape what a terminal would interpret and keep a huge key from flooding the message.
  return new ScriptPanic("key", `the map has no key \`${printable(key, 60)}\``,
    guess !== undefined ? `did you mean \`${printable(guess, 60)}\`?` : "use has(map, key) or get(map, key, default) for keys that may be missing");
}

export function fieldError(obj: Value, key: string): ScriptPanic {
  if (obj instanceof RList) return new ScriptPanic("type", `lists have no field \`${key}\``, "use xs[i] for an item and len(xs) for the length");
  return new ScriptPanic("type", `cannot read the field \`${key}\` of ${aType(obj)}`, obj === null ? "the value is nil: check where it was set" : undefined);
}

export function notIndexable(obj: Value): ScriptPanic {
  return new ScriptPanic("type", `cannot index ${aType(obj)}`, "only lists, maps and strings can be indexed");
}

export function immutableString(): ScriptPanic {
  return new ScriptPanic("type", "strings cannot be changed", "build a new string with + or slice()");
}

export function notCallable(v: Value): ScriptPanic {
  return new ScriptPanic("type", `cannot call ${aType(v)}`, "only functions can be called");
}

export function arityError(name: string, arity: number, given: number): ScriptPanic {
  return new ScriptPanic("arity", `\`${name}\` takes ${arity} argument${arity === 1 ? "" : "s"}, but ${given} ${given === 1 ? "was" : "were"} given`);
}

export function hostArityError(name: string, min: number, max: number, given: number): ScriptPanic {
  const expected = min === max ? `${min}` : `${min} to ${max}`;
  return new ScriptPanic("arity", `\`${name}\` takes ${expected} argument${max === 1 ? "" : "s"}, but ${given} ${given === 1 ? "was" : "were"} given`);
}

export function callDepthError(max: number, name: string): ScriptPanic {
  return new ScriptPanic("call-depth", `more than ${max} nested calls`, `is \`${name}\` calling itself without end?`);
}

export function uninitialized(name: string): ScriptPanic {
  return new ScriptPanic("uninitialized", `\`${name}\` is used before its declaration has run`,
    "a function that reads a top-level variable must be called after that variable is declared");
}

export function rangeTypeError(from: Value, to: Value): ScriptPanic {
  return new ScriptPanic("type", `a range needs two numbers, got ${aType(from)} and ${aType(to)}`);
}

export function iterTypeError(v: Value): ScriptPanic {
  return new ScriptPanic("type", `cannot loop over ${aType(v)}`, "loop over a list, a map (its keys), a string, or a range such as 0..10");
}

export function outOfMemory(held: number, needed: number, limit: number): ScriptPanic {
  return new ScriptPanic("out-of-memory", `out of memory: the script holds ${held} bytes and needs ${needed} more; the limit is ${limit}`,
    "keep less data, or let lists and maps you no longer need go");
}

/** Floored modulo: the result has the sign of the divisor, as in Lua and Python. */
export function flooredMod(a: number, b: number): number {
  let r = a % b;
  if (r !== 0 && (r < 0) !== (b < 0)) r += b;
  return r;
}

/** A list or string index, negative from the end; -1 when out of range or not a whole number. */
export function normalIndex(idx: number, length: number): number {
  const i = idx < 0 ? idx + length : idx;
  return (i | 0) === i && i >= 0 && i < length ? i : -1;
}
