/**
 * Show real values in the model's answers, on this device only.
 *
 * While an answer streams, its placeholders are only highlighted (a CSS
 * Highlight, which changes no DOM node the site's renderer owns). Once a text
 * node has been stable for a moment, the placeholder is cut out of it and a
 * <quon-v> element takes its place. The value sits in that element's closed
 * shadow root: page scripts cannot reach it through the element. The element
 * itself is empty and names the placeholder in an attribute, so
 * innerText/textContent of the message read neither value nor placeholder.
 *
 * Only placeholders this conversation's ledger issued are touched. A
 * placeholder the model made up stays as it is.
 */

import { PLACEHOLDER_RE } from "@/lib/redaction-core";

const STABLE_MS = 700;
const TAG = "quon-v";

type Lookup = (placeholders: string[]) => Promise<Record<string, string>>;

interface Options {
  root: () => Element | null;
  skip: (node: Node) => boolean;
  lookup: Lookup;
  inline: () => boolean;
}

export function startRehydration(opts: Options) {
  const highlight = typeof Highlight !== "undefined" && CSS.highlights ? new Highlight() : null;
  if (highlight) CSS.highlights.set("quon-placeholder", highlight);
  injectStyle();

  const pending = new Map<Text, number>();
  const known = new Map<string, string>();
  const unknown = new Set<string>();
  let timer: number | undefined;

  const scan = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node as Text;
      if (PLACEHOLDER_RE.test(t.data) && !opts.skip(t)) pending.set(t, Date.now());
      PLACEHOLDER_RE.lastIndex = 0;
      return;
    }
    if (!(node instanceof Element) || node.localName === TAG || opts.skip(node)) return;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) scan(n);
  };

  const mo = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "characterData") scan(r.target);
      for (const n of r.addedNodes) scan(n);
    }
    schedule();
  });

  const schedule = () => {
    if (timer === undefined) timer = window.setTimeout(flush, 150);
  };

  const flush = async () => {
    timer = undefined;
    const now = Date.now();
    const ready: Text[] = [];
    highlight?.clear();
    for (const [node, at] of pending) {
      if (!node.isConnected) {
        pending.delete(node);
        continue;
      }
      if (now - at >= STABLE_MS) ready.push(node);
      else if (highlight) for (const r of rangesOf(node)) highlight.add(r);
    }
    if (pending.size > ready.length) schedule();
    if (!ready.length) return;

    const wanted = new Set<string>();
    for (const n of ready)
      for (const m of n.data.matchAll(PLACEHOLDER_RE)) {
        if (!known.has(m[0]) && !unknown.has(m[0])) wanted.add(m[0]);
      }
    if (wanted.size) {
      const values = await opts.lookup([...wanted]);
      for (const p of wanted) {
        if (values[p] !== undefined) known.set(p, values[p]);
        else unknown.add(p);
      }
    }
    for (const n of ready) {
      pending.delete(n);
      if (!n.isConnected) continue;
      if (opts.inline()) replaceIn(n, known);
      else if (highlight) for (const r of rangesOf(n)) highlight.add(r);
    }
  };

  return {
    start() {
      const root = opts.root() ?? document.body;
      scan(root);
      mo.observe(root, { childList: true, subtree: true, characterData: true });
      schedule();
    },
    /** A new conversation: values of the previous one must not show here. */
    reset() {
      known.clear();
      unknown.clear();
    },
    stop() {
      mo.disconnect();
    },
  };
}

function rangesOf(node: Text): Range[] {
  const out: Range[] = [];
  for (const m of node.data.matchAll(PLACEHOLDER_RE)) {
    const r = new Range();
    r.setStart(node, m.index!);
    r.setEnd(node, m.index! + m[0].length);
    out.push(r);
  }
  return out;
}

function replaceIn(node: Text, values: Map<string, string>) {
  const parts: Array<string | { placeholder: string; value: string }> = [];
  let last = 0;
  let any = false;
  for (const m of node.data.matchAll(PLACEHOLDER_RE)) {
    const value = values.get(m[0]);
    if (value === undefined) continue;
    parts.push(node.data.slice(last, m.index), { placeholder: m[0], value });
    last = m.index! + m[0].length;
    any = true;
  }
  if (!any) return;
  parts.push(node.data.slice(last));
  const frag = document.createDocumentFragment();
  for (const p of parts) {
    if (typeof p === "string") {
      if (p) frag.append(p);
    } else frag.append(chip(p.placeholder, p.value));
  }
  node.replaceWith(frag);
}

function chip(placeholder: string, value: string): HTMLElement {
  // customElements is null in an isolated world; a hyphenated name can still
  // carry a shadow root without being registered.
  const el = document.createElement(TAG);
  el.setAttribute("data-placeholder", placeholder);
  el.title = placeholder;
  const shadow = el.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `
    :host { display: inline; }
    span { background: rgba(16, 185, 129, .16); border-bottom: 1px dotted rgba(16, 185, 129, .9);
           border-radius: 3px; padding: 0 2px; }
  `;
  const span = document.createElement("span");
  span.textContent = value;
  shadow.append(style, span);
  return el;
}

function injectStyle() {
  const id = "quon-highlight-style";
  if (document.getElementById(id)) return;
  const s = document.createElement("style");
  s.id = id;
  s.textContent = `::highlight(quon-placeholder) { background-color: rgba(16, 185, 129, .18); }`;
  (document.head ?? document.documentElement).append(s);
}
