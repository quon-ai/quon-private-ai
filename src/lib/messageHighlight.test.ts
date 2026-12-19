/** What a sent message marks: every spelling the backend redacted, matched
 *  the way the backend placed it, and the placeholders in the anonymized view. */
import { describe, expect, it } from "vitest";

import { highlightSegments } from "./messageHighlight";

const phone = {
  type: "PHONE",
  value: "0171 2468013",
  placeholder: "[PHONE_1]",
  confidence: 0.8,
  spellings: ["01712468013"],
};
const person = { type: "PERSON", value: "Anna", placeholder: "[PERSON_1]", confidence: 0.85 };

describe("highlightSegments", () => {
  it("marks every spelling of a number in the original text", () => {
    expect(highlightSegments("Ruf 0171 2468013 an, oder 01712468013.", [phone], true)).toEqual([
      "Ruf ",
      { match: "0171 2468013", type: "PHONE" },
      " an, oder ",
      { match: "01712468013", type: "PHONE" },
      ".",
    ]);
  });

  it("marks a value in any case, and not inside a longer word", () => {
    // The backend redacts "anna" for a detected "Anna", and leaves "Annabelle".
    expect(highlightSegments("anna und Annabelle", [person], true)).toEqual([
      { match: "anna", type: "PERSON" },
      " und Annabelle",
    ]);
  });

  it("marks the placeholders in the anonymized text", () => {
    expect(highlightSegments("Ruf [PHONE_1] an, oder [PHONE_1].", [phone], false)).toEqual([
      "Ruf ",
      { match: "[PHONE_1]", type: "PHONE" },
      " an, oder ",
      { match: "[PHONE_1]", type: "PHONE" },
      ".",
    ]);
  });

  it("marks nothing without entities", () => {
    expect(highlightSegments("Hallo", [], true)).toEqual(["Hallo"]);
    expect(highlightSegments("Hallo", [], false)).toEqual(["Hallo"]);
  });
});
