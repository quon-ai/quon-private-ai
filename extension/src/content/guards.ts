/**
 * Keep raw text and original files out of the page.
 *
 * Every listener sits on `window` in the capture phase and is registered at
 * document_start, so it runs before any listener of the page. None of this
 * depends on a site selector, or on where in the page an element sits:
 *
 * - typing into an editable element of the page is blocked and focus moves to
 *   the QUON frame;
 * - text pasted or dropped from outside goes to the QUON frame whatever it
 *   lands on, a single-line field excepted;
 * - every file that enters through an input, a drop or a paste is taken away
 *   before the page sees it, the input is cleared in the same tick, and the
 *   file goes to the QUON frame;
 * - our own synthetic events (insertion, the redacted attachment) are marked
 *   and let through.
 *
 * At `window` an event from inside a shadow root names the host as its target,
 * and `change` does not leave the root at all. The guards therefore decide on
 * realTarget(), and file inputs are also watched on the element itself.
 */

const ours = new WeakSet<Event>();
let bypass = 0;

/** Mark an event we dispatch so the guards let it through. */
export function markOurs<E extends Event>(ev: E): E {
  ours.add(ev);
  return ev;
}

/** Run `fn` with the text guards off (our own insertion into the composer). */
export async function withBypass<T>(fn: () => Promise<T> | T): Promise<T> {
  bypass++;
  try {
    return await fn();
  } finally {
    bypass--;
  }
}

function isEditable(t: EventTarget | null): t is HTMLElement {
  if (!(t instanceof HTMLElement)) return false;
  if (t instanceof HTMLTextAreaElement) return true;
  if (t.isContentEditable) return true;
  return false;
}

/** Search and rename fields: one line, not where a message is written. */
function isSingleLine(t: EventTarget | null): boolean {
  return t instanceof HTMLInputElement && t.type !== "file";
}

/** The shadow root of an element, closed ones included. */
function shadowOf(el: Element): ShadowRoot | null {
  try {
    if (typeof chrome !== "undefined" && chrome.dom?.openOrClosedShadowRoot)
      return chrome.dom.openOrClosedShadowRoot(el as HTMLElement) ?? null;
  } catch {
    // not an element chrome.dom accepts
  }
  return el.shadowRoot;
}

/**
 * The element an event is about. composedPath() looks into open shadow roots;
 * a closed root shows only its host, so from there the focused element inside
 * is taken: that is where a key or a paste goes. A drop lands where the
 * pointer is, not where the focus is, so for it the host is the answer.
 */
export function realTarget(e: Event, followFocus = true): EventTarget | null {
  let t: EventTarget | null = e.composedPath()[0] ?? e.target;
  while (followFocus && t instanceof Element) {
    const inner: Element | null | undefined = shadowOf(t)?.activeElement;
    if (!inner) break;
    t = inner;
  }
  return t;
}

/** Every file input below a root, through nested shadow roots. */
function fileInputsIn(root: ParentNode): HTMLInputElement[] {
  const out = [...root.querySelectorAll<HTMLInputElement>('input[type="file"]')];
  for (const el of root.querySelectorAll("*")) {
    const inner = shadowOf(el);
    if (inner) out.push(...fileInputsIn(inner));
  }
  return out;
}

/** The file inputs an event at `window` can be about. */
function fileInputsAt(e: Event): HTMLInputElement[] {
  const t = e.composedPath()[0] ?? e.target;
  if (t instanceof HTMLInputElement) return t.type === "file" ? [t] : [];
  if (!(t instanceof Element)) return [];
  const root = shadowOf(t);
  return root ? fileInputsIn(root) : [];
}

/** Text-producing keys; shortcuts (Cmd+K, Escape, arrows) stay with the page. */
function producesText(e: KeyboardEvent): boolean {
  // Cmd/Ctrl+V is not cancelled here: the paste event that follows carries
  // the text, and the paste guard sends it to the QUON frame.
  if (e.metaKey || e.ctrlKey) return false;
  return (
    e.key.length === 1 ||
    e.key === "Enter" ||
    e.key === "Backspace" ||
    e.key === "Delete" ||
    e.key === "Process"
  );
}

export interface GuardHooks {
  isOwnFrame(el: Element): boolean;
  onFiles(files: File[]): void;
  onTextIntoPage(text: string | null): void;
  /** Manual mode: the user pastes the redacted text we copied, and sends it. */
  allow(e: Event): boolean;
}

