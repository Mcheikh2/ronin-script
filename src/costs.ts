import { DEFAULT_HOST_COST } from "./host.ts";

/**
 * Extra fuel, on top of one unit per instruction, in the weighted cost model. The aim is that one unit
 * of fuel takes about the same time whatever the instruction, so that a fuel budget is also a time
 * budget. Experiment F (docs/RESULTS.md) measures how well that holds.
 */
export const COSTS = {
  /** A call to a script function: frame set-up and return. */
  CALL: 2,
  /** A call to a built-in, before its own work-dependent charge. */
  BUILTIN: 1,
  /**
   * Items or characters processed per extra unit by linear-time work: building and comparing strings,
   * copying lists and maps, copying data out to a capability.
   */
  ITEMS_PER_UNIT: 16,
  /** Work units (slots scanned, objects and strings visited) of a memory walk per fuel unit. */
  WALK_WORK_PER_UNIT: 16,
  /** Default cost of a host capability call. */
  HOST_CALL: DEFAULT_HOST_COST,
} as const;

/** Extra fuel for linear work over `n` items: free up to ITEMS_PER_UNIT, then one unit per started block. */
export function linear(n: number): number {
  return n <= COSTS.ITEMS_PER_UNIT ? 0 : Math.ceil(n / COSTS.ITEMS_PER_UNIT);
}
