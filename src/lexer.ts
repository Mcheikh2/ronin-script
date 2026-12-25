import { type Diagnostic, isUnsafeChar, printable } from "./diagnostics.ts";
import type { SourceFile } from "./span.ts";

export const KEYWORDS = [
  "let", "fn", "if", "else", "while", "for", "in", "return", "break", "continue",
  "true", "false", "nil", "and", "or", "not", "use",
] as const;
export type Keyword = (typeof KEYWORDS)[number];

export type Punct =
  | "(" | ")" | "[" | "]" | "{" | "}" | "," | "." | ".." | ":" | ";"
  | "=" | "+=" | "-=" | "*=" | "/=" | "%="
  | "==" | "!=" | "<" | "<=" | ">" | ">="
  | "+" | "-" | "*" | "/" | "%";

export type TokenKind = "number" | "string" | "name" | "eof" | Keyword | Punct;

export interface Token {
  readonly kind: TokenKind;
  readonly start: number;
  readonly end: number;
  /** Number value, string contents or identifier text; `null` for other tokens. */
  readonly value: string | number | null;
  /** True for a `;` the lexer inserted at a line end. */
  readonly implicit: boolean;
}

export interface LexLimits {
  readonly maxSourceLength: number;
  readonly maxTokens: number;
  /** Longest name; also keeps names in messages short. */
  readonly maxNameLength: number;
}

export const DEFAULT_LEX_LIMITS: LexLimits = { maxSourceLength: 1_000_000, maxTokens: 250_000, maxNameLength: 128 };

export type LexResult =
  | { readonly ok: true; readonly tokens: readonly Token[] }
  | { readonly ok: false; readonly diagnostic: Diagnostic };

const KEYWORD_SET: ReadonlySet<string> = new Set(KEYWORDS);

/** Tokens after which a line break ends the statement (Go's rule). */
const ENDS_STATEMENT: ReadonlySet<TokenKind> = new Set<TokenKind>([
  "number", "string", "name", "true", "false", "nil", "return", "break", "continue", ")", "]", "}",
]);

const TWO_CHAR: ReadonlyMap<string, Punct> = new Map<string, Punct>([
  ["..", ".."], ["==", "=="], ["!=", "!="], ["<=", "<="], [">=", ">="],
  ["+=", "+="], ["-=", "-="], ["*=", "*="], ["/=", "/="], ["%=", "%="],
]);

const ONE_CHAR: ReadonlyMap<string, Punct> = new Map<string, Punct>([
  ["(", "("], [")", ")"], ["[", "["], ["]", "]"], ["{", "{"], ["}", "}"], [",", ","], [".", "."],
  [":", ":"], [";", ";"], ["=", "="], ["<", "<"], [">", ">"], ["+", "+"], ["-", "-"], ["*", "*"],
  ["/", "/"], ["%", "%"],
]);

/** Common characters from other languages, with what to write instead. */
const FOREIGN_HINTS: ReadonlyMap<string, string> = new Map([
  ["!", "use `not` for negation and `!=` for inequality"],
  ["&&", "use `and`"],
  ["||", "use `or`"],
  ["&", "use `and`"],
  ["|", "use `or`"],
  ["'", "strings use double quotes"],
  ["#", "comments start with `//`"],
  ["?", "there is no `?` operator; use `if`"],
]);

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}
function isHexDigit(c: number): boolean {
  return isDigit(c) || (c >= 97 && c <= 102) || (c >= 65 && c <= 70);
}
function isIdentStart(c: number): boolean {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95;
}
function isIdentPart(c: number): boolean {
  return isIdentStart(c) || isDigit(c);
}

function describeChar(text: string, at: number): string {
  const cp = text.codePointAt(at) ?? 0;
  const hex = cp.toString(16).toUpperCase().padStart(4, "0");
  const lone = cp >= 0xd800 && cp <= 0xdfff;
  const shown = cp <= 0xffff && (isUnsafeChar(cp) || lone) ? "" : `'${String.fromCodePoint(cp)}' `;
  return `${shown}(U+${hex})`;
}

/**
 * Characters refused even inside strings and comments, where they could make the source display
 * differently from what it means: controls other than tab and line breaks, and the bidirectional
 * embedding, override and isolate controls of "Trojan Source" (CVE-2021-42574). A string can still
 * contain them through escapes such as \u{202e}.
 */
