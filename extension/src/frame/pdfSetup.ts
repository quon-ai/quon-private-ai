/**
 * Point pdf.js at its worker. documents/pdfjs.ts does the same, but QUON's
 * package.json marks every module side-effect free, and the bundler drops
 * that assignment from the extension build.
 */
import workerUrl from "@/lib/documents/pdfWorker?worker&url";

export async function loadExtractor() {
  const [{ extractStructured }, { pdfjs }] = await Promise.all([
    import("@/lib/documents/structured"),
    import("@/lib/documents/pdfjs"),
  ]);
  if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  return extractStructured;
}

/** pdf.js for rendering the original pages in the preview. */
export async function loadPdfjs() {
  const { pdfjs } = await import("@/lib/documents/pdfjs");
  if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  return pdfjs;
}
