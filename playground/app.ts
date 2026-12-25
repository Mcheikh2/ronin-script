/**
 * The workbench: an editor with breakpoints, a runner that spends the fuel budget in slices so the page
 * stays responsive, a debugger view and a bytecode listing. Everything the script or the user typed is
 * put on the page as text (textContent), never as markup.
 */
import {
  BUILTINS, type Capabilities, compile, type CostModel, disassemble, display, formatDiagnostic, formatRuntimeError, fromHost,
  type HostValue, LinkError, type Program, type RunResult, type Snapshot, type VariableView, VM,
} from "../src/index.ts";
import { type Diagnostic, isUnsafeChar } from "../src/diagnostics.ts";
import { KEYWORDS } from "../src/lexer.ts";
import { GridWorld } from "../examples/world.ts";

interface Example {
  readonly file: string;
  readonly title: string;
  readonly breakpoints?: readonly number[];
}

const EXAMPLES: readonly Example[] = [
  { file: "hello.ronin", title: "A first program" },
  { file: "agent.ronin", title: "An agent's turn" },
  { file: "debugger.ronin", title: "Breakpoints and steps", breakpoints: [10] },
  { file: "runaway.ronin", title: "A runaway loop" },
  { file: "memory-bomb.ronin", title: "A memory bomb" },
  { file: "missing-capability.ronin", title: "A capability not granted" },
  { file: "typo.ronin", title: "A typo" },
  { file: "stack-trace.ronin", title: "An error deep in a call" },
];

/** Fuel handed to the VM per animation frame; the total is the budget chosen on the page. */
const SLICE = 250_000;
const MAX_OUTPUT_LINES = 1000;
const MAX_LINE_CHARS = 2000;

// ----- page elements -----------------------------------------------------------------------------

function el<T extends HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (e === null) throw new Error(`missing element #${id}`);
  return e as T;
}

const source = el<HTMLTextAreaElement>("source");
const hl = el<HTMLPreElement>("hl");
const gutter = el<HTMLDivElement>("gutter");
const gutterInner = document.createElement("div");
gutterInner.className = "gutter-inner";
gutter.append(gutterInner);
const statusEl = el<HTMLParagraphElement>("status");
const outputEl = el<HTMLDivElement>("output");
const framesEl = el<HTMLDivElement>("panel-frames");
const bytecodeEl = el<HTMLDivElement>("bytecode");
const runBtn = el<HTMLButtonElement>("run");
const intoBtn = el<HTMLButtonElement>("step-into");
const overBtn = el<HTMLButtonElement>("step-over");
const outBtn = el<HTMLButtonElement>("step-out");
const stopBtn = el<HTMLButtonElement>("stop");
const fuelSel = el<HTMLSelectElement>("fuel");
const memSel = el<HTMLSelectElement>("memory");
const modelSel = el<HTMLSelectElement>("model");
const seedInput = el<HTMLInputElement>("seed");
const grants = { print: el<HTMLInputElement>("grant-print"), sense: el<HTMLInputElement>("grant-sense"), act: el<HTMLInputElement>("grant-act") };
const worldFig = el<HTMLElement>("world-fig");
const worldEl = el<HTMLDivElement>("world");

// ----- text safety ------------------------------------------------------------------------------

