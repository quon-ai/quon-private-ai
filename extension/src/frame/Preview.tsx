/**
 * The preview: the original with every redacted value marked, laid over the
 * whole page. Selecting text redacts it as well; clicking a mark releases the
 * value, clicking it again redacts it again.
 *
 * Everything here stays in the frame. The original (text and, for a PDF, its
 * pages) never reaches the page or the server; only the redacted text leaves,
 * and only when the user sends.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { findManualSelection } from "@/lib/redaction-core/manualRedact";

import { t, typeLabel } from "../shared/i18n";
import type { RedactedText } from "../shared/protocol";
import {
  addRedaction,
  buildMarks,
  markRegex,
  segment,
  toggle,
  type Mark,
  type Selection,
} from "./marks";
import { loadPdfjs } from "./pdfSetup";

type View = "original" | "text" | "sent";

export function Preview(props: {
  title: string;
  result: RedactedText;
  sel: Selection;
  busy: boolean;
  /** The original PDF, when there is one to render. */
  pdf?: File;
  notice?: string | null;
  onChange: (sel: Selection) => void;
  onClose: () => void;
  footer: ReactNode;
}) {
  const { result, sel, onChange, onClose } = props;
  const [view, setView] = useState<View>(props.pdf ? "original" : "text");
  const [hint, setHint] = useState<string | null>(null);
  const [extra, setExtra] = useState("");
  const marks = useMemo(() => buildMarks(result.spans, sel), [result.spans, sel]);
  const body = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialog.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const click = useCallback(
    (m: Mark) => !props.busy && onChange(toggle(m, sel)),
    [onChange, sel, props.busy],
  );

  const redactValue = useCallback(
    (raw: string) => {
      const found = findManualSelection(raw, result.source);
      if ("error" in found) {
        setHint(
          t(
            found.error === "placeholder"
              ? "selRedacted"
              : found.error === "empty"
                ? "selEmpty"
                : "selNotFound",
          ),
        );
        return false;
      }
      setHint(null);
      onChange(addRedaction(found.value, sel));
      return true;
    },
    [onChange, result.source, sel],
  );

  const redacted = marks.filter((m) => m.state !== "released").length;
  const released = marks.length - redacted;

  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="panel"
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        tabIndex={-1}
        ref={dialog}
      >
        <header className="panel-head">
          <div>
            <strong>{props.title}</strong>
            <span className="panel-count">
              {redacted === 1 ? t("pvCountOne") : t("pvCount", { n: redacted })}
              {released > 0 && ` · ${t("pvReleased", { n: released })}`}
              {props.busy && ` · ${t("redacting")}`}
            </span>
          </div>
          <div className="tabs" role="tablist">
            {(props.pdf
              ? (["original", "text", "sent"] as const)
              : (["text", "sent"] as const)
            ).map((v) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={view === v}
                className={view === v ? "on" : ""}
                onClick={() => setView(v)}
              >
                {t(
                  v === "sent"
                    ? "pvSent"
                    : v === "original" || !props.pdf
                      ? "pvOriginal"
                      : "pvText",
                )}
              </button>
            ))}
          </div>
          <button type="button" className="close" aria-label={t("pvClose")} onClick={onClose}>
            ×
          </button>
        </header>
        <p className="hint">{t("pvHint")}</p>
        {(hint || props.notice) && <p className="notice error">{hint ?? props.notice}</p>}

        <div className="panel-main">
          <div className={`pv-body ${props.busy ? "busy" : ""}`} ref={body}>
            {view === "sent" ? (
              <SentView text={result.text} />
            ) : view === "original" && props.pdf ? (
              <PdfView file={props.pdf} marks={marks} onMark={click} />
            ) : (
              <TextView text={result.source} marks={marks} onMark={click} />
            )}
            <SelectionButton container={body} disabled={props.busy} onRedact={redactValue} />
          </div>
          <aside className="pv-list" aria-label={t("pvListTitle")}>
            <ul>
              {marks.map((m) => (
                <li key={m.value} className={m.state}>
                  <label>
                    <input
                      type="checkbox"
                      checked={m.state === "released"}
                      disabled={props.busy}
                      onChange={() => click(m)}
                    />
                    <span className="type">
                      {m.state === "manual" ? t("pvManual") : typeLabel(m.type)}
                    </span>
                    <span className="surface">{m.value}</span>
                  </label>
                </li>
              ))}
            </ul>
            {marks.length > 0 && <p className="hint">{t("pvListHint")}</p>}
            <form
              className="extra"
              onSubmit={(e) => {
                e.preventDefault();
                if (extra.trim() && redactValue(extra)) setExtra("");
              }}
            >
              <input
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
                placeholder={t("addTerm")}
                disabled={props.busy}
              />
              <button type="submit" disabled={props.busy}>
                {t("addTermButton")}
              </button>
            </form>
          </aside>
        </div>
        <footer className="panel-foot">{props.footer}</footer>
      </div>
    </div>
  );
}

