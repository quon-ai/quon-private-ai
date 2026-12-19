/**
 * The QUON frame, laid over the site's editor.
 *
 * The frame is an extension page: the site cannot read what is typed in it.
 * It sits in a closed shadow root and follows the editor's box; the editor's
 * container is given the frame's height so the site's layout makes room.
 */

import type { FromFrame, ToFrame } from "../shared/protocol";

const FRAME_URL = chrome.runtime.getURL("frame.html");
// The frame's messages carry the extension's fixed origin. (With
// use_dynamic_url, getURL returns a per-session origin that never matches.)
const FRAME_ORIGIN = `chrome-extension://${chrome.runtime.id}`;

type Distribute<T> = T extends unknown ? Omit<T, "q" | "nonce"> : never;
export type FrameMessage = Distribute<ToFrame>;

export class FrameHost {
  private host: HTMLElement | null = null;
  private iframe: HTMLIFrameElement | null = null;
  private target: HTMLElement | null = null;
  private height = 120;
  private raf = 0;
  private ready = false;
  private queue: FrameMessage[] = [];
  /** "panel" while the frame shows a preview over the whole viewport. */
  private mode: "dock" | "panel" = "dock";
  /** Set while a hidden frame is owed the focus: hiding it took the focus away. */
  private hadFocus = false;
  /** Where the frame belongs now; asked when the current target goes away. */
  private resolve: () => HTMLElement | null = () => null;

  constructor(
    private readonly nonce: () => string | null,
    private readonly onMessage: (msg: FromFrame) => void,
  ) {
    window.addEventListener("message", (e) => {
      if (!this.iframe || e.source !== this.iframe.contentWindow || e.origin !== FRAME_ORIGIN)
        return;
      const msg = e.data as FromFrame;
      if (!msg || msg.q !== "quon") return;
      if (msg.kind === "ready") {
        this.ready = true;
        this.flush();
      } else if (msg.kind === "height") {
        // In panel mode the frame's body is the viewport; that is no dock height.
        if (this.mode === "dock")
          this.height = Math.max(56, Math.min(msg.px, Math.round(window.innerHeight * 0.6)));
        this.layout();
      } else if (msg.kind === "layout") {
        this.mode = msg.mode;
        this.layout();
      }
      this.onMessage(msg);
    });
  }

  contains(el: Element): boolean {
    return el === this.host || (this.host?.contains(el) ?? false);
  }

  /** Whether the frame lies over this element (and not over one the site replaced). */
  follows(target: HTMLElement): boolean {
    return this.target === target;
  }

  get mounted(): boolean {
    return Boolean(this.host?.isConnected);
  }

  /**
   * A site that renders its composer anew leaves the frame over nothing until
   * it is moved. Moving it in the same animation frame keeps it on screen, and
   * so keeps the focus of whoever is typing in it.
   */
  retargetWith(resolve: () => HTMLElement | null) {
    this.resolve = resolve;
  }

  mount(target: HTMLElement) {
    // A site that re-renders its composer (chatgpt.com does on the first
    // message) gets the same frame moved over the new one, draft included.
    if (this.target && this.target !== target) this.target.style.minHeight = "";
    this.target = target;
    if (!this.host?.isConnected) {
      this.host = document.createElement("quon-frame-host");
      const shadow = this.host.attachShadow({ mode: "closed" });
      this.iframe = document.createElement("iframe");
      this.iframe.src = FRAME_URL;
      this.iframe.allow = "clipboard-write";
      this.iframe.setAttribute("aria-label", "QUON");
      Object.assign(this.iframe.style, {
        border: "0",
        width: "100%",
        height: "100%",
        background: "transparent",
        colorScheme: "normal",
        display: "block",
      });
      shadow.append(this.iframe);
      Object.assign(this.host.style, {
        position: "fixed",
        zIndex: "2147483646",
        display: "block",
        borderRadius: "12px",
        overflow: "hidden",
      });
      document.documentElement.append(this.host);
      this.ready = false;
      this.loop();
    }
    this.layout();
  }

  unmount() {
    cancelAnimationFrame(this.raf);
    this.host?.remove();
    this.host = null;
    this.iframe = null;
    this.ready = false;
    this.mode = "dock";
    if (this.target) this.target.style.minHeight = "";
  }

  post(msg: FrameMessage) {
    if (!this.ready) {
      this.queue.push(msg);
      return;
    }
    const nonce = this.nonce();
    if (!nonce || !this.iframe?.contentWindow) {
      this.queue.push(msg);
      return;
    }
    this.iframe.contentWindow.postMessage({ ...msg, q: "quon", nonce }, FRAME_ORIGIN);
  }

  flush() {
    const q = this.queue;
    this.queue = [];
    for (const m of q) this.post(m);
  }

  focus() {
    this.iframe?.focus();
    this.post({ kind: "focus" });
  }

  private hide() {
    if (!this.host || this.host.style.display === "none") return;
    // A hidden frame loses its focus; remember it for when it is shown again.
    this.hadFocus = document.activeElement === this.host;
    this.host.style.display = "none";
  }

  private loop = () => {
    this.layout();
    this.raf = requestAnimationFrame(this.loop);
  };

  private layout() {
    if (!this.host || !this.target) return;
    if (!this.target.isConnected) {
      const next = this.resolve();
      if (next && next !== this.target && next.isConnected) {
        this.target.style.minHeight = "";
        this.target = next;
      } else return this.hide();
    }
    const want = `${this.height}px`;
    if (this.target.style.minHeight !== want) this.target.style.minHeight = want;
    const r = this.target.getBoundingClientRect();
    if (r.width === 0) return this.hide();
    const s = this.host.style;
    if (s.display === "none") {
      s.display = "block";
      if (this.hadFocus) this.focus();
      this.hadFocus = false;
    }
    if (this.mode === "panel") {
      // The frame draws its own backdrop and dialog; the page underneath is
      // not reachable while a preview is open.
      s.left = "0px";
      s.top = "0px";
      s.width = `${window.innerWidth}px`;
      s.height = `${window.innerHeight}px`;
      s.borderRadius = "0";
      return;
    }
    s.borderRadius = "12px";
    s.left = `${r.left}px`;
    s.top = `${r.top}px`;
    s.width = `${r.width}px`;
    s.height = `${Math.max(r.height, this.height)}px`;
  }
}
