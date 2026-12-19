/**
 * The table from placeholder to real value for one conversation.
 *
 * Value-aware: the same person, employer or account gets the same placeholder
 * in every message and every file of the conversation. Keys are normalised so
 * that "Müller, Anna" and "Anna Müller", or an IBAN with and without spaces,
 * are one entry.
 *
 * Numbers come from an allocator that the caller owns. The extension's
 * allocator counts per label for a whole site and never reuses a number, so a
 * placeholder from another conversation (carried over by the provider's own
 * memory) can never collide with one issued here. Lookups are by this
 * conversation only.
 */

import { normalizeRedactValue } from "./spans";
import { placeholderFor } from "./placeholders";

export interface LedgerEntry {
  placeholder: string;
  label: string;
  type: string;
  /** The first surface seen; what re-hydration shows. */
  value: string;
  /** Every surface seen for this entry; the sweep looks for all of them. */
  variants: string[];
  key: string;
}

export interface Allocator {
  next(label: string): number;
}

/** Normalised identity of a value of a type. */
export function ledgerKey(type: string, value: string): string {
  let v = normalizeRedactValue(value).normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
  if (type === "PERSON") {
    v = v.replace(/,/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
  } else if (type === "IBAN") {
    v = v.replace(/\s/g, "");
  } else if (type === "PHONE") {
    v = v.replace(/\D/g, "");
  }
  return `${type}\u0000${v}`;
}

export class ConversationLedger {
  private readonly byKey = new Map<string, LedgerEntry>();
  private readonly byPlaceholder = new Map<string, LedgerEntry>();
  private readonly fresh = new Set<string>();

  constructor(
    entries: readonly LedgerEntry[],
    private readonly allocator: Allocator,
  ) {
    for (const e of entries) {
      const copy = { ...e, variants: [...e.variants] };
      this.byKey.set(copy.key, copy);
      this.byPlaceholder.set(copy.placeholder, copy);
    }
  }

  lookupKey(key: string): LedgerEntry | undefined {
    return this.byKey.get(key);
  }

  get(placeholder: string): LedgerEntry | undefined {
    return this.byPlaceholder.get(placeholder);
  }

  /** The entry for this value, created with a new number if it is new. */
  assign(type: string, label: string, surface: string): LedgerEntry {
    const key = ledgerKey(type, surface);
    const seen = this.byKey.get(key);
    if (seen) {
      if (!seen.variants.includes(surface)) {
        seen.variants.push(surface);
        this.fresh.add(seen.placeholder);
      }
      return seen;
    }
    const placeholder = placeholderFor(label, this.allocator.next(label));
    const entry: LedgerEntry = {
      placeholder,
      label,
      type,
      value: surface,
      variants: [surface],
      key,
    };
    this.byKey.set(key, entry);
    this.byPlaceholder.set(placeholder, entry);
    this.fresh.add(placeholder);
    return entry;
  }

  entries(): LedgerEntry[] {
    return [...this.byKey.values()];
  }

  /** Entries created or extended since construction, for persistence. */
  changed(): LedgerEntry[] {
    return [...this.fresh].map((p) => this.byPlaceholder.get(p)!).filter(Boolean);
  }

  /** placeholder -> value, for re-hydration. */
  rehydrationMap(): Record<string, string> {
    const map: Record<string, string> = {};
    for (const e of this.byKey.values()) map[e.placeholder] = e.value;
    return map;
  }
}

/** An allocator that counts from given starting points; the extension persists it. */
export class CountingAllocator implements Allocator {
  constructor(private readonly counters: Record<string, number> = {}) {}
  next(label: string): number {
    const n = (this.counters[label] ?? 0) + 1;
    this.counters[label] = n;
    return n;
  }
  snapshot(): Record<string, number> {
    return { ...this.counters };
  }
}
