/**
 * Opcode numbers. The VM's `switch` uses the numbers as literal `case` labels with the name in a
 * comment (V8 dispatches literal labels faster; see docs/DECISIONS.md D-003), and
 * tests/opcodes.test.ts checks every label against this table.
 *
 * Operands follow the opcode as 32-bit words. Jump targets are absolute instruction offsets.
 */
export const Op = {
  GET_LOCAL: 0, // slot          push locals[slot]
  SET_LOCAL: 1, // slot          locals[slot] = pop
  CONST: 2, // index             push constants[index]
  GET_GLOBAL: 3, // index        push globals[index] (error if not yet initialised)
  SET_GLOBAL: 4, // index        globals[index] = pop
  ADD: 5, // number + number, or string + string
  SUB: 6,
  MUL: 7,
  DIV: 8, // error on division by zero
  MOD: 9, // floored modulo; error on zero
  LT: 10,
  LE: 11,
  GT: 12,
  GE: 13,
  EQ: 14,
  NE: 15,
  JUMP: 16, // target
  JUMP_IF_FALSE: 17, // target   pop; jump if nil or false
  CALL: 18, // argc              callee and argc arguments on the stack
  RETURN: 19, //                 return pop
  GET_INDEX: 20, //              push object[index]
  SET_INDEX: 21, //              object[index] = value (pops all three)
  GET_FIELD: 22, // key          push object.key (key is a string constant)
  SET_FIELD: 23, // key          object.key = value (pops both)
  CALL_BUILTIN: 24, // id argc
  RANGE_NEXT: 25, // hidden var exit   next number of a `for i in a..b` loop, or jump to exit
  ITER_NEXT: 26, // hidden var exit    next item of a `for x in seq` loop, or jump to exit
  POP: 27,
  NIL: 28,
  TRUE: 29,
  FALSE: 30,
  NEG: 31,
  NOT: 32,
  AND: 33, // target             if top is falsy jump (keeping it), else pop
  OR: 34, // target              if top is truthy jump (keeping it), else pop
  GET_CAPTURE: 35, // index      push the current closure's captures[index]
  GET_SELF: 36, //               push the function being run (recursion of nested functions)
  CLOSURE: 37, // proto          create a closure, capturing as the prototype says
  LIST: 38, // count             pop count items into a new list
  MAP: 39, // keyList            pop one value per key into a new map
  CALL_HOST: 40, // id argc      call an imported capability
  RETURN_NIL: 41,
  RANGE_INIT: 42, // hidden      pop limit and start of a range loop into two hidden slots
  ITER_INIT: 43, // hidden       pop a list, string or map into two hidden slots
  DUP: 44,
  DUP2: 45,
  LINE: 46, // line              statement start (debug builds only; costs no fuel)
} as const;

export type OpName = keyof typeof Op;

/** Number of operand words after each opcode, indexed by opcode. */
export const OPERANDS: readonly number[] = (() => {
  const counts: Record<OpName, number> = {
    GET_LOCAL: 1, SET_LOCAL: 1, CONST: 1, GET_GLOBAL: 1, SET_GLOBAL: 1, ADD: 0, SUB: 0, MUL: 0, DIV: 0, MOD: 0,
    LT: 0, LE: 0, GT: 0, GE: 0, EQ: 0, NE: 0, JUMP: 1, JUMP_IF_FALSE: 1, CALL: 1, RETURN: 0,
    GET_INDEX: 0, SET_INDEX: 0, GET_FIELD: 1, SET_FIELD: 1, CALL_BUILTIN: 2, RANGE_NEXT: 3, ITER_NEXT: 3,
    POP: 0, NIL: 0, TRUE: 0, FALSE: 0, NEG: 0, NOT: 0, AND: 1, OR: 1, GET_CAPTURE: 1, GET_SELF: 0,
    CLOSURE: 1, LIST: 1, MAP: 1, CALL_HOST: 2, RETURN_NIL: 0, RANGE_INIT: 1, ITER_INIT: 1, DUP: 0, DUP2: 0,
    LINE: 1,
  };
  const out: number[] = [];
  for (const [name, code] of Object.entries(Op)) out[code] = counts[name as OpName];
  return out;
})();

/** Opcode number to name. */
export const OP_NAMES: readonly OpName[] = (() => {
  const out: OpName[] = [];
  for (const [name, code] of Object.entries(Op)) out[code] = name as OpName;
  return out;
})();
