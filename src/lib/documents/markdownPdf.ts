/**
 * Markdown -> PDF, in the browser. The model writes Markdown; this lays it out
 * as an A4 document with real text, so the result is searchable, selectable
 * and small. Two parts: a pure Markdown -> document-definition step, and the
 * renderer, which loads the layout library only when a PDF is asked for.
 */
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

/** The slice of an mdast node this module reads. */
interface MdNode {
  type: string;
  children?: MdNode[];
  value?: string;
  depth?: number;
  ordered?: boolean | null;
  start?: number | null;
  checked?: boolean | null;
  url?: string;
  alt?: string | null;
  align?: (string | null)[] | null;
}

/** A pdfmake content node. The library's own types are not shipped. */
export type PdfNode = Record<string, unknown>;

export interface PdfDefinition {
  info: { title: string };
  pageSize: "A4";
  pageMargins: [number, number, number, number];
  defaultStyle: PdfNode;
  styles: Record<string, PdfNode>;
  content: PdfNode[];
  footer: (page: number, pages: number) => PdfNode | null;
}

export const PDF_MAX_CHARS = 200_000;

const PAGE_WIDTH = 595.28;
const MARGIN_X = 56;
const RULE = "#d4d4d8";
const SHADE = "#f4f4f5";

/** Symbols the bundled font cannot draw, with the nearest thing it can. */
const SUBSTITUTES: Record<string, string> = {
  "→": "->",
  "←": "<-",
  "↔": "<->",
  "⇒": "=>",
  "⇐": "<=",
  "↑": "^",
  "↓": "v",
  "✓": "√",
  "✔": "√",
  "✅": "√",
  "☑": "[x]",
  "✗": "×",
  "✘": "×",
  "❌": "×",
  "☐": "[ ]",
  "□": "[ ]",
  "▪": "■",
  "⌀": "Ø",
  "\u00a0": " ",
};
const SUBSTITUTE_RE = new RegExp(`[${Object.keys(SUBSTITUTES).join("")}]`, "g");
/** Emoji and their joiners: the font has none, and a missing glyph prints as a box. */
const UNDRAWABLE_RE = /\p{Extended_Pictographic}|\u200d|\ufe0e|\ufe0f|[\u{1f3fb}-\u{1f3ff}]/gu;

export function drawable(text: string): string {
  return text.replace(SUBSTITUTE_RE, (c) => SUBSTITUTES[c] ?? c).replace(UNDRAWABLE_RE, "");
}

function safeLink(url: string | undefined): string | null {
  return url && /^(https?:|mailto:)/i.test(url.trim()) ? url.trim() : null;
}

function stripTags(html: string): string {
  return html.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "");
}

/** Inline nodes -> text runs carrying the style of every wrapper around them. */
function inline(nodes: MdNode[] | undefined, style: PdfNode = {}): PdfNode[] {
  const out: PdfNode[] = [];
  for (const n of nodes ?? []) {
    switch (n.type) {
      case "text":
        out.push({ text: drawable(n.value ?? ""), ...style });
        break;
      case "strong":
        out.push(...inline(n.children, { ...style, bold: true }));
        break;
      case "emphasis":
        out.push(...inline(n.children, { ...style, italics: true }));
        break;
      case "delete":
        out.push(...inline(n.children, { ...style, decoration: "lineThrough" }));
        break;
      case "inlineCode":
        out.push({ text: drawable(n.value ?? ""), ...style, background: SHADE });
        break;
      case "break":
        out.push({ text: "\n", ...style });
        break;
      case "link": {
        const link = safeLink(n.url);
        out.push(
          ...inline(
            n.children,
            link ? { ...style, link, color: "#3b3bd6", decoration: "underline" } : style,
          ),
        );
        break;
      }
      case "image":
        if (n.alt) out.push({ text: drawable(n.alt), ...style, italics: true });
        break;
      case "html":
        out.push({ text: drawable(stripTags(n.value ?? "")), ...style });
        break;
      default:
        if (n.children) out.push(...inline(n.children, style));
        else if (n.value) out.push({ text: drawable(n.value), ...style });
    }
  }
  return out;
}

function listItem(item: MdNode): PdfNode {
  const mark = item.checked == null ? null : item.checked ? "[x] " : "[ ] ";
  const blocks = (item.children ?? []).flatMap((c, i) => {
    if (c.type !== "paragraph") return block(c);
    const runs = inline(c.children);
    return [{ text: i === 0 && mark ? [{ text: mark }, ...runs] : runs }];
  });
  if (blocks.length === 1) return blocks[0];
  return { stack: blocks.map((b) => ({ ...b, margin: [0, 0, 0, 2] })) };
}

