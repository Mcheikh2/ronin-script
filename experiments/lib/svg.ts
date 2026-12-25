/**
 * Charts as standalone SVG in the style of a printed manual: cream paper, black ink, one ink blue.
 * Every number drawn comes from the measured results passed in.
 */

const PAPER = "#f5f0e3";
const INK = "#1d1b17";
const FAINT = "#d8cfba";
const MUTED = "#6b6455";
const BLUE = "#1f3d8a";
const SERIF = "'Libertinus Serif', 'Iowan Old Style', Georgia, serif";
const MONO = "Inconsolata, 'Cascadia Mono', Consolas, monospace";

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

interface Frame {
  readonly title: string;
  readonly subtitle: string;
  readonly footer: string;
}

function header(width: number, height: number, f: Frame): string[] {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(f.title)}">`,
    `<rect width="${width}" height="${height}" fill="${PAPER}"/>`,
    `<text x="28" y="36" font-family="${SERIF}" font-size="20" fill="${INK}">${esc(f.title)}</text>`,
    `<text x="28" y="58" font-family="${SERIF}" font-size="13.5" font-style="italic" fill="${MUTED}">${esc(f.subtitle)}</text>`,
    `<line x1="28" y1="70" x2="${width - 28}" y2="70" stroke="${INK}" stroke-width="0.8"/>`,
  ];
}

function footer(width: number, height: number, f: Frame): string[] {
  return [
    `<line x1="28" y1="${height - 30}" x2="${width - 28}" y2="${height - 30}" stroke="${FAINT}" stroke-width="0.8"/>`,
    `<text x="28" y="${height - 13}" font-family="${SERIF}" font-size="11.5" fill="${MUTED}">${esc(f.footer)}</text>`,
    "</svg>",
  ];
}

export interface BarRow {
  readonly label: string;
  readonly value: number;
  /** Text drawn after the bar; defaults to the value. */
  readonly text?: string;
}

/** Horizontal bars, with an optional reference line (for example 1x). */
export function barChart(f: Frame & { rows: readonly BarRow[]; ref?: { value: number; label: string }; axisLabel: string }): string {
  const width = 760;
  const rowH = 30;
  const top = f.ref !== undefined ? 104 : 92;
  const labelW = 150;
  const plotW = width - 28 - labelW - 90;
  const height = top + f.rows.length * rowH + 74;
  const max = Math.max(...f.rows.map((r) => r.value), f.ref?.value ?? 0) * 1.08;
  const x = (v: number): number => 28 + labelW + (v / max) * plotW;
  const out = header(width, height, f);
  // grid
  const step = niceStep(max / 5);
  for (let v = 0; v <= max; v += step) {
    out.push(`<line x1="${x(v)}" y1="${top - 8}" x2="${x(v)}" y2="${top + f.rows.length * rowH}" stroke="${FAINT}" stroke-width="0.6"/>`);
    out.push(`<text x="${x(v)}" y="${top + f.rows.length * rowH + 16}" font-family="${MONO}" font-size="11.5" fill="${MUTED}" text-anchor="middle">${trim(v)}</text>`);
  }
  out.push(`<text x="${x(max / 2)}" y="${top + f.rows.length * rowH + 34}" font-family="${SERIF}" font-size="12.5" font-style="italic" fill="${MUTED}" text-anchor="middle">${esc(f.axisLabel)}</text>`);
  f.rows.forEach((r, i) => {
    const y = top + i * rowH;
    out.push(`<text x="${28 + labelW - 10}" y="${y + 19}" font-family="${MONO}" font-size="13" fill="${INK}" text-anchor="end">${esc(r.label)}</text>`);
    out.push(`<rect x="${x(0)}" y="${y + 6}" width="${Math.max(1, x(r.value) - x(0))}" height="${rowH - 12}" fill="${BLUE}"/>`);
    out.push(`<text x="${x(r.value) + 6}" y="${y + 19}" font-family="${MONO}" font-size="12.5" fill="${INK}">${esc(r.text ?? trim(r.value))}</text>`);
  });
  if (f.ref !== undefined) {
    const rx = x(f.ref.value);
    out.push(`<line x1="${rx}" y1="${top - 12}" x2="${rx}" y2="${top + f.rows.length * rowH}" stroke="${INK}" stroke-width="1" stroke-dasharray="3 3"/>`);
    out.push(`<text x="${rx + 4}" y="${top - 14}" font-family="${SERIF}" font-size="12" font-style="italic" fill="${INK}">${esc(f.ref.label)}</text>`);
  }
  return out.concat(footer(width, height, f)).join("\n");
}