function isRefusedInText(c: number): boolean {
  return (c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 0x7f || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
}

/** Split source text into tokens. Linear time, no regular expressions on the hot path. */
export function lex(source: SourceFile, limits: LexLimits = DEFAULT_LEX_LIMITS): LexResult {
  const text = source.text;
  const n = text.length;
  const fail = (code: string, message: string, start: number, end: number, hint?: string): LexResult => ({
    ok: false,
    diagnostic: { phase: "lex", code, message, span: { start, end }, ...(hint !== undefined ? { hint } : {}) },
  });
  const refused = (at: number, hint: string): LexResult =>
    fail("unsafe-character", `the invisible or control character ${describeChar(text, at)} is not allowed here`, at, at + 1, hint);
  const loneCR = (at: number): LexResult =>
    fail("unsafe-character", "a carriage return (U+000D) that is not part of a line break", at, at + 1,
      "use \\n line breaks, or \\r\\n");
  if (n > limits.maxSourceLength) {
    return fail(
      "source-too-long",
      `the script is ${n} characters long; the limit is ${limits.maxSourceLength}`,
      limits.maxSourceLength,
      n,
    );
  }
  const tokens: Token[] = [];
  let depth = 0; // nesting of ( and [, inside which line breaks do not end statements
  let i = 0;

  const endStatementAt = (at: number): void => {
    if (depth !== 0 || tokens.length === 0) return;
    const last = tokens[tokens.length - 1]!;
    if (ENDS_STATEMENT.has(last.kind)) {
      tokens.push({ kind: ";", start: at, end: at, value: null, implicit: true });
    }
  };

  while (i < n) {
    if (tokens.length >= limits.maxTokens) {
      return fail("too-many-tokens", `the script has more than ${limits.maxTokens} tokens`, i, i + 1);
    }
    const c = text.charCodeAt(i);
    if (c === 10) {
      endStatementAt(i);
      i++;
      continue;
    }
    if (c === 32 || c === 9) {
      i++;
      continue;
    }
    if (c === 13) {
      // A carriage return is only accepted as part of a CRLF line break: on its own it can hide text in a terminal.
      if (text.charCodeAt(i + 1) !== 10) return loneCR(i);
      i++;
      continue;
    }
    if (c === 47 && text.charCodeAt(i + 1) === 47) {
      for (; i < n; i++) {
        const k = text.charCodeAt(i);
        if (k === 10) break;
        if (k === 13 && text.charCodeAt(i + 1) !== 10) return loneCR(i);
        if (isRefusedInText(k)) return refused(i, "remove it from the comment");
      }
      continue;
    }
    const start = i;
    if (isDigit(c)) {
      if (c === 48 && (text.charCodeAt(i + 1) === 120 || text.charCodeAt(i + 1) === 88)) {
        i += 2;
        const digitsStart = i;
        while (i < n && isHexDigit(text.charCodeAt(i))) i++;
        if (i === digitsStart) return fail("bad-number", "`0x` must be followed by hexadecimal digits", start, i);
        if (i < n && isIdentPart(text.charCodeAt(i))) {
          while (i < n && isIdentPart(text.charCodeAt(i))) i++;
          return fail("bad-number", `invalid number \`${text.slice(start, i)}\``, start, i);
        }
        tokens.push({ kind: "number", start, end: i, value: parseInt(text.slice(digitsStart, i), 16), implicit: false });
        continue;
      }
      while (i < n && isDigit(text.charCodeAt(i))) i++;
      if (text.charCodeAt(i) === 46 && isDigit(text.charCodeAt(i + 1))) {
        i++;
        while (i < n && isDigit(text.charCodeAt(i))) i++;
      }
      const e = text.charCodeAt(i);
      if (e === 101 || e === 69) {
        let j = i + 1;
        const sign = text.charCodeAt(j);
        if (sign === 43 || sign === 45) j++;
        if (!isDigit(text.charCodeAt(j))) {
          return fail("bad-number", "an exponent needs digits, as in `1e6` or `2.5e-3`", start, j);
        }
        while (j < n && isDigit(text.charCodeAt(j))) j++;
        i = j;
      }
      if (i < n && isIdentPart(text.charCodeAt(i))) {
        while (i < n && isIdentPart(text.charCodeAt(i))) i++;
        return fail("bad-number", `invalid number \`${text.slice(start, i)}\``, start, i,
          "names cannot start with a digit");
      }
      tokens.push({ kind: "number", start, end: i, value: Number(text.slice(start, i)), implicit: false });
      continue;
    }
    if (isIdentStart(c)) {
      while (i < n && isIdentPart(text.charCodeAt(i))) i++;
      if (i - start > limits.maxNameLength) {
        return fail("name-too-long", `this name is ${i - start} characters long; the limit is ${limits.maxNameLength}`, start, i);
      }
      const word = text.slice(start, i);
      if (KEYWORD_SET.has(word)) tokens.push({ kind: word as Keyword, start, end: i, value: null, implicit: false });
      else tokens.push({ kind: "name", start, end: i, value: word, implicit: false });
      continue;
    }
    if (c === 34) {
      i++;
      let value = "";
      let chunk = i;
      for (;;) {
        if (i >= n || text.charCodeAt(i) === 10) {
          let lineEnd = i;
          if (lineEnd > start && text.charCodeAt(lineEnd - 1) === 13) lineEnd--;
          return fail("unterminated-string", "this string is never closed", start, Math.max(lineEnd, start + 1),
            "close it with `\"` on the same line; use `\\n` for a line break");
        }
        const ch = text.charCodeAt(i);
        if (ch === 34) break;
        if (ch === 13 && text.charCodeAt(i + 1) !== 10) return loneCR(i);
        if (isRefusedInText(ch)) return refused(i, `write it as the escape \\u{${ch.toString(16)}} if the string needs it`);
        if (ch === 92) {
          value += text.slice(chunk, i);
          const esc = text.charCodeAt(i + 1);
          if (esc === 110) value += "\n";
          else if (esc === 116) value += "\t";
          else if (esc === 114) value += "\r";
          else if (esc === 48) value += "\0";
          else if (esc === 92) value += "\\";
          else if (esc === 34) value += "\"";
          else if (esc === 117 && text.charCodeAt(i + 2) === 123) {
            let j = i + 3;
            while (j < n && isHexDigit(text.charCodeAt(j)) && j - (i + 3) < 6) j++;
            const hex = text.slice(i + 3, j);
            if (hex.length === 0 || text.charCodeAt(j) !== 125) {
              return fail("bad-escape", "write a Unicode escape as `\\u{1F600}`", i, Math.min(j + 1, n));
            }
            const cp = parseInt(hex, 16);
            if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
              return fail("bad-escape", `\\u{${hex}} is not a Unicode scalar value`, i, j + 1);
            }
            value += String.fromCodePoint(cp);
            i = j + 1;
            chunk = i;
            continue;
          } else {
            const shown = printable(i + 1 < n ? text.slice(i, i + 2) : "\\", 4);
            return fail("bad-escape", `unknown escape \`${shown}\``, i, Math.min(i + 2, n),
              "known escapes: \\n \\t \\r \\0 \\\\ \\\" \\u{...}");
          }
          i += 2;
          chunk = i;
          continue;
        }
        i++;
      }
      value += text.slice(chunk, i);
      i++;
      tokens.push({ kind: "string", start, end: i, value, implicit: false });
      continue;
    }
    const two = TWO_CHAR.get(text.slice(i, i + 2));
    if (two !== undefined) {
      tokens.push({ kind: two, start, end: i + 2, value: null, implicit: false });
      i += 2;
      continue;
    }
    const one = ONE_CHAR.get(text[i]!);
    if (one !== undefined) {
      if (one === "(" || one === "[") depth++;
      else if ((one === ")" || one === "]") && depth > 0) depth--;
      tokens.push({ kind: one, start, end: i + 1, value: null, implicit: false });
      i++;
      continue;
    }
    const pair = text.slice(i, i + 2);
    const hint = FOREIGN_HINTS.get(pair) ?? FOREIGN_HINTS.get(text[i]!);
    const width = pair.length === 2 && FOREIGN_HINTS.has(pair) ? 2 : (text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
    return fail("unexpected-character", `unexpected character ${describeChar(text, i)}`, i, i + width, hint);
  }
  endStatementAt(n);
  tokens.push({ kind: "eof", start: n, end: n, value: null, implicit: false });
  return { ok: true, tokens };
}
