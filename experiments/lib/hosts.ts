import type { Capabilities } from "../../src/index.ts";

/**
 * Host functions for the benchmark programs. They are deterministic stand-ins written for these
 * experiments (a mock world), not a real game: `sense(t)` derives four cells from the tick number.
 */
export function agentHost(): Capabilities {
  const cell = (t: number, k: number): { id: string; food: number; danger: number } => {
    const h = Math.imul(t * 4 + k + 1, 0x9e3779b1) >>> 0;
    return { id: `c${(h >>> 8) % 500}`, food: h % 5, danger: (h >>> 3) % 3 };
  };
  return {
    sense: {
      fn: (t) => {
        const n = typeof t === "number" ? t : 0;
        return { north: cell(n, 0), south: cell(n, 1), east: cell(n, 2), west: cell(n, 3) };
      },
      arity: 1,
      cost: 10,
    },
    act: { fn: () => null, arity: 1, cost: 10 },
  };
}

/** Capabilities every benchmark gets; programs that do not `use` them ignore them. */
export function benchHost(): Capabilities {
  return { ...agentHost(), print: { fn: () => null, cost: 2 } };
}