export interface PairRow {
  readonly label: string;
  /** Hollow mark. */
  readonly a: number;
  /** Filled blue mark. */
  readonly b: number;
  readonly group?: string;
}

/** Two marks per row on a logarithmic axis: hollow for `a`, filled ink blue for `b`. */
export function dumbbellLog(f: Frame & { rows: readonly PairRow[]; aLabel: string; bLabel: string; axisLabel: string }): string {
  const width = 760;
  const rowH = 22;
  const labelW = 170;
  let top = 112;
  const groups = [...new Set(f.rows.map((r) => r.group ?? ""))];
  const groupGap = 26;
  const height = top + f.rows.length * rowH + groups.length * groupGap + 80;
  const values = f.rows.flatMap((r) => [r.a, r.b]).filter((v) => v > 0);
  const lo = 10 ** Math.floor(Math.log10(Math.min(...values)));
  const hi = 10 ** Math.ceil(Math.log10(Math.max(...values)));
  const plotW = width - 28 - labelW - 40;
  const x = (v: number): number => 28 + labelW + ((Math.log10(v) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo))) * plotW;
  const out = header(width, height, f);
  // legend
  out.push(`<circle cx="${28 + labelW}" cy="90" r="5" fill="${PAPER}" stroke="${INK}" stroke-width="1.3"/>`);
  out.push(`<text x="${28 + labelW + 12}" y="94" font-family="${SERIF}" font-size="13" fill="${INK}">${esc(f.aLabel)}</text>`);
  out.push(`<circle cx="${28 + labelW + 230}" cy="90" r="5" fill="${BLUE}"/>`);
  out.push(`<text x="${28 + labelW + 242}" y="94" font-family="${SERIF}" font-size="13" fill="${INK}">${esc(f.bLabel)}</text>`);
  const plotBottom = height - 80;
  for (let d = lo; d <= hi * 1.0001; d *= 10) {
    out.push(`<line x1="${x(d)}" y1="${top - 6}" x2="${x(d)}" y2="${plotBottom}" stroke="${FAINT}" stroke-width="0.6"/>`);
    out.push(`<text x="${x(d)}" y="${plotBottom + 16}" font-family="${MONO}" font-size="11.5" fill="${MUTED}" text-anchor="middle">${trim(d)}</text>`);
  }
  out.push(`<text x="${28 + labelW + plotW / 2}" y="${plotBottom + 34}" font-family="${SERIF}" font-size="12.5" font-style="italic" fill="${MUTED}" text-anchor="middle">${esc(f.axisLabel)}</text>`);
  let y = top;
  for (const g of groups) {
    if (g !== "") {
      out.push(`<text x="28" y="${y + 10}" font-family="${SERIF}" font-size="13" font-style="italic" fill="${MUTED}">${esc(g)}</text>`);
    }
    y += groupGap - 8;
    for (const r of f.rows.filter((row) => (row.group ?? "") === g)) {
      const cy = y + rowH / 2;
      out.push(`<text x="${28 + labelW - 10}" y="${cy + 4}" font-family="${MONO}" font-size="12.5" fill="${INK}" text-anchor="end">${esc(r.label)}</text>`);
      out.push(`<line x1="${x(r.a)}" y1="${cy}" x2="${x(r.b)}" y2="${cy}" stroke="${MUTED}" stroke-width="0.8"/>`);
      out.push(`<circle cx="${x(r.a)}" cy="${cy}" r="4.6" fill="${PAPER}" stroke="${INK}" stroke-width="1.3"/>`);
      out.push(`<circle cx="${x(r.b)}" cy="${cy}" r="4.6" fill="${BLUE}"/>`);
      y += rowH;
    }
    y += 8;
  }
  return out.concat(footer(width, height, f)).join("\n");
}

