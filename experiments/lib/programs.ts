import { readdirSync, readFileSync } from "node:fs";

export interface BenchProgram {
  readonly name: string;
  /** The first comment line of the file. */
  readonly what: string;
  readonly source: string;
}

const DIR = new URL("../programs/", import.meta.url);

/** The benchmark programs in experiments/programs, in name order. */
export function benchPrograms(): BenchProgram[] {
  return readdirSync(DIR)
    .filter((f) => f.endsWith(".ronin"))
    .sort()
    .map((f) => {
      const source = readFileSync(new URL(f, DIR), "utf8");
      const first = source.split("\n")[0] ?? "";
      return { name: f.replace(/\.ronin$/, ""), what: first.replace(/^\/\/\s*/, ""), source };
    });
}
