// Micro-benchmark behind docs/DECISIONS.md D-014: what it costs to feed a paused, expensive instruction
// one unit of fuel at a time. sort() of 3,000 long strings needs several hundred thousand units in the
// weighted model; given one unit per run() it is resumed that many times. With the rule in D-014 a resume
// that cannot pay yet returns at once; without it, each resume redoes sort()'s cost check over 3,000
// items. tests/limits.test.ts holds the same program to under 500 ms.
//
//   node experiments/micro/resume-cost.ts [path to another copy of src/index.ts]
const target = process.argv[2] ?? "../../src/index.ts";
const { compile, VM } = (await import(new URL(target, import.meta.url).href)) as typeof import("../../src/index.ts");
const src = `let p = "q"\nfor i in 0..10 { p = p + p }\nlet xs = []\nfor i in 0..3000 { push(xs, p + str((i * 7919) % 3000)) }\nsort(xs)\nreturn len(xs)`;
const c = compile(src);
if (!c.ok) throw new Error("the benchmark program does not compile");
const whole = new VM(c.program, { fuel: 1e9 }).run();
const t0 = performance.now();
const vm = new VM(c.program, { fuel: 1 });
let r = vm.run();
let total = r.fuelUsed;
let resumes = 0;
while (r.status === "out_of_fuel") {
  vm.addFuel(1);
  r = vm.run();
  total += r.fuelUsed;
  resumes++;
}
const ms = performance.now() - t0;
console.log(`Node ${process.version}; ${target}`);
console.log(`one-unit slices: ${resumes} resumes, ${total} units in all (one uninterrupted run: ${whole.fuelUsed}), status ${r.status}, ${ms.toFixed(0)} ms`);
