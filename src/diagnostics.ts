import type { SourceFile, Span } from "./span.ts";

/** Where a compile-time diagnostic came from. */
export type Phase = "lex" | "parse" | "resolve" | "link";

export interface Note {
  readonly message: string;
  readonly span?: Span;
}

/** A compile-time or link-time problem with a source span. */
export interface Diagnostic {
  readonly phase: Phase;
  /** Stable machine-readable code, for example `unknown-name`. */
  readonly code: string;
  readonly message: string;
  readonly span: Span;
  readonly hint?: string;
  readonly notes?: readonly Note[];
}

/** Kinds of run-time error a script can raise. Fuel exhaustion is a status, not an error. */
export type ErrorKind =
  | "type"
  | "index"
  | "key"
  | "arity"
  | "division-by-zero"
  | "value"
  | "uninitialized"
  | "call-depth"
  | "stack-overflow"
  | "out-of-memory"
  | "string-too-long"
  | "host"
  /** A bug in the engine itself, reported instead of thrown so the host keeps running. */
  | "internal";

export interface TraceFrame {
  /** Function name, or `<main>` for top-level code and `<fn>` for an anonymous function. */
  readonly fn: string;
  readonly span: Span;
  readonly line: number;
  readonly col: number;
}

export interface RuntimeError {
  readonly kind: ErrorKind;
  readonly message: string;
  readonly span: Span;
  readonly line: number;
  readonly col: number;
  readonly hint?: string;
  /** Innermost frame first. */
  readonly trace: readonly TraceFrame[];
}

/**
 * Thrown inside the engines and built-ins to raise a script error. It is a plain class, not an
 * `Error`, so raising one does not capture a host stack trace, and the engines can tell a script error
 * from a bug in the engine itself (which would be a real `Error`).
 */
export class ScriptPanic {
  readonly kind: ErrorKind;
  readonly message: string;
  readonly hint: string | undefined;
  constructor(kind: ErrorKind, message: string, hint?: string) {
    this.kind = kind;
    this.message = message;
    this.hint = hint;
  }
}

/** Thrown by memory accounting when the fuel left cannot pay for a reachability walk. */
export const NEED_FUEL: unique symbol = Symbol("need-fuel");

/** Thrown by `compile` helpers that prefer exceptions; carries all diagnostics. */
export class CompileError extends Error {
  readonly diagnostics: readonly Diagnostic[];
  constructor(diagnostics: readonly Diagnostic[], source: SourceFile) {
    super(diagnostics.map((d) => formatDiagnostic(source, d)).join("\n"));
    this.name = "CompileError";
    this.diagnostics = diagnostics;
  }
}

/**
 * Characters that must never reach a terminal or a log as they are: C0 and C1 controls, DEL, line and
 * paragraph separators, and the invisible formatting and bidirectional controls that can make text
 * display differently from what it is ("Trojan Source", CVE-2021-42574).
 */
export function isUnsafeChar(c: number): boolean {
  return c < 32 || (c >= 0x7f && c <= 0x9f) || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e)
    || (c >= 0x2060 && c <= 0x206f) || c === 0xfeff;
}

/** Text safe to show in a message: unsafe characters escaped as \u{...}, cut to `max` characters. */
export function printable(text: string, max = 80): string {
  let out = "";
  let n = Math.min(text.length, max);
  // Do not cut a surrogate pair in half.
  if (n < text.length && n > 0 && (text.charCodeAt(n - 1) & 0xfc00) === 0xd800) n--;
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    out += isUnsafeChar(c) ? `\\u{${c.toString(16)}}` : text[i];
  }
  return text.length > max ? `${out}...` : out;
}

/** Longest source line shown in a code frame; longer lines are shown as a window around the span. */
const FRAME_WIDTH = 120;

interface FrameInput {
  readonly title: string;
  readonly span: Span;
  readonly hint?: string;
  readonly notes?: readonly Note[];
}

