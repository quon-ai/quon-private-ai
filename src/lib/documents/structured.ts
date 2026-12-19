/**
 * Extraction that keeps a document's structure, for sending a redacted copy of
 * it to a model (the browser extension). PDF pages go through the layout
 * builder, DOCX through its HTML so tables survive, CSV becomes a table.
 *
 * Differs from `extractText` on purpose in how it fails: every problem throws
 * an ExtractError with a reason the user can act on. A scanned page is not
 * skipped: without OCR it would vanish from the copy, and the user would not
 * know the model never saw it.
 */

import mammoth from "mammoth";

import { pdfjs } from "./pdfjs";
import { pageNeedsOcr } from "./pageText";
import { itemsFromTextContent, layoutPage, type PageLayout } from "./layout";
import { delimitedToMarkdown, guessDelimiter, htmlToMarkdown } from "./htmlToMarkdown";

export type ExtractErrorKind =
  "password" | "scanned" | "unsupported" | "spreadsheet" | "image" | "unreadable" | "empty";

export class ExtractError extends Error {
  constructor(
    readonly kind: ExtractErrorKind,
    message: string,
    /** 1-based page, for "scanned". */
    readonly page?: number,
  ) {
    super(message);
    this.name = "ExtractError";
  }
}

export interface StructuredResult {
  markdown: string;
  format: "pdf" | "docx" | "csv" | "text";
  pages: Array<{ layout: PageLayout; tables: number }>;
}

const TEXT_EXT = /\.(txt|text|md|markdown|rst|json|log|ya?ml|ini|cfg|toml)$/i;
const CSV_EXT = /\.(csv|tsv)$/i;
const SHEET_EXT = /\.(xlsx|xlsm|xls|ods|numbers)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic|heif|bmp|tiff?)$/i;
const IMAGE_OPS = new Set<number>([
  pdfjs.OPS.paintImageXObject,
  pdfjs.OPS.paintInlineImageXObject,
  pdfjs.OPS.paintImageMaskXObject,
  pdfjs.OPS.paintImageXObjectRepeat,
]);

export async function extractStructured(
  file: File,
  onPage?: (done: number, total: number) => void,
): Promise<StructuredResult> {
  const name = file.name.toLowerCase();
  const type = (file.type || "").toLowerCase();

  if (name.endsWith(".pdf") || type.includes("pdf")) return extractPdf(file, onPage);
  if (name.endsWith(".docx") || type.includes("wordprocessingml")) return extractDocx(file);
  if (SHEET_EXT.test(name) || type.includes("spreadsheet") || type.includes("excel")) {
    throw new ExtractError("spreadsheet", "spreadsheets are not supported");
  }
  if (IMAGE_EXT.test(name) || type.startsWith("image/")) {
    throw new ExtractError("image", "images cannot be redacted as images");
  }
  if (CSV_EXT.test(name) || type === "text/csv") {
    const text = await file.text();
    const delim = name.endsWith(".tsv") ? "\t" : guessDelimiter(text);
    return { markdown: delimitedToMarkdown(text, delim), format: "csv", pages: [] };
  }
  if (TEXT_EXT.test(name) || type.startsWith("text/")) {
    const text = await file.text();
    if (!text.trim()) throw new ExtractError("empty", "the file is empty");
    return { markdown: text, format: "text", pages: [] };
  }
  throw new ExtractError("unsupported", `unsupported file type: ${file.name}`);
}

async function extractPdf(
  file: File,
  onPage?: (done: number, total: number) => void,
): Promise<StructuredResult> {
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data });
  try {
    let doc;
    try {
      doc = await task.promise;
    } catch (e) {
      if (e instanceof Error && e.name === "PasswordException") {
        throw new ExtractError("password", "the PDF is password-protected");
      }
      throw new ExtractError("unreadable", e instanceof Error ? e.message : String(e));
    }
    const parts: string[] = [];
    const pages: StructuredResult["pages"] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const items = itemsFromTextContent(content.items);
      if (pageNeedsOcr(items.map((it) => it.str).join(" "))) {
        // An image on a page without text is a scan; a page with neither is
        // blank and carries nothing to lose.
        const ops = await page.getOperatorList();
        const paintsImage = ops.fnArray.some((fn: number) => IMAGE_OPS.has(fn));
        if (paintsImage) throw new ExtractError("scanned", `page ${i} has no text layer`, i);
      }
      const r = layoutPage(items);
      pages.push({ layout: r.layout, tables: r.tables });
      parts.push(doc.numPages > 1 ? `<!-- Seite ${i} -->\n\n${r.markdown}` : r.markdown);
      onPage?.(i, doc.numPages);
    }
    return { markdown: parts.join("\n\n"), format: "pdf", pages };
  } finally {
    try {
      await task.destroy();
    } catch {
      /* best-effort cleanup */
    }
  }
}

async function extractDocx(file: File): Promise<StructuredResult> {
  let html: string;
  try {
    const r = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
    html = r.value;
  } catch (e) {
    throw new ExtractError("unreadable", e instanceof Error ? e.message : String(e));
  }
  const markdown = htmlToMarkdown(html);
  if (!markdown.trim()) throw new ExtractError("empty", "the document has no text");
  const tables = (html.match(/<table/g) ?? []).length;
  return { markdown, format: "docx", pages: [{ layout: tables ? "table" : "flat", tables }] };
}
