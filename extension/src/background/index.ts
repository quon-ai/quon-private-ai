/**
 * Service worker: the only context that talks to the QUON server and the only
 * one that holds the connect token and the ledger.
 */

import {
  AlignmentError,
  PROFILES,
  ScrubError,
  SurvivorError,
  createScrubClient,
  findBirthDates,
  normalizeForScrub,
  redactText,
  type HealthResponse,
  type ScrubResponse,
} from "@/lib/redaction-core";

import {
  DEFAULT_SETTINGS,
  DRAFT_SCOPE_PREFIX,
  KNOWN_TYPES,
  type ContentRequest,
  type ExtSettings,
  type FrameEvent,
  type FrameRequest,
  type RedactErrorKind,
  type StatusInfo,
} from "../shared/protocol";
import { kv } from "./db";
import { documentBlock, namesDegraded } from "../shared/release";
import { readSettings, sameServer } from "../shared/settings";
import { dueSites, switchSite } from "../shared/sitesOff";
import { adopt, deleteAll, lookup, purgeOlderThan, withScope } from "./ledgerStore";
import { allowTab, allowedTabs, forgetTab, revokeTab } from "./rules";
import { SITES, siteOfUrl, syncSites, tabsOf } from "./sites";
import { LANG } from "../shared/i18n";
import type { SiteId } from "../shared/protocol";

// --- settings ---------------------------------------------------------------

export async function getSettings(): Promise<ExtSettings> {
  return readSettings(await kv.get("settings"));
}

