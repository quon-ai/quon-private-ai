// Behaves like the chat site where it matters to the extension: a rich editor
// that handles paste itself, a hidden file input that uploads on change, a drop
// zone, a send button, and a streamed answer rendered by replacing text.
const editor = document.querySelector('[data-testid="chat-input"]');
const input = document.querySelector('[data-testid="file-upload"]');
const sendBtn = document.querySelector('[data-testid="chat-input-send"]');
const thumbs = document.getElementById("thumbs");
const messages = document.getElementById("messages");
const attachments = [];
window.__siteSawFiles = [];

editor.addEventListener("paste", (e) => {
  e.preventDefault();
  const text = e.clipboardData.getData("text/plain");
  editor.innerHTML = "";
  for (const line of text.split("\n")) {
    const p = document.createElement("p");
    p.textContent = line;
    editor.append(p);
  }
});

editor.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    send();
  }
});

async function upload(files) {
  for (const f of files) {
    window.__siteSawFiles.push({ name: f.name, size: f.size });
    const body = await f.text();
    const r = await fetch("/api/upload?name=" + encodeURIComponent(f.name), {
      method: "POST",
      body,
    });
    const { id } = await r.json();
    attachments.push(id);
    const t = document.createElement("div");
    t.dataset.testid = "file-thumbnail";
    t.textContent = f.name;
    thumbs.append(t);
  }
}

input.addEventListener("change", () => upload([...input.files]));
document.getElementById("plus").addEventListener("click", () => input.click());
const drop = document.getElementById("drop");
drop.addEventListener("dragover", (e) => e.preventDefault());
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  upload([...e.dataTransfer.files]);
});

sendBtn.addEventListener("click", send);

async function send() {
  const text = editor.innerText.trim();
  if (!text && !attachments.length) return;
  editor.innerHTML = "";
  thumbs.innerHTML = "";
  const sent = attachments.splice(0);
  if (!location.pathname.startsWith("/chat/"))
    history.pushState({}, "", "/chat/" + crypto.randomUUID());
  const user = document.createElement("div");
  user.className = "msg user";
  user.textContent = text;
  // Like the real site: the sent message shows its files with the same thumbnail.
  for (const id of sent) {
    const t = document.createElement("div");
    t.dataset.testid = "file-thumbnail";
    t.textContent = id;
    user.append(t);
  }
  messages.append(user);
  const res = await fetch("/api/send", {
    method: "POST",
    body: JSON.stringify({ text, attachments: sent }),
  });
  const answer = document.createElement("div");
  answer.className = "msg assistant";
  answer.dataset.testid = "assistant-message";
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
    node.data = acc; // a renderer updating the same text node while streaming
  }
}
