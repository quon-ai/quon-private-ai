/**
 * Put redacted text into the site's own composer, check it arrived unchanged,
 * and press the site's own send button. Attach a redacted file to the site's
 * own file input.
 */

import type { SiteAdapter } from "./sites/types";
import { markOurs, norm, withBypass } from "./guards";

declare const __QUON_TEST__: boolean;
declare const __QUON_PROBE__: boolean;
/** Why a send failed, in lengths and flags only: never the text itself. */
const why = (step: string, o: Record<string, unknown>) => {
  if (__QUON_TEST__ || __QUON_PROBE__) console.debug("[quon] insert", step, JSON.stringify(o));
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(
  fn: () => T | null | undefined | false,
  timeoutMs: number,
  stepMs = 50,
): Promise<T | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
}

function clearEditor(el: HTMLElement) {
  el.focus();
  const sel = window.getSelection();
  sel?.selectAllChildren(el);
  document.execCommand("delete");
}

/** ProseMirror and most rich editors parse a paste into paragraphs properly. */
function pasteInto(el: HTMLElement, text: string) {
  const dt = new DataTransfer();
  dt.setData("text/plain", text);
  const ev = markOurs(
    new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
  );
  el.dispatchEvent(ev);
}

function setTextarea(el: HTMLTextAreaElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(el, text);
  el.dispatchEvent(markOurs(new Event("input", { bubbles: true })));
}

export type InsertResult =
  { ok: true } | { ok: false; reason: "no-composer" | "mismatch" | "no-send" | "not-sent" };

export async function insertAndSend(
  site: SiteAdapter,
  text: string,
  setExpected: (t: string | null) => void,
): Promise<InsertResult> {
  const composer = site.composer();
  if (!composer) return { ok: false, reason: "no-composer" };

  setExpected(text);
  const read = () =>
    composer instanceof HTMLTextAreaElement ? composer.value : composer.innerText;
  // Attached documents: the site may keep its send button disabled while it
  // processes them, and a send with files only empties no text. Only the
  // thumbnails this script attached count: the sent messages show thumbnails too.
  const files = [...attached];
  const names = [...attachedNames];
  const withFiles = files.length > 0;

  const inserted = await withBypass(async () => {
    if (!text) {
      if (composer instanceof HTMLTextAreaElement) setTextarea(composer, "");
      else clearEditor(composer);
    } else if (composer instanceof HTMLTextAreaElement) {
      setTextarea(composer, text);
    } else {
      const matches = () => norm(read()) === norm(text);
      clearEditor(composer);
      pasteInto(composer, text);
      // chatgpt.com takes the paste event at once and inserts the text a
      // moment later, so wait for it before deciding it was ignored.
      if (!(await waitFor(matches, 600, 20))) {
        // Some editors ignore a synthetic paste; insertText is the fallback.
        clearEditor(composer);
        document.execCommand("insertText", false, text);
        await waitFor(matches, 300, 20);
      }
      // A paste that arrives after the fallback would add the text twice.
      await sleep(80);
      if (!matches()) {
        clearEditor(composer);
        document.execCommand("insertText", false, text);
      }
    }
    await sleep(30);
    return norm(read()) === norm(text);
  });

  if (!inserted) {
    why("mismatch", {
      want: norm(text).length,
      got: norm(read()).length,
      files: files.length,
      names: names.length,
      focused: document.activeElement === composer,
    });
    await withBypass(() => clearEditor(composer));
    setExpected(null);
    return { ok: false, reason: "mismatch" };
  }

  const button = await waitFor(
    () => {
      const b = site.sendButton();
      return b && !b.disabled && b.getAttribute("aria-disabled") !== "true" ? b : null;
    },
    withFiles ? 20_000 : 2000,
  );
  if (!button) {
    const b = site.sendButton();
    why("no-send", {
      button: Boolean(b),
      disabled: b?.disabled,
      ariaDisabled: b?.getAttribute("aria-disabled"),
      files: files.length,
      names: names.length,
      text: norm(read()).length,
    });
    await withBypass(() => clearEditor(composer));
    setExpected(null);
    return { ok: false, reason: "no-send" };
  }
  button.click();

  // Sent means the site emptied its composer and took the attached files out of it.
  const emptied = await waitFor(
    () =>
      !norm(site.composer()?.innerText ?? site.composer()?.textContent ?? "") &&
      files.every((f) => !f.isConnected) &&
      names.every((n) => !nameInBox(site, n)),
    withFiles ? 8000 : 4000,
  );
  setExpected(null);
  if (emptied) {
    attached.clear();
    attachedNames.clear();
  }
  if (!emptied) {
    why("not-sent", {
      text: norm(site.composer()?.innerText ?? "").length,
      filesLeft: files.filter((f) => f.isConnected).length,
      namesLeft: names.filter((n) => nameInBox(site, n)).length,
    });
  }
  return emptied ? { ok: true } : { ok: false, reason: "not-sent" };
}

/** Thumbnails of the files this script put into the composer, not yet sent. */
const attached = new Set<Element>();
/** Files attached on a site whose tiles have no marker, followed by name. */
const attachedNames = new Set<string>();

export async function attachFile(
  site: SiteAdapter,
  name: string,
  content: string,
): Promise<boolean> {
  const input = site.fileInput();
  if (!input) return false;
  const before = new Set(site.attachments());
  const beforeName = nameInBox(site, name);
  const file = new File([content], name, { type: "text/markdown", lastModified: Date.now() });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(markOurs(new Event("input", { bubbles: true })));
  input.dispatchEvent(markOurs(new Event("change", { bubbles: true })));
  const fresh = await waitFor(() => {
    const now = site.attachments().filter((t) => !before.has(t));
    if (now.length) return now;
    return !beforeName && nameInBox(site, name) ? "name" : null;
  }, 4000);
  if (fresh === "name") attachedNames.add(name);
  else for (const t of fresh ?? []) attached.add(t);
  return Boolean(fresh);
}

/**
 * Whether the composer box shows this file name outside the editor: the file's
 * tile, on sites whose tiles carry no marker. Sent messages show the same
 * name, but outside the box, so they never count.
 */
function nameInBox(site: SiteAdapter, name: string): boolean {
  const box = site.composerBox();
  const editor = site.composer();
  if (!box) return false;
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.textContent?.includes(name) && !editor?.contains(n)) return true;
  }
  return false;
}