function markTitle(m: Mark): string {
  const label = m.state === "manual" ? t("pvManual") : typeLabel(m.type);
  return m.state === "released" ? t("pvMarkReleased") : t("pvMarkRedacted", { type: label });
}

function TextView({
  text,
  marks,
  onMark,
}: {
  text: string;
  marks: Mark[];
  onMark: (m: Mark) => void;
}) {
  const segs = useMemo(() => segment(text, marks), [text, marks]);
  return (
    <div className="pv-text">
      {segs.map((s, i) =>
        s.mark ? (
          <mark
            key={i}
            className={s.mark.state}
            role="button"
            tabIndex={0}
            title={markTitle(s.mark)}
            onClick={() => onMark(s.mark!)}
            onKeyDown={(e) =>
              (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onMark(s.mark!))
            }
          >
            {s.text}
          </mark>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </div>
  );
}

/** The outgoing text, placeholders marked: exactly what the page gets. */
function SentView({ text }: { text: string }) {
  const parts = text.split(/(\[[A-Z_]+_\d+\])/g);
  return (
    <div className="pv-text pv-sent">
      {parts.map((p, i) => (i % 2 ? <code key={i}>{p}</code> : <span key={i}>{p}</span>))}
    </div>
  );
}

/** Appears next to a text selection inside the preview body. */
function SelectionButton(props: {
  container: React.RefObject<HTMLDivElement | null>;
  disabled: boolean;
  onRedact: (text: string) => boolean;
}) {
  const [at, setAt] = useState<{ x: number; y: number; text: string } | null>(null);
  useEffect(() => {
    const onChange = () => {
      const s = document.getSelection();
      const box = props.container.current;
      if (!s || s.isCollapsed || !box || !s.rangeCount) return setAt(null);
      const range = s.getRangeAt(0);
      if (!box.contains(range.commonAncestorContainer)) return setAt(null);
      const text = s.toString();
      if (!text.trim()) return setAt(null);
      const r = range.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      setAt({
        x: r.right - b.left + box.scrollLeft,
        y: r.bottom - b.top + box.scrollTop + 4,
        text,
      });
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, [props.container]);
  if (!at) return null;
  return (
    <button
      type="button"
      className="sel-redact"
      style={{ left: Math.max(0, at.x - 90), top: at.y }}
      disabled={props.disabled}
      // Keep the selection: a mousedown on a button would clear it first.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (props.onRedact(at.text)) document.getSelection()?.removeAllRanges();
        setAt(null);
      }}
    >
      {t("selRedact")}
    </button>
  );
}

// --- PDF ------------------------------------------------------------------------

type Pdfjs = Awaited<ReturnType<typeof loadPdfjs>>;
type PdfDoc = Awaited<ReturnType<Pdfjs["getDocument"]>["promise"]>;

function PdfView({
  file,
  marks,
  onMark,
}: {
  file: File;
  marks: Mark[];
  onMark: (m: Mark) => void;
}) {
  const [doc, setDoc] = useState<{ pdfjs: Pdfjs; pdf: PdfDoc } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let gone = false;
    let task: ReturnType<Pdfjs["getDocument"]> | null = null;
    void (async () => {
      try {
        const pdfjs = await loadPdfjs();
        task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
        const pdf = await task.promise;
        if (!gone) setDoc({ pdfjs, pdf });
      } catch {
        if (!gone) setFailed(true);
      }
    })();
    return () => {
      gone = true;
      void task?.destroy().catch(() => {});
    };
  }, [file]);
  if (failed) return <p className="hint">{t("pvPdfFailed")}</p>;
  if (!doc) return <p className="hint">{t("pvLoading")}</p>;
  return (
    <div className="pv-pages">
      {Array.from({ length: doc.pdf.numPages }, (_, i) => (
        <PdfPage
          key={i}
          pdfjs={doc.pdfjs}
          pdf={doc.pdf}
          num={i + 1}
          marks={marks}
          onMark={onMark}
        />
      ))}
    </div>
  );
}

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
  mark: Mark;
}

