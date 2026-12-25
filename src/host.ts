import { type Diagnostic, NEED_FUEL, printable, ScriptPanic, suggest } from "./diagnostics.ts";
import type { ImportInfo } from "./program.ts";
import { listSize, mapSize, stringSize } from "./memory.ts";
import { MAX_KEY_LENGTH, RClosure, RList, RMap, type Value } from "./values.ts";

/** Plain data that crosses the boundary between a script and its host. Always a fresh copy. */
export type HostValue = null | boolean | number | string | HostValue[] | { [key: string]: HostValue };

/** A host function a script may call after declaring it with `use name`. */
export interface Capability {
  /** Receives converted copies of the script's arguments; returns plain data (or nothing, meaning nil). */
  readonly fn: (...args: HostValue[]) => unknown;
  /** Exact argument count, or `[min, max]` (whole numbers, at most 64). Default: 0 to 16. */
  readonly arity?: number | readonly [number, number];
  /** Fuel charged for each call in the weighted cost model: a finite number >= 1 (default 10). */
  readonly cost?: number;
}

export type Capabilities = Readonly<Record<string, Capability>>;

export interface BoundaryLimits {
  /** Nesting depth of lists and maps that may cross the boundary. */
  readonly maxDepth: number;
  /** Model bytes of one value crossing the boundary. */
  readonly maxBytes: number;
  readonly maxStringLength: number;
}

/** Copy a script value out to the host. Functions, cycles, deep nesting and oversize values are refused. */
export function toHost(v: Value, limits: BoundaryLimits, what: string): HostValue {
  return toHostCounted(v, limits, what, { work: 0, max: Infinity });
}

/** Counts the values a copy visits: the work an engine charges fuel for. */
export interface CopyMeter {
  work: number;
  /** The copy throws `NEED_FUEL` as soon as `work` passes this: the most work the fuel left can pay for. */
  readonly max: number;
}

/**
 * `toHost`, adding the number of values it visits to `meter.work`. It stops with `NEED_FUEL` as soon as
 * the work passes `meter.max`, so an engine never copies much more than the fuel left would pay for, and
 * `meter.work` still holds the work done when a refusal (a function, a cycle, a value too big) is thrown.
 */
export function toHostCounted(v: Value, limits: BoundaryLimits, what: string, meter: CopyMeter): HostValue {
  let bytes = 0;
  const path = new Set<RList | RMap>();
  const go = (x: Value, depth: number): HostValue => {
    if (++meter.work > meter.max) throw NEED_FUEL;
    if (x === null || typeof x === "boolean" || typeof x === "number") return x;
    if (typeof x === "string") {
      bytes += stringSize(x.length);
      if (bytes > limits.maxBytes) throw tooBig(what, limits.maxBytes);
      return x;
    }
    if (x instanceof RClosure) {
      throw new ScriptPanic("type", `cannot pass a function to ${what}`, "the host only receives plain data: numbers, strings, booleans, nil, lists and maps");
    }
    if (depth >= limits.maxDepth) throw new ScriptPanic("value", `cannot pass data nested more than ${limits.maxDepth} levels deep to ${what}`);
    if (path.has(x)) throw new ScriptPanic("value", `cannot pass a list or map that contains itself to ${what}`);
    path.add(x);
    let out: HostValue;
    if (x instanceof RList) {
      bytes += listSize(x.items.length);
      if (bytes > limits.maxBytes) throw tooBig(what, limits.maxBytes);
      const arr: HostValue[] = new Array<HostValue>(x.items.length);
      for (let i = 0; i < x.items.length; i++) arr[i] = go(x.items[i]!, depth + 1);
      out = arr;
    } else {
      bytes += mapSize(x.entries.size);
      if (bytes > limits.maxBytes) throw tooBig(what, limits.maxBytes);
      const obj: { [key: string]: HostValue } = {};
      for (const [k, val] of x.entries) {
        // defineProperty, not assignment: a key named "__proto__" stays an ordinary own property.
        Object.defineProperty(obj, k, { value: go(val, depth + 1), enumerable: true, writable: true, configurable: true });
      }
      out = obj;
    }
    path.delete(x);
    return out;
  };
  return go(v, 0);
}

