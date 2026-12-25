import { BUILTINS } from "./builtins.ts";
import { Op, OP_NAMES, OPERANDS } from "./opcodes.ts";
import type { FunctionProto, Program } from "./program.ts";
import { preview } from "./values.ts";

export interface DisasmLine {
  readonly pc: number;
  /** Source line of the instruction. */
  readonly line: number;
  readonly op: string;
  readonly operands: readonly number[];
  /** What the operands mean: a constant, a name, a jump target. */
  readonly note: string;
}

function localName(p: FunctionProto, slot: number, pc: number): string {
  let fallback = `slot ${slot}`;
  for (const l of p.locals) {
    if (l.slot !== slot) continue;
    if (pc >= l.startPc - 2 && pc < l.endPc) return l.name;
    fallback = l.name;
  }
  return fallback;
}

/** The instructions of one function with readable notes. */
export function disassembleProto(program: Program, p: FunctionProto): DisasmLine[] {
  const out: DisasmLine[] = [];
  const code = p.code;
  let pc = 0;
  while (pc < code.length) {
    const op = code[pc]!;
    const n = OPERANDS[op] ?? 0;
    const operands = Array.from(code.subarray(pc + 1, pc + 1 + n));
    const a = operands[0] ?? 0;
    let note = "";
    switch (op) {
      case Op.CONST: note = preview(program.constants[a] ?? null, 40); break;
      case Op.GET_LOCAL: case Op.SET_LOCAL: note = localName(p, a, pc); break;
      case Op.GET_GLOBAL: case Op.SET_GLOBAL: note = program.globals[a]?.name ?? "?"; break;
      case Op.GET_CAPTURE: note = p.captureNames[a] ?? "?"; break;
      case Op.GET_FIELD: case Op.SET_FIELD: note = `.${String(program.constants[a])}`; break;
      case Op.CALL_BUILTIN: note = `${BUILTINS[a]?.name ?? "?"}/${operands[1]}`; break;
      case Op.CALL_HOST: note = `${program.imports[a]?.name ?? "?"}/${operands[1]} (host)`; break;
      case Op.CLOSURE: note = program.protos[a]?.name ?? "anonymous function"; break;
      case Op.MAP: note = `{${(program.keyLists[a] ?? []).join(", ")}}`; break;
      case Op.JUMP: case Op.JUMP_IF_FALSE: case Op.AND: case Op.OR: note = `-> ${a}`; break;
      case Op.RANGE_NEXT: case Op.ITER_NEXT: note = `${localName(p, operands[1]!, pc)}, exit -> ${operands[2]}`; break;
      case Op.LINE: note = `line ${a}`; break;
      default: break;
    }
    const start = p.spanStart[pc] ?? 0;
    out.push({ pc, line: program.source.lineCol(start < 0 ? 0 : start).line, op: OP_NAMES[op] ?? `?${op}`, operands, note });
    pc += 1 + n;
  }
  return out;
}

/** A text listing of every function in the program. */
export function disassemble(program: Program): string {
  const parts: string[] = [];
  for (const p of program.protos) {
    parts.push(`fn ${p.name ?? "anonymous"}  (params ${p.arity}, frame ${p.frameSize}, stack ${p.maxStack}, captures ${p.captures.length})`);
    for (const l of disassembleProto(program, p)) {
      const ops = l.operands.join(" ");
      parts.push(`  ${String(l.pc).padStart(4, "0")}  L${String(l.line).padEnd(4)} ${l.op.padEnd(13)} ${ops.padEnd(10)} ${l.note ? `; ${l.note}` : ""}`.trimEnd());
    }
    parts.push("");
  }
  return parts.join("\n");
}
