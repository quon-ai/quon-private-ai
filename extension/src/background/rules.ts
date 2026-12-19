/**
 * The network side of fail-closed.
 *
 * A static rule set blocks every non-GET request and every WebSocket to the
 * chat site. A per-tab session rule allows them only while that tab's guard is
 * alive. When the extension updates, crashes or the content script is
 * orphaned, the session rules are gone and the site cannot send anything:
 * the default is deny, so a failure of this code cannot open it.
 */

declare const __QUON_TEST__: boolean;

// ChatGPT uploads files to its own storage host before the message refers to them.
const SITE_DOMAINS = ["claude.ai", "chatgpt.com", "oaiusercontent.com"];
const ID_BASE = 10_000;
const IDS_KEY = "rule-ids";

// Rule ids are 32-bit; Chrome's tab ids can be large enough that any id
// derived from them overflows. Each tab gets a small id pair instead, kept in
// session storage so a restarted worker finds the rules it created.
async function readIds(): Promise<Record<string, number>> {
  return ((await chrome.storage.session.get(IDS_KEY))[IDS_KEY] ?? {}) as Record<string, number>;
}

async function idFor(tabId: number): Promise<number> {
  const ids = await readIds();
  if (ids[tabId] !== undefined) return ids[tabId];
  const used = new Set(Object.values(ids));
  let id = ID_BASE;
  while (used.has(id)) id += 2;
  ids[tabId] = id;
  await chrome.storage.session.set({ [IDS_KEY]: ids });
  return id;
}

function allowRules(tabId: number, id: number): chrome.declarativeNetRequest.Rule[] {
  const rules: chrome.declarativeNetRequest.Rule[] = [
    {
      id,
      priority: 2,
      action: { type: chrome.declarativeNetRequest.RuleActionType.ALLOW },
      condition: { tabIds: [tabId], requestDomains: SITE_DOMAINS },
    },
  ];
  if (__QUON_TEST__) {
    rules.push({
      id: id + 1,
      priority: 2,
      action: { type: chrome.declarativeNetRequest.RuleActionType.ALLOW },
      condition: { tabIds: [tabId], urlFilter: "|http://localhost:" },
    });
  }
  return rules;
}

let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

export function allowTab(tabId: number): Promise<void> {
  return serial(async () => {
    const id = await idFor(tabId);
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [id, id + 1],
      addRules: allowRules(tabId, id),
    });
  });
}

/** Remove every rule that names this tab: a rule must never outlive its guard. */
export function revokeTab(tabId: number): Promise<void> {
  return serial(async () => {
    const remove = (await chrome.declarativeNetRequest.getSessionRules())
      .filter((r) => r.condition.tabIds?.includes(tabId))
      .map((r) => r.id);
    if (remove.length)
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: remove });
  });
}

/** The tab is gone: drop its rules and its id. */
export function forgetTab(tabId: number): Promise<void> {
  return revokeTab(tabId).then(() =>
    serial(async () => {
      const ids = await readIds();
      delete ids[tabId];
      await chrome.storage.session.set({ [IDS_KEY]: ids });
    }),
  );
}

export async function allowedTabs(): Promise<number[]> {
  const rules = await chrome.declarativeNetRequest.getSessionRules();
  return [...new Set(rules.flatMap((r) => r.condition.tabIds ?? []))];
}
