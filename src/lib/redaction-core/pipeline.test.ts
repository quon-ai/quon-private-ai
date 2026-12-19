import { describe, expect, it } from "vitest";

import { alignScrubbed, AlignmentError } from "./align";
import { splitForScrub } from "./chunk";
import { ConversationLedger, CountingAllocator, ledgerKey } from "./ledger";
import { normalizeForScrub } from "./normalize";
import { redactText, SurvivorError, type ScrubFn, type ScrubPieceResult } from "./pipeline";
import { escapePlaceholderLiterals, findPlaceholders } from "./placeholders";
import { findBirthDates, PROFILES } from "./policy";

/**
 * A stand-in for /scrub that behaves like the server: it replaces every
 * case-insensitive, word-bounded occurrence of the values it "detects" with
 * per-call indexed placeholders, numbering from 1 on every call.
 */
function fakeScrub(detect: Array<{ type: string; label: string; value: string }>): ScrubFn {
  return async (text: string): Promise<ScrubPieceResult> => {
    const counters: Record<string, number> = {};
    const entities: ScrubPieceResult["entities"] = [];
    const hits: Array<{ start: number; end: number; placeholder: string }> = [];
    for (const d of detect) {
      const re = new RegExp(d.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
      let placeholder: string | null = null;
      for (const m of text.matchAll(re)) {
        const start = m.index ?? 0;
        const end = start + m[0].length;
        const before = start > 0 ? text[start - 1] : " ";
        const after = end < text.length ? text[end] : " ";
        if (/[\p{L}\p{N}_]/u.test(before) || /[\p{L}\p{N}_]/u.test(after)) continue;
        if (hits.some((h) => h.start < end && start < h.end)) continue;
        if (!placeholder) {
          counters[d.label] = (counters[d.label] ?? 0) + 1;
          placeholder = `[${d.label}_${counters[d.label]}]`;
          entities.push({ type: d.type, value: d.value, placeholder, confidence: 0.9 });
        }
        hits.push({ start, end, placeholder });
      }
    }
    hits.sort((a, b) => a.start - b.start);
    let out = "";
    let at = 0;
    for (const h of hits) {
      out += text.slice(at, h.start) + h.placeholder;
      at = h.end;
    }
    out += text.slice(at);
    return { scrubbed: out, entities, metadata: { fallback_mode: false, gliner_used: true } };
  };
}

const ANNA = { type: "PERSON", label: "PERSON", value: "Anna Beispiel" };
const IBAN = { type: "IBAN", label: "IBAN", value: "DE02 1203 0000 0000 2020 51" };

function ledger(counters: Record<string, number> = {}) {
  return new ConversationLedger([], new CountingAllocator(counters));
}

describe("alignScrubbed", () => {
  it("recovers spans and surfaces", () => {
    const original = "Hallo Anna Beispiel, IBAN DE02 1203 0000 0000 2020 51.";
    const spans = alignScrubbed(original, "Hallo [PERSON_1], IBAN [IBAN_1].", [
      { type: "PERSON", value: "Anna Beispiel", placeholder: "[PERSON_1]", confidence: 1 },
      { type: "IBAN", value: "DE02120300000000202051", placeholder: "[IBAN_1]", confidence: 1 },
    ]);
    expect(spans.map((s) => s.surface)).toEqual(["Anna Beispiel", "DE02 1203 0000 0000 2020 51"]);
  });

  it("rejects a truncated result", () => {
    expect(() =>
      alignScrubbed("Anna Beispiel wohnt hier.", "[PERSON_1] wohnt", [
        { type: "PERSON", value: "Anna Beispiel", placeholder: "[PERSON_1]", confidence: 1 },
      ]),
    ).toThrow(AlignmentError);
  });

  it("rejects changed text", () => {
    expect(() => alignScrubbed("Hallo Welt", "Hallo Erde", [])).toThrow(AlignmentError);
  });

  it("rejects a placeholder that covers something other than its value", () => {
    expect(() =>
      alignScrubbed("Hallo Bernd Beispiel.", "Hallo [PERSON_1].", [
        { type: "PERSON", value: "Anna Beispiel", placeholder: "[PERSON_1]", confidence: 1 },
      ]),
    ).toThrow(AlignmentError);
  });

  it("handles the same value twice and placeholders back to back", () => {
    const spans = alignScrubbed("Anna Anna Bo", "[PERSON_1] [PERSON_1] [PERSON_2]", [
      { type: "PERSON", value: "Anna", placeholder: "[PERSON_1]", confidence: 1 },
      { type: "PERSON", value: "Bo", placeholder: "[PERSON_2]", confidence: 1 },
    ]);
    expect(spans.map((s) => [s.start, s.end])).toEqual([
      [0, 4],
      [5, 9],
      [10, 12],
    ]);
  });
});

describe("splitForScrub", () => {
  it("never cuts a value written without spaces on a long line", () => {
    // A newline-free 20k line with an IBAN straddling character 8000: the old
    // splitter hard-sliced at 8000 and cut the IBAN in two.
    const iban = "DE02120300000000202051";
    const head = "x ".repeat(3995); // 7990 characters
    const text = head + iban + " " + "y ".repeat(6000);
    const pieces = splitForScrub(text, 8000);
    expect(pieces.join("")).toBe(text);
    expect(pieces.some((p) => p.includes(iban))).toBe(true);
    expect(pieces.every((p) => p.length <= 8000)).toBe(true);
  });
});

describe("normalizeForScrub", () => {
  it("removes what hides a value from detection", () => {
    expect(normalizeForScrub("Mül\u00ADler", "message")).toBe("Müller");
    expect(normalizeForScrub("An\u200Bna", "message")).toBe("Anna");
    expect(normalizeForScrub("Anna\u00A0Beispiel", "message")).toBe("Anna Beispiel");
    expect(normalizeForScrub("Bei-\nspiel", "document")).toBe("Beispiel");
    expect(normalizeForScrub("\uFB01nanz", "document")).toBe("finanz");
  });

  it("neutralises placeholder literals in the input", () => {
    const t = escapePlaceholderLiterals("siehe [PERSON_2] und PERSON_3");
    expect(findPlaceholders(t)).toEqual([]);
  });
});

describe("ledger", () => {
  it("treats name order and IBAN spacing as one value", () => {
    expect(ledgerKey("PERSON", "Beispiel, Anna")).toBe(ledgerKey("PERSON", "Anna Beispiel"));
    expect(ledgerKey("IBAN", "DE02 1203 0000 0000 2020 51")).toBe(
      ledgerKey("IBAN", "DE02120300000000202051"),
    );
  });

  it("never reuses a number", () => {
    const l = ledger({ PERSON: 7 });
    expect(l.assign("PERSON", "PERSON", "Anna Beispiel").placeholder).toBe("[PERSON_8]");
    expect(l.assign("PERSON", "PERSON", "Anna Beispiel").placeholder).toBe("[PERSON_8]");
    expect(l.assign("PERSON", "PERSON", "Bernd Muster").placeholder).toBe("[PERSON_9]");
  });
});

describe("redactText", () => {
  it("gives the same person one placeholder across a message and two documents", async () => {
    const l = ledger();
    const scrub = fakeScrub([ANNA]);
    const a = await redactText({
      text: "Ich bin Anna Beispiel.",
      kind: "message",
      scrub,
      ledger: l,
      policy: PROFILES.finance,
    });
    const b = await redactText({
      text: "Versicherte: Anna Beispiel",
      kind: "document",
      scrub,
      ledger: l,
      policy: PROFILES.finance,
    });
    // In the payslip the detector misses the name inside a table cell; the
    // sweep still replaces it because the conversation knows it.
    const c = await redactText({
      text: "Name\tAnna Beispiel\nBrutto\t4.800,00 EUR",
      kind: "document",
      scrub: fakeScrub([]),
      ledger: l,
      policy: PROFILES.finance,
    });
    expect(a.text).toBe("Ich bin [PERSON_1].");
    expect(b.text).toBe("Versicherte: [PERSON_1]");
    expect(c.text).toBe("Name\t[PERSON_1]\nBrutto\t4.800,00 EUR");
    expect(c.amountsKept).toBe(1);
  });

  it("sweeps a genitive", async () => {
    const l = ledger();
    await redactText({
      text: "Anna Beispiel",
      kind: "message",
      scrub: fakeScrub([ANNA]),
      ledger: l,
      policy: PROFILES.general,
    });
    const r = await redactText({
      text: "Anna Beispiels Rente",
      kind: "message",
      scrub: fakeScrub([]),
      ledger: l,
      policy: PROFILES.general,
    });
    expect(r.text).toBe("[PERSON_1]s Rente");
  });

  it("finds a value that a piece cut separates", async () => {
    // The IBAN sits right across the cut; neither piece holds all of it, the
    // boundary window does.
    const before = "a ".repeat(40);
    const text = before + IBAN.value + " ende";
    const r = await redactText({
      text,
      kind: "document",
      scrub: fakeScrub([IBAN]),
      ledger: ledger(),
      policy: PROFILES.finance,
      pieceChars: before.length + 8,
    });
    expect(r.text).toBe(before + "[IBAN_1] ende");
  });

  it("reduces a labelled birth date to the year and keeps other dates", async () => {
    const r = await redactText({
      text: "Geburtsdatum: 14.03.1961\nBeitragszeit 01.09.1980 bis 31.12.2024",
      kind: "document",
      scrub: fakeScrub([]),
      ledger: ledger(),
      policy: PROFILES.finance,
    });
    expect(r.text).toBe("Geburtsdatum: 1961\nBeitragszeit 01.09.1980 bis 31.12.2024");
  });

  it("sends a released value in clear", async () => {
    const l = ledger();
    const r = await redactText({
      text: "Anna Beispiel",
      kind: "message",
      scrub: fakeScrub([ANNA]),
      ledger: l,
      policy: PROFILES.general,
      released: new Set([ledgerKey("PERSON", "Anna Beispiel")]),
    });
    expect(r.text).toBe("Anna Beispiel");
  });

  it("fails closed when a manual term survives", async () => {
    await expect(
      redactText({
        text: "Projekt Falke",
        kind: "message",
        scrub: fakeScrub([]),
        ledger: ledger(),
        policy: PROFILES.general,
        alwaysRedact: ["Falke"],
      }),
    ).rejects.toThrow(SurvivorError);
  });

  it("reports names as incomplete when one piece missed the name model", async () => {
    const full = fakeScrub([ANNA]);
    let call = 0;
    // Pieces of 40 characters: the second answer says GLiNER did not run.
    const flaky: ScrubFn = async (t) => {
      const r = await full(t);
      return call++ === 1 ? { ...r, metadata: { ...r.metadata, gliner_used: false } } : r;
    };
    const run = (scrub: ScrubFn) =>
      redactText({
        text: "Anna Beispiel schreibt. ".repeat(8),
        kind: "document",
        scrub,
        ledger: ledger(),
        policy: PROFILES.general,
        pieceChars: 40,
      });
    expect((await run(full)).namesComplete).toBe(true);
    expect((await run(flaky)).namesComplete).toBe(false);
    // A server that does not report the field is one without the name model.
    const silent: ScrubFn = async (t) => {
      const r = await full(t);
      return { ...r, metadata: { fallback_mode: false } };
    };
    expect((await run(silent)).namesComplete).toBe(false);
  });

  it("fails closed on a truncating server", async () => {
    const truncating: ScrubFn = async (t) => ({
      scrubbed: t.slice(0, 5),
      entities: [],
      metadata: { fallback_mode: false },
    });
    await expect(
      redactText({
        text: "Hallo Welt",
        kind: "message",
        scrub: truncating,
        ledger: ledger(),
        policy: PROFILES.general,
      }),
    ).rejects.toThrow(AlignmentError);
  });
});

describe("findBirthDates", () => {
  it("finds labelled dates in the common forms", () => {
    const years = (t: string) => findBirthDates(t).map((h) => h.year);
    expect(years("geb. 3.4.61")).toEqual(["1961"]);
    expect(years("Geburtsdatum der versicherten Person: 14.03.1961")).toEqual(["1961"]);
    expect(years("date of birth 1961-03-14")).toEqual(["1961"]);
    expect(years("geboren am 14. März 1961")).toEqual(["1961"]);
    expect(years("Zahltag 14.03.2024")).toEqual([]);
  });
});
