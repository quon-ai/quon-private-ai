import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { OutSpan } from "@/lib/redaction-core";

import { t, typeLabel, type MessageKey } from "../shared/i18n";
import type { RedactedText, RedactFailure, StatusInfo, ToFrame } from "../shared/protocol";
import { documentBlock, namesDegraded } from "../shared/release";
import { awaitPage, onPage, onWorker, redact, toPage, toWorker } from "./bridge";
import { EMPTY_SELECTION, type Selection } from "./marks";
import { loadExtractor } from "./pdfSetup";
import { Preview } from "./Preview";

type Phase = "idle" | "redacting" | "review" | "sending";

interface Notice {
  tone: "error" | "info";
  text: string;
  /** Redacted text the user can copy and paste by hand (manual mode). */
  manual?: string;
}

interface Review {
  result: RedactedText;
  sel: Selection;
  degraded: boolean;
}

/** A document is redacted as soon as it arrives and attached when the message
 *  is sent; until then the user can look at it and change what is redacted. */
interface DocCard {
  id: string;
  label: string;
  state: "reading" | "redacting" | "ready" | "attaching" | "attached" | "error";
  detail?: string;
  progress?: { done: number; total: number };
  counts?: Record<string, number>;
  tables?: number;
  file: File;
  format?: string;
  markdown?: string;
  result?: RedactedText;
  sel: Selection;
  busy?: boolean;
  notice?: string | null;
  /** The failure may pass: detection was not complete, the file itself is fine. */
  retry?: boolean;
}

type Panel = { kind: "message" } | { kind: "doc"; id: string } | null;

const releasedKeys = (sel: Selection) => sel.released.map((r) => r.key);

const ERROR_TEXT: Record<RedactFailure["error"], MessageKey> = {
  unconfigured: "errUnconfigured",
  unreachable: "errUnreachable",
  timeout: "errTimeout",
  unauthorized: "errUnauthorized",
  "too-large": "errTooLarge",
  "rate-limited": "errRateLimited",
  server: "errServer",
  "not-ready": "errNotReady",
  degraded: "errDegraded",
  integrity: "errIntegrity",
  survivor: "errSurvivor",
  unguarded: "errUnguarded",
};

/** Why the tab lost its permission to send. */
const BLOCKED_TEXT: Record<string, MessageKey> = {
  "foreign-text": "foreignText",
  "file-picker": "pickerRefused",
};

/** Why a document was refused for incomplete detection (documentBlock's reasons). */
const DOC_DEGRADED: Record<string, MessageKey> = {
  "names-off": "docErrNamesOff",
  names: "docErrNames",
  fallback: "docErrDegraded",
};

const DOC_ERROR: Record<string, MessageKey> = {
  password: "docErrPassword",
  scanned: "docErrScanned",
  unsupported: "docErrUnsupported",
  spreadsheet: "docErrSpreadsheet",
  image: "docErrImage",
  unreadable: "docErrUnreadable",
  empty: "docErrEmpty",
};

const total = (c: Record<string, number> | undefined) =>
  Object.values(c ?? {}).reduce((a, b) => a + b, 0);

function countsLine(c: Record<string, number> | undefined): string {
  return Object.entries(c ?? {})
    .sort((a, b) => b[1] - a[1])
    .map(([type, n]) => `${typeLabel(type)} ${n}`)
    .join(" · ");
}

function uniqueSpans(spans: OutSpan[]): OutSpan[] {
  const seen = new Map<string, OutSpan>();
  for (const s of spans) if (!seen.has(s.key)) seen.set(s.key, s);
  return [...seen.values()];
}

