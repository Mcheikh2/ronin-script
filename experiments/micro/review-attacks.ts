// The independent review's attack programs (VERIFICATION.md, docs/DECISIONS.md D-020 to D-024). Each one
// builds its data at the top level (not timed), then times vm.call("hot") with the fuel given: the time of
// that one phase divided by the fuel it used, weighted model, median of 5 fresh VMs. A phase that stops
// for fuel or with an error still counts the fuel it used, at least one unit. The last part measures real
// heap growth against the memory model, so it needs --expose-gc. Run it on two copies of the sources to
// compare them (the review ran it on the reviewed commit and on the fixed one):
//
//   node --expose-gc experiments/micro/review-attacks.ts [path to another copy of src/index.ts]
const target = process.argv[2] ?? "../../src/index.ts";
const { compile, VM } = (await import(new URL(target, import.meta.url).href)) as typeof import("../../src/index.ts");
type Options = NonNullable<ConstructorParameters<typeof VM>[1]>;

/** Builds a string of `n` copies of `ch` by doubling, as a script would. */
const BUILD = (name: string, n: number, ch = "x"): string =>
  `let ${name} = "${ch}"\nwhile len(${name}) < ${n} { ${name} = ${name} + ${name} }\n${name} = slice(${name}, 0, ${n})\n`;
const SHARED = (inner: number, outer: number): string =>
  `let l = []\nfor i in 0..64 { push(l, 0.12345678901234) }\nlet l2 = []\nfor i in 0..${inner} { push(l2, l) }\nlet l3 = []\nfor i in 0..${outer} { push(l3, l2) }\n`;
const INTS = "let l = []\nfor i in 0..64 { push(l, i) }\nlet big = []\nfor i in 0..1800 { push(big, l) }\n";
const SIXTEEN = Array.from({ length: 16 }, () => "big").join(", ");
const CAP = { cap: { fn: () => null, arity: [0, 16] as [number, number] } };

function hot(name: string, src: string, hotFuel = 1e9, options: Options = {}): void {
  const c = compile(src);
  if (!c.ok) {
    console.log(`${name.padEnd(46)} does not compile: ${c.diagnostics[0]!.message.slice(0, 70)}`);
    return;
  }
  const times: number[] = [];
  let fuel = 0;
  let outcome = "";
  for (let rep = 0; rep < 5; rep++) {
    const vm = new VM(c.program, { memoryLimit: 8 * 1024 * 1024, ...options, fuel: 1e9 });
    const setup = vm.run();
    if (setup.status !== "done") {
      console.log(`${name.padEnd(46)} set-up stops: ${setup.status} ${(setup.error?.message ?? "").slice(0, 70)}`);
      return;
    }
    vm.setFuel(hotFuel);
    const started = performance.now();
    const r = vm.call("hot");
    times.push(performance.now() - started);
    fuel = r.fuelUsed;
    outcome = r.status === "error" ? `error: ${r.error!.kind}` : r.status;
  }
  times.sort((a, b) => a - b);
  const ms = times[2]!;
  const ns = (ms * 1e6) / Math.max(1, fuel);
  console.log(`${name.padEnd(46)} ${outcome.padEnd(16)} fuel ${String(fuel).padStart(9)}  ${ms.toFixed(2).padStart(8)} ms  ${ns.toFixed(0).padStart(9)} ns/unit`);
}

