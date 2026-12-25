import type { Capabilities, HostValue } from "../src/index.ts";

/**
 * A tiny grid world for the agent examples: a mock written for this project, not a game. Walls on the
 * border, food pellets placed by a seeded generator, one agent. Everything is deterministic: the same
 * seed gives the same world, and the same script gives the same walk.
 */
export interface Cell {
  readonly x: number;
  readonly y: number;
  readonly wall: boolean;
  readonly food: boolean;
}

export const DIRECTIONS: Readonly<Record<string, readonly [number, number]>> = {
  north: [0, -1],
  east: [1, 0],
  south: [0, 1],
  west: [-1, 0],
};

export class GridWorld {
  readonly size: number;
  x: number;
  y: number;
  eaten = 0;
  moves = 0;
  readonly #food = new Set<string>();
  /** Cells the agent has stood on, in order. */
  readonly trail: [number, number][] = [];

  constructor(seed = 1, size = 9, pellets = 14) {
    this.size = size;
    this.x = Math.floor(size / 2);
    this.y = Math.floor(size / 2);
    this.trail.push([this.x, this.y]);
    // xorshift32: small, deterministic, good enough to scatter pellets.
    let s = (seed >>> 0) || 1;
    const next = (): number => {
      s ^= s << 13;
      s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5;
      s >>>= 0;
      return s;
    };
    let guard = 0;
    while (this.#food.size < pellets && guard++ < 10_000) {
      const fx = 1 + (next() % (size - 2));
      const fy = 1 + (next() % (size - 2));
      if (fx !== this.x || fy !== this.y) this.#food.add(`${fx},${fy}`);
    }
  }

  hasFood(x: number, y: number): boolean {
    return this.#food.has(`${x},${y}`);
  }

  isWall(x: number, y: number): boolean {
    return x <= 0 || y <= 0 || x >= this.size - 1 || y >= this.size - 1;
  }

  get foodLeft(): number {
    return this.#food.size;
  }

  #cell(x: number, y: number): Cell {
    return { x, y, wall: this.isWall(x, y), food: this.hasFood(x, y) };
  }

  /** What the agent sees: its position, food eaten so far, and the four neighbouring cells. */
  sense(): Record<string, HostValue> {
    const view: Record<string, HostValue> = { x: this.x, y: this.y, eaten: this.eaten };
    for (const [name, [dx, dy]] of Object.entries(DIRECTIONS)) {
      view[name] = { ...this.#cell(this.x + dx, this.y + dy) };
    }
    return view;
  }

  /** Move one cell; returns false (and stays) for a wall or an unknown direction. Eats food it lands on. */
  act(direction: string): boolean {
    const d = DIRECTIONS[direction];
    if (d === undefined) return false;
    const nx = this.x + d[0];
    const ny = this.y + d[1];
    if (this.isWall(nx, ny)) return false;
    this.x = nx;
    this.y = ny;
    this.moves++;
    this.trail.push([nx, ny]);
    if (this.#food.delete(`${nx},${ny}`)) this.eaten++;
    return true;
  }

  /** The world as text rows: `#` wall, `o` food, `A` agent, `.` floor. */
  rows(): string[] {
    const out: string[] = [];
    for (let y = 0; y < this.size; y++) {
      let row = "";
      for (let x = 0; x < this.size; x++) {
        row += x === this.x && y === this.y ? "A" : this.isWall(x, y) ? "#" : this.hasFood(x, y) ? "o" : ".";
      }
      out.push(row);
    }
    return out;
  }

  /** `sense` and `act` as capabilities, each charged the default 10 units of fuel per call. */
  capabilities(): Capabilities {
    return {
      sense: { fn: () => this.sense(), arity: 0, cost: 10 },
      act: { fn: (d) => this.act(String(d)), arity: 1, cost: 10 },
    };
  }
}