/** The server's own type list, the same one QUON's settings show. */
async function entityTypes(): Promise<string[]> {
  const { apiBase } = await getSettings();
  try {
    const res = await fetch(`${apiBase}/entities`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(String(res.status));
    const list = (await res.json()) as { type: string }[];
    const types = list.map((e) => e.type).filter((t) => t !== "CUSTOM");
    return types.length ? types : KNOWN_TYPES;
  } catch {
    return KNOWN_TYPES;
  }
}

async function getToken(): Promise<string | undefined> {
  return kv.get<string>("token");
}

// --- tab state (survives service-worker restarts, unreadable by content scripts)

interface TabState {
  scope: string;
  nonce: string;
  guarded: boolean;
  /** Why the permission was withdrawn; only the user gives it back. */
  held?: string;
}

async function getTab(tabId: number): Promise<TabState | undefined> {
  const key = `tab:${tabId}`;
  return (await chrome.storage.session.get(key))[key] as TabState | undefined;
}

async function setTab(tabId: number, state: TabState | undefined): Promise<void> {
  const key = `tab:${tabId}`;
  if (state) await chrome.storage.session.set({ [key]: state });
  else await chrome.storage.session.remove(key);
}

const framePorts = new Map<number, Set<chrome.runtime.Port>>();

function toFrames(tabId: number, ev: FrameEvent) {
  for (const p of framePorts.get(tabId) ?? []) {
    try {
      p.postMessage(ev);
    } catch {
      // port closed
    }
  }
}

// --- server -----------------------------------------------------------------

async function client() {
  const s = await getSettings();
  const token = await getToken();
  if (!s.apiBase || !token) return null;
  return createScrubClient({
    fetch: fetch.bind(globalThis),
    baseUrl: s.apiBase,
    token,
    timeoutMs: 60_000,
  });
}

let healthCache: { at: number; value: HealthResponse | null; error?: ScrubError } | null = null;

async function health(
  force = false,
): Promise<{ value: HealthResponse | null; error?: ScrubError }> {
  if (!force && healthCache && Date.now() - healthCache.at < 15_000) return healthCache;
  const c = await client();
  if (!c) return { value: null };
  try {
    healthCache = { at: Date.now(), value: await c.health() };
  } catch (e) {
    healthCache = {
      at: Date.now(),
      value: null,
      error: e instanceof ScrubError ? e : new ScrubError("unreachable", String(e)),
    };
  }
  return healthCache;
}

async function status(force = false): Promise<StatusInfo> {
  const settings = await getSettings();
  const hasToken = Boolean(await getToken());
  if (!settings.apiBase || !hasToken) return { state: "unconfigured", settings, hasToken };
  const h = await health(force);
  const serverOrigin = new URL(settings.apiBase).origin;
  if (!h.value) {
    return { state: "unreachable", detail: h.error?.message, serverOrigin, settings, hasToken };
  }
  if (h.value.api_tokens_enabled === false)
    return { state: "disabled", serverOrigin, settings, hasToken };
  // /health needs no key; a rejected key is only known from a refused /scrub.
  if (await kv.get<boolean>("token-rejected"))
    return { state: "unauthorized", serverOrigin, settings, hasToken };
  if (!h.value.pii_ready)
    return { state: "degraded", detail: "not-ready", serverOrigin, settings, hasToken };
  // Anything but an explicit "on" counts as off: a server that does not say is
  // not a server known to detect names.
  if (h.value.gliner_enabled !== true)
    return { state: "degraded", detail: "names-off", serverOrigin, settings, hasToken };
  if (!h.value.gliner_loaded)
    return { state: "degraded", detail: "names", serverOrigin, settings, hasToken };
  return { state: "ok", serverOrigin, settings, hasToken };
}

// One request in flight per browser: the server gives each token one slot,
// and detection already uses every core of the box.
let serverChain: Promise<unknown> = Promise.resolve();
let queued = 0;
function serial<T>(fn: () => Promise<T>): Promise<T> {
  queued++;
  const next = serverChain.then(fn, fn).finally(() => queued--);
  serverChain = next.catch(() => undefined);
  return next;
}

const scrubCache = new Map<string, ScrubResponse>();
const CACHE_MAX = 200;

async function cachedScrub(
  text: string,
  disabledTypes: string[],
  alwaysRedact: string[],
): Promise<ScrubResponse> {
  const key = JSON.stringify([text, disabledTypes, alwaysRedact]);
  const hit = scrubCache.get(key);
  if (hit) return hit;
  const c = await client();
  if (!c) throw new ScrubError("unauthorized", "not connected");
  const lang = (navigator.language || "").toLowerCase();
  const call = () =>
    serial(() =>
      c.scrub(text, {
        disabled_types: disabledTypes,
        always_redact: alwaysRedact,
        language_hint: lang.startsWith("de") ? "de" : lang.startsWith("en") ? "en" : undefined,
      }),
    );
  // The server gives each key one request at a time. Another browser with the
  // same key can hold that slot for a moment; wait and try again, twice.
  let res: ScrubResponse | undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await call();
      break;
    } catch (e) {
      if (!(e instanceof ScrubError) || e.kind !== "rate-limited" || attempt >= 2) throw e;
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  // Only a complete answer is kept. Anything else (NER down, the name model
  // off, loading or failed) has to be scrubbed again once detection is back,
  // or a send after the fix would reuse what the broken state missed.
  if (!res.metadata.fallback_mode && res.metadata.gliner_used === true) {
    scrubCache.set(key, res);
    if (scrubCache.size > CACHE_MAX) scrubCache.delete(scrubCache.keys().next().value!);
  }
  return res;
}

function failureKind(e: unknown): { error: RedactErrorKind; detail?: string } {
  if (e instanceof ScrubError) {
    if (e.kind === "unauthorized") void kv.set("token-rejected", true);
    return { error: e.kind, detail: e.message };
  }
  if (e instanceof AlignmentError) return { error: "integrity", detail: e.reason };
  if (e instanceof SurvivorError) return { error: "survivor" };
  return { error: "server", detail: e instanceof Error ? e.message : String(e) };
}

// --- frame port ------------------------------------------------------------

async function onFrameRequest(port: chrome.runtime.Port, tabId: number, req: FrameRequest) {
  const post = (ev: FrameEvent) => port.postMessage(ev);
  if (req.kind === "status") {
    post({ kind: "status", status: await status(true) });
    const tab = await getTab(tabId);
    post({ kind: "guard", guarded: Boolean(tab?.guarded), reason: tab?.held });
    return;
  }
  if (req.kind === "nonce") {
    const tab = await getTab(tabId);
    if (tab) post({ kind: "nonce", nonce: tab.nonce });
    return;
  }
  const settings = await getSettings();
  // A redacted DATE already covers the birth date; the year rule is for kept dates only.
  const policy = {
    disabledTypes: settings.disabledTypes,
    birthDateToYear: settings.birthDateToYear && settings.disabledTypes.includes("DATE"),
  };

  if (req.kind === "prescrub") {
    // A pre-scrub is a hint; it never waits behind real work.
    if (!settings.prescrub || !req.text.trim() || queued > 0) return;
    try {
      const text = normalizeForScrub(req.text, "message");
      const r = await cachedScrub(text, policy.disabledTypes, []);
      const countsByType: Record<string, number> = {};
      for (const e of r.entities) countsByType[e.type] = (countsByType[e.type] ?? 0) + 1;
      const birth = policy.birthDateToYear ? findBirthDates(text).length : 0;
      if (birth) countsByType.BIRTH_DATE = birth;
      post({
        kind: "prescrub",
        text: req.text,
        count: r.entities.length + birth,
        countsByType,
        fallbackMode: r.metadata.fallback_mode,
      });
    } catch (e) {
      if (e instanceof ScrubError && e.kind === "unauthorized")
        await kv.set("token-rejected", true);
      // Otherwise a failed pre-scrub changes nothing: the send scrubs again and fails closed there.
    }
    return;
  }

  if (req.kind === "redact") {
    const tab = await getTab(tabId);
    if (!tab?.guarded) {
      post({ kind: "failed", id: req.id, failure: { error: "unguarded" } });
      return;
    }
    const isDocument = req.textKind === "document";
    // A document is judged on the server's state now, not on a reading that
    // may be 15 seconds old. A degraded state is asked again before refusing.
    let st = await status(isDocument);
    if (st.state === "degraded" && !isDocument) st = await status(true);
    if (st.state === "unconfigured")
      return post({ kind: "failed", id: req.id, failure: { error: "unconfigured" } });
    if (st.state === "unreachable")
      return post({
        kind: "failed",
        id: req.id,
        failure: { error: "unreachable", detail: st.detail },
      });
    if (st.state === "disabled")
      return post({
        kind: "failed",
        id: req.id,
        failure: { error: "unauthorized", detail: "disabled" },
      });
    if (st.state === "degraded" && st.detail === "not-ready") {
      return post({ kind: "failed", id: req.id, failure: { error: "not-ready" } });
    }
    // A document is refused here, before the frame holds anything it could attach.
    const blockedBefore = isDocument ? documentBlock(null, st) : null;
    if (blockedBefore)
      return post({
        kind: "failed",
        id: req.id,
        failure: { error: "degraded", detail: blockedBefore },
      });
    const alwaysRedact = req.alwaysRedact ?? [];
    try {
      const result = await withScope(tab.scope, (ledger) =>
        redactText({
          text: req.text,
          kind: req.textKind,
          scrub: (t) => cachedScrub(t, policy.disabledTypes, alwaysRedact),
          ledger,
          policy,
          released: new Set(req.released ?? []),
          alwaysRedact,
          onProgress: (done, total) => post({ kind: "progress", id: req.id, done, total }),
        }),
      );
      // A long document takes minutes; the state at the end counts as well.
      const blockedAfter = isDocument ? documentBlock(result, await status(true)) : null;
      if (blockedAfter)
        return post({
          kind: "failed",
          id: req.id,
          failure: { error: "degraded", detail: blockedAfter },
        });
      post({
        kind: "redacted",
        id: req.id,
        result: {
          text: result.text,
          source: result.source,
          spans: result.spans,
          fallbackMode: result.fallbackMode,
          namesComplete: result.namesComplete,
          degraded: result.fallbackMode || !result.namesComplete || namesDegraded(st),
          countsByType: result.countsByType,
          amountsKept: result.amountsKept,
        },
      });
    } catch (e) {
      post({ kind: "failed", id: req.id, failure: failureKind(e) });
    }
  }
}

// --- connections --------------------------------------------------------------

chrome.runtime.onConnect.addListener((port) => {
  const tabId = port.sender?.tab?.id;
  if (tabId === undefined) {
    port.disconnect();
    return;
  }

  if (port.name === "frame") {
    if (!port.sender?.url?.startsWith(chrome.runtime.getURL(""))) return port.disconnect();
    let set = framePorts.get(tabId);
    if (!set) framePorts.set(tabId, (set = new Set()));
    set.add(port);
    port.onMessage.addListener((req: FrameRequest) => void onFrameRequest(port, tabId, req));
    port.onDisconnect.addListener(() => set!.delete(port));
    return;
  }

  if (port.name === "guard" && port.sender?.frameId === 0) {
    // In arrival order, one at a time per tab: an `unguarded` must not be
    // undone by a `guard-ready` that was still waiting for its allow rule.
    port.onMessage.addListener((msg: ContentRequest | { kind: "ping" }) => {
      if (msg.kind !== "ping") void inTab(tabId, () => onGuardMessage(port, tabId, msg));
    });
    port.onDisconnect.addListener(() => {
      void inTab(tabId, async () => {
        await revokeTab(tabId);
        const tab = await getTab(tabId);
        if (tab) await setTab(tabId, { ...tab, guarded: false });
        toFrames(tabId, { kind: "guard", guarded: false, reason: "disconnected" });
      });
    });
  }
});

const tabQueues = new Map<number, Promise<unknown>>();

function inTab<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
  const next = (tabQueues.get(tabId) ?? Promise.resolve()).then(fn, fn);
  const settled = next.catch(() => undefined);
  tabQueues.set(tabId, settled);
  void settled.then(() => {
    if (tabQueues.get(tabId) === settled) tabQueues.delete(tabId);
  });
  return next;
}