/** Show invisible and direction-changing characters as escapes, so text cannot reorder what is shown. */
function safe(text: string, max = MAX_LINE_CHARS): string {
  let out = "";
  let n = 0;
  for (const ch of text) {
    if (n++ >= max) {
      out += " \u2026";
      break;
    }
    const c = ch.codePointAt(0)!;
    out += c !== 10 && c !== 9 && c < 0x10000 && isUnsafeChar(c) ? `\\u{${c.toString(16)}}` : ch;
  }
  return out;
}

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${fmtInt(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / 1024 / 1024).toFixed(2)} MiB`;
}

// ----- the editor -------------------------------------------------------------------------------

const KEYWORD_SET = new Set<string>(KEYWORDS);
const BUILTIN_SET = new Set<string>(BUILTINS.map((b) => b.name));
const TOKEN = /\/\/.*|"(?:[^"\\\n]|\\.)*"?|0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?|[A-Za-z_][A-Za-z0-9_]*|\s+|./gy;

interface Seg {
  readonly start: number;
  readonly end: number;
  readonly cls: string;
}

let breakpoints = new Set<number>();
let currentLine: number | null = null;
let errorMark: { start: number; end: number; line: number } | null = null;
let gutterLines = 0;

function classify(tok: string, next: string): string {
  if (tok.startsWith("//")) return "tok-com";
  if (tok.startsWith("\"")) return "tok-str";
  if (/^\d/.test(tok)) return "tok-num";
  if (KEYWORD_SET.has(tok)) return "tok-kw";
  if (BUILTIN_SET.has(tok) && next === "(") return "tok-builtin";
  return "";
}

function segmentsOf(line: string, offset: number): Seg[] {
  const segs: Seg[] = [];
  TOKEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN.exec(line)) !== null) {
    const tok = m[0];
    const after = line.slice(TOKEN.lastIndex).trimStart()[0] ?? "";
    segs.push({ start: offset + m.index, end: offset + m.index + tok.length, cls: classify(tok, after) });
    if (TOKEN.lastIndex >= line.length) break;
  }
  return segs;
}

function renderEditor(): void {
  const text = source.value;
  const lines = text.split("\n");
  const frag = document.createDocumentFragment();
  let offset = 0;
  const err = errorMark;
  lines.forEach((line, i) => {
    const div = document.createElement("div");
    div.className = currentLine === i + 1 ? "line current" : "line";
    for (const s of segmentsOf(line, offset)) {
      // Split a segment where the error underline starts or ends.
      const cuts = [s.start, s.end];
      if (err !== null) {
        if (err.start > s.start && err.start < s.end) cuts.push(err.start);
        if (err.end > s.start && err.end < s.end) cuts.push(err.end);
      }
      cuts.sort((a, b) => a - b);
      for (let k = 0; k + 1 < cuts.length; k++) {
        const a = cuts[k]!;
        const b = cuts[k + 1]!;
        if (a === b) continue;
        const piece = text.slice(a, b);
        const inErr = err !== null && a >= err.start && b <= err.end;
        appendPiece(div, piece, s.cls, inErr);
      }
    }
    if (line.length === 0) div.append("\u200b");
    frag.append(div);
    offset += line.length + 1;
  });
  hl.replaceChildren(frag);
  renderGutter(lines.length);
  syncScroll();
}

function appendPiece(parent: HTMLElement, piece: string, cls: string, inErr: boolean): void {
  // Unsafe characters (bidirectional controls, invisible marks) are shown as a boxed replacement mark.
  let run = "";
  const flush = (): void => {
    if (run === "") return;
    if (cls === "" && !inErr) parent.append(run);
    else {
      const span = document.createElement("span");
      span.className = [cls, inErr ? "tok-err" : ""].filter(Boolean).join(" ");
      span.textContent = run;
      parent.append(span);
    }
    run = "";
  };
  for (const ch of piece) {
    const c = ch.codePointAt(0)!;
    if (c !== 9 && c < 0x10000 && isUnsafeChar(c)) {
      flush();
      const span = document.createElement("span");
      span.className = "tok-unsafe";
      span.title = `U+${c.toString(16).toUpperCase().padStart(4, "0")}`;
      span.textContent = "\ufffd";
      parent.append(span);
    } else run += ch;
  }
  flush();
}

function renderGutter(n: number): void {
  if (n !== gutterLines) {
    const frag = document.createDocumentFragment();
    for (let i = 1; i <= n; i++) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = String(i);
      b.dataset.line = String(i);
      frag.append(b);
    }
    gutterInner.replaceChildren(frag);
    gutterLines = n;
  }
  for (const b of gutterInner.children) {
    const line = Number((b as HTMLElement).dataset.line);
    b.classList.toggle("bp", breakpoints.has(line));
    b.classList.toggle("current", currentLine === line);
    b.classList.toggle("err", errorMark !== null && errorMark.line === line);
    b.setAttribute("aria-label", `line ${line}${breakpoints.has(line) ? ", breakpoint set" : ""}`);
    b.setAttribute("aria-pressed", breakpoints.has(line) ? "true" : "false");
  }
}

function syncScroll(): void {
  hl.scrollTop = source.scrollTop;
  hl.scrollLeft = source.scrollLeft;
  gutterInner.style.transform = `translateY(${-source.scrollTop}px)`;
}

function showCursor(): void {
  const before = source.value.slice(0, source.selectionStart);
  const line = before.split("\n").length;
  const col = before.length - before.lastIndexOf("\n");
  el<HTMLSpanElement>("cursor-pos").textContent = `line ${line}, column ${col}`;
}

function scrollToLine(line: number): void {
  const lh = 22;
  const top = (line - 1) * lh;
  if (top < source.scrollTop + lh || top > source.scrollTop + source.clientHeight - 3 * lh) {
    source.scrollTop = Math.max(0, top - source.clientHeight / 3);
  }
  syncScroll();
}

source.addEventListener("input", () => {
  errorMark = null;
  if (session !== null && session.phase !== "running") endSession();
  renderEditor();
  showCursor();
});
source.addEventListener("scroll", syncScroll);
source.addEventListener("keyup", showCursor);
source.addEventListener("click", showCursor);
source.addEventListener("keydown", (e) => {
  if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    source.setRangeText("  ", source.selectionStart, source.selectionEnd, "end");
    source.dispatchEvent(new Event("input"));
  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    runPressed();
  }
});
gutter.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (b === null) return;
  const line = Number(b.dataset.line);
  if (breakpoints.has(line)) breakpoints.delete(line);
  else breakpoints.add(line);
  if (session !== null && session.vm.state !== "idle") session.vm.setBreakpoints(breakpoints);
  renderGutter(gutterLines);
});

// ----- output -----------------------------------------------------------------------------------

let outLines: string[] = [];
let outShown = 0;
let outDropped = 0;

function clearOutput(): void {
  outLines = [];
  outShown = 0;
  outDropped = 0;
  outputEl.replaceChildren();
}

function printLine(line: string): void {
  if (outLines.length >= MAX_OUTPUT_LINES) outDropped++;
  else outLines.push(line);
}

function flushOutput(): void {
  for (; outShown < outLines.length; outShown++) {
    const div = document.createElement("div");
    div.className = "out-line";
    div.textContent = safe(outLines[outShown]!);
    outputEl.append(div);
  }
  const more = outputEl.querySelector(".more");
  if (outDropped > 0) {
    const text = `\u2026 and ${fmtInt(outDropped)} more lines, not shown.`;
    if (more === null) {
      const div = document.createElement("div");
      div.className = "more";
      div.textContent = text;
      outputEl.append(div);
    } else more.textContent = text;
  }
}

function addErrata(head: string, body: string): void {
  const block = document.createElement("div");
  block.className = "errata";
  const h = document.createElement("span");
  h.className = "errata-head";
  h.textContent = head;
  const pre = document.createElement("span");
  pre.textContent = safe(body, 20_000);
  block.append(h, pre);
  outputEl.append(block);
}

function addResult(text: string): void {
  const p = document.createElement("div");
  p.className = "result";
  p.textContent = text;
  outputEl.append(p);
}

function placeholder(text: string): void {
  const p = document.createElement("div");
  p.className = "placeholder";
  p.textContent = text;
  outputEl.replaceChildren(p);
}

// ----- status and meters -----------------------------------------------------------------------

function setStatus(parts: (string | { strong: string })[]): void {
  statusEl.replaceChildren(...parts.map((p) => {
    if (typeof p === "string") return document.createTextNode(p);
    const s = document.createElement("strong");
    s.textContent = p.strong;
    return s;
  }));
}

function setMeter(id: string, fraction: number, text: string): void {
  const bar = el<HTMLDivElement>(id);
  const f = Math.max(0, Math.min(1, fraction));
  (bar.firstElementChild as HTMLDivElement).style.width = `${(f * 100).toFixed(2)}%`;
  bar.classList.toggle("full", f >= 1);
  bar.setAttribute("aria-valuenow", (f * 100).toFixed(0));
  el<HTMLSpanElement>(id === "fuel-bar" ? "fuel-text" : "mem-text").textContent = text;
}

function updateMeters(s: Session, exactMemory: boolean): void {
  setMeter("fuel-bar", s.vm.fuelUsed / s.budget, `${fmtInt(s.vm.fuelUsed)} of ${fmtInt(s.budget)}`);
  const m = s.vm.memoryStats();
  const held = exactMemory ? s.vm.measureMemory() : m.live + m.allocatedSinceWalk;
  const walks = m.walks === 1 ? "1 walk" : `${fmtInt(m.walks)} walks`;
  setMeter("mem-bar", held / m.limit, `${exactMemory || held === 0 ? "" : "\u2264 "}${fmtBytes(held)} of ${fmtBytes(m.limit)}, ${walks}`);
}

// ----- sessions -----------------------------------------------------------------------------------

type Phase = "running" | "paused" | "out_of_fuel" | "done" | "error";

interface Session {
  readonly program: Program;
  readonly vm: VM;
  readonly world: GridWorld | null;
  /** Fuel the user has allowed so far (grows when a run out of fuel is resumed). */
  budget: number;
  /** Fuel actually handed to the VM so far. */
  given: number;
  phase: Phase;
  frame: number;
}

let session: Session | null = null;
let disasmLines: { text: string; line: number | null; fn: boolean }[] = [];

function chosenBudget(): number {
  return Number(fuelSel.value);
}

function endSession(): void {
  if (session !== null) {
    cancelAnimationFrame(session.frame);
    if (session.vm.state === "suspended") session.vm.abort();
  }
  session = null;
  currentLine = null;
  updateButtons();
}

function hostCapabilities(world: GridWorld): Capabilities {
  const caps: Record<string, Capabilities[string]> = {};
  if (grants.print.checked) {
    caps.print = {
      fn: (...args: HostValue[]) => {
        printLine(args.map((a) => display(fromHost(a, { maxDepth: 64, maxBytes: 1 << 22, maxStringLength: 1 << 20 }, "`print`").value, 4000)).join(" "));
        return null;
      },
      cost: 10,
    };
  }
  const wc = world.capabilities();
  if (grants.sense.checked) caps.sense = wc.sense!;
  if (grants.act.checked) caps.act = wc.act!;
  return caps;
}

/** Compile and link the editor's script; on failure show why and return null. */
function startSession(): Session | null {
  endSession();
  errorMark = null;
  clearOutput();
  const name = el<HTMLSpanElement>("file-name").textContent || "script.ronin";
  const compiled = compile(source.value, { name, debug: true });
  if (!compiled.ok) {
    showDiagnostics(compiled.source, compiled.diagnostics, "Not run: the script has an error.");
    return null;
  }
  const program = compiled.program;
  const usesWorld = program.imports.some((i) => i.name === "sense" || i.name === "act");
  const seed = Math.max(0, Math.min(0xffffffff, Math.floor(Number(seedInput.value) || 0)));
  const world = new GridWorld(seed || 1);
  const budget = chosenBudget();
  let vm: VM;
  try {
    vm = new VM(program, {
      fuel: Math.min(SLICE, budget),
      memoryLimit: Number(memSel.value),
      costModel: modelSel.value as CostModel,
      seed,
      capabilities: hostCapabilities(world),
    });
  } catch (e) {
    if (e instanceof LinkError) {
      showDiagnostics(program.source, e.diagnostics, "Not run: the script asks for a capability this page does not grant.");
      return null;
    }
    throw e;
  }
  vm.setBreakpoints(breakpoints);
  disasmLines = disassemble(program).split("\n").filter((l) => l.length > 0).map((text) => {
    const m = /\bL(\d+)\b/.exec(text);
    return { text, line: m ? Number(m[1]) : null, fn: text.startsWith("fn ") };
  });
  session = { program, vm, world: usesWorld ? world : null, budget, given: Math.min(SLICE, budget), phase: "running", frame: 0 };
  return session;
}

function showDiagnostics(src: { name: string } & Parameters<typeof formatDiagnostic>[0], diags: readonly Diagnostic[], status: string): void {
  outputEl.replaceChildren();
  for (const d of diags) addErrata(d.phase === "link" ? "Link error" : "Compile error", formatDiagnostic(src, d));
  const first = diags[0];
  if (first !== undefined) {
    const line = src.lineCol(first.span.start).line;
    const end = first.span.end > first.span.start ? first.span.end : Math.min(source.value.length, first.span.start + 1);
    errorMark = { start: first.span.start, end, line };
    scrollToLine(line);
  }
  setStatus([{ strong: status.split(":")[0]! + ":" }, status.slice(status.indexOf(":") + 1)]);
  setMeter("fuel-bar", 0, "not run");
  setMeter("mem-bar", 0, "not run");
  framesEl.replaceChildren(emptyNote("Nothing ran."));
  bytecodeEl.replaceChildren(emptyNote("No bytecode: the script did not compile and link."));
  worldFig.hidden = true;
  renderEditor();
  updateButtons();
  showTab("output");
}

function emptyNote(text: string): HTMLElement {
  const p = document.createElement("p");
  p.className = "frames-empty";
  p.textContent = text;
  return p;
}

/** Run with the fuel budget spent in slices, one per animation frame. */
function drive(s: Session, first: () => RunResult): void {
  s.phase = "running";
  currentLine = null;
  updateButtons();
  const step = (thunk: () => RunResult): void => {
    const r = thunk();
    if (session !== s) return;
    flushOutput();
    if (r.status === "out_of_fuel" && s.given < s.budget) {
      const add = Math.min(SLICE, s.budget - s.given);
      s.vm.addFuel(add);
      s.given += add;
      updateMeters(s, false);
      setStatus(["Running\u2026 ", { strong: fmtInt(s.vm.fuelUsed) }, " units spent so far."]);
      s.frame = requestAnimationFrame(() => step(() => s.vm.run()));
      return;
    }
    settle(s, r);
  };
  setStatus(["Running\u2026"]);
  step(first);
}

/** Show the outcome of a run or a step. */
function settle(s: Session, r: RunResult): void {
  flushOutput();
  const lineNow = (): number | null => {
    try {
      return s.vm.inspect().frames[0]?.line ?? null;
    } catch {
      return null;
    }
  };
  switch (r.status) {
    case "done": {
      s.phase = "done";
      currentLine = null;
      updateMeters(s, true);
      const value = r.value === undefined || r.value === null ? "" : ` It returned ${safe(display(fromHost(r.value, { maxDepth: 64, maxBytes: 1 << 22, maxStringLength: 1 << 20 }, "the result").value, 200, true), 200)}.`;
      setStatus([{ strong: "Finished" }, ` with ${fmtInt(s.vm.fuelUsed)} units of fuel.${value}`]);
      addResult(`Finished: ${fmtInt(s.vm.fuelUsed)} units of fuel, ${fmtBytes(s.vm.measureMemory())} still reachable.`);
      break;
    }
    case "error": {
      s.phase = "error";
      currentLine = null;
      updateMeters(s, false);
      const e = r.error!;
      addErrata("Run-time error", formatRuntimeError(s.program.source, e));
      errorMark = { start: e.span.start, end: Math.max(e.span.end, e.span.start + 1), line: e.line };
      setStatus([{ strong: "Stopped by an error" }, ` at line ${e.line}: ${safe(e.kind, 40)}, after ${fmtInt(s.vm.fuelUsed)} units.`]);
      scrollToLine(e.line);
      break;
    }
    case "paused": {
      s.phase = "paused";
      const p = r.pause!;
      currentLine = p.line;
      updateMeters(s, false);
      setStatus([{ strong: `Paused at line ${p.line}` }, ` (${p.reason === "breakpoint" ? "breakpoint" : "step"}) in ${safe(p.fn, 60)}. Step, or Continue to the next breakpoint.`]);
      scrollToLine(p.line);
      break;
    }
    case "out_of_fuel": {
      s.phase = "out_of_fuel";
      currentLine = lineNow();
      updateMeters(s, false);
      setStatus([{ strong: "Out of fuel" }, ` after ${fmtInt(s.vm.fuelUsed)} units${currentLine !== null ? `, at line ${currentLine}` : ""}. Resume gives it ${fmtInt(chosenBudget())} more and it carries on from there.`]);
      if (currentLine !== null) scrollToLine(currentLine);
      break;
    }
  }
  renderEditor();
  renderFrames(s);
  renderBytecode();
  renderWorld(s);
  updateButtons();
}

function runPressed(): void {
  if (session !== null && session.phase === "running") return;
  if (session !== null && session.phase === "paused") {
    const s = session;
    drive(s, () => s.vm.run());
    return;
  }
  if (session !== null && session.phase === "out_of_fuel") {
    const s = session;
    s.budget += chosenBudget();
    drive(s, () => {
      const add = Math.min(SLICE, s.budget - s.given);
      s.vm.addFuel(add);
      s.given += add;
      return s.vm.run();
    });
    return;
  }
  const s = startSession();
  if (s === null) return;
  setMeter("fuel-bar", 0, `0 of ${fmtInt(s.budget)}`);
  drive(s, () => s.vm.run());
}

function stepPressed(kind: "into" | "over" | "out"): void {
  let s = session;
  if (s !== null && s.phase === "running") return;
  if (s === null || s.phase === "done" || s.phase === "error") {
    s = startSession();
    if (s === null) return;
  }
  if (s.phase === "out_of_fuel") s.budget += chosenBudget();
  // A step runs to the next statement in one go, so it gets all the fuel that is left to give.
  if (s.given < s.budget) {
    s.vm.addFuel(s.budget - s.given);
    s.given = s.budget;
  }
  const r = kind === "into" ? s.vm.stepInto() : kind === "over" ? s.vm.stepOver() : s.vm.stepOut();
  settle(s, r);
}

function stopPressed(): void {
  if (session === null) return;
  const s = session;
  endSession();
  setStatus([{ strong: "Stopped." }, ` The run was discarded after ${fmtInt(s.vm.fuelUsed)} units.`]);
  renderEditor();
  renderFrames(null);
  renderBytecode();
}

function updateButtons(): void {
  const phase = session?.phase ?? null;
  const running = phase === "running";
  runBtn.disabled = running;
  runBtn.textContent = phase === "paused" ? "Continue" : phase === "out_of_fuel" ? "Resume" : "Run";
  intoBtn.disabled = running;
  overBtn.disabled = running || phase !== "paused";
  outBtn.disabled = running || phase !== "paused";
  stopBtn.disabled = phase === null || phase === "done" || phase === "error";
}

// ----- frames, bytecode, world --------------------------------------------------------------------

function varsList(vars: readonly VariableView[], none: string): HTMLElement {
  const dl = document.createElement("dl");
  dl.className = "vars";
  if (vars.length === 0) {
    const p = document.createElement("div");
    p.className = "none";
    p.textContent = none;
    dl.append(p);
  }
  for (const v of vars) {
    const dt = document.createElement("dt");
    dt.textContent = safe(v.name, 60);
    const type = document.createElement("dd");
    type.className = "type";
    type.textContent = v.type;
    const dd = document.createElement("dd");
    dd.textContent = safe(v.value, 300);
    dl.append(dt, type, dd);
  }
  return dl;
}

function renderFrames(s: Session | null): void {
  if (s === null || (s.phase !== "paused" && s.phase !== "out_of_fuel")) {
    framesEl.replaceChildren(emptyNote(s !== null && s.phase === "done"
      ? "The program has finished; there are no frames left. Set a breakpoint (select a line number) or use Step into, and the frames of the paused program appear here."
      : "Frames appear here while the program is paused. Select a line number to set a breakpoint, or press Step into."));
    return;
  }
  let snap: Snapshot;
  try {
    snap = s.vm.inspect();
  } catch {
    framesEl.replaceChildren(emptyNote("No frames to show."));
    return;
  }
  const blocks: HTMLElement[] = [];
  snap.frames.forEach((f, i) => {
    const sec = document.createElement("section");
    sec.className = "frame";
    const h = document.createElement("h3");
    const name = document.createElement("span");
    name.textContent = safe(f.fn, 60);
    const where = document.createElement("span");
    where.className = "frame-where";
    where.textContent = `line ${f.line}, column ${f.col}`;
    h.append(name, where);
    if (i === 0) {
      const top = document.createElement("span");
      top.className = "frame-top";
      top.textContent = "innermost";
      h.append(top);
    }
    sec.append(h, varsList([...f.locals, ...f.captures], "no local variables in scope"));
    blocks.push(sec);
  });
  const g = document.createElement("section");
  g.className = "frame";
  const gh = document.createElement("h3");
  gh.textContent = "top level";
  const gw = document.createElement("span");
  gw.className = "frame-where";
  gw.textContent = "globals";
  gh.append(gw);
  g.append(gh, varsList(snap.globals, "no globals yet"));
  blocks.push(g);
  framesEl.replaceChildren(...blocks);
}

function renderBytecode(): void {
  if (disasmLines.length === 0) return;
  const frag = document.createDocumentFragment();
  let firstCurrent: HTMLElement | null = null;
  for (const l of disasmLines) {
    const div = document.createElement("div");
    if (l.fn) {
      div.className = "bc-fn";
      div.textContent = safe(l.text, 200);
    } else {
      div.className = currentLine !== null && l.line === currentLine ? "bc-line current" : "bc-line";
      // "  0004  L5    ADD           ; note": colour the opcode, mute the note.
      const m = /^(\s*\d+\s+L\d+\s+)(\S+)(.*?)(;.*)?$/.exec(l.text);
      if (m) {
        const op = document.createElement("span");
        op.className = "bc-op";
        op.textContent = m[2]!;
        const note = document.createElement("span");
        note.className = "bc-note";
        note.textContent = safe(m[4] ?? "", 200);
        div.append(m[1]!.trimStart(), op, safe(m[3] ?? "", 200), note);
      } else div.textContent = safe(l.text, 200);
      if (firstCurrent === null && div.classList.contains("current")) firstCurrent = div;
    }
    frag.append(div);
  }
  bytecodeEl.replaceChildren(frag);
  // Scroll the panel only (scrollIntoView would also move the page).
  const panel = el<HTMLDivElement>("panel-bytecode");
  if (firstCurrent !== null && !panel.hidden) panel.scrollTop = Math.max(0, firstCurrent.offsetTop - panel.clientHeight / 3);
}

function renderWorld(s: Session): void {
  if (s.world === null) {
    worldFig.hidden = true;
    return;
  }
  const w = s.world;
  worldFig.hidden = false;
  worldEl.style.setProperty("--n", String(w.size));
  const trail = new Set(w.trail.map(([x, y]) => `${x},${y}`));
  const frag = document.createDocumentFragment();
  for (let y = 0; y < w.size; y++) {
    for (let x = 0; x < w.size; x++) {
      const c = document.createElement("span");
      const cls = x === w.x && y === w.y ? "agent" : w.isWall(x, y) ? "wall" : w.hasFood(x, y) ? "food" : trail.has(`${x},${y}`) ? "trail" : "";
      if (cls) c.className = cls;
      frag.append(c);
    }
  }
  worldEl.replaceChildren(frag);
}

// ----- tabs -------------------------------------------------------------------------------------

function showTab(name: "output" | "frames" | "bytecode"): void {
  for (const t of ["output", "frames", "bytecode"] as const) {
    el(`tab-${t}`).setAttribute("aria-selected", t === name ? "true" : "false");
    el(`panel-${t}`).hidden = t !== name;
  }
  if (name === "bytecode") renderBytecode();
}

el("tab-output").addEventListener("click", () => showTab("output"));
el("tab-frames").addEventListener("click", () => showTab("frames"));
el("tab-bytecode").addEventListener("click", () => showTab("bytecode"));

runBtn.addEventListener("click", runPressed);
intoBtn.addEventListener("click", () => stepPressed("into"));
overBtn.addEventListener("click", () => stepPressed("over"));
outBtn.addEventListener("click", () => stepPressed("out"));
stopBtn.addEventListener("click", stopPressed);
for (const c of [fuelSel, memSel, modelSel, seedInput, grants.print, grants.sense, grants.act]) {
  c.addEventListener("change", () => {
    if (session !== null && session.phase !== "running") {
      endSession();
      setStatus(["Settings changed. Press ", { strong: "Run" }, " to start again with them."]);
    }
  });
}

// ----- examples ---------------------------------------------------------------------------------

const edited = new Map<string, string>();
let currentExample: Example = EXAMPLES[0]!;

async function loadExample(ex: Example): Promise<void> {
  if (source.value !== "") edited.set(currentExample.file, source.value);
  let text = edited.get(ex.file);
  if (text === undefined) {
    const res = await fetch(`../examples/${ex.file}`);
    text = res.ok ? await res.text() : `// Could not load ${ex.file} (${res.status}).\n`;
  }
  currentExample = ex;
  endSession();
  errorMark = null;
  breakpoints = new Set(ex.breakpoints ?? []);
  source.value = text.replace(/\r\n/g, "\n");
  source.scrollTop = 0;
  el<HTMLSpanElement>("file-name").textContent = ex.file;
  const index = EXAMPLES.indexOf(ex);
  el<HTMLSpanElement>("listing-num").textContent = `3.${index + 1}`;
  for (const a of document.querySelectorAll<HTMLAnchorElement>("#examples a")) {
    a.setAttribute("aria-current", a.dataset.file === ex.file ? "true" : "false");
  }
  clearOutput();
  placeholder(breakpoints.size > 0
    ? `A breakpoint is set on line ${[...breakpoints].join(", ")}. Press Run, or Step into to start one statement at a time.`
    : "Press Run (or Ctrl+Enter in the listing). Printed lines appear here.");
  framesEl.replaceChildren(emptyNote("Frames appear here while the program is paused. Select a line number to set a breakpoint, or press Step into."));
  bytecodeEl.replaceChildren(emptyNote("The bytecode appears here once the script has been compiled: press Run or Step into."));
  disasmLines = [];
  worldFig.hidden = true;
  setMeter("fuel-bar", 0, `0 of ${fmtInt(chosenBudget())}`);
  setMeter("mem-bar", 0, `0 B of ${fmtBytes(Number(memSel.value))}`);
  setStatus(["Ready. Press ", { strong: "Run" }, ", or ", { strong: "Step into" }, " to go one statement at a time."]);
  renderEditor();
  showCursor();
  updateButtons();
}