function tooBig(what: string, max: number): ScriptPanic {
  return new ScriptPanic("value", `the value passed to ${what} is larger than ${max} bytes`);
}

function describeHostValue(v: unknown): string {
  if (v === undefined) return "undefined";
  if (typeof v === "function") return "a function";
  if (typeof v === "bigint") return "a bigint";
  if (typeof v === "symbol") return "a symbol";
  if (typeof v === "object" && v !== null) {
    const name = (Object.getPrototypeOf(v) as { constructor?: { name?: unknown } } | null)?.constructor?.name;
    return typeof name === "string" && name !== "" ? `an object of class ${name}` : "an object";
  }
  return typeof v;
}

export interface Converted {
  readonly value: Value;
  /** Model bytes of the lists, maps and strings created. */
  readonly bytes: number;
}

/**
 * Copy host data into the script. Only `null`/`undefined`, booleans, numbers, strings, arrays and plain
 * objects (prototype `Object.prototype` or `null`) are accepted; getters run once; cycles and deep
 * nesting are refused.
 */
export function fromHost(v: unknown, limits: BoundaryLimits, what: string): Converted {
  let bytes = 0;
  const path = new Set<object>();
  const go = (x: unknown, depth: number): Value => {
    if (x === null || x === undefined) return null;
    if (typeof x === "boolean" || typeof x === "number") return x;
    if (typeof x === "string") {
      if (x.length > limits.maxStringLength) {
        throw new ScriptPanic("string-too-long", `${what} returned a string of ${x.length} characters; the limit is ${limits.maxStringLength}`);
      }
      bytes += stringSize(x.length);
      if (bytes > limits.maxBytes) throw new ScriptPanic("value", `${what} returned more than ${limits.maxBytes} bytes of data`);
      return x;
    }
    if (typeof x !== "object") throw new ScriptPanic("host", `${what} returned ${describeHostValue(x)}, which a script cannot hold`);
    if (x instanceof Promise) {
      // An async capability. Mark its promise handled: a rejection nobody handles ends a Node process.
      Promise.prototype.then.call(x, undefined, () => {});
      throw new ScriptPanic("host", `${what} returned a Promise; a capability must return its result synchronously`);
    }
    if (depth >= limits.maxDepth) throw new ScriptPanic("host", `${what} returned data nested more than ${limits.maxDepth} levels deep`);
    if (path.has(x)) throw new ScriptPanic("host", `${what} returned data that contains itself`);
    path.add(x);
    let out: Value;
    if (Array.isArray(x)) {
      // Read the length once and check it: a proxy could report anything.
      const n: unknown = x.length;
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw new ScriptPanic("host", `${what} returned a list with an invalid length`);
      bytes += listSize(n);
      if (bytes > limits.maxBytes) throw new ScriptPanic("value", `${what} returned more than ${limits.maxBytes} bytes of data`);
      const items: Value[] = new Array<Value>(n);
      for (let i = 0; i < n; i++) items[i] = go(x[i], depth + 1);
      out = new RList(items);
    } else {
      const proto: unknown = Object.getPrototypeOf(x);
      if (proto !== Object.prototype && proto !== null) {
        throw new ScriptPanic("host", `${what} returned ${describeHostValue(x)}, which a script cannot hold`);
      }
      const keys = Object.keys(x);
      bytes += mapSize(keys.length);
      if (bytes > limits.maxBytes) throw new ScriptPanic("value", `${what} returned more than ${limits.maxBytes} bytes of data`);
      const entries = new Map<string, Value>();
      for (const k of keys) {
        if (k.length > MAX_KEY_LENGTH) {
          throw new ScriptPanic("host", `${what} returned a map key of ${k.length} characters; the limit is ${MAX_KEY_LENGTH}`);
        }
        bytes += stringSize(k.length);
        if (bytes > limits.maxBytes) throw new ScriptPanic("value", `${what} returned more than ${limits.maxBytes} bytes of data`);
        entries.set(k, go((x as Record<string, unknown>)[k], depth + 1));
      }
      out = new RMap(entries);
    }
    path.delete(x);
    return out;
  };
  let value: Value;
  try {
    value = go(v, 0);
  } catch (e) {
    if (e instanceof ScriptPanic) throw e;
    // A getter or proxy in the host's data threw while it was being copied.
    throw new ScriptPanic("host", `could not copy the data from ${what}: ${hostErrorMessage(e)}`);
  }
  return { value, bytes };
}