async function onGuardMessage(port: chrome.runtime.Port, tabId: number, msg: ContentRequest) {
  if (msg.kind === "guard-ready" || msg.kind === "guard-held" || msg.kind === "resume") {
    const prev = await getTab(tabId);
    const nonce = prev?.nonce && prev.scope === msg.scope ? prev.nonce : crypto.randomUUID();
    // A withdrawn permission stays withdrawn across reloads and reconnects;
    // only the user's resume in the QUON bar gives it back.
    const held =
      msg.kind === "resume" ? undefined : msg.kind === "guard-held" ? msg.reason : prev?.held;
    // The nonce goes out first: the frame needs it to hear the page even
    // when the network permission below cannot be granted.
    await setTab(tabId, { scope: msg.scope, nonce, guarded: false, held });
    port.postMessage({ kind: "nonce", nonce });
    port.postMessage({ kind: "settings", display: (await getSettings()).display });
    toFrames(tabId, { kind: "nonce", nonce });
    if (held) {
      await revokeTab(tabId);
      port.postMessage({ kind: "held", reason: held });
      toFrames(tabId, { kind: "guard", guarded: false, reason: held });
      return;
    }
    try {
      await allowTab(tabId);
    } catch (e) {
      toFrames(tabId, { kind: "guard", guarded: false, reason: `rule: ${String(e)}` });
      return;
    }
    await setTab(tabId, { scope: msg.scope, nonce, guarded: true });
    toFrames(tabId, { kind: "guard", guarded: true });
    return;
  }
  if (msg.kind === "scope") {
    const tab = await getTab(tabId);
    if (msg.previous?.startsWith(DRAFT_SCOPE_PREFIX)) await adopt(msg.previous, msg.scope);
    if (tab) await setTab(tabId, { ...tab, scope: msg.scope });
    return;
  }
  if (msg.kind === "lookup") {
    const tab = await getTab(tabId);
    const values = tab ? await lookup(tab.scope, msg.placeholders) : {};
    port.postMessage({ kind: "values", id: msg.id, values });
    return;
  }
  if (msg.kind === "unguarded") {
    await revokeTab(tabId);
    const tab = await getTab(tabId);
    if (tab) await setTab(tabId, { ...tab, guarded: false, held: msg.reason });
    toFrames(tabId, { kind: "guard", guarded: false, reason: msg.reason });
  }
}

