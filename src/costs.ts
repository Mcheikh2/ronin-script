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
  /** Characters of a string being built (concatenation, join, slice, str, num) per unit. */
  BUILD_CHARS_PER_UNIT: 16,
  /** Characters compared (==, <, index_of over a list, sort of strings) per unit: these run at memcmp speed. */
  SCAN_CHARS_PER_UNIT: 128,
  /**
   * Characters of text and needle a string search (index_of on a string, split) reads per unit, for
   * needles of up to NATIVE_SEARCH_MAX characters, which V8 searches itself. A search is not a memcmp: the
   * review measured up to 4 ns per character for some needles (D-022).
   */
  SEARCH_CHARS_PER_UNIT: 8,
  /** The same for longer needles, searched by Knuth-Morris-Pratt (up to 10 ns per character, D-022). */
  LONG_SEARCH_CHARS_PER_UNIT: 2,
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

/**
 * V8's indexOf builds its skip tables from the last 250 characters of a needle only, so a longer needle
 * can make one search take text length x needle length (the review measured 3.5 s for a 16,384-character
 * needle in a 1,048,576-character text). Longer needles are searched in linear time instead (D-022).
 */
export const NATIVE_SEARCH_MAX = 250;

/** Extra fuel for searching `text` characters for a needle of `needle` characters. */
export function searchCost(text: number, needle: number): number {
  return per(text + needle, needle > NATIVE_SEARCH_MAX ? COSTS.LONG_SEARCH_CHARS_PER_UNIT : COSTS.SEARCH_CHARS_PER_UNIT);
}

/** Extra fuel for building a string of `chars` characters. */
export function buildCost(chars: number): number {
  return per(chars, COSTS.BUILD_CHARS_PER_UNIT);
}

/** Extra fuel for comparing `chars` characters. */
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

/**
 * Work whose cost is known only while it is done (the text of `str`, the parts of `split`, the copies made
 * for a host call) stops once its cost passes `stopAt(fuelLeft)`: twice the fuel left, plus a little. The
 * instruction then pauses needing at least the cost already reached (D-014), so a host that feeds fuel in
 * small slices retries it with at least double the fuel each time: O(log n) retries rather than O(n), and
 * no attempt does more than about twice the work its fuel would pay for. Added by the review (D-021).
 */
export function stopAt(fuelLeft: number): number {
  return 2 * Math.max(0, fuelLeft) + 64;
}
