import { createHash } from "node:crypto";
import { VM } from "../../src/index.ts";
import { generateProgram } from "./generator.ts";
import { compileOk, testCapabilities } from "./run.ts";

/** Everything observable about one run: output, status, fuel, memory and the returned value. */
export function runFingerprint(programSeed: number, rngSeed: number): string {
  const src = generateProgram(programSeed, { statements: 16 });
  const out: string[] = [];
  const vm = new VM(compileOk(src), { capabilities: testCapabilities(out), fuel: 300_000, memoryLimit: 1 << 20, seed: rngSeed });
  const r = vm.run();
  const m = vm.memoryStats();
  return JSON.stringify({
    status: r.status, fuel: r.fuelUsed, value: r.value ?? null, error: r.error ? [r.error.kind, r.error.message, r.error.line] : null,
    out, walks: m.walks, live: m.live, reachable: vm.measureMemory(),
  });
}

/** One hash over the fingerprints of programs `from` to `to` (inclusive). */
export function campaignHash(from: number, to: number, rngSeed: number): string {
  const h = createHash("sha256");
  for (let seed = from; seed <= to; seed++) h.update(runFingerprint(seed, rngSeed)).update("\n");
  return h.digest("hex");
}

// Run as a script: print the hash, for the cross-process determinism test.
if (process.argv[1] !== undefined && import.meta.filename === process.argv[1]) {
  const [from, to, rngSeed] = process.argv.slice(2).map(Number);
  process.stdout.write(campaignHash(from!, to!, rngSeed!));
}