// --- options page ------------------------------------------------------------

type OptionsRequest =
  | { kind: "options:get" }
  | { kind: "popup:get"; tabId?: number }
  | { kind: "popup:set"; site: SiteId; on: boolean; minutes?: number | null }
  | { kind: "options:save"; settings: Partial<ExtSettings>; token?: string }
  | { kind: "options:test" }
  | { kind: "options:types" }
  | { kind: "options:delete-all" };

chrome.runtime.onMessage.addListener((msg: OptionsRequest, sender, reply) => {
  // Only extension pages (the options page, the toolbar panel) may change settings.
  if (sender.tab && !sender.url?.startsWith(chrome.runtime.getURL(""))) return false;
  // The toolbar panel may read and set the site switches, nothing else.
  const fromPopup = sender.url?.startsWith(chrome.runtime.getURL("popup.html")) ?? false;
  if (
    fromPopup
      ? !msg.kind.startsWith("popup:")
      : !sender.url?.startsWith(chrome.runtime.getURL("options.html"))
  ) {
    return false;
  }
  (async () => {
    if (msg.kind === "options:get") return status();
    if (msg.kind === "options:save") {
      // The site switches belong to the toolbar panel; an options page opened
      // before a switch must not put the old list back.
      const current = await getSettings();
      const next = {
        ...current,
        ...msg.settings,
        sitesOff: current.sitesOff,
        sitesOffUntil: current.sitesOffUntil,
      };
      // Without a new key, the old one stays only with the server it is for.
      const token =
        msg.token === undefined && !sameServer(current.apiBase, next.apiBase) ? "" : msg.token;
      // The old key goes before the new address is stored, and the new key
      // after: no request in between pairs a key with the wrong server.
      if (token !== undefined) {
        await kv.delete("token");
        await kv.delete("token-rejected");
      }
      await kv.set("settings", next);
      if (token) await kv.set("token", token);
      healthCache = null;
      scrubCache.clear();
      return status(true);
    }
    if (msg.kind === "options:test") {
      const st = await status(true);
      if (st.state !== "ok" && st.state !== "degraded") return { status: st };
      const c = await client();
      try {
        const sample = "Bernd Beispielmann wohnt in der Musterstraße 12 in 12345 Musterstadt.";
        const r = await serial(() => c!.scrub(sample, {}));
        await kv.delete("token-rejected");
        return { status: await status(), sample: r.scrubbed };
      } catch (e) {
        const error = failureKind(e);
        if (error.error === "unauthorized") await kv.set("token-rejected", true);
        return { status: await status(), error };
      }
    }
    if (msg.kind === "options:types") return entityTypes();
    if (msg.kind === "popup:get") return popupState(msg.tabId);
    if (msg.kind === "popup:set") {
      await setSite(msg.site, msg.on, msg.minutes ?? null);
      return popupState();
    }
    if (msg.kind === "options:delete-all") {
      await deleteAll();
      return { ok: true };
    }
    return null;
  })().then(reply, (e) => reply({ error: String(e) }));
  return true;
});