/** Render a code frame in the style of modern compilers. */
function renderFrame(source: SourceFile, input: FrameInput): string {
  const start = source.lineCol(input.span.start);
  const endOffset = Math.max(input.span.start, input.span.end - 1);
  const end = source.lineCol(endOffset);
  const lineNo = String(start.line);
  const pad = " ".repeat(lineNo.length);
  const raw = source.lineText(start.line);
  let caretStart = start.col - 1;
  let caretLen = end.line === start.line ? Math.max(1, end.col - start.col + 1) : Math.max(1, raw.length - caretStart);
  // A long line (minified code) is shown as a window around the start of the span.
  let from = 0;
  let prefix = "";
  let suffix = "";
  if (raw.length > FRAME_WIDTH) {
    from = Math.max(0, Math.min(caretStart - 40, raw.length - FRAME_WIDTH));
    prefix = from > 0 ? "..." : "";
    suffix = from + FRAME_WIDTH < raw.length ? "..." : "";
    caretLen = Math.min(caretLen, from + FRAME_WIDTH - caretStart);
  }
  // One character in, one character out, so the caret stays aligned: a tab becomes a space and anything
  // unsafe for a terminal becomes U+FFFD.
  const visible = raw.slice(from, from + FRAME_WIDTH);
  let text = prefix;
  for (let i = 0; i < visible.length; i++) {
    const c = visible.charCodeAt(i);
    text += c === 9 ? " " : isUnsafeChar(c) ? "\ufffd" : visible[i];
  }
  text += suffix;
  caretStart = caretStart - from + prefix.length;
  caretLen = Math.max(1, caretLen);
  const out = [
    input.title,
    `${pad}--> ${source.name}:${start.line}:${start.col}`,
    `${pad} |`,
    `${lineNo} | ${text}`,
    `${pad} | ${" ".repeat(caretStart)}${"^".repeat(caretLen)}${end.line !== start.line ? " ..." : ""}`,
  ];
  if (input.hint) out.push(`${pad} = hint: ${input.hint}`);
  for (const note of input.notes ?? []) {
    if (note.span) {
      const at = source.lineCol(note.span.start);
      out.push(`${pad} = note: ${note.message} (line ${at.line})`);
    } else {
      out.push(`${pad} = note: ${note.message}`);
    }
  }
  return out.join("\n");
}

const PHASE_TITLE: Record<Phase, string> = {
  lex: "syntax error",
  parse: "syntax error",
  resolve: "error",
  link: "link error",
};

export function formatDiagnostic(source: SourceFile, d: Diagnostic): string {
  return renderFrame(source, {
    title: `${PHASE_TITLE[d.phase]}[${d.code}]: ${d.message}`,
    span: d.span,
    ...(d.hint !== undefined ? { hint: d.hint } : {}),
    ...(d.notes !== undefined ? { notes: d.notes } : {}),
  });
}

export function formatRuntimeError(source: SourceFile, e: RuntimeError): string {
  const frame = renderFrame(source, {
    title: `runtime error[${e.kind}]: ${e.message}`,
    span: e.span,
    ...(e.hint !== undefined ? { hint: e.hint } : {}),
  });
  if (e.trace.length <= 1) return frame;
  const trace = e.trace.map((f) => `    at ${f.fn} (${source.name}:${f.line}:${f.col})`);
  return `${frame}\nstack trace, innermost first:\n${trace.join("\n")}`;
}

/** Levenshtein distance, capped: returns `max + 1` as soon as the distance must exceed `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = new Array<number>(b.length + 1);
  let cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    [prev, cur] = [cur, prev];
  }
  return prev[b.length]!;
}

/** Names longer than this get no suggestion, which keeps `suggest` cheap on hostile input. */
const SUGGEST_MAX_LENGTH = 64;

/** The closest candidate to `name`, if one is close enough to be a likely typo. */
export function suggest(name: string, candidates: Iterable<string>): string | undefined {
  if (name.length > SUGGEST_MAX_LENGTH) return undefined;
  const max = name.length <= 3 ? 1 : name.length <= 6 ? 2 : 3;
  let best: string | undefined;
  let bestDist = max + 1;
  for (const c of candidates) {
    if (c === name || c.length > SUGGEST_MAX_LENGTH) continue;
    const d = editDistance(name, c, max);
    if (d < bestDist || (d === bestDist && best !== undefined && c < best)) {
      best = c;
      bestDist = d;
    }
  }
  return bestDist <= max ? best : undefined;
}
