/**
 * Persistence of the per-conversation ledger, plus the site-wide counters.
 *
 * All access goes through one promise chain, so two tabs redacting at the same
 * time can never hand out the same number: the service worker is a single
 * thread, and the chain keeps each read-modify-write whole across the awaits
 * of the crypto and IndexedDB calls.
 */

import { DRAFT_SCOPE_PREFIX } from "../shared/protocol";
import { scopeExpired } from "../shared/retention";
import { ConversationLedger, CountingAllocator, type LedgerEntry } from "@/lib/redaction-core";

import { kv, scopes } from "./db";
import { open, seal, type Sealed } from "./vault";

interface ScopeRecord {
  sealed: Sealed;
  lastUsed: number;
}

let chain: Promise<unknown> = Promise.resolve();

/** Run `fn` exclusively against the ledger store. */
export function withLedger<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

/** Placeholder numbers are unique per site (claude.ai kept its original key). */
function countersKey(scope: string): string {
  const site = scope.replace(DRAFT_SCOPE_PREFIX, "").split(":")[0];
  return `counters:${site || "claude"}`;
}

async function loadEntries(scope: string): Promise<LedgerEntry[]> {
  const rec = await scopes.get<ScopeRecord>(scope);
  if (!rec) return [];
  return open<LedgerEntry[]>(rec.sealed);
}

async function saveEntries(scope: string, entries: LedgerEntry[]): Promise<void> {
  await scopes.set(scope, {
    sealed: await seal(entries),
    lastUsed: Date.now(),
  } satisfies ScopeRecord);
}

/**
 * Open the scope's ledger, let `fn` use it, then persist entries and counters.
 * Persisted even when `fn` throws: a number handed out must stay used.
 */
export function withScope<T>(
  scope: string,
  fn: (ledger: ConversationLedger) => Promise<T>,
): Promise<T> {
  return withLedger(async () => {
    const COUNTERS = countersKey(scope);
    const counters = (await kv.get<Record<string, number>>(COUNTERS)) ?? {};
    const allocator = new CountingAllocator(counters);
    const ledger = new ConversationLedger(await loadEntries(scope), allocator);
    try {
      return await fn(ledger);
    } finally {
      await kv.set(COUNTERS, allocator.snapshot());
      if (ledger.changed().length) await saveEntries(scope, ledger.entries());
    }
  });
}

/** Values for placeholders issued in this scope; unknown ones are omitted. */
export function lookup(scope: string, placeholders: string[]): Promise<Record<string, string>> {
  return withLedger(async () => {
    const entries = await loadEntries(scope);
    const want = new Set(placeholders);
    const out: Record<string, string> = {};
    for (const e of entries) if (want.has(e.placeholder)) out[e.placeholder] = e.value;
    if (entries.length) {
      const rec = await scopes.get<ScopeRecord>(scope);
      if (rec) await scopes.set(scope, { ...rec, lastUsed: Date.now() });
    }
    return out;
  });
}

/** A new chat gets its id only after the first send; move the draft's entries to it. */
export function adopt(draft: string, scope: string): Promise<void> {
  return withLedger(async () => {
    const draftEntries = await loadEntries(draft);
    if (!draftEntries.length) return;
    const existing = await loadEntries(scope);
    const seen = new Set(existing.map((e) => e.placeholder));
    await saveEntries(scope, [
      ...existing,
      ...draftEntries.filter((e) => !seen.has(e.placeholder)),
    ]);
    await scopes.delete(draft);
  });
}

/** Remove what is past its time: chats after `days`, unsent drafts after one. */
export function purgeOlderThan(days: number): Promise<number> {
  return withLedger(async () => {
    const now = Date.now();
    let removed = 0;
    for (const k of await scopes.keys()) {
      const rec = await scopes.get<ScopeRecord>(String(k));
      if (rec && scopeExpired(String(k), rec.lastUsed, now, days)) {
        await scopes.delete(String(k));
        removed++;
      }
    }
    return removed;
  });
}

export function deleteAll(): Promise<void> {
  return withLedger(() => scopes.clear());
}