export function installGuards(hooks: GuardHooks) {
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  const own = (t: EventTarget | null) => t instanceof Element && hooks.isOwnFrame(t);

  const textGuard = (e: Event) => {
    if (bypass || ours.has(e) || !e.isTrusted) return;
    const t = realTarget(e);
    if (!isEditable(t) || own(t)) return;
    if (e instanceof KeyboardEvent && !producesText(e)) return;
    if (hooks.allow(e)) return;
    stop(e);
    hooks.onTextIntoPage(e instanceof KeyboardEvent && e.key.length === 1 ? e.key : null);
  };
  for (const type of ["keydown", "keypress", "beforeinput", "cut", "compositionstart"]) {
    window.addEventListener(type, textGuard, true);
  }

  // A page can listen for paste on the whole document, so the target says
  // nothing about who reads the clipboard. Files are taken from any paste,
  // text from any but one into a single-line field.
  window.addEventListener(
    "paste",
    (e) => {
      if (bypass || ours.has(e)) return;
      const t = realTarget(e);
      if (own(t)) return;
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length) {
        stop(e);
        return hooks.onFiles(files);
      }
      if (!e.isTrusted || isSingleLine(t) || hooks.allow(e)) return;
      stop(e);
      hooks.onTextIntoPage(e.clipboardData?.getData("text/plain") ?? "");
    },
    true,
  );

  // The site's editor may keep the focus: the guards above take every key,
  // paste and drop that reaches it, and the tripwire covers the rest. Taking
  // the focus away from it broke chatgpt.com's "+" menu, which closes when the
  // focus leaves the editor, and the site takes it straight back anyway.

  // Files: anything with files is taken, whatever the target, before the page
  // reads `input.files`. Untrusted events count too: a page can re-dispatch.
  const take = (e: Event, inputs: HTMLInputElement[]) => {
    const files: File[] = [];
    for (const input of inputs) {
      files.push(...(input.files ?? []));
      // Cleared in the same tick: the `change` that follows inside a shadow
      // root never reaches `window`, and it must find the input empty.
      if (input.files?.length) input.value = "";
    }
    if (!files.length) return;
    stop(e);
    hooks.onFiles(files);
  };
  const fileGuard = (e: Event) => {
    // Typing in an editor raises InputEvents; a file input raises a plain Event.
    if (ours.has(e) || e instanceof InputEvent) return;
    take(e, fileInputsAt(e));
  };
  window.addEventListener("input", fileGuard, true);
  window.addEventListener("change", fileGuard, true);

  // A page may take an input out of the document once its picker is open; its
  // events then reach nothing but the input. Every file input that is clicked
  // is therefore watched on the element as well. Capture listeners on the
  // target run before the page's own.
  const watched = new WeakSet<HTMLInputElement>();
  window.addEventListener(
    "click",
    (e) => {
      for (const input of fileInputsAt(e)) {
        if (watched.has(input)) continue;
        watched.add(input);
        const direct = (ev: Event) => {
          if (!ours.has(ev)) take(ev, [input]);
        };
        input.addEventListener("input", direct, true);
        input.addEventListener("change", direct, true);
      }
    },
    true,
  );

  // A drag that started in this page moves the page's own content (reordering
  // a list); what is dragged in from outside is the user's.
  let fromPage = false;
  window.addEventListener("dragstart", (e) => void (fromPage = e.isTrusted), true);
  window.addEventListener("dragend", () => void (fromPage = false), true);

  window.addEventListener(
    "drop",
    (e) => {
      const internal = fromPage;
      fromPage = false;
      if (ours.has(e)) return;
      const dt = e.dataTransfer;
      if (!dt) return;
      const files = [...dt.files];
      if (files.length) {
        stop(e);
        return hooks.onFiles(files);
      }
      const text = dt.getData("text/plain");
      if (!text) return;
      const t = realTarget(e, false);
      if (own(t) || isSingleLine(t)) return;
      if (internal && !isEditable(t)) return;
      stop(e);
      hooks.onTextIntoPage(text);
    },
    true,
  );

  // A file dragged over the page must not open in the tab when dropped
  // outside a drop zone; dragover has to be cancelled for drop to fire.
  window.addEventListener(
    "dragover",
    (e) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    },
    true,
  );
}

/**
 * Tripwire: text reached the page's composer by a path no event guard can
 * cancel (IME composition, dictation, autofill, another extension). The caller
 * clears it and withdraws the tab's network permission.
 */
export function watchComposer(
  getComposer: () => HTMLElement | null,
  expected: () => string | null,
  onForeignText: () => void,
): () => void {
  let observed: HTMLElement | null = null;
  const check = () => {
    if (bypass) return;
    const c = getComposer();
    if (!c) return;
    if (!hasForeignText(c, expected())) return;
    onForeignText();
  };
  const mo = new MutationObserver(check);
  const attach = () => {
    const c = getComposer();
    if (c && c !== observed) {
      mo.disconnect();
      mo.observe(c, { childList: true, subtree: true, characterData: true });
      observed = c;
      // Text may have arrived before we were watching.
      check();
    }
  };
  const timer = setInterval(attach, 100);
  attach();
  return () => {
    clearInterval(timer);
    mo.disconnect();
  };
}

/** The composer holds text that we did not put there. */
export function hasForeignText(composer: HTMLElement, expected: string | null): boolean {
  const text = norm(composer.innerText || composer.textContent || "");
  if (!text) return false;
  return expected === null || text !== norm(expected);
}

export function norm(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}
