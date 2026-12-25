import { DEFAULT_HOST_COST } from "./host.ts";

/**
 * The weighted cost model: extra fuel, on top of one unit per instruction, for work whose time grows
 * with the size of the data. The aim is that a unit of fuel takes about the same time whatever the
 * script does, so a fuel budget is also a time budget. The divisors were set from measurements on one
 * machine (docs/RESULTS.md, experiment F, which also measures how well they hold); they are a model,
 * not a guarantee.
 */
export const COSTS = {
  /** A call to a script function: frame set-up and return. */
  CALL: 2,
  /** A call to a built-in, before its own work-dependent charge. */
  BUILTIN: 1,
  /** Characters of a string being built (concatenation, join, slice, str, num, split) per unit. */
  BUILD_CHARS_PER_UNIT: 16,
  /** Characters compared or searched (==, <, index_of, sort of strings) per unit: these run at memcmp speed. */
  SCAN_CHARS_PER_UNIT: 128,
  /** List items or map entries copied or visited (literals, slice, keys, loops over maps, copies to the host) per unit. */
  ITEMS_PER_UNIT: 2,
  /** Items moved by insert() and remove() per unit (a block move). */
  SHIFT_PER_UNIT: 16,
  /** Each string split() creates and each number str() formats. */
  OBJECT: 4,
  /** Each comparison sort() makes; a sort of n items is charged n * ceil(log2(n + 1)) comparisons. */
  COMPARE: 2,
  /** Work units (slots scanned, objects and strings visited) of a memory walk per fuel unit. */
  WALK_WORK_PER_UNIT: 16,
  /** Default cost of a host capability call. */
  HOST_CALL: DEFAULT_HOST_COST,
} as const;

function per(n: number, k: number): number {
  return n <= k ? 0 : Math.ceil(n / k);
}

/** Extra fuel for building a string of `chars` characters. */
export function buildCost(chars: number): number {
  return per(chars, COSTS.BUILD_CHARS_PER_UNIT);
}

/** Extra fuel for comparing or searching `chars` characters. */
export function scanCost(chars: number): number {
  return per(chars, COSTS.SCAN_CHARS_PER_UNIT);
}

/** Extra fuel for copying or visiting `n` list items or map entries. */
export function itemCost(n: number): number {
  return per(n, COSTS.ITEMS_PER_UNIT);
}

/** Extra fuel for moving `n` list items. */
export function shiftCost(n: number): number {
  return per(n, COSTS.SHIFT_PER_UNIT);
}
