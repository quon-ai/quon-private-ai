/**
 * Which sites QUON works on, and switching one off.
 *
 * The content scripts are registered here, not in the manifest, so a site the
 * user switched off gets none of them: no frame, no guards, nothing replaced
 * in the page. Its requests are let through by a dynamic allow rule, because
 * the static rule set still denies them.
 *
 * Every failure here leaves a site closed rather than open: a site with no
 * scripts and no allow rule cannot send at all.
 */
import type { SiteId } from "../shared/protocol";

declare const __QUON_FIXTURE__: string | null;

export interface Site {
  id: SiteId;
  label: string;
  matches: string[];
  excludeMatches: string[];
  /** Hosts the site sends to; the allow rule for a switched-off site names them. */
  domains: string[];
}

// Test builds serve both fixtures from one local origin: ChatGPT's under /gpt.
const FIX = __QUON_FIXTURE__;

export const SITES: Site[] = [
  {
    id: "claude",
    label: "claude.ai",
    matches: ["https://claude.ai/*", ...(FIX ? [`${FIX}/*`] : [])],
    excludeMatches: FIX ? [`${FIX}/gpt*`] : [],
    domains: ["claude.ai"],
  },
  {
    id: "chatgpt",
    label: "chatgpt.com",
    matches: ["https://chatgpt.com/*", ...(FIX ? [`${FIX}/gpt*`] : [])],
    excludeMatches: [],
    domains: ["chatgpt.com", "oaiusercontent.com"],
  },
];

const ALLOW_RULE_BASE = 900;

export function siteOfUrl(url: string | undefined): Site | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (FIX && u.origin === FIX) return u.pathname.startsWith("/gpt") ? SITES[1] : SITES[0];
  return (
    SITES.find((s) => s.domains.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`))) ??
    null
  );
}

function scriptsFor(site: Site): chrome.scripting.RegisteredContentScript[] {
  const common = {
    matches: site.matches,
    excludeMatches: site.excludeMatches.length ? site.excludeMatches : undefined,
    runAt: "document_start" as const,
    allFrames: true,
    // Chrome allows the about:blank fallback only for patterns with the path
    // /*; the test fixture's /gpt* pattern goes without it.
    matchOriginAsFallback: site.matches.every((m) => m.endsWith("/*")),
    persistAcrossSessions: true,
  };
  return [
    {
      ...common,
      id: `page-guard:${site.id}`,
      js: ["page-guard.js"],
      world: "MAIN" as chrome.scripting.ExecutionWorld,
    },
    { ...common, id: `content:${site.id}`, js: ["content.js"] },
  ];
}

let chain: Promise<unknown> = Promise.resolve();

/** Make the registered scripts and the allow rules match the switched-off list. */
export function syncSites(off: readonly SiteId[]): Promise<void> {
  const run = async () => {
    const registered = new Set(
      (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id),
    );
    const wanted = SITES.filter((s) => !off.includes(s.id)).flatMap(scriptsFor);
    const drop = [...registered].filter((id) => !wanted.some((w) => w.id === id));
    if (drop.length) await chrome.scripting.unregisterContentScripts({ ids: drop });
    const add = wanted.filter((w) => !registered.has(w.id));
    if (add.length) await chrome.scripting.registerContentScripts(add);

    const rules: chrome.declarativeNetRequest.Rule[] = [];
    SITES.forEach((s, i) => {
      if (!off.includes(s.id)) return;
      rules.push({
        id: ALLOW_RULE_BASE + i * 2,
        priority: 2,
        action: { type: chrome.declarativeNetRequest.RuleActionType.ALLOW },
        condition: { requestDomains: s.domains },
      });
      if (FIX) {
        rules.push({
          id: ALLOW_RULE_BASE + i * 2 + 1,
          priority: 2,
          action: { type: chrome.declarativeNetRequest.RuleActionType.ALLOW },
          condition: { urlFilter: `|${FIX}/` },
        });
      }
    });
    const current = (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id);
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: current.filter((id) => id >= ALLOW_RULE_BASE && id < ALLOW_RULE_BASE + 100),
      addRules: rules,
    });
  };
  const next = chain.then(run, run);
  chain = next.catch(() => undefined);
  return next;
}

/** Open tabs of a site, for a reload after switching it. */
export async function tabsOf(site: Site): Promise<chrome.tabs.Tab[]> {
  const tabs = await chrome.tabs.query({ url: site.matches });
  return tabs.filter((t) => siteOfUrl(t.url) === site);
}
