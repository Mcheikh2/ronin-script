// Micro-benchmark behind docs/DECISIONS.md D-003: does the way opcode constants are written in a
// `switch` change dispatch speed in V8? Three copies of one tiny stack machine run the same 20 million
// instruction loop: cases written as object properties (`case Op.ADD:`), as module constants
// (`case ADD:`) and as number literals (`case 1:`). Each is timed 7 times, interleaved; the median
// is printed. Run: node experiments/micro/dispatch.ts
const Op = { PUSH: 0, ADD: 1, SUB: 2, JNZ: 3, DUP: 4, POP: 5, SWAP: 6, HALT: 7, NOP1: 8, NOP2: 9, NOP3: 10, NOP4: 11, NOP5: 12, NOP6: 13, NOP7: 14, NOP8: 15, NOP9: 16, NOP10: 17, NOP11: 18, NOP12: 19, NOP13: 20, NOP14: 21, NOP15: 22, NOP16: 23 } as const;
const PUSH = 0, ADD = 1, SUB = 2, JNZ = 3, DUP = 4, POP = 5, SWAP = 6, HALT = 7;
// program: counter loop: push N; loop: push 1; sub; dup; jnz loop; halt
function prog(n: number): Int32Array { return new Int32Array([PUSH, n, PUSH, 1, SUB, DUP, JNZ, 2, HALT]); }
function runObj(code: Int32Array): number { const st: number[] = new Array(64).fill(0); let sp = 0, pc = 0, ops = 0;
  for (;;) { ops++; switch (code[pc]) {
    case Op.PUSH: st[sp++] = code[pc + 1]; pc += 2; break;
    case Op.ADD: { const b = st[--sp]; st[sp - 1] += b; pc++; break; }
    case Op.SUB: { const b = st[--sp]; st[sp - 1] -= b; pc++; break; }
    case Op.JNZ: if (st[--sp] !== 0) pc = code[pc + 1]; else pc += 2; break;
    case Op.DUP: st[sp] = st[sp - 1]; sp++; pc++; break;
    case Op.POP: sp--; pc++; break;
    case Op.SWAP: { const t = st[sp - 1]; st[sp - 1] = st[sp - 2]; st[sp - 2] = t; pc++; break; }
    case Op.NOP1: case Op.NOP2: case Op.NOP3: case Op.NOP4: case Op.NOP5: case Op.NOP6: case Op.NOP7: case Op.NOP8: pc++; break;
    case Op.NOP9: case Op.NOP10: case Op.NOP11: case Op.NOP12: case Op.NOP13: case Op.NOP14: case Op.NOP15: case Op.NOP16: pc++; break;
    case Op.HALT: return ops; } } }
function runConst(code: Int32Array): number { const st: number[] = new Array(64).fill(0); let sp = 0, pc = 0, ops = 0;
  for (;;) { ops++; switch (code[pc]) {
    case PUSH: st[sp++] = code[pc + 1]; pc += 2; break;
    case ADD: { const b = st[--sp]; st[sp - 1] += b; pc++; break; }
    case SUB: { const b = st[--sp]; st[sp - 1] -= b; pc++; break; }
    case JNZ: if (st[--sp] !== 0) pc = code[pc + 1]; else pc += 2; break;
    case DUP: st[sp] = st[sp - 1]; sp++; pc++; break;
    case POP: sp--; pc++; break;
    case SWAP: { const t = st[sp - 1]; st[sp - 1] = st[sp - 2]; st[sp - 2] = t; pc++; break; }
    case 8: case 9: case 10: case 11: case 12: case 13: case 14: case 15: pc++; break;
    case 16: case 17: case 18: case 19: case 20: case 21: case 22: case 23: pc++; break;
    case HALT: return ops; } } }
function runLit(code: Int32Array): number { const st: number[] = new Array(64).fill(0); let sp = 0, pc = 0, ops = 0;
  for (;;) { ops++; switch (code[pc]) {
    case 0: st[sp++] = code[pc + 1]; pc += 2; break;
    case 1: { const b = st[--sp]; st[sp - 1] += b; pc++; break; }
    case 2: { const b = st[--sp]; st[sp - 1] -= b; pc++; break; }
    case 3: if (st[--sp] !== 0) pc = code[pc + 1]; else pc += 2; break;
    case 4: st[sp] = st[sp - 1]; sp++; pc++; break;
    case 5: sp--; pc++; break;
    case 6: { const t = st[sp - 1]; st[sp - 1] = st[sp - 2]; st[sp - 2] = t; pc++; break; }
    case 8: case 9: case 10: case 11: case 12: case 13: case 14: case 15: pc++; break;
    case 16: case 17: case 18: case 19: case 20: case 21: case 22: case 23: pc++; break;
    case 7: return ops; } } }
const fns: [string, (c: Int32Array) => number][] = [["object-property cases", runObj], ["module const cases", runConst], ["literal cases", runLit]];
const code = prog(20_000_000);
const rates = new Map<string, number[]>(fns.map(([n]) => [n, []]));
for (let round = 0; round < 7; round++) {
  for (const [name, f] of fns) {
    const t0 = performance.now();
    const ops = f(code);
    const ms = performance.now() - t0;
    rates.get(name)!.push(ops / ms / 1000);
  }
}
console.log(`Node ${process.version}, 7 interleaved rounds of 20,000,000 loop iterations each`);
for (const [name, r] of rates) {
  const sorted = [...r].sort((a, b) => a - b);
  console.log(`${name.padEnd(22)} median ${sorted[3]!.toFixed(1)} M ops/s  (min ${sorted[0]!.toFixed(1)}, max ${sorted[6]!.toFixed(1)})`);
}
