import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { disassemble, Op, OP_NAMES } from "../src/index.ts";
import { OPERANDS } from "../src/opcodes.ts";
import { generateProgram } from "./support/generator.ts";
import { compileOk } from "./support/run.ts";

/**
 * The VM's dispatch uses literal case labels (faster on V8, see docs/DECISIONS.md D-003). This test
 * keeps every label in step with the opcode table, so a renumbered opcode cannot silently run the
 * wrong case.
 */
describe("opcode table", () => {
  it("every case label in the VM matches the opcode it names", () => {
    const vm = readFileSync(new URL("../src/vm.ts", import.meta.url), "utf8");
    const labels = [...vm.matchAll(/case (\d+): (?:\{ )?\/\/ ([A-Z0-9_]+)/g)].map((m) => [Number(m[1]), m[2]!] as const);
    const names = OP_NAMES as readonly string[];
    for (const [n, name] of labels) assert.equal(names[n], name, `case ${n} is labelled ${name}`);
    assert.deepEqual(labels.map(([n]) => n).sort((a, b) => a - b), names.map((_, i) => i), "every opcode has exactly one case");
  });

  it("the table is consistent", () => {
    const names = OP_NAMES as readonly string[];
    for (const [name, value] of Object.entries(Op)) assert.equal(names[value as number], name);
    assert.equal(OPERANDS.length, names.length);
  });

  it("every compiled instruction has the operand count the table gives", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const program = compileOk(generateProgram(seed), { debug: seed % 2 === 0 });
      for (const proto of program.protos) {
        let pc = 0;
        while (pc < proto.code.length) {
          const op = proto.code[pc]!;
          assert.ok(op >= 0 && op < OPERANDS.length, `opcode ${op} at ${pc}`);
          assert.notEqual(proto.spanStart[pc], -1, "an opcode word has a span");
          for (let k = 1; k <= OPERANDS[op]!; k++) assert.equal(proto.spanStart[pc + k], -1, "an operand word has no span");
          pc += 1 + OPERANDS[op]!;
        }
        assert.equal(pc, proto.code.length);
      }
      assert.match(disassemble(program), /CALL_HOST/);
    }
  });
});