export function App() {
  const [status, setStatus] = useState<StatusInfo | null>(null);
  const [guarded, setGuarded] = useState(true);
  /** Why the tab's permission to send was withdrawn; the bar offers to resume. */
  const [held, setHeld] = useState<string | null>(null);
  const heldRef = useRef<string | null>(null);
  const [draft, setDraft] = useState("");
  const [pre, setPre] = useState<{ text: string; count: number } | null>(null);
  const [phase, setPhaseState] = useState<Phase>("idle");
  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [last, setLast] = useState<{ spans: OutSpan[]; count: number; open: boolean } | null>(null);
  const [docs, setDocs] = useState<DocCard[]>([]);
  const docsRef = useRef(docs);
  docsRef.current = docs;
  const [panel, setPanel] = useState<Panel>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const phaseRef = useRef<Phase>("idle");
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const docSeq = useRef(0);
  const docChain = useRef<Promise<void>>(Promise.resolve());

  // --- worker ------------------------------------------------------------
  useEffect(() => {
    const off = onWorker((ev) => {
      if (ev.kind === "status") setStatus(ev.status);
      else if (ev.kind === "guard") {
        setGuarded(ev.guarded);
        const why = !ev.guarded && ev.reason && ev.reason in BLOCKED_TEXT ? ev.reason : null;
        // The worker repeats the state with every status answer; say it once.
        if (why && heldRef.current !== why)
          setNotice({ tone: "error", text: t(BLOCKED_TEXT[why]) });
        heldRef.current = why;
        setHeld(why);
      } else if (ev.kind === "prescrub" && ev.text === draftRef.current)
        setPre({ text: ev.text, count: ev.count });
    });
    toWorker({ kind: "status" });
    const timer = setInterval(() => toWorker({ kind: "status" }), 30_000);
    toPage({ kind: "ready" });
    return () => {
      off();
      clearInterval(timer);
    };
  }, []);

  // --- height ------------------------------------------------------------
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() =>
      toPage({ kind: "height", px: Math.ceil(document.body.scrollHeight) }),
    );
    ro.observe(document.body);
    return () => ro.disconnect();
  }, []);

  // --- panel -------------------------------------------------------------
  useEffect(() => {
    toPage({ kind: "layout", mode: panel ? "panel" : "dock" });
    if (!panel) requestAnimationFrame(() => textarea.current?.focus());
  }, [panel]);

  // --- auto-grow ---------------------------------------------------------
  useLayoutEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  }, [draft]);

  // --- pre-scrub while typing --------------------------------------------
  useEffect(() => {
    if (draft.trim().length < 12) {
      setPre(null);
      return;
    }
    // Only while idle: once a send has started, a pre-scrub of the same draft
    // would queue behind it and hold the key's single server slot.
    const timer = setTimeout(() => {
      if (phaseRef.current === "idle") toWorker({ kind: "prescrub", text: draft });
    }, 900);
    return () => clearTimeout(timer);
  }, [draft]);

  // --- documents ---------------------------------------------------------
  const updateDoc = useCallback((id: string, patch: Partial<DocCard>) => {
    setDocs((ds) => ds.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  }, []);

  const processFile = useCallback(
    async (file: File, card: DocCard) => {
      let markdown: string;
      let tables = 0;
      let format = "text";
      try {
        const extractStructured = await loadExtractor();
        const r = await extractStructured(file, (done, totalPages) =>
          updateDoc(card.id, { progress: { done, total: totalPages } }),
        );
        markdown = r.markdown;
        format = r.format;
        tables = r.pages.reduce((n, p) => n + p.tables, 0);
      } catch (e) {
        const kind = (e as { kind?: string }).kind ?? "unreadable";
        updateDoc(card.id, { state: "error", detail: t(DOC_ERROR[kind] ?? "docErrUnreadable") });
        return;
      }
      updateDoc(card.id, { state: "redacting", progress: undefined, tables, format, markdown });
      const r = await redact(markdown, "document", {
        onProgress: (done, totalPieces) =>
          updateDoc(card.id, { progress: { done, total: totalPieces } }),
      });
      if (r.kind === "failed") {
        const degraded = r.failure.error === "degraded";
        // The file is fine in both cases; detection was not ready for it.
        const retry = degraded || r.failure.error === "not-ready";
        const key = degraded
          ? (DOC_DEGRADED[r.failure.detail ?? ""] ?? "docErrDegraded")
          : ERROR_TEXT[r.failure.error];
        updateDoc(card.id, { state: "error", detail: t(key), retry });
        return;
      }
      updateDoc(card.id, {
        state: "ready",
        progress: undefined,
        counts: r.result.countsByType,
        result: r.result,
      });
    },
    [updateDoc],
  );

  /** Redact a document again with the user's changes from the preview. */
  const redoDoc = useCallback(
    async (id: string, sel: Selection) => {
      const card = docsRef.current.find((d) => d.id === id);
      if (!card?.markdown || card.state !== "ready") return;
      updateDoc(id, { sel, busy: true, notice: null });
      const r = await redact(card.markdown, "document", {
        released: releasedKeys(sel),
        alwaysRedact: sel.alwaysRedact,
      });
      if (r.kind === "failed")
        return updateDoc(id, { busy: false, notice: t(ERROR_TEXT[r.failure.error]) });
      updateDoc(id, { busy: false, result: r.result, counts: r.result.countsByType });
    },
    [updateDoc],
  );

  const addFiles = useCallback(
    (files: File[]) => {
      for (const file of files) {
        const card: DocCard = {
          id: crypto.randomUUID(),
          label: t("docName", { n: ++docSeq.current }),
          state: "reading",
          file,
          sel: EMPTY_SELECTION,
        };
        setDocs((ds) => [...ds, card]);
        docChain.current = docChain.current.then(() => processFile(file, card));
      }
    },
    [processFile],
  );

  const retryDoc = useCallback(
    (id: string) => {
      const card = docsRef.current.find((d) => d.id === id);
      if (!card || card.state !== "error" || !card.retry) return;
      updateDoc(id, { state: "reading", detail: undefined, retry: false, progress: undefined });
      docChain.current = docChain.current.then(() => processFile(card.file, card));
    },
    [processFile, updateDoc],
  );

  // --- page --------------------------------------------------------------
  useEffect(
    () =>
      onPage((msg: ToFrame) => {
        if (msg.kind === "files") addFiles(msg.files);
        else if (msg.kind === "focus") textarea.current?.focus();
        else if (msg.kind === "paste") {
          const el = textarea.current;
          if (!el) return;
          const start = el.selectionStart ?? el.value.length;
          const end = el.selectionEnd ?? start;
          const next = el.value.slice(0, start) + msg.text + el.value.slice(end);
          setDraft(next);
          requestAnimationFrame(() => {
            el.focus();
            el.setSelectionRange(start + msg.text.length, start + msg.text.length);
          });
        } else if (msg.kind === "blocked")
          setNotice({ tone: "error", text: t(BLOCKED_TEXT[msg.reason] ?? "foreignText") });
      }),
    [addFiles],
  );

  // --- sending -----------------------------------------------------------
  const docsBusy = docs.some(
    (d) => d.state === "reading" || d.state === "redacting" || d.state === "attaching" || d.busy,
  );
  const docsPending = docs.some((d) => d.state === "ready" || d.state === "attached");

  const deliver = useCallback(
    async (result: RedactedText | null) => {
      // The worker refuses such a document before it gets here; this is the
      // second check, at the last point before anything is attached.
      const unsafe = docsRef.current.filter(
        (x) => x.state === "ready" && documentBlock(x.result, null),
      );
      if (unsafe.length) {
        for (const d of unsafe)
          updateDoc(d.id, { state: "error", detail: t("docErrDegraded"), retry: true });
        setPhase("idle");
        return setNotice({ tone: "error", text: t("errAttach") });
      }
      setPhase("sending");
      setPanel(null);
      // Documents go first, so the message is sent with them.
      for (const d of docsRef.current.filter((x) => x.state === "ready" && x.result)) {
        updateDoc(d.id, { state: "attaching" });
        // The original name may carry a name or a date; the copy gets a neutral one.
        const name = `${d.label} (${(d.format ?? "text").toUpperCase()}).md`;
        toPage({ kind: "attach", name, content: d.result!.text, fileId: d.id });
        const att = await awaitPage("attached", (m) => m.fileId === d.id, 8000);
        if (!att?.ok) {
          updateDoc(d.id, { state: "error", detail: t("docAttachFailed") });
          setPhase("idle");
          return setNotice({ tone: "error", text: t("errAttach") });
        }
        updateDoc(d.id, { state: "attached" });
      }
      const reqId = crypto.randomUUID();
      toPage({ kind: "send", text: result?.text ?? "", reqId });
      const ans = await awaitPage("sent", (m) => m.reqId === reqId, 30_000);
      setPhase("idle");
      if (ans?.ok) {
        const sentDocs = docsRef.current.filter((d) => d.state === "attached");
        const spans = [...(result?.spans ?? []), ...sentDocs.flatMap((d) => d.result?.spans ?? [])];
        const count =
          total(result?.countsByType) + sentDocs.reduce((n, d) => n + total(d.counts), 0);
        setDraft("");
        setPre(null);
        setReview(null);
        setNotice(null);
        setDocs((ds) => ds.filter((d) => d.state === "error"));
        setLast({ spans, count, open: false });
        return;
      }
      if (ans?.reason === "busy") return setNotice({ tone: "error", text: t("errBusy") });
      if (ans?.reason === "unguarded") return setNotice({ tone: "error", text: t("errUnguarded") });
      if (!result) return setNotice({ tone: "error", text: t("errSendDocs") });
      setNotice({ tone: "error", text: t("errInsert"), manual: result.text });
    },
    [updateDoc, setPhase],
  );

  const run = useCallback(
    async (opts: { sel?: Selection; confirmed?: boolean } = {}) => {
      if (phase === "redacting" || phase === "sending") return;
      if (docsBusy) return setNotice({ tone: "info", text: t("docWait") });
      if (!draft.trim() && !docsPending) return;
      if (!guarded) return setNotice({ tone: "error", text: t("errUnguarded") });
      setNotice(null);
      if (!draft.trim()) return deliver(null);
      const sel = opts.sel ?? EMPTY_SELECTION;
      setPhase("redacting");
      setProgress(null);
      const r = await redact(draft, "message", {
        released: releasedKeys(sel),
        alwaysRedact: sel.alwaysRedact,
        onProgress: (done, totalPieces) => setProgress({ done, total: totalPieces }),
      });
      if (r.kind === "failed") {
        setPhase(review ? "review" : "idle");
        return setNotice({ tone: "error", text: t(ERROR_TEXT[r.failure.error]) });
      }
      const degraded = r.result.degraded || r.result.fallbackMode || namesDegraded(status);
      if (!opts.confirmed && (degraded || status?.settings.alwaysReview)) {
        setReview({ result: r.result, sel, degraded });
        setPhase("review");
        setPanel({ kind: "message" });
        return;
      }
      if (opts.confirmed && review) {
        // Re-redaction for a changed review: show it again instead of sending.
        setReview({ ...review, result: r.result, sel });
        setPhase("review");
        return;
      }
      await deliver(r.result);
    },
    [phase, docsBusy, docsPending, draft, guarded, status, review, deliver, setPhase],
  );

  const openReview = useCallback(async () => {
    if (!draft.trim()) return;
    setPhase("redacting");
    const r = await redact(draft, "message");
    if (r.kind === "failed") {
      setPhase("idle");
      return setNotice({ tone: "error", text: t(ERROR_TEXT[r.failure.error]) });
    }
    setReview({
      result: r.result,
      sel: EMPTY_SELECTION,
      degraded: r.result.degraded || r.result.fallbackMode,
    });
    setPhase("review");
    setPanel({ kind: "message" });
  }, [draft, setPhase]);

  const closeReview = useCallback(() => {
    setReview(null);
    setPhase("idle");
    setPanel(null);
  }, [setPhase]);

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (phase === "review" && review) void deliver(review.result);
      else void run();
    }
  };

  const copyManual = async (text: string) => {
    await navigator.clipboard.writeText(text);
    toPage({ kind: "manual-copy", text });
    setNotice({ tone: "info", text: t("copied") });
  };

  // --- render ------------------------------------------------------------
  const blockedState =
    status && ["unconfigured", "unreachable", "disabled", "unauthorized"].includes(status.state);
  const notReady = status?.state === "degraded" && status.detail === "not-ready";
  const canSend =
    guarded && !blockedState && !notReady && phase !== "redacting" && phase !== "sending";

  if (panel?.kind === "message" && review) {
    return (
      <Preview
        title={t("pvMsgTitle")}
        result={review.result}
        sel={review.sel}
        busy={phase === "redacting"}
        notice={notice?.tone === "error" ? notice.text : null}
        onChange={(sel) => void run({ sel, confirmed: true })}
        onClose={closeReview}
        footer={
          <>
            {review.degraded && <p className="warn">{t("reviewDegraded")}</p>}
            <button type="button" className="secondary" onClick={closeReview}>
              {t("cancel")}
            </button>
            <button
              type="button"
              className="primary"
              disabled={!canSend || phase !== "review"}
              onClick={() => void deliver(review.result)}
            >
              {t("sendReviewed")}
            </button>
          </>
        }
      />
    );
  }
  const shown = panel?.kind === "doc" ? docs.find((d) => d.id === panel.id) : undefined;
  if (shown?.result) {
    return (
      <Preview
        title={t("pvDocTitle", { doc: shown.label })}
        result={shown.result}
        sel={shown.sel}
        busy={Boolean(shown.busy)}
        pdf={shown.format === "pdf" ? shown.file : undefined}
        notice={shown.notice}
        onChange={(sel) => void redoDoc(shown.id, sel)}
        onClose={() => setPanel(null)}
        footer={
          <button type="button" className="primary" onClick={() => setPanel(null)}>
            {t("pvDone")}
          </button>
        }
      />
    );
  }

  return (
    <div className="quon">
      {notice && (
        <div
          className={`notice ${notice.tone}`}
          role={notice.tone === "error" ? "alert" : "status"}
        >
          <span>{notice.text}</span>
          {notice.manual && (
            <button type="button" className="link" onClick={() => void copyManual(notice.manual!)}>
              {t("copyRedacted")}
            </button>
          )}
        </div>
      )}

      {docs.length > 0 && (
        <ul className="docs">
          {docs.map((d) => (
            <li key={d.id} className={`doc ${d.state}`}>
              <strong>{d.label}</strong>
              <span>{docLine(d)}</span>
              {d.state === "ready" && (
                <button
                  type="button"
                  className="link"
                  onClick={() => setPanel({ kind: "doc", id: d.id })}
                >
                  {t("pvOpen")}
                </button>
              )}
              {d.state === "error" && d.retry && (
                <button type="button" className="link" onClick={() => retryDoc(d.id)}>
                  {t("docRetry")}
                </button>
              )}
              {(d.state === "error" || d.state === "ready") && (
                <button
                  type="button"
                  className="link"
                  onClick={() => setDocs((ds) => ds.filter((x) => x.id !== d.id))}
                >
                  {t("docRemove")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {last?.open && (
        <ul className="spans last">
          {uniqueSpans(last.spans).map((s) => (
            <li key={s.key}>
              <span className="type">{typeLabel(s.type)}</span>
              <span className="surface">{s.surface}</span>
              <span className="arrow">→</span>
              <code>{s.replacement}</code>
            </li>
          ))}
        </ul>
      )}

      <div className="composer">
        <textarea
          ref={textarea}
          rows={1}
          value={draft}
          placeholder={t("placeholder")}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            if (files.length) {
              e.preventDefault();
              addFiles(files);
            }
          }}
          onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
          onDrop={(e) => {
            const files = [...e.dataTransfer.files];
            if (files.length) {
              e.preventDefault();
              addFiles(files);
            }
          }}
          aria-label={t("placeholder")}
          autoFocus
        />
        <div className="bar">
          <StatusLine
            status={status}
            guarded={guarded}
            held={held !== null}
            onResume={() => {
              setNotice(null);
              toPage({ kind: "rearm" });
            }}
          />
          <span className="count" aria-live="polite">
            {phase === "redacting"
              ? progress && progress.total > 1
                ? t("redactingPieces", progress)
                : t("redacting")
              : phase === "sending"
                ? t("sending")
                : pre && pre.text === draft
                  ? pre.count === 0
                    ? t("nothingFound")
                    : pre.count === 1
                      ? t("willRedactOne")
                      : t("willRedact", { n: pre.count })
                  : last && !draft
                    ? last.count === 0
                      ? t("sentNone")
                      : last.count === 1
                        ? t("sentOne")
                        : t("sent", { n: last.count })
                    : ""}
            {last && !draft && phase === "idle" && last.count > 0 && (
              <button
                type="button"
                className="link"
                onClick={() => setLast({ ...last, open: !last.open })}
              >
                {last.open ? t("hide") : t("show")}
              </button>
            )}
          </span>
          {draft.trim() && phase === "idle" && (
            <button type="button" className="secondary" onClick={() => void openReview()}>
              {t("review")}
            </button>
          )}
          <button
            type="button"
            className="primary"
            disabled={!canSend || (!draft.trim() && !docsPending)}
            onClick={() =>
              phase === "review" && review ? void deliver(review.result) : void run()
            }
          >
            {phase === "sending" ? t("sending") : t("send")}
          </button>
        </div>
      </div>
    </div>
  );
}

function docLine(d: DocCard): string {
  if (d.state === "error") return d.detail ?? t("docNotAttached");
  if (d.state === "reading") return d.progress ? t("docReadingPages", d.progress) : t("docReading");
  if (d.state === "redacting")
    return d.progress && d.progress.total > 1
      ? t("redactingPieces", d.progress)
      : t("docRedacting");
  if (d.state === "attaching") return t("docAttaching");
  const n = total(d.counts);
  const head =
    d.state === "ready"
      ? n === 1
        ? t("docReadyOne")
        : n
          ? t("docReady", { n })
          : t("docReadyNone")
      : n
        ? t("docAttached", { n })
        : t("docAttachedNone");
  const parts = [head];
  if (n) parts.push(countsLine(d.counts));
  if (d.tables) parts.push(d.tables === 1 ? t("docTablesOne") : t("docTables", { n: d.tables }));
  return parts.join(" · ");
}

function StatusLine({
  status,
  guarded,
  held,
  onResume,
}: {
  status: StatusInfo | null;
  guarded: boolean;
  held: boolean;
  onResume: () => void;
}) {
  if (!status) return <span className="status" />;
  if (held)
    return (
      <span className="status bad">
        <i aria-hidden="true" />
        {t("statusHeld")}
        <button type="button" className="link" onClick={onResume}>
          {t("resume")}
        </button>
      </span>
    );
  let key: MessageKey = "statusOk";
  let tone = "ok";
  if (!guarded) [key, tone] = ["unguarded", "bad"];
  else if (status.state === "unconfigured") [key, tone] = ["statusUnconfigured", "bad"];
  else if (status.state === "unreachable") [key, tone] = ["statusUnreachable", "bad"];
  else if (status.state === "unauthorized") [key, tone] = ["statusUnauthorized", "bad"];
  else if (status.state === "disabled") [key, tone] = ["statusDisabled", "bad"];
  else if (status.state === "degraded")
    [key, tone] =
      status.detail === "names"
        ? ["statusNames", "warn"]
        : status.detail === "names-off"
          ? ["statusNamesOff", "warn"]
          : ["statusNotReady", "bad"];
  return (
    <span className={`status ${tone}`} title={status.serverOrigin}>
      <i aria-hidden="true" />
      {t(key)}
      {status.state === "unconfigured" && (
        <button type="button" className="link" onClick={() => chrome.runtime.openOptionsPage()}>
          {t("connect")}
        </button>
      )}
    </span>
  );
}