/** Message for an exception thrown by a host function, cleaned of control characters and cut short. */
export function hostErrorMessage(err: unknown): string {
  let msg: string;
  try {
    if (err instanceof Error) msg = String(err.message);
    else if (typeof err === "string") msg = err;
    else msg = `a thrown value of type ${describeHostValue(err)}`;
  } catch {
    // The thrown value itself misbehaves (a throwing getter or proxy).
    msg = "an exception whose message could not be read";
  }
  // Escape what a terminal would interpret (ANSI sequences, bidi controls) and cut long messages.
  return printable(msg, 200);
}

/** A granted capability, checked and normalised. */
export interface LinkedCapability {
  readonly name: string;
  readonly fn: Capability["fn"];
  readonly min: number;
  readonly max: number;
  /** Fuel per call in the weighted model. */
  readonly cost: number;
}

/** Thrown when a VM is created and the host does not grant a capability the script declared. */
export class LinkError extends Error {
  readonly diagnostics: readonly Diagnostic[];
  constructor(diagnostics: readonly Diagnostic[]) {
    super(diagnostics.map((d) => d.message).join("; "));
    this.name = "LinkError";
    this.diagnostics = diagnostics;
  }
}

/** Default fuel of one capability call in the weighted model. */
export const DEFAULT_HOST_COST = 10;

/** Most arguments a capability can declare: the parser's limit on arguments of one call. */
const MAX_HOST_ARGS = 64;

/**
 * Match the script's `use` declarations with what the host grants. Only own properties of `granted`
 * count, so names such as `constructor` or `__proto__` can never reach `Object.prototype`.
 */
export function linkCapabilities(imports: readonly ImportInfo[], granted: Capabilities): LinkedCapability[] {
  const problems: Diagnostic[] = [];
  const linked: LinkedCapability[] = [];
  const offered = Object.keys(granted).sort();
  for (const imp of imports) {
    const cap = Object.prototype.hasOwnProperty.call(granted, imp.name) ? granted[imp.name] : undefined;
    if (cap === undefined || typeof cap !== "object" || cap === null || typeof cap.fn !== "function") {
      const guess = suggest(imp.name, offered);
      problems.push({
        phase: "link", code: "missing-capability",
        message: `the script uses \`${imp.name}\`, but the host did not grant it`, span: imp.span,
        hint: guess !== undefined ? `the host grants \`${guess}\`; did you mean that?`
          : offered.length > 0 ? `the host grants: ${offered.join(", ")}` : "the host grants no capabilities",
      });
      continue;
    }
    let min: unknown = 0;
    let max: unknown = 16;
    if (typeof cap.arity === "number") min = max = cap.arity;
    else if (Array.isArray(cap.arity)) [min, max] = cap.arity as unknown[];
    else if (cap.arity !== undefined) throw new TypeError(`capability ${imp.name}: arity must be a number or [min, max]`);
    if (!Number.isInteger(min) || !Number.isInteger(max) || (min as number) < 0 || (max as number) < (min as number) || (max as number) > MAX_HOST_ARGS) {
      throw new RangeError(`capability ${imp.name}: arity must be whole numbers with 0 <= min <= max <= ${MAX_HOST_ARGS}`);
    }
    const cost: unknown = cap.cost ?? DEFAULT_HOST_COST;
    if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 1) {
      // NaN or Infinity here would break the fuel accounting, so refuse it at link time.
      throw new RangeError(`capability ${imp.name}: cost must be a finite number >= 1`);
    }
    linked.push({ name: imp.name, fn: cap.fn, min: min as number, max: max as number, cost: Math.floor(cost) });
  }
  if (problems.length > 0) throw new LinkError(problems);
  return linked;
}
