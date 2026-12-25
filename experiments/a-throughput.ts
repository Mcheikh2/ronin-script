import { analyze, compile, type Program, TreeWalker, VM } from "../src/index.ts";
import { benchHost } from "./lib/hosts.ts";
import { benchPrograms } from "./lib/programs.ts";
import { median } from "./lib/stats.ts";

/**
 * Experiment A: speed of the bytecode VM against the tree-walking interpreter on the same programs.
 * Both engines run the same resolved AST of the same source; the VM's instruction count comes from a
 * run with the flat cost model (one fuel unit per instruction), the tree-walker's node count from its
 * own counter. Runs alternate between engines so drift affects both alike.
 */
export interface Timing {
  readonly median: number;
  readonly min: number;
  readonly max: number;
}

export interface ThroughputRow {
  readonly program: string;
  readonly what: string;
  /** Bytecode instructions executed (LINE markers excluded). */
  readonly instructions: number;
  /** AST nodes and statements the tree-walker evaluated. */
  readonly nodes: number;
  /** VM, weighted cost model (the default). */
  readonly vm: Timing;
  readonly vmFlat: Timing;
  /** VM running a debug build (LINE markers in the code), no breakpoints set. */
  readonly vmDebug: Timing;
  readonly tree: Timing;
  /** Tree-walker time over VM time (weighted). */
  readonly speedup: number;
  /** Million instructions per second, VM weighted. */
  readonly vmMips: number;
  /** Million nodes per second, tree-walker. */
  readonly treeMnps: number;
  /** Debug build time over release build time. */
  readonly debugOverhead: number;
}

export interface ThroughputResult {
  readonly runs: number;
  readonly warmup: number;
  readonly rows: readonly ThroughputRow[];
}

function timing(xs: readonly number[]): Timing {
  return { median: median(xs), min: Math.min(...xs), max: Math.max(...xs) };
}

const OPTIONS = { fuel: 1e12, memoryLimit: 1 << 28 } as const;

export function runThroughput(runs = 10, warmup = 3, log: (s: string) => void = () => {}): ThroughputResult {
  const rows: ThroughputRow[] = [];
  for (const p of benchPrograms()) {
    const release = compile(p.source, { name: `${p.name}.ronin` });
    const debug = compile(p.source, { name: `${p.name}.ronin`, debug: true });
    const analysis = analyze(p.source, { name: `${p.name}.ronin` });
    if (!release.ok || !debug.ok || !analysis.ok) throw new Error(`${p.name} does not compile`);
    const vmRun = (program: Program, costModel: "weighted" | "flat"): { ms: number; fuel: number; value: unknown } => {
      const vm = new VM(program, { ...OPTIONS, costModel, capabilities: benchHost() });
      const t0 = performance.now();
      const r = vm.run();
      const ms = performance.now() - t0;
      if (r.status !== "done") throw new Error(`${p.name}: ${r.status} ${r.error?.message ?? ""}`);
      return { ms, fuel: r.fuelUsed, value: r.value };
    };
    const treeRun = (): { ms: number; nodes: number; value: unknown } => {
      const tw = new TreeWalker(analysis, { ...OPTIONS, memoryLimit: 1 << 30, capabilities: benchHost() });
      const t0 = performance.now();
      const r = tw.run();
      const ms = performance.now() - t0;
      if (r.status !== "done") throw new Error(`${p.name} (tree): ${r.status} ${r.error?.message ?? ""}`);
      return { ms, nodes: tw.nodes, value: r.value };
    };
    const flat = vmRun(release.program, "flat");
    const tree = treeRun();
    if (JSON.stringify(flat.value) !== JSON.stringify(tree.value)) throw new Error(`${p.name}: engines disagree`);
    for (let i = 0; i < warmup; i++) {
      vmRun(release.program, "weighted");
      vmRun(release.program, "flat");
      vmRun(debug.program, "weighted");
      treeRun();
    }
    const tv: number[] = [];
    const tf: number[] = [];
    const td: number[] = [];
    const tt: number[] = [];
    for (let i = 0; i < runs; i++) {
      tv.push(vmRun(release.program, "weighted").ms);
      tf.push(vmRun(release.program, "flat").ms);
      td.push(vmRun(debug.program, "weighted").ms);
      tt.push(treeRun().ms);
    }
    const vm = timing(tv);
    const t = timing(tt);
    const row: ThroughputRow = {
      program: p.name, what: p.what, instructions: flat.fuel, nodes: tree.nodes,
      vm, vmFlat: timing(tf), vmDebug: timing(td), tree: t,
      speedup: t.median / vm.median,
      vmMips: flat.fuel / vm.median / 1000,
      treeMnps: tree.nodes / t.median / 1000,
      debugOverhead: timing(td).median / vm.median,
    };
    rows.push(row);
    log(`  ${p.name.padEnd(9)} vm ${vm.median.toFixed(1).padStart(6)} ms  tree ${t.median.toFixed(1).padStart(6)} ms  speed-up ${row.speedup.toFixed(2)}x  ${row.vmMips.toFixed(0)} M instr/s`);
  }
  return { runs, warmup, rows };
}
