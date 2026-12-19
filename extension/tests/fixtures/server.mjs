/**
 * Two local servers for the end-to-end tests.
 *
 *  site     a chat site shaped like claude.ai (same selectors), and under /gpt
 *           one shaped like chatgpt.com, whose "provider"
 *           records every byte it receives: GET /__recorded returns them.
 *  backend  a mock QUON backend: /health and /scrub with a token, detecting a
 *           fixed set of synthetic values the way the real server reports them.
 *
 * Ports come from scripts/ports.mjs (8611 and 8612 in the primary checkout).
 *
 * Control endpoints (called from the test runner, not from the browser):
 *   GET /__reset                 forget recorded requests, backend back to normal
 *   GET /__backend?down=1        make the backend refuse connections ... down=0 to restore
 *   GET /__backend?names=off     name detection switched off on the server
 *   GET /__backend?names=loading name detection on, model not loaded yet; as
 *                                on the real server, pii_ready is false then
 *   GET /__backend?fallback=1    every scrub answers in fallback mode
 *   GET /__backend?glinerFails=1 the name model fails on every scrub, /health
 *                                still says it is loaded
 *
 * Without the name model (off, loading, failing) the mock finds no names, so a
 * test can tell a complete scrub from one that missed the model.
 *
 * All test data is synthetic.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ports } from "../../scripts/ports.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE_PORT = ports.site;
const BACKEND_PORT = ports.backend;
export const TOKEN = `${"a".repeat(32)}.${"B".repeat(43)}`;

let recorded = [];
let backendDown = false;
let names = "on";
let fallback = false;
let glinerFails = false;
let scrubCalls = 0;

const readBody = (req) =>
  new Promise((ok) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => ok(Buffer.concat(chunks)));
  });

const html = (gpt) =>
  readFileSync(resolve(HERE, gpt ? "site-gpt/index.html" : "site/index.html"), "utf8");
const lab = (file) => readFileSync(resolve(HERE, "site-lab", file), "utf8");
const js = (gpt) => readFileSync(resolve(HERE, gpt ? "site-gpt/app.js" : "site/app.js"), "utf8");

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${SITE_PORT}`);
  if (url.pathname === "/__recorded") {
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ recorded, scrubCalls }));
  }
  if (url.pathname === "/__reset") {
    recorded = [];
    scrubCalls = 0;
    backendDown = false;
    names = "on";
    fallback = false;
    glinerFails = false;
    return res.end("ok");
  }
  if (url.pathname === "/__backend") {
    const q = url.searchParams;
    if (q.has("down")) backendDown = q.get("down") === "1";
    if (q.has("names")) names = q.get("names");
    if (q.has("fallback")) fallback = q.get("fallback") === "1";
    if (q.has("glinerFails")) glinerFails = q.get("glinerFails") === "1";
    return res.end(
      `down=${backendDown} names=${names} fallback=${fallback} glinerFails=${glinerFails}`,
    );
  }
  if (req.method !== "GET") {
    const body = await readBody(req);
    recorded.push({ method: req.method, path: url.pathname, body: body.toString("utf8") });
    if (url.pathname === "/api/send") {
      // Answer with every placeholder of the message, streamed in pieces.
      const { text } = JSON.parse(body.toString("utf8"));
      const placeholders = [...new Set(text.match(/\[[A-Z]+_\d+\]/g) ?? [])];
      const answer = `Verstanden. Ich beziehe mich auf ${placeholders.join(", ") || "nichts"}. [PERSON_999] kenne ich nicht.`;
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      for (let i = 0; i < answer.length; i += 7) {
        res.write(answer.slice(i, i + 7));
        await new Promise((r) => setTimeout(r, 40));
      }
      return res.end();
    }
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ ok: true, id: crypto.randomUUID() }));
  }
  if (url.pathname === "/app.js" || url.pathname === "/gpt-app.js") {
    res.setHeader("content-type", "text/javascript");
    return res.end(js(url.pathname === "/gpt-app.js"));
  }
  if (url.pathname === "/lab.js") {
    res.setHeader("content-type", "text/javascript");
    return res.end(lab("lab.js"));
  }
  res.setHeader("content-type", "text/html; charset=utf-8");
  // The real site's policy headers, in the parts that touch an embedded frame:
  // its frame-src does not list the extension, and clipboard-write is not
  // delegated to other origins.
  res.setHeader("content-security-policy", "frame-src 'self'");
  res.setHeader("cross-origin-opener-policy", "same-origin-allow-popups");
  res.setHeader("permissions-policy", "clipboard-read=self, clipboard-write=self, microphone=self");
  // /lab: the first site plus markup a redesign could bring (site-lab/lab.js).
  if (url.pathname === "/lab") return res.end(lab("index.html"));
  // /gpt and /gpt/c/<id>: the same site in ChatGPT's shape.
  res.end(html(url.pathname === "/gpt" || url.pathname.startsWith("/gpt/")));
}).listen(SITE_PORT, () => console.log(`fixture site on :${SITE_PORT}`));

// --- mock backend ------------------------------------------------------------

const DETECT = [
  { type: "PERSON", label: "PERSON", re: /Bernd Beispielmann|Erika Musterfrau/g },
  { type: "IBAN", label: "IBAN", re: /DE\d{2}(?: ?\d{4}){4} ?\d{2}/g },
  { type: "EMAIL", label: "EMAIL", re: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g },
  { type: "ADDRESS", label: "ADDR", re: /Musterstraße \d+/g },
];

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function fakeScrub(text, disabled, always = []) {
  const glinerUsed = names === "on" && !glinerFails;
  const hits = [];
  // As the real server: the user's own terms first, as CUSTOM, case-insensitive.
  const custom = always
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => ({ type: "CUSTOM", label: "CUSTOM", re: new RegExp(escapeRe(t), "gi") }));
  for (const d of [...custom, ...DETECT]) {
    if (disabled.includes(d.type)) continue;
    if (d.type === "PERSON" && !glinerUsed) continue;
    for (const m of text.matchAll(d.re)) {
      const start = m.index;
      const end = start + m[0].length;
      if (hits.some((h) => h.start < end && start < h.end)) continue;
      hits.push({ start, end, value: m[0], d });
    }
  }
  hits.sort((a, b) => a.start - b.start);
  const counters = {};
  const byValue = new Map();
  const entities = [];
  let out = "";
  let at = 0;
  for (const h of hits) {
    let ph = byValue.get(h.value);
    if (!ph) {
      counters[h.d.label] = (counters[h.d.label] ?? 0) + 1;
      ph = `[${h.d.label}_${counters[h.d.label]}]`;
      byValue.set(h.value, ph);
      entities.push({ type: h.d.type, value: h.value, placeholder: ph, confidence: 0.9 });
    }
    out += text.slice(at, h.start) + ph;
    at = h.end;
  }
  out += text.slice(at);
  return {
    scrubbed: out,
    entities,
    metadata: { fallback_mode: fallback, gliner_used: glinerUsed, processing_time_ms: 3 },
  };
}

createServer(async (req, res) => {
  if (backendDown) return req.socket.destroy();
  const url = new URL(req.url, `http://localhost:${BACKEND_PORT}`);
  res.setHeader("content-type", "application/json");
  if (url.pathname === "/health") {
    return res.end(
      JSON.stringify({
        status: "ok",
        pii_ready: names !== "loading",
        gliner_enabled: names !== "off",
        gliner_loaded: names === "on",
        api_tokens_enabled: true,
      }),
    );
  }
  if (url.pathname === "/entities") {
    // QUON's catalog plus one type the extension has no label for: the options
    // page must list what the server offers, not a list of its own.
    const types = [
      "PERSON",
      "EMAIL",
      "PHONE",
      "IBAN",
      "ROUTING",
      "FINANCIAL_AMOUNT",
      "DATE",
      "PIN",
      "INTERNAL_URL",
      "CREDENTIAL",
      "TAX_ID",
      "INSURANCE_ID",
      "ADDRESS",
      "LICENSE_PLATE",
      "CUSTOM",
    ];
    return res.end(
      JSON.stringify(types.map((type) => ({ type, placeholder: `[${type}]`, description: type }))),
    );
  }
  if (url.pathname === "/scrub" && req.method === "POST") {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      // A real server takes a moment to refuse a key; what the extension
      // shows while it waits is part of what the tests look at.
      await new Promise((r) => setTimeout(r, 200));
      res.statusCode = 401;
      return res.end(JSON.stringify({ detail: "invalid token" }));
    }
    scrubCalls++;
    const body = JSON.parse((await readBody(req)).toString("utf8"));
    return res.end(
      JSON.stringify(
        fakeScrub(body.text, body.options?.disabled_types ?? [], body.options?.always_redact ?? []),
      ),
    );
  }
  res.statusCode = 404;
  res.end("{}");
}).listen(BACKEND_PORT, () => console.log(`mock backend on :${BACKEND_PORT}`));