/** Two bars per row: an outlined bar for `a` and a filled ink-blue bar for `b`. */
export function pairedBars(f: Frame & { rows: readonly PairRow[]; aLabel: string; bLabel: string; axisLabel: string }): string {
  const width = 760;
  const rowH = 40;
  const labelW = 190;
  const top = 112;
  const height = top + f.rows.length * rowH + 70;
  const max = Math.max(...f.rows.flatMap((r) => [r.a, r.b])) * 1.12;
  const plotW = width - 28 - labelW - 70;
  const x = (v: number): number => 28 + labelW + (v / max) * plotW;
  const out = header(width, height, f);
  out.push(`<rect x="${28 + labelW}" y="84" width="14" height="10" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>`);
  out.push(`<text x="${28 + labelW + 20}" y="94" font-family="${SERIF}" font-size="13" fill="${INK}">${esc(f.aLabel)}</text>`);
  out.push(`<rect x="${28 + labelW + 230}" y="84" width="14" height="10" fill="${BLUE}"/>`);
  out.push(`<text x="${28 + labelW + 250}" y="94" font-family="${SERIF}" font-size="13" fill="${INK}">${esc(f.bLabel)}</text>`);
  const step = niceStep(max / 5);
  const bottom = top + f.rows.length * rowH;
  for (let v = 0; v <= max; v += step) {
    out.push(`<line x1="${x(v)}" y1="${top - 4}" x2="${x(v)}" y2="${bottom}" stroke="${FAINT}" stroke-width="0.6"/>`);
    out.push(`<text x="${x(v)}" y="${bottom + 16}" font-family="${MONO}" font-size="11.5" fill="${MUTED}" text-anchor="middle">${trim(v)}</text>`);
  }
  out.push(`<text x="${x(max / 2)}" y="${bottom + 34}" font-family="${SERIF}" font-size="12.5" font-style="italic" fill="${MUTED}" text-anchor="middle">${esc(f.axisLabel)}</text>`);
  f.rows.forEach((r, i) => {
    const y = top + i * rowH;
    out.push(`<text x="${28 + labelW - 10}" y="${y + 24}" font-family="${MONO}" font-size="12.5" fill="${INK}" text-anchor="end">${esc(r.label)}</text>`);
    out.push(`<rect x="${x(0)}" y="${y + 5}" width="${Math.max(1, x(r.a) - x(0))}" height="13" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>`);
    out.push(`<text x="${x(r.a) + 5}" y="${y + 16}" font-family="${MONO}" font-size="11.5" fill="${INK}">${r.a.toFixed(1)}</text>`);
    out.push(`<rect x="${x(0)}" y="${y + 20}" width="${Math.max(1, x(r.b) - x(0))}" height="13" fill="${BLUE}"/>`);
    out.push(`<text x="${x(r.b) + 5}" y="${y + 31}" font-family="${MONO}" font-size="11.5" fill="${INK}">${r.b.toFixed(1)}</text>`);
  });
  return out.concat(footer(width, height, f)).join("\n");
}

function niceStep(raw: number): number {
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

function trim(v: number): string {
  if (Math.abs(v) >= 1000) return Math.round(v).toLocaleString("en-US");
  if (Math.abs(v) >= 10) return String(Math.round(v * 10) / 10);
  if (Math.abs(v) >= 1) return String(Math.round(v * 100) / 100);
  return String(Math.round(v * 1000) / 1000);
}
