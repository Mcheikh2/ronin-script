import type { Span } from "./span.ts";

// ----- expressions -------------------------------------------------------------------------------

export type Expr =
  | NumberLit
  | StringLit
  | BoolLit
  | NilLit
  | NameExpr
  | UnaryExpr
  | BinaryExpr
  | LogicalExpr
  | CallExpr
  | IndexExpr
  | FieldExpr
  | ListExpr
  | MapExpr
  | FnExpr;

export interface NumberLit { readonly kind: "number"; readonly value: number; readonly span: Span }
export interface StringLit { readonly kind: "string"; readonly value: string; readonly span: Span }
export interface BoolLit { readonly kind: "bool"; readonly value: boolean; readonly span: Span }
export interface NilLit { readonly kind: "nil"; readonly span: Span }

/** How the resolver bound a name. */
export type Ref =
  | { readonly kind: "local"; readonly slot: number }
  | { readonly kind: "capture"; readonly index: number }
  | { readonly kind: "global"; readonly index: number }
  /** The function being defined, from inside its own body (recursion of a nested function). */
  | { readonly kind: "self" };

export interface NameExpr {
  readonly kind: "name";
  readonly name: string;
  readonly span: Span;
  /** Set by the resolver. */
  ref: Ref | null;
}

export interface UnaryExpr {
  readonly kind: "unary";
  readonly op: "-" | "not";
  readonly operand: Expr;
  readonly span: Span;
}

export type ArithOp = "+" | "-" | "*" | "/" | "%";
export type CompareOp = "==" | "!=" | "<" | "<=" | ">" | ">=";
export type BinaryOp = ArithOp | CompareOp;

export interface BinaryExpr {
  readonly kind: "binary";
  readonly op: BinaryOp;
  readonly left: Expr;
  readonly right: Expr;
  readonly span: Span;
  readonly opSpan: Span;
}

export interface LogicalExpr {
  readonly kind: "logical";
  readonly op: "and" | "or";
  readonly left: Expr;
  readonly right: Expr;
  readonly span: Span;
}

/** What a call statically targets. */
export type CallTarget =
  /** The callee is an expression that must evaluate to a function value. */
  | { readonly kind: "value" }
  | { readonly kind: "builtin"; readonly id: number }
  /** A host capability: index into the program's imports. */
  | { readonly kind: "host"; readonly id: number };

export interface CallExpr {
  readonly kind: "call";
  readonly callee: Expr;
  readonly args: readonly Expr[];
  readonly span: Span;
  /** Set by the resolver. */
  target: CallTarget | null;
}

export interface IndexExpr {
  readonly kind: "index";
  readonly object: Expr;
  readonly index: Expr;
  readonly span: Span;
}

export interface FieldExpr {
  readonly kind: "field";
  readonly object: Expr;
  readonly name: string;
  readonly nameSpan: Span;
  readonly span: Span;
}

export interface ListExpr { readonly kind: "list"; readonly items: readonly Expr[]; readonly span: Span }

export interface MapEntry { readonly key: string; readonly keySpan: Span; readonly value: Expr }
export interface MapExpr { readonly kind: "map"; readonly entries: readonly MapEntry[]; readonly span: Span }

export interface FnExpr { readonly kind: "fn"; readonly fn: FunctionNode; readonly span: Span }

// ----- functions ---------------------------------------------------------------------------------

export interface Param { readonly name: string; readonly span: Span }

/** Where a closure takes each captured value from, in the frame that creates it. */
export type CaptureSource =
  | { readonly from: "local"; readonly slot: number }
  | { readonly from: "capture"; readonly index: number }
  | { readonly from: "self" };

/** A local variable slot, for code generation and the debugger. */
export interface LocalInfo {
  readonly name: string;
  readonly slot: number;
  readonly declSpan: Span;
  /** Hidden loop state, not shown to users. */
  readonly hidden: boolean;
}

export interface FunctionNode {
  /** `null` for anonymous functions; `<main>` for the top level. */
  readonly name: string | null;
  readonly params: readonly Param[];
  readonly body: readonly Stmt[];
  readonly span: Span;
  // Set by the resolver:
  frameSize: number;
  captures: CaptureSource[];
  /** Names of the captures, parallel to `captures`, for the debugger. */
  captureNames: string[];
  locals: LocalInfo[];
}

// ----- statements --------------------------------------------------------------------------------

export type Stmt =
  | LetStmt
  | AssignStmt
  | ExprStmt
  | IfStmt
  | WhileStmt
  | ForRangeStmt
  | ForEachStmt
  | ReturnStmt
  | BreakStmt
  | ContinueStmt
  | FnDeclStmt
  | BlockStmt
  | UseStmt;

export interface LetStmt {
  readonly kind: "let";
  readonly name: string;
  readonly nameSpan: Span;
  readonly init: Expr | null;
  readonly span: Span;
  /** Set by the resolver: a local slot or a global index. */
  target: Ref | null;
}

export type AssignOp = "=" | "+=" | "-=" | "*=" | "/=" | "%=";

export interface AssignStmt {
  readonly kind: "assign";
  readonly target: NameExpr | IndexExpr | FieldExpr;
  readonly op: AssignOp;
  readonly value: Expr;
  readonly span: Span;
  readonly opSpan: Span;
}

export interface ExprStmt { readonly kind: "expr"; readonly expr: Expr; readonly span: Span }

export interface IfStmt {
  readonly kind: "if";
  readonly cond: Expr;
  readonly then: BlockStmt;
  readonly otherwise: BlockStmt | IfStmt | null;
  readonly span: Span;
}

export interface WhileStmt { readonly kind: "while"; readonly cond: Expr; readonly body: BlockStmt; readonly span: Span }

export interface ForRangeStmt {
  readonly kind: "for-range";
  readonly name: string;
  readonly nameSpan: Span;
  readonly from: Expr;
  readonly to: Expr;
  readonly body: BlockStmt;
  readonly span: Span;
  /** Set by the resolver: the loop variable's slot and the first of two hidden slots (counter, limit). */
  varSlot: number;
  hiddenSlot: number;
}

export interface ForEachStmt {
  readonly kind: "for-each";
  readonly name: string;
  readonly nameSpan: Span;
  readonly iterable: Expr;
  readonly body: BlockStmt;
  readonly span: Span;
  /** Set by the resolver: the loop variable's slot and the first of two hidden slots (sequence, index). */
  varSlot: number;
  hiddenSlot: number;
}

export interface ReturnStmt { readonly kind: "return"; readonly value: Expr | null; readonly span: Span }
export interface BreakStmt { readonly kind: "break"; readonly span: Span }
export interface ContinueStmt { readonly kind: "continue"; readonly span: Span }

export interface FnDeclStmt {
  readonly kind: "fn-decl";
  readonly fn: FunctionNode;
  readonly nameSpan: Span;
  readonly span: Span;
  /** Set by the resolver: a global index (top level) or a local slot. */
  target: Ref | null;
}

export interface BlockStmt {
  readonly kind: "block";
  readonly body: readonly Stmt[];
  readonly span: Span;
}

export interface UseStmt { readonly kind: "use"; readonly names: readonly Param[]; readonly span: Span }

export interface Script {
  /** The top level as a synthetic function named `<main>`. */
  readonly main: FunctionNode;
}