console.log(`Node ${process.version}; ${target}`);
console.log("Time per unit of fuel of one hot phase (weighted model, median of 5):");
hot("baseline: a counting loop", "fn hot() {\n  let s = 0\n  for i in 0..200000 { s += i }\n  return s\n}");
hot("has() x2000 on 150 keys of 20,004 chars", `${BUILD("b", 20_000, "a")}let m = {}\nfor i in 0..150 { m[b + str(1000 + i)] = i }\nlet probe = b + "9999"\nfn hot() {\n  let n = 0\n  for j in 0..2000 { if has(m, probe) { n += 1 } }\n  return n\n}`);
hot("has() x2000 on 150 keys of 4,096 chars", `${BUILD("b", 4092, "a")}let m = {}\nfor i in 0..150 { m[b + str(1000 + i)] = i }\nlet probe = b + "9999"\nfn hot() {\n  let n = 0\n  for j in 0..2000 { if has(m, probe) { n += 1 } }\n  return n\n}`);
hot("str() of shared lists, too long (1M chars)", `${SHARED(64, 64)}fn hot() { return str(l3) }`);
hot("str() of shared lists, 400 fuel", `${SHARED(64, 30)}fn hot() { return str(l3) }`, 400);
hot("split() into 1M parts, 70,000 fuel", `${BUILD("s", 1_000_000, ",")}fn hot() { return len(split(s, ",")) }`, 70_000);
hot("index_of() x200 over 30 strings of 100,000", `${BUILD("b", 100_000, "a")}let xs = []\nfor i in 0..30 { push(xs, b + str(10 + i)) }\nlet probe = b + "99"\nfn hot() {\n  let n = 0\n  for j in 0..200 { if index_of(xs, probe) < 0 { n += 1 } }\n  return n\n}`);
hot("index_of(), 1M chars, 6-char needle", `${BUILD("h", 1 << 20)}let needle = slice(h, 0, 5) + "y"\nfn hot() { return index_of(h, needle) }`);
hot("index_of(), 1M chars, 1,000-char needle", `${BUILD("h", 1 << 20)}let needle = slice(h, 0, 499) + "y" + slice(h, 0, 500)\nfn hot() { return index_of(h, needle) }`);
hot("split(), 1M chars, 1,000-char separator", `${BUILD("h", 1 << 20)}let sep = slice(h, 0, 499) + "y" + slice(h, 0, 500)\nfn hot() { return len(split(h, sep)) }`);
hot("host call, 16 shared-list arguments, 400 fuel", `use cap\n${INTS}fn hot() { return cap(${SIXTEEN}) }`, 400, { capabilities: CAP });
hot("host call, 16 shared-list arguments", `use cap\n${INTS}fn hot() { return cap(${SIXTEEN}) }`, 1e9, { capabilities: CAP });
hot("shared lists returned to the host", `${INTS}fn hot() { return big }`);

const gc = (globalThis as { gc?: () => void }).gc;

/** One case in a function of its own, so nothing of the case before is still on the stack when this one starts. */
function memoryCase(collect: () => void, label: string, count: number, length: number): void {
  const src = `${BUILD("h", length / 2)}let keep = []\nlet n = 0\nwhile n < ${count} {\n  push(keep, h + h)\n  n += 1\n}\nreturn len(keep)`;
  const c = compile(src);
  if (!c.ok) throw new Error(c.diagnostics[0]!.message);
  collect();
  collect();
  const before = process.memoryUsage().heapUsed;
  const vm = new VM(c.program, { fuel: 1e10, memoryLimit: 8 * 1024 * 1024 });
  const started = performance.now();
  const r = vm.run();
  const ms = performance.now() - started;
  collect();
  collect();
  const grown = process.memoryUsage().heapUsed - before;
  const outcome = r.status === "error" ? `error: ${r.error!.kind}` : `${r.status}, ${String(r.value)} kept`;
  console.log(`  ${label.padEnd(40)} ${outcome.padEnd(22)} model ${(vm.measureMemory() / 1048576).toFixed(1).padStart(5)} MiB, real heap growth ${(grown / 1048576).toFixed(0).padStart(4)} MiB, ${ms.toFixed(0)} ms`);
}

if (gc === undefined) {
  console.log("Memory: skipped (run with --expose-gc).");
} else {
  console.log("Memory: separate equal strings kept in a list, 8 MiB limit:");
  memoryCase(gc, "300 copies of a 1,048,576-char string", 300, 1 << 20);
  memoryCase(gc, "200,000 copies of a 32-char string", 200_000, 32);
}