function PdfPage(props: {
  pdfjs: Pdfjs;
  pdf: PdfDoc;
  num: number;
  marks: Mark[];
  onMark: (m: Mark) => void;
}) {
  const { pdfjs, pdf, num, marks } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<{
    p: Awaited<ReturnType<PdfDoc["getPage"]>>;
    vp: ReturnType<Awaited<ReturnType<PdfDoc["getPage"]>>["getViewport"]>;
  } | null>(null);
  const [rects, setRects] = useState<Rect[]>([]);

  useEffect(() => {
    let gone = false;
    let textLayer: InstanceType<Pdfjs["TextLayer"]> | null = null;
    void (async () => {
      const p = await pdf.getPage(num);
      const el = canvas.current;
      if (gone || !el) return;
      const width = el.parentElement?.clientWidth || 600;
      const vp = p.getViewport({ scale: width / p.getViewport({ scale: 1 }).width });
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      el.width = Math.floor(vp.width * dpr);
      el.height = Math.floor(vp.height * dpr);
      el.style.height = `${Math.floor(vp.height)}px`;
      await p.render({
        canvas: el,
        viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      }).promise;
      if (gone || !layer.current) return;
      setPage({ p, vp });
      // A real text layer over the picture, so a selection on the page is a
      // selection of its text.
      layer.current.style.setProperty("--scale-factor", String(vp.scale));
      textLayer = new pdfjs.TextLayer({
        textContentSource: p.streamTextContent(),
        container: layer.current,
        viewport: vp,
      });
      layer.current.style.width = `${vp.width}px`;
      layer.current.style.height = `${Math.floor(vp.height)}px`;
      await textLayer.render().catch(() => {});
    })().catch(() => {});
    return () => {
      gone = true;
      textLayer?.cancel();
      if (layer.current) layer.current.textContent = "";
    };
  }, [pdfjs, pdf, num]);

  useEffect(() => {
    if (!page) return;
    let gone = false;
    void pageRects(pdfjs, page.p, page.vp, marks).then((r) => !gone && setRects(r));
    return () => {
      gone = true;
    };
  }, [pdfjs, page, marks]);

  return (
    <div className="pv-page">
      <canvas ref={canvas} aria-label={t("pvPage", { n: num })} />
      <div ref={layer} className="pv-textlayer" />
      {rects.map((r, i) => (
        <button
          key={i}
          type="button"
          className={`pv-mark ${r.mark.state}`}
          title={markTitle(r.mark)}
          style={{ left: r.left, top: r.top, width: r.width, height: r.height }}
          onClick={() => props.onMark(r.mark)}
        />
      ))}
    </div>
  );
}

/** Rectangles for every mark on a page, from the positions of its text items.
 *  A value split across items is matched on the joined page text and drawn
 *  per item; a partial item is placed proportionally by character count. */
async function pageRects(
  pdfjs: Pdfjs,
  page: Awaited<ReturnType<PdfDoc["getPage"]>>,
  vp: ReturnType<Awaited<ReturnType<PdfDoc["getPage"]>>["getViewport"]>,
  marks: Mark[],
): Promise<Rect[]> {
  const re = markRegex(marks);
  if (!re) return [];
  const named = marks.filter((m) => m.value.trim());
  type Item = { str: string; transform: number[]; width: number };
  const items = ((await page.getTextContent()).items as Item[]).filter(
    (it) => typeof it.str === "string",
  );
  let text = "";
  const owner: Array<{ item: number; offset: number }> = [];
  items.forEach((it, idx) => {
    if (text) {
      text += " ";
      owner.push({ item: -1, offset: 0 });
    }
    for (let c = 0; c < it.str.length; c++) owner.push({ item: idx, offset: c });
    text += it.str;
  });
  const out: Rect[] = [];
  for (const m of text.matchAll(re)) {
    const mark = named[m.slice(1).findIndex((g) => g !== undefined)];
    if (!mark) continue;
    const start = m.index ?? 0;
    const perItem = new Map<number, { from: number; to: number }>();
    for (let i = start; i < start + m[0].length; i++) {
      const o = owner[i];
      if (!o || o.item < 0) continue;
      const cur = perItem.get(o.item);
      if (!cur) perItem.set(o.item, { from: o.offset, to: o.offset + 1 });
      else cur.to = o.offset + 1;
    }
    for (const [idx, part] of perItem) {
      const it = items[idx];
      if (!it.str.length || !it.width) continue;
      const tx = pdfjs.Util.transform(vp.transform, it.transform);
      const h = Math.hypot(tx[2], tx[3]);
      const w = it.width * vp.scale;
      out.push({
        left: tx[4] + (part.from / it.str.length) * w - 1,
        top: tx[5] - h - 1,
        width: ((part.to - part.from) / it.str.length) * w + 2,
        height: h * 1.2 + 2,
        mark,
      });
    }
  }
  return out;
}