// --- site switches (toolbar panel) ------------------------------------------------

async function popupState(tabId?: number) {
  await restoreDueSites();
  const settings = await getSettings();
  const [active] =
    tabId === undefined ? await chrome.tabs.query({ active: true, lastFocusedWindow: true }) : [];
  const tab = tabId === undefined ? active : await chrome.tabs.get(tabId).catch(() => undefined);
  return {
    sites: SITES.map((s) => ({
      id: s.id,
      label: s.label,
      on: !settings.sitesOff.includes(s.id),
      until: settings.sitesOffUntil[s.id],
    })),
    current: siteOfUrl(tab?.url)?.id ?? null,
    status: await status(),
  };
}

const alarmFor = (id: SiteId) => `site-on:${id}`;

async function setSite(id: SiteId, on: boolean, minutes: number | null = null) {
  const settings = await getSettings();
  const next = switchSite(settings, id, on, Date.now(), minutes);
  const { sitesOff } = next;
  await kv.set("settings", { ...settings, ...next });
  const until = next.sitesOffUntil[id];
  if (until === undefined) await chrome.alarms.clear(alarmFor(id));
  else await chrome.alarms.create(alarmFor(id), { when: until });
  await syncSites(sitesOff);
  // A page keeps the scripts it loaded with (or runs without them): reload it.
  const site = SITES.find((s) => s.id === id)!;
  for (const t of await tabsOf(site))
    if (t.id !== undefined) await chrome.tabs.reload(t.id).catch(() => undefined);
  await refreshBadges();
}

