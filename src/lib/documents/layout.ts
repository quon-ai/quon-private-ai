/**
 * Rebuild rows and tables from positioned PDF text items.
 *
 * `extractText` joins a page's text items with spaces, which is fine for
 * search but loses every table: a payslip comes out as one line in which no
 * amount stays next to its label. Financial documents are mostly tables, and
 * a model can only analyse a number it can attribute.
 *
 * Rule of precedence: a number stays on the line of its label (row integrity)
 * before anything else. Columns are only claimed when at least three
 * consecutive rows agree on them; a guessed column is worse than a plain row,
 * so anything less is emitted as a row with tab-separated cells.
 *
 * Pure: takes items, returns Markdown. The caller reports `layout` so that a
 * page that fell back to "rows" or "flat" is visible, never silent.
 */

export interface TextItem {
  str: string;
  /** Left edge, PDF units. */
  x: number;
  /** Baseline, PDF units, growing upwards. */
  y: number;
  width: number;
  height: number;
}

export type PageLayout = "table" | "rows" | "flat";

export interface LayoutResult {
  layout: PageLayout;
  markdown: string;
  tables: number;
}

interface Cell {
  text: string;
  x0: number;
  x1: number;
}

type Line = Cell[];

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Items to lines (same baseline within tolerance), each line to cells (split
 *  at gaps wider than a word space). */
export function buildLines(items: readonly TextItem[]): Line[] {
  const usable = items.filter((i) => i.str.trim().length > 0);
  if (!usable.length) return [];
  const h = median(usable.map((i) => Math.abs(i.height) || 10)) || 10;
  const sorted = [...usable].sort((a, b) => b.y - a.y || a.x - b.x);

  const groups: TextItem[][] = [];
  for (const it of sorted) {
    const g = groups[groups.length - 1];
    if (g && Math.abs(g[0].y - it.y) <= h * 0.5) g.push(it);
    else groups.push([it]);
  }

  return groups.map((g) => {
    g.sort((a, b) => a.x - b.x);
    const cells: Cell[] = [];
    for (const it of g) {
      const text = it.str.replace(/\s+/g, " ");
      const prev = cells[cells.length - 1];
      const charW = it.str.length ? it.width / it.str.length : h * 0.5;
      const gap = prev ? it.x - prev.x1 : Infinity;
      if (prev && gap <= Math.max(charW * 2.2, h * 0.9)) {
        const joiner =
          gap > h * 0.12 && !prev.text.endsWith(" ") && !text.startsWith(" ") ? " " : "";
        prev.text += joiner + text;
        prev.x1 = Math.max(prev.x1, it.x + it.width);
      } else {
        cells.push({ text, x0: it.x, x1: it.x + it.width });
      }
    }
    for (const c of cells) c.text = c.text.trim();
    return cells.filter((c) => c.text);
  });
}

/** Column bands: the union of overlapping cell extents over a run of lines. */
function bands(lines: Line[]): Array<[number, number]> {
  const iv = lines.flat().map((c) => [c.x0, c.x1] as [number, number]);
  iv.sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [a, b] of iv) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Band index per cell, or null when two cells fall into one band. */
function mapToBands(line: Line, bs: Array<[number, number]>): number[] | null {
  const used = new Set<number>();
  const idx: number[] = [];
  for (const c of line) {
    const k = bs.findIndex(([a, b]) => c.x0 >= a - 0.5 && c.x1 <= b + 0.5);
    if (k < 0 || used.has(k)) return null;
    used.add(k);
    idx.push(k);
  }
  return idx;
}

const MIN_TABLE_ROWS = 3;
const MAX_COLUMNS = 12;

function escapeCell(s: string): string {
  return s.replace(/\|/g, "\\|");
}

function tableMarkdown(lines: Line[], bs: Array<[number, number]>): string {
  const rows = lines.map((line) => {
    const out = new Array<string>(bs.length).fill("");
    const idx = mapToBands(line, bs)!;
    line.forEach((c, i) => (out[idx[i]] = escapeCell(c.text)));
    return `| ${out.join(" | ")} |`;
  });
  const sep = `| ${bs.map(() => "---").join(" | ")} |`;
  return [rows[0], sep, ...rows.slice(1)].join("\n");
}

/** Find the longest run starting at `i` whose lines all map onto shared bands. */
function tableRunAt(
  lines: Line[],
  i: number,
): { end: number; bands: Array<[number, number]> } | null {
  if (lines[i].length < 2) return null;
  let best: { end: number; bands: Array<[number, number]> } | null = null;
  for (let j = i + 1; j <= lines.length; j++) {
    const run = lines.slice(i, j);
    if (run[run.length - 1].length < 2) break;
    const bs = bands(run);
    if (bs.length < 2 || bs.length > MAX_COLUMNS) break;
    if (!run.every((l) => mapToBands(l, bs))) break;
    if (run.length >= MIN_TABLE_ROWS) best = { end: j, bands: bs };
  }
  return best;
}

export function layoutPage(items: readonly TextItem[]): LayoutResult {
  const lines = buildLines(items);
  const blocks: string[] = [];
  let tables = 0;
  let multiCell = false;
  let prose: string[] = [];
  const flushProse = () => {
    if (prose.length) blocks.push(prose.join("\n"));
    prose = [];
  };

  for (let i = 0; i < lines.length;) {
    const run = tableRunAt(lines, i);
    if (run) {
      flushProse();
      blocks.push(tableMarkdown(lines.slice(i, run.end), run.bands));
      tables++;
      i = run.end;
      continue;
    }
    if (lines[i].length > 1) multiCell = true;
    prose.push(lines[i].map((c) => c.text).join("\t"));
    i++;
  }
  flushProse();

  return {
    layout: tables > 0 ? "table" : multiCell ? "rows" : "flat",
    markdown: blocks.join("\n\n"),
    tables,
  };
}

/** pdf.js `getTextContent().items` to `TextItem`s (marked-content entries skipped). */
export function itemsFromTextContent(items: readonly unknown[]): TextItem[] {
  const out: TextItem[] = [];
  for (const raw of items) {
    const it = raw as { str?: string; transform?: number[]; width?: number; height?: number };
    if (typeof it.str !== "string" || !it.transform) continue;
    const [a, b, , d, e, f] = it.transform;
    out.push({
      str: it.str,
      x: e,
      y: f,
      width: it.width ?? 0,
      height: it.height || Math.hypot(b, d) || Math.abs(a) || 10,
    });
  }
  return out;
}
