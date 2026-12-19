/**
 * Mammoth's DOCX HTML to Markdown, keeping tables as tables.
 *
 * `mammoth.extractRawText` flattens a table into one cell per line, so a
 * column of amounts loses its labels. Mammoth's HTML output is small and
 * regular (p, h1-h6, ul/ol/li, table/tr/td/th, strong, em, a, br), so a
 * tokenizer is enough and the converter runs without a DOM (service worker,
 * tests).
 */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  euro: "\u20AC",
  sect: "\u00A7",
  ndash: "\u2013",
  mdash: "\u2014",
  shy: "",
  auml: "\u00E4",
  ouml: "\u00F6",
  uuml: "\u00FC",
  szlig: "\u00DF",
  Auml: "\u00C4",
  Ouml: "\u00D6",
  Uuml: "\u00DC",
};

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
  });
}

const TOKEN_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(\/?)>|([^<]+)/g;

export function htmlToMarkdown(html: string): string {
  const blocks: string[] = [];
  let inline = "";
  const listStack: Array<{ ordered: boolean; n: number }> = [];
  let table: string[][] | null = null;
  let row: string[] | null = null;
  let cell: string | null = null;
  let tableDepth = 0;
  let heading = 0;

  const append = (s: string) => {
    if (cell !== null) cell += s;
    else inline += s;
  };
  const endBlock = () => {
    const t = inline
      .replace(/[ \t]+/g, " ")
      .replace(/ *\n */g, "\n")
      .trim();
    if (t) {
      if (heading) blocks.push(`${"#".repeat(heading)} ${t}`);
      else if (listStack.length) {
        const top = listStack[listStack.length - 1];
        const bullet = top.ordered ? `${top.n}.` : "-";
        blocks.push(`${"  ".repeat(listStack.length - 1)}${bullet} ${t}`);
      } else blocks.push(t);
    }
    inline = "";
  };

  for (const m of html.matchAll(TOKEN_RE)) {
    const [, close, rawTag, selfClose, text] = m;
    if (text !== undefined) {
      append(decode(text));
      continue;
    }
    const tag = rawTag.toLowerCase();
    const opening = !close;

    if (tag === "table") {
      if (opening) {
        tableDepth++;
        if (tableDepth === 1) {
          endBlock();
          table = [];
        }
      } else {
        tableDepth--;
        if (tableDepth === 0 && table) {
          blocks.push(renderTable(table));
          table = null;
        }
      }
      continue;
    }
    if (tableDepth > 1) {
      // A nested table flattens into its outer cell.
      if (!opening && (tag === "td" || tag === "th" || tag === "p")) append(" ");
      continue;
    }
    if (table) {
      if (tag === "tr") {
        if (opening) row = [];
        else if (row) {
          table.push(row);
          row = null;
        }
      } else if (tag === "td" || tag === "th") {
        if (opening) cell = "";
        else if (row && cell !== null) {
          row.push(cell.replace(/\s+/g, " ").trim().replace(/\|/g, "\\|"));
          cell = null;
        }
      } else if (tag === "br" || (tag === "p" && !opening)) append(" ");
      else if (tag === "strong" || tag === "b") append("**");
      continue;
    }

    switch (tag) {
      case "p":
      case "div":
        endBlock();
        break;
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
        endBlock();
        heading = opening ? Number(tag[1]) : 0;
        break;
      case "ul":
      case "ol":
        endBlock();
        if (opening) listStack.push({ ordered: tag === "ol", n: 0 });
        else listStack.pop();
        break;
      case "li":
        endBlock();
        if (opening && listStack.length) listStack[listStack.length - 1].n++;
        break;
      case "br":
        append("\n");
        break;
      case "strong":
      case "b":
        append("**");
        break;
      case "em":
      case "i":
        append("_");
        break;
      default:
        if (selfClose) break;
    }
  }
  endBlock();
  return blocks.join("\n\n");
}

function renderTable(rows: string[][]): string {
  const width = Math.max(1, ...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...new Array(width - r.length).fill("")];
  if (!rows.length) return "";
  const lines = rows.map((r) => `| ${pad(r).join(" | ")} |`);
  const sep = `| ${new Array(width).fill("---").join(" | ")} |`;
  return [lines[0], sep, ...lines.slice(1)].join("\n");
}

/** CSV or TSV to a Markdown table; quoted fields with separators are handled. */
export function delimitedToMarkdown(text: string, delimiter: "," | ";" | "\t"): string {
  const rows: string[][] = [];
  let field = "";
  let rowAcc: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) {
      rowAcc.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      rowAcc.push(field);
      if (rowAcc.some((f) => f.trim())) rows.push(rowAcc);
      rowAcc = [];
      field = "";
    } else field += ch;
  }
  rowAcc.push(field);
  if (rowAcc.some((f) => f.trim())) rows.push(rowAcc);
  return renderTable(rows.map((r) => r.map((f) => f.trim().replace(/\|/g, "\\|"))));
}

/** The delimiter a CSV most likely uses (German exports use ";"). */
export function guessDelimiter(text: string): "," | ";" | "\t" {
  const head = text.split(/\r?\n/, 5).join("\n");
  const counts = { ",": 0, ";": 0, "\t": 0 } as Record<"," | ";" | "\t", number>;
  for (const ch of head) if (ch in counts) counts[ch as "," | ";" | "\t"]++;
  return (Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] as "," | ";" | "\t") ?? ",";
}