function table(node: MdNode): PdfNode[] {
  const rows = node.children ?? [];
  const columns = Math.max(0, ...rows.map((r) => r.children?.length ?? 0));
  if (!columns) return [];
  const body = rows.map((row, r) =>
    Array.from({ length: columns }, (_, c) => {
      const cell = row.children?.[c];
      const align = node.align?.[c];
      return {
        text: inline(cell?.children),
        ...(r === 0 ? { bold: true, fillColor: SHADE } : {}),
        ...(align === "right" || align === "center" ? { alignment: align } : {}),
      };
    }),
  );
  return [
    {
      table: {
        headerRows: 1,
        dontBreakRows: true,
        widths: Array.from({ length: columns }, () => "*"),
        body,
      },
      layout: {
        hLineWidth: () => 0.5,
        vLineWidth: () => 0,
        hLineColor: () => RULE,
        paddingLeft: () => 5,
        paddingRight: () => 5,
        paddingTop: () => 4,
        paddingBottom: () => 4,
      },
      fontSize: 9.5,
      margin: [0, 2, 0, 10],
    },
  ];
}

function block(node: MdNode): PdfNode[] {
  switch (node.type) {
    case "heading":
      return [{ text: inline(node.children), style: `h${Math.min(node.depth ?? 1, 4)}` }];
    case "paragraph":
      return [{ text: inline(node.children), margin: [0, 0, 0, 8] }];
    case "list": {
      const items = (node.children ?? []).map(listItem);
      return [
        node.ordered
          ? { ol: items, start: node.start ?? 1, margin: [0, 0, 0, 8] }
          : { ul: items, margin: [0, 0, 0, 8] },
      ];
    }
    case "blockquote":
      return [
        {
          table: { widths: ["*"], body: [[{ stack: blocks(node.children), color: "#52525b" }]] },
          layout: {
            hLineWidth: () => 0,
            vLineWidth: (i: number) => (i === 0 ? 2 : 0),
            vLineColor: () => RULE,
            paddingLeft: () => 10,
            paddingRight: () => 0,
            paddingTop: () => 2,
            paddingBottom: () => 0,
          },
          margin: [0, 0, 0, 8],
        },
      ];
    case "code":
      return [
        {
          table: {
            widths: ["*"],
            body: [[{ text: drawable(node.value ?? ""), preserveLeadingSpaces: true }]],
          },
          layout: {
            hLineWidth: () => 0,
            vLineWidth: () => 0,
            paddingLeft: () => 8,
            paddingRight: () => 8,
            paddingTop: () => 6,
            paddingBottom: () => 6,
            fillColor: () => SHADE,
          },
          fontSize: 9,
          margin: [0, 0, 0, 10],
        },
      ];
    case "table":
      return table(node);
    case "thematicBreak":
      return [
        {
          canvas: [
            {
              type: "line",
              x1: 0,
              y1: 0,
              x2: PAGE_WIDTH - 2 * MARGIN_X,
              y2: 0,
              lineWidth: 0.5,
              lineColor: RULE,
            },
          ],
          margin: [0, 6, 0, 12],
        },
      ];
    case "html": {
      const text = drawable(stripTags(node.value ?? "")).trim();
      return text ? [{ text, margin: [0, 0, 0, 8] }] : [];
    }
    default:
      return node.children ? blocks(node.children) : [];
  }
}

function blocks(nodes: MdNode[] | undefined): PdfNode[] {
  return (nodes ?? []).flatMap(block);
}

export function markdownToPdfDefinition(markdown: string, title = ""): PdfDefinition {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown) as MdNode;
  return {
    info: { title: drawable(title) },
    pageSize: "A4",
    pageMargins: [MARGIN_X, 60, MARGIN_X, 64],
    defaultStyle: { font: "Roboto", fontSize: 10.5, lineHeight: 1.3, color: "#18181b" },
    styles: {
      h1: { fontSize: 20, bold: true, lineHeight: 1.15, margin: [0, 0, 0, 12] },
      h2: { fontSize: 15, bold: true, lineHeight: 1.15, margin: [0, 12, 0, 6] },
      h3: { fontSize: 12.5, bold: true, margin: [0, 10, 0, 4] },
      h4: { fontSize: 10.5, bold: true, margin: [0, 8, 0, 4] },
    },
    content: blocks(tree.children),
    footer: (page, pages) =>
      pages > 1
        ? {
            text: `${page} / ${pages}`,
            alignment: "center",
            fontSize: 8,
            color: "#71717a",
            margin: [0, 24, 0, 0],
          }
        : null,
  };
}

/** The finished PDF. Loads the layout library and its font on first use. */
export async function renderMarkdownPdf(markdown: string, title = ""): Promise<Uint8Array> {
  if (!markdown.trim()) throw new Error("nothing to lay out");
  if (markdown.length > PDF_MAX_CHARS) throw new Error("too long for one PDF");
  const [{ default: pdfMake }, { default: fonts }] = await Promise.all([
    import("pdfmake/build/pdfmake"),
    import("pdfmake/build/vfs_fonts"),
  ]);
  pdfMake.addVirtualFileSystem(fonts);
  const bytes = await pdfMake.createPdf(markdownToPdfDefinition(markdown, title)).getBuffer();
  return new Uint8Array(bytes);
}
