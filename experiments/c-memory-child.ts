import { compile, type Program, VM } from "../src/index.ts";
import { median } from "./lib/stats.ts";

/**
 * Experiment C, run in its own process with --expose-gc: bytes per value in the VM's size model
 * against bytes per value on V8's heap. Each kind of value is created K times by a script that keeps
 * every one in a list, so the figures include the value's slot in that list (the model counts 8 bytes
 * for it). Heap use is read after a full collection before and after the run.
 */
declare const gc: () => void;

interface Kind {
  readonly name: string;
  readonly setup?: string;
  readonly expr: string;
  readonly count: number;
}

/** A script function that indexes a string, which makes V8 flatten it into a copy of its own. */
const FLAT = "fn flat(s) {\n  let c = s[0]\n  return s\n}";

const KINDS: readonly Kind[] = [
  { name: "integer", expr: "i", count: 200_000 },
  { name: "fractional number", expr: "i + 0.5", count: 200_000 },
  { name: "nil", expr: "nil", count: 200_000 },
  { name: "string, 2-7 chars", expr: "\"s\" + str(i)", count: 200_000 },
  { name: "string, ~100 chars", setup: `let pad = "${"p".repeat(94)}"`, expr: "pad + str(i)", count: 50_000 },
  { name: "empty list", expr: "[]", count: 100_000 },
  { name: "list of 10 numbers", expr: "[i, i, i, i, i, i, i, i, i, i]", count: 50_000 },
  { name: "map with 3 keys", expr: "{x: i, y: i, hp: 100}", count: 50_000 },
  { name: "closure, 1 capture", setup: "fn make(k) { return fn() { return k } }", expr: "make(i)", count: 100_000 },
  // Added by the review (D-020): separate strings equal to each other, each made a flat copy of its own by
  // indexing it (as a script can do on purpose). Up to 12 characters they count once per distinct value;
  // longer ones once per reference.
  { name: "string, 12 chars, copies", setup: `let h = "abcdef"\n${FLAT}`, expr: "flat(h + h)", count: 200_000 },
  { name: "string, 32 chars, copies", setup: `let h = "abcdefghijklmnop"\n${FLAT}`, expr: "flat(h + h)", count: 200_000 },
];

const REPEATS = 3;

function heap(): number {
  gc();
  gc();
  return process.memoryUsage().heapUsed;
}

/** One measurement. Its VMs live only in this call's frame, so they are garbage once it returns. */
function once(kind: Kind, full: Program, empty: Program): { v8: number; model: number } {
  const base = new VM(empty, { memoryLimit: 1 << 30 });
  base.run();
  const before = heap();
  const vm = new VM(full, { memoryLimit: 1 << 30, fuel: 1e12 });
  const res = vm.run();
  if (res.status !== "done") throw new Error(`${kind.name}: ${res.status}`);
  const after = heap();
  // Both VMs are used after the second reading, so neither can be collected before it.
  const model = (vm.measureMemory() - base.measureMemory()) / kind.count;
  return { v8: (after - before) / kind.count, model };
}

function measure(kind: Kind): { v8: number; model: number } {
  const src = `let keep = []\n${kind.setup ?? ""}\nfor i in 0..${kind.count} { push(keep, ${kind.expr}) }\n`;
  const empty = `let keep = []\n${kind.setup ?? ""}\n`;
  const c = compile(src);
  const e = compile(empty);
  if (!c.ok || !e.ok) throw new Error(`${kind.name} does not compile`);
  const v8: number[] = [];
  const model: number[] = [];
  for (let r = 0; r < REPEATS; r++) {
    const m = once(kind, c.program, e.program);
    v8.push(m.v8);
    model.push(m.model);
  }
  return { v8: median(v8), model: median(model) };
}

const rows = KINDS.map((k) => ({ kind: k.name, count: k.count, ...measure(k) }));
process.stdout.write(JSON.stringify({ repeats: REPEATS, rows }));
