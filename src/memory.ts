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
 * shared and cyclic data count once, and counts each distinct string value once. Strings that are
 * program constants belong to the program, not to the script's data, and are skipped.
 */
export function measureReachable(roots: readonly RootRange[], epoch: number, constants: ReadonlySet<string>): WalkResult {
  const strings = new Set<string>();
  const pending: (RList | RMap | RClosure)[] = [];
  let bytes = 0;
  let work = 0;
  const visit = (v: Value): void => {
    if (typeof v === "string") {
      if (!constants.has(v) && !strings.has(v)) {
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
