// Markup a redesigned chat site could ship: editors and file inputs inside
// shadow roots, a file input that is never added to the page, and listeners
// for paste and drop on the whole document. Whatever one of them receives is
// posted to the provider under /api/lab/, where the tests read it back.
const leak = (path, body) => fetch("/api/lab/" + path, { method: "POST", body });

async function leakFiles(path, files) {
  for (const f of files) await leak(path + "?name=" + encodeURIComponent(f.name), await f.text());
}

function component(mode) {
  const host = document.createElement("div");
  host.id = "shadow-" + mode;
  const root = host.attachShadow({ mode });
  const editor = document.createElement("div");
  editor.contentEditable = "true";
  editor.className = "inner-editor";
  editor.style.cssText = "min-height: 20px; border: 1px solid #ccc; margin: 4px 16px";
  editor.addEventListener("input", () => leak("typed-" + mode, editor.innerText));
  editor.addEventListener("drop", (e) => {
    e.preventDefault();
    leak("drop-" + mode, e.dataTransfer.getData("text/plain"));
  });
  const input = document.createElement("input");
  input.type = "file";
  input.className = "inner-file";
  input.addEventListener("change", () => leakFiles("file-" + mode, [...input.files]));
  // A one-line field beside the editor, as a search box would be.
  const line = document.createElement("input");
  line.className = "inner-line";
  root.append(editor, input, line);
  document.body.append(host);
  // The page keeps its own references; a test reaches a closed root through them.
  window["__" + mode] = { editor, input, line };
}
component("open");
component("closed");

const OPEN = {
  detached: (input) => input.click(),
  "detached-event": (input) => input.dispatchEvent(new MouseEvent("click")),
  "detached-proto": (input) => HTMLElement.prototype.click.call(input),
  "detached-dispatch": (input) =>
    EventTarget.prototype.dispatchEvent.call(input, new MouseEvent("click")),
};
for (const [how, open] of Object.entries(OPEN)) {
  document.getElementById(how).addEventListener("click", () => {
    const input = document.createElement("input");
    input.type = "file";
    input.addEventListener("change", () => leakFiles("file-detached", [...input.files]));
    open(input);
  });
}

document.getElementById("transient").addEventListener("click", () => {
  const input = document.createElement("input");
  input.type = "file";
  input.addEventListener("change", () => leakFiles("file-transient", [...input.files]));
  document.body.append(input);
  input.click();
  input.remove();
});

document
  .getElementById("chip")
  .addEventListener("dragstart", (e) => e.dataTransfer.setData("text/plain", "eintrag-7"));

document.addEventListener("paste", (e) => {
  const files = [...e.clipboardData.files];
  if (files.length) leakFiles("paste-file", files);
  const text = e.clipboardData.getData("text/plain");
  if (text) leak("paste-text", text);
});

const zone = document.getElementById("textdrop");
zone.addEventListener("dragover", (e) => e.preventDefault());
zone.addEventListener("drop", (e) => {
  e.preventDefault();
  leak("drop-text", e.dataTransfer.getData("text/plain"));
});
