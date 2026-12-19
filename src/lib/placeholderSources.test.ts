/** Lining a scrubbed text up with its original, so un-redacting an entity puts
 *  back what each place said rather than one reported spelling. */
import { describe, expect, it } from "vitest";

import { placeholderSources, withOccurrences, type PlacedItem } from "./placeholderSources";

const phone = {
  placeholder: "[PHONE_1]",
  value: "0171 2468013",
  spellings: ["01712468013"],
};

describe("placeholderSources", () => {
  it("finds each place's own spelling, in order", () => {
    const sources = placeholderSources(
      "Ruf 01712468013 an, sonst 0171 2468013 oder 01712468013.",
      "Ruf [PHONE_1] an, sonst [PHONE_1] oder [PHONE_1].",
      [phone],
    );
    expect(sources?.get("[PHONE_1]")).toEqual(["01712468013", "0171 2468013", "01712468013"]);
  });

  it("keeps the case the user wrote", () => {
    const iban = { placeholder: "[IBAN_1]", value: "DE89 3704 0044 0532 0130 00" };
    const sources = placeholderSources(
      "Konto de89 3704 0044 0532 0130 00 bitte",
      "Konto [IBAN_1] bitte",
      [iban],
    );
    expect(sources?.get("[IBAN_1]")).toEqual(["de89 3704 0044 0532 0130 00"]);
  });

  it("lines up placeholders that stand next to each other", () => {
    const person = { placeholder: "[PERSON_1]", value: "Anna" };
    const sources = placeholderSources("Anna0171 2468013", "[PERSON_1][PHONE_1]", [person, phone]);
    expect(sources?.get("[PERSON_1]")).toEqual(["Anna"]);
    expect(sources?.get("[PHONE_1]")).toEqual(["0171 2468013"]);
  });

  it("reads a decomposed umlaut the way the backend does", () => {
    const person = { placeholder: "[PERSON_1]", value: "Jürgen" };
    const sources = placeholderSources("Gruß an Jürgen", "Gruß an [PERSON_1]", [person]);
    expect(sources?.get("[PERSON_1]")).toEqual(["Jürgen"]);
  });

  it("treats a placeholder the user typed as text", () => {
    const sources = placeholderSources(
      "Schreib [EMAIL_9] an 0171 2468013",
      "Schreib [EMAIL_9] an [PHONE_1]",
      [phone],
    );
    expect(sources?.get("[PHONE_1]")).toEqual(["0171 2468013"]);
  });

  it("gives up when the texts do not line up", () => {
    expect(placeholderSources("Ruf 030 1234567 an", "Ruf [PHONE_1] an", [phone])).toBeNull();
    expect(placeholderSources("Ruf 0171 2468013 an!", "Ruf [PHONE_1] an", [phone])).toBeNull();
    expect(placeholderSources("Hallo 0171 2468013", "Hi [PHONE_1]", [phone])).toBeNull();
  });

  it("has nothing to find without entities", () => {
    expect(placeholderSources("Hallo", "Hallo", [])).toEqual(new Map());
  });
});

describe("withOccurrences", () => {
  const original = "Ruf 0171 2468013, abends 01712468013. Code hunter2";
  const scrubbed = "Ruf [PHONE_1], abends [PHONE_1]. Code hunter2";
  const manual = { placeholder: "[CRED_1]", value: "hunter2", isManual: true };

  it("tells each detected item what its places said, and leaves manual ones", () => {
    const [p, m] = withOccurrences<PlacedItem>([phone, manual], original, scrubbed);
    expect(p.occurrences).toEqual(["0171 2468013", "01712468013"]);
    expect(m).toBe(manual);
  });

  it("returns the items unchanged when the texts do not line up", () => {
    const items = [phone, manual];
    expect(withOccurrences(items, "etwas anderes", scrubbed)).toBe(items);
  });
});
