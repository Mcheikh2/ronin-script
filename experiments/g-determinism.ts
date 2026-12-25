import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { VM } from "../src/index.ts";
import { campaignHash } from "../tests/support/fingerprint.ts";
import { generateProgram } from "../tests/support/generator.ts";
import { compileOk, testCapabilities } from "../tests/support/run.ts";

/**
 * Experiment G: determinism. One SHA-256 over the fingerprints (output, status, fuel, value, error,
 * memory figures) of many generated programs, computed in this process and again in separate Node
 * processes started with flags that change how V8 runs the code: no JIT at all (on a JavaScript build,
 * because Node's TypeScript support needs WebAssembly, which --jitless turns off), and a 1 MiB young
 * generation so the garbage collector runs far more often. A second check runs every program in small
 * fuel slices and compares the result with one uninterrupted run.
 */
export interface ProcessRun {
  /** What ran: the TypeScript sources directly, or a JavaScript build made by tsc for this experiment. */
  readonly code: "typescript" | "javascript";
  readonly flags: readonly string[];
  readonly hash: string | null;
  readonly matches: boolean;
  readonly note?: string;
}

export interface DeterminismResult {
  readonly seeds: readonly [number, number];
  readonly rngSeed: number;
  readonly hash: string;
  readonly processes: readonly ProcessRun[];
  readonly slice: number;
  readonly sliced: { readonly programs: number; readonly equal: number; readonly first: string | null };
}

const ROOT = new URL("../", import.meta.url);
const CHILD = fileURLToPath(new URL("tests/support/fingerprint.ts", ROOT));
const JS_OUT = new URL(".scratch/jitless-build/", ROOT);

/** Compile src and tests/support to JavaScript in a git-ignored folder, for the --jitless run. */
function buildJavaScript(): string {
  const tsc = fileURLToPath(new URL("node_modules/typescript/bin/tsc", ROOT));
  execFileSync(process.execPath, [tsc, "-p", fileURLToPath(new URL("experiments/tsconfig.jitless.json", ROOT))], { stdio: "pipe", timeout: 300_000 });
  return fileURLToPath(new URL("tests/support/fingerprint.js", JS_OUT));
}

function slicedOutcome(seed: number, budget: number, slice: number | null): string {
  const out: string[] = [];
  const program = compileOk(generateProgram(seed, { statements: 16 }));
  const vm = new VM(program, { capabilities: testCapabilities(out), fuel: slice ?? budget, memoryLimit: 1 << 20, seed: 7 });
  let given = slice ?? budget;
  let r = vm.run();
  let total = r.fuelUsed;
  while (slice !== null && r.status === "out_of_fuel" && given < budget) {
    const add = Math.min(slice, budget - given);
    vm.addFuel(add);
    given += add;
    r = vm.run();
    total += r.fuelUsed;
  }
  const m = vm.memoryStats();
  return JSON.stringify([r.status, total, r.value ?? null, r.error ? [r.error.kind, r.error.message, r.error.line] : null, out, m.walks, m.live]);
}

export function runDeterminism(from = 1, to = 300, rngSeed = 7, log: (s: string) => void = () => {}): DeterminismResult {
  const hash = campaignHash(from, to, rngSeed);
  log(`  in this process: ${hash.slice(0, 16)}...`);
  const variants: { code: ProcessRun["code"]; flags: string[] }[] = [
    { code: "typescript", flags: [] },
    { code: "typescript", flags: ["--max-semi-space-size=1"] },
    { code: "javascript", flags: [] },
    { code: "javascript", flags: ["--jitless"] },
  ];
  const processes: ProcessRun[] = [];
  let js: string | null = null;
  try {
    for (const v of variants) {
      const label = `${v.code}, node ${v.flags.join(" ") || "(no flags)"}`;
      try {
        js ??= v.code === "javascript" ? buildJavaScript() : null;
        const script = v.code === "javascript" ? js! : CHILD;
        const there = execFileSync(process.execPath, [...v.flags, script, String(from), String(to), String(rngSeed)], { encoding: "utf8", timeout: 600_000 });
        processes.push({ ...v, hash: there, matches: there === hash });
        log(`  ${label}: ${there.slice(0, 16)}... ${there === hash ? "same" : "DIFFERENT"}`);
      } catch (e) {
        processes.push({ ...v, hash: null, matches: false, note: `did not run: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}` });
        log(`  ${label}: did not run`);
      }
    }
  } finally {
    rmSync(JS_OUT, { recursive: true, force: true });
  }
  const slice = 97;
  let equal = 0;
  let first: string | null = null;
  const budget = 300_000;
  for (let seed = from; seed <= to; seed++) {
    const whole = slicedOutcome(seed, budget, null);
    const parts = slicedOutcome(seed, budget, slice);
    if (whole === parts) equal++;
    else first ??= `seed ${seed}`;
  }
  log(`  sliced runs equal to whole runs: ${equal} of ${to - from + 1}`);
  return { seeds: [from, to], rngSeed, hash, processes, slice, sliced: { programs: to - from + 1, equal, first } };
}