function buildContents(): void {
  const ol = el<HTMLOListElement>("examples");
  EXAMPLES.forEach((ex, i) => {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = `#${ex.file.replace(/\.ronin$/, "")}`;
    a.dataset.file = ex.file;
    a.title = ex.file;
    const title = document.createElement("span");
    title.className = "toc-title";
    title.textContent = ex.title;
    const leader = document.createElement("span");
    leader.className = "toc-leader";
    const num = document.createElement("span");
    num.className = "toc-num";
    num.textContent = `3.${i + 1}`;
    a.append(title, leader, num);
    a.addEventListener("click", (e) => {
      e.preventDefault();
      history.replaceState(null, "", a.href);
      void loadExample(ex);
    });
    li.append(a);
    ol.append(li);
  });
}

async function loadResultsNote(): Promise<void> {
  try {
    const res = await fetch("results.json");
    if (!res.ok) return;
    const r = await res.json() as { date: string; commit: string; machine: string };
    const lede = el<HTMLParagraphElement>("appendix-lede");
    lede.textContent = `Measured ${r.date.slice(0, 10)} on ${r.machine} (commit ${r.commit}) by npm run experiments; the charts are drawn from results/results.json. Methods, seeds and every figure are in docs/RESULTS.md.`;
  } catch {
    // The appendix keeps its static text.
  }
}

buildContents();
el<HTMLSpanElement>("folio-note").textContent = "Ronin Script 0.1.0 \u00b7 Apache-2.0 \u00b7 served from this machine only";
function exampleFromHash(): Example | undefined {
  let name = "";
  try {
    name = decodeURIComponent(location.hash.slice(1));
  } catch {
    return undefined;
  }
  return EXAMPLES.find((e) => e.file === `${name}.ronin`);
}

window.addEventListener("hashchange", () => {
  const ex = exampleFromHash();
  if (ex !== undefined && ex !== currentExample) void loadExample(ex);
});
void loadExample(exampleFromHash() ?? EXAMPLES[0]!);
void loadResultsNote();
