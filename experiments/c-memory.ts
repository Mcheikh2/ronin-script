import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * Experiment C (parent): runs c-memory-child.ts in a fresh Node process with --expose-gc, so the heap
 * readings are not disturbed by everything else the experiment runner keeps alive.
 */
export interface MemoryRow {
  readonly kind: string;
  readonly count: number;
  /** Bytes per value on V8's heap (median of the repeats). */
  readonly v8: number;
  /** Bytes per value in Ronin Script's size model. */
  readonly model: number;
}

export interface MemoryResult {
  readonly repeats: number;
  readonly rows: readonly MemoryRow[];
}

export function runMemory(log: (s: string) => void = () => {}): MemoryResult {
  const child = fileURLToPath(new URL("./c-memory-child.ts", import.meta.url));
  const text = execFileSync(process.execPath, ["--expose-gc", child], { encoding: "utf8", timeout: 600_000 });
  const result = JSON.parse(text) as MemoryResult;
  for (const r of result.rows) log(`  ${r.kind.padEnd(20)} model ${r.model.toFixed(1).padStart(6)} B   V8 ${r.v8.toFixed(1).padStart(6)} B`);
  return result;
}
