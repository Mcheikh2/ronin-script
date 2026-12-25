import { type Diagnostic, ScriptPanic, suggest } from "./diagnostics.ts";
import type { ImportInfo } from "./program.ts";
import { listSize, mapSize, stringSize } from "./memory.ts";
import { RClosure, RList, RMap, type Value } from "./values.ts";

/** Plain data that crosses the boundary between a script and its host. Always a fresh copy. */
export type HostValue = null | boolean | number | string | HostValue[] | { [key: string]: HostValue };

/** A host function a script may call after declaring it with `use name`. */
export interface Capability {
  /** Receives converted copies of the script's arguments; returns plain data (or nothing, meaning nil). */
  readonly fn: (...args: HostValue[]) => unknown;
  /** Exact argument count, or `[min, max]`. Default: 0 to 16. */
  readonly arity?: number | readonly [number, number];
  /** Fuel charged for each call in the weighted cost model (default 10, at least 1). */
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
  let bytes = 0;
  const path = new Set<RList | RMap>();
  const go = (x: Value, depth: number): HostValue => {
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
    if (depth >= limits.maxDepth) throw new ScriptPanic("host", `${what} returned data nested more than ${limits.maxDepth} levels deep`);
    if (path.has(x)) throw new ScriptPanic("host", `${what} returned data that contains itself`);
    path.add(x);
    let out: Value;
    if (Array.isArray(x)) {
      bytes += listSize(x.length);
      if (bytes > limits.maxBytes) throw new ScriptPanic("value", `${what} returned more than ${limits.maxBytes} bytes of data`);
      const items: Value[] = new Array<Value>(x.length);
      for (let i = 0; i < x.length; i++) items[i] = go(x[i], depth + 1);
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
        bytes += stringSize(k.length);
        entries.set(k, go((x as Record<string, unknown>)[k], depth + 1));
      }
      out = new RMap(entries);
    }
    path.delete(x);
    return out;
  };
  const value = go(v, 0);
  return { value, bytes };
}

/** Message for an exception thrown by a host function, cleaned of control characters and cut short. */
export function hostErrorMessage(err: unknown): string {
  let msg: string;
  if (err instanceof Error) msg = err.message;
  else if (typeof err === "string") msg = err;
  else msg = `a thrown value of type ${describeHostValue(err)}`;
  msg = msg.replace(/[\u0000-\u001f\u007f]/g, " ");
  return msg.length > 200 ? `${msg.slice(0, 200)}...` : msg;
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
    let min = 0;
    let max = 16;
    if (typeof cap.arity === "number") min = max = cap.arity;
    else if (Array.isArray(cap.arity)) [min, max] = cap.arity as [number, number];
    const cost = Math.max(1, Math.floor(cap.cost ?? DEFAULT_HOST_COST));
    linked.push({ name: imp.name, fn: cap.fn, min, max, cost });
  }
  if (problems.length > 0) throw new LinkError(problems);
  return linked;
}