/**
 * Switch back on every site whose time off is over. The alarm does this on
 * time; the worker also checks whenever it starts or the panel opens, so a
 * missed alarm cannot leave a site off.
 */
async function restoreDueSites(now = Date.now()) {
  for (const id of dueSites(await getSettings(), now)) await setSite(id, true);
}

// An alarm may fire a moment early; it is only ever set for an end time.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name.startsWith("site-on:")) void restoreDueSites(Date.now() + 5000);
});

async function badgeFor(tabId: number, url: string | undefined) {
  const site = siteOfUrl(url);
  const off = Boolean(site && (await getSettings()).sitesOff.includes(site.id));
  await chrome.action
    .setBadgeText({ tabId, text: off ? (LANG === "en" ? "OFF" : "AUS") : "" })
    .catch(() => undefined);
  if (off)
    await chrome.action.setBadgeBackgroundColor({ tabId, color: "#d97706" }).catch(() => undefined);
}

async function refreshBadges() {
  for (const site of SITES)
    for (const t of await tabsOf(site)) if (t.id !== undefined) await badgeFor(t.id, t.url);
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url || info.status === "loading") void badgeFor(tabId, tab.url);
});

// --- start-up ----------------------------------------------------------------

void (async () => {
  // Session rules outlive a service-worker restart but not their tabs.
  for (const tabId of await allowedTabs()) {
    try {
      await chrome.tabs.get(tabId);
    } catch {
      await forgetTab(tabId);
    }
  }
  await restoreDueSites();
  const s = await getSettings();
  await syncSites(s.sitesOff);
  await refreshBadges();
  await purgeOlderThan(s.retentionDays);
})();

chrome.tabs.onRemoved.addListener((tabId) => {
  void forgetTab(tabId);
  void setTab(tabId, undefined);
});

declare const __QUON_SEED__: { apiBase: string; token: string } | null;

chrome.runtime.onInstalled.addListener(async (details) => {
  // Pairing with QUON memory and documents was taken out again: drop what a
  // build that had it left behind, the sealed pairing key first.
  for (const key of ["pairing", "paired", "app-url"]) await kv.delete(key);
  await chrome.storage.session.remove("quon-keys");
  // A probe build arrives connected to its local server (scripts/probe-backend.sh).
  if (__QUON_SEED__) {
    await kv.set("settings", { ...(await getSettings()), apiBase: __QUON_SEED__.apiBase });
    await kv.set("token", __QUON_SEED__.token);
    await kv.delete("token-rejected");
  }
  if (details.reason === "install") await chrome.runtime.openOptionsPage();
  const { sitesOff } = await getSettings();
  await syncSites(sitesOff);
  // Content scripts of the previous version are orphaned by an update; inject
  // the new ones into open tabs of the sites that are on, so the guard and its
  // UI come back.
  for (const site of SITES) {
    if (sitesOff.includes(site.id)) continue;
    for (const t of await tabsOf(site)) {
      if (t.id === undefined) continue;
      for (const [file, world] of [
        ["page-guard.js", "MAIN"],
        ["content.js", "ISOLATED"],
      ] as const) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: t.id, allFrames: true },
            files: [file],
            world,
          });
        } catch {
          // tab not scriptable (discarded, error page)
        }
      }
    }
  }
});
