// ChatGPT's shape where it matters to the extension: a ProseMirror composer in
// a form, a send button that only exists while there is something to send, an
// upload that goes to a separate storage host first, file tiles in the
// composer and in sent messages, conversation ids under /c/.
//
// Like the live site, the composer is rendered anew when the page moves from
// the start page to a conversation (first message) and back ("Neuer Chat"):
// new form, new editor, new everything.
const messages = document.getElementById("messages");
const template = document.querySelector("form[data-chatgpt-composer]").cloneNode(true);
let attachments = [];
let uploading = 0;
let c; // the current composer's elements
window.__siteSawFiles = [];
window.__composerRenders = 0;

function renderComposer(placement) {
  const form = template.cloneNode(true);
  form.dataset.composerPlacement = placement;
  document.querySelector("form[data-chatgpt-composer]").replaceWith(form);
  window.__composerRenders++;
  attachments = [];
  uploading = 0;
  // The send button replaces dictation while there is something to send.
  const sendBtn = document.createElement("button");
  sendBtn.type = "submit";
  sendBtn.setAttribute("aria-label", "Senden");
  sendBtn.textContent = "↑";
  c = {
    form,
    editor: form.querySelector("div.ProseMirror"),
    input: form.querySelector('input[type="file"]:not([accept])'),
    tiles: form.querySelector("#tiles"),
    trailing: form.querySelector(".trailing"),
    sendBtn,
  };
  new MutationObserver(refresh).observe(c.editor, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  // ChatGPT takes the paste event at once but inserts the text a little later,
  // at the cursor, as the live site does.
  c.editor.addEventListener("paste", (e) => {
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain");
    const editor = c.editor;
    setTimeout(() => {
      if (!editor.innerText.trim()) editor.innerHTML = "";
      for (const line of text.split("\n")) {
        const p = document.createElement("p");
        p.textContent = line;
        editor.append(p);
      }
    }, 45);
  });
  c.editor.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (c.sendBtn.isConnected && !c.sendBtn.disabled) send();
    }
  });
  c.input.addEventListener("change", () => upload([...c.input.files]));
  // "+" opens a menu on pointerdown that closes when the focus goes elsewhere
  // than the editor, and a press in the composer gives the editor the focus
  // back if it lost it, as the live site does.
  const plus = form.querySelector('[data-composer-navigation-target="add-context"]');
  plus.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (document.getElementById("add-menu")) return closeMenu();
    const menu = document.createElement("div");
    menu.id = "add-menu";
    menu.setAttribute("role", "menu");
    const item = document.createElement("div");
    item.setAttribute("role", "menuitem");
    item.tabIndex = -1;
    item.textContent = "Fotos & Dateien hinzufügen";
    item.addEventListener("click", () => {
      closeMenu();
      c.input.click();
    });
    menu.append(item);
    document.body.append(menu);
    // The menu leaves the focus in the editor; the focus going anywhere else
    // closes it.
    document.addEventListener("focusin", function onFocus(ev) {
      if (menu.contains(ev.target) || ev.target === c.editor) return;
      document.removeEventListener("focusin", onFocus);
      closeMenu();
    });
  });
  // The site's controls keep the focus off themselves, and the editor takes
  // it at pointerup (live order: pointerdown, pointerup, focus, click).
  form.addEventListener("mousedown", (e) => e.preventDefault());
  form.addEventListener("pointerup", () => {
    if (document.activeElement !== c.editor) c.editor.focus();
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    send();
  });
}

function closeMenu() {
  document.getElementById("add-menu")?.remove();
}

function refresh() {
  const ready = Boolean(c.editor.innerText.trim() || attachments.length);
  if (ready && !c.sendBtn.isConnected) c.trailing.append(c.sendBtn);
  if (!ready && c.sendBtn.isConnected) c.sendBtn.remove();
  c.sendBtn.disabled = uploading > 0;
}

async function upload(files) {
  for (const f of files) {
    window.__siteSawFiles.push({ name: f.name, size: f.size });
    const tile = document.createElement("div");
    tile.className = "tile";
    tile.innerHTML = "<div><div class=name></div><div class=kind>Datei</div></div>";
    tile.querySelector(".name").textContent = f.name;
    c.tiles.append(tile);
    uploading++;
    refresh();
    // Like the real site: register the file, then put the bytes to storage.
    const r = await fetch("/api/files", { method: "POST", body: JSON.stringify({ name: f.name }) });
    const { id } = await r.json();
    await fetch("/api/upload?name=" + encodeURIComponent(f.name), {
      method: "PUT",
      body: await f.text(),
    });
    attachments.push({ id, name: f.name });
    uploading--;
    refresh();
  }
}

document.getElementById("new-chat").addEventListener("click", () => {
  history.pushState({}, "", "/gpt");
  messages.innerHTML = "";
  renderComposer("home");
});

async function send() {
  const text = c.editor.innerText.trim();
  if (!text && !attachments.length) return;
  c.editor.innerHTML = "";
  c.tiles.innerHTML = "";
  const sent = attachments.splice(0);
  refresh();
  const user = document.createElement("div");
  user.dataset.messageAuthorRole = "user";
  user.textContent = text;
  for (const a of sent) {
    // Sent messages show the same file name, in a different element.
    const t = document.createElement("div");
    t.className = "tile";
    t.textContent = a.name;
    user.append(t);
  }
  messages.append(user);
  if (!location.pathname.startsWith("/gpt/c/")) {
    history.pushState({}, "", "/gpt/c/" + crypto.randomUUID());
    renderComposer("thread");
  }
  const res = await fetch("/api/send", {
    method: "POST",
    body: JSON.stringify({ text, attachments: sent.map((a) => a.id) }),
  });
  const answer = document.createElement("div");
  answer.dataset.messageAuthorRole = "assistant";
  const node = document.createTextNode("");
  answer.append(node);
  messages.append(answer);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let acc = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    acc += dec.decode(value, { stream: true });
    node.data = acc;
  }
}

renderComposer(location.pathname.startsWith("/gpt/c/") ? "thread" : "home");
