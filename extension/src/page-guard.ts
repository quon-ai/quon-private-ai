/**
 * Runs in the page's own world at document_start, before the site's scripts.
 *
 * The File System Access pickers hand a file to the page without an input
 * element or a drop event, so the isolated-world guards would never see it.
 * Refusing them makes the site fall back to <input type=file>, which the
 * guards cover. Reading the clipboard directly is refused for the same reason.
 *
 * A file input that is not in the document raises its events where no guard
 * can listen, so its picker is not opened; the content script is told and
 * withdraws the tab's permission to send.
 */

const refuse = (what: string) =>
  function () {
    return Promise.reject(new DOMException(`${what} is disabled by QUON`, "AbortError"));
  };

const w = window as unknown as Record<string, unknown>;
for (const name of ["showOpenFilePicker", "showDirectoryPicker"]) {
  if (name in w) {
    Object.defineProperty(w, name, { value: refuse(name), configurable: false, writable: false });
  }
}

const dti = globalThis.DataTransferItem?.prototype as unknown as
  Record<string, unknown> | undefined;
if (dti && "getAsFileSystemHandle" in dti) {
  Object.defineProperty(dti, "getAsFileSystemHandle", {
    value: refuse("getAsFileSystemHandle"),
    configurable: false,
  });
}

const clip = globalThis.Clipboard?.prototype as unknown as Record<string, unknown> | undefined;
if (clip) {
  for (const name of ["read", "readText"]) {
    if (name in clip)
      Object.defineProperty(clip, name, {
        value: refuse(`clipboard.${name}`),
        configurable: false,
      });
  }
}

const inputProto = globalThis.HTMLInputElement?.prototype;
const elementProto = globalThis.HTMLElement?.prototype;
const targetProto = globalThis.EventTarget?.prototype;
if (inputProto && elementProto && targetProto) {
  const click = elementProto.click;
  const dispatch = targetProto.dispatchEvent;
  const showPicker = inputProto.showPicker as (() => void) | undefined;
  const detachedFile = (el: unknown) => {
    const e = el as HTMLInputElement | null;
    return e?.localName === "input" && e.type === "file" && !e.isConnected;
  };
  const refused = () => void dispatch.call(document, new CustomEvent("quon-picker-refused"));
  function guardedClick(this: HTMLElement) {
    if (detachedFile(this)) return refused();
    return click.call(this);
  }
  function guardedDispatch(this: EventTarget, ev: Event) {
    if (ev?.type === "click" && detachedFile(this)) {
      refused();
      return false;
    }
    return dispatch.call(this, ev);
  }
  // On the input's prototype, where a site's code reaches these methods, they
  // cannot be replaced. The base prototypes carry the same checks for a call
  // through them (HTMLElement.prototype.click.call(input)) and stay writable,
  // so a site's polyfill that assigns them keeps working and still goes
  // through the check.
  Object.defineProperties(inputProto, {
    click: { configurable: false, writable: false, value: guardedClick },
    dispatchEvent: { configurable: false, writable: false, value: guardedDispatch },
    // For a file input both open the picker; click() raises the event the
    // content script watches for.
    showPicker: {
      configurable: false,
      writable: false,
      value(this: HTMLInputElement) {
        if (this.type === "file") return this.click();
        return showPicker?.call(this);
      },
    },
  });
  Object.defineProperty(elementProto, "click", {
    configurable: true,
    writable: true,
    value: guardedClick,
  });
  Object.defineProperty(targetProto, "dispatchEvent", {
    configurable: true,
    writable: true,
    value: guardedDispatch,
  });
}

export {};
