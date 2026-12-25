import { RClosure, RList, RMap, type Value } from "./values.ts";

/**
 * The size model. Sizes are fixed numbers of bytes, independent of the host engine, so the point where
 * a script runs out of memory is the same on every machine. docs/RESULTS.md compares the model with
 * V8's measured heap use.
 */
export const SIZE = {
  STRING_HEADER: 16,
  STRING_CHAR: 2,
  LIST_HEADER: 32,
  SLOT: 8,
  MAP_HEADER: 64,
  MAP_ENTRY: 40,
  CLOSURE_HEADER: 32,
} as const;

export function stringSize(length: number): number {
  return SIZE.STRING_HEADER + SIZE.STRING_CHAR * length;
}
export function listSize(length: number): number {
  return SIZE.LIST_HEADER + SIZE.SLOT * length;
}
/** A map's own size; its keys are strings and count as strings. */
export function mapSize(entries: number): number {
  return SIZE.MAP_HEADER + SIZE.MAP_ENTRY * entries;
}
export function closureSize(captures: number): number {
  return SIZE.CLOSURE_HEADER + SIZE.SLOT * captures;
}

/**
 * Strings up to this many characters are counted once per distinct value; longer strings once per
 * reference. JavaScript strings have no identity a script engine can see, so two equal strings may be one
 * object in the host's heap or two separate copies. Counting every equal string once let a script keep any
 * number of separate copies of one long string under a small limit (the 2026-12-25 review measured 600 MiB
 * of real heap under an 8 MiB limit). Counting long strings per reference is an upper bound of the real
 * heap; it over-counts a long string held in several places, which can only make a script fail sooner.
 * Short strings stay counted once per value, so names, keys and tags shared by many lists and maps cost
 * nothing extra. The bound is 12 because V8 always stores a string shorter than 13 characters as a small
 * flat copy of its own (ropes and slices start at 13), so a separate copy of one costs at most a small
 * constant more than the model's 8-byte slot: 42 bytes per copy of a 12-character string, measured in
 * docs/RESULTS.md, experiment C. From 13 characters on a copy can be a rope plus the flat copy V8 makes
 * when the rope is indexed (the review measured 74 bytes per 16-character copy, counted once at 8).
 */
export const SHARED_STRING_MAX = 12;

/** One root set: `values[0..length)`. */
export interface RootRange {
  readonly values: readonly Value[];
  readonly length: number;
}

export interface WalkResult {
  /** Model bytes reachable from the roots. */
  readonly bytes: number;
  /** Root slots scanned plus objects and strings visited: the work the walk did. */
  readonly work: number;
}

/**
 * Exact reachable size in the model. Iterative (no host recursion), marks objects with `epoch` so
 * shared and cyclic data count once. A string longer than SHARED_STRING_MAX characters counts once per
 * reference; a shorter one counts once per distinct value, and not at all when it equals a program
 * constant (constants belong to the program, not to the script's data). Long strings never enter the
 * Set: V8 hashes a string longer than 16,383 characters by its length alone, so a Set of many long
 * strings of one length would compare them in full against each other.
 */
export function measureReachable(roots: readonly RootRange[], epoch: number, constants: ReadonlySet<string>): WalkResult {
  const strings = new Set<string>();
  const pending: (RList | RMap | RClosure)[] = [];
  let bytes = 0;
  let work = 0;
  const visit = (v: Value): void => {
    if (typeof v === "string") {
      if (v.length > SHARED_STRING_MAX) {
        bytes += stringSize(v.length);
        work++;
      } else if (!constants.has(v) && !strings.has(v)) {
        strings.add(v);
        bytes += stringSize(v.length);
        work++;
      }
    } else if (v !== null && typeof v === "object" && v.mark !== epoch) {
      v.mark = epoch;
      pending.push(v);
    }
  };
  for (const r of roots) {
    for (let i = 0; i < r.length; i++) visit(r.values[i]!);
    work += r.length;
  }
  while (pending.length > 0) {
    const o = pending.pop()!;
    work++;
    if (o instanceof RList) {
      const items = o.items;
      bytes += listSize(items.length);
      for (let i = 0; i < items.length; i++) visit(items[i]!);
      work += items.length;
    } else if (o instanceof RMap) {
      bytes += mapSize(o.entries.size);
      for (const [k, v] of o.entries) {
        visit(k);
        visit(v);
      }
      work += o.entries.size;
    } else {
      bytes += closureSize(o.captures.length);
      for (const c of o.captures) visit(c);
      work += o.captures.length;
    }
  }
  return { bytes, work };
}
