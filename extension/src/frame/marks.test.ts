import { describe, expect, it } from "vitest";

import type { OutSpan } from "@/lib/redaction-core";

import { addRedaction, buildMarks, EMPTY_SELECTION, segment, toggle } from "./marks";

const span = (
  surface: string,
  type: string,
  key = `${type}\u0000${surface.toLowerCase()}`,
): OutSpan => ({
  start: 0,
  end: surface.length,
  type,
  placeholder: `[${type}_1]`,
  surface,
  replacement: `[${type}_1]`,
  confidence: 1,
  source: "server",
  key,
});

const TEXT =
  "Sehr geehrter Herr Beispielmann, Bernd Beispielmann wohnt in der Musterstraße 12. Beispielmannstraße bleibt.";

describe("buildMarks", () => {
  it("merges a value seen twice and puts the longer value first", () => {
    const marks = buildMarks(
      [
        span("Beispielmann", "PERSON"),
        span("Bernd Beispielmann", "PERSON"),
        span("beispielmann", "PERSON", "k2"),
      ],
      EMPTY_SELECTION,
    );
    expect(marks.map((m) => m.value)).toEqual(["Bernd Beispielmann", "Beispielmann"]);
    expect(marks[1].keys).toEqual(["PERSON\u0000beispielmann", "k2"]);
  });

  it("keeps released values with their spelling and marks manual ones", () => {
    const marks = buildMarks([span("Musterstraße 12", "ADDRESS"), span("Herr", "CUSTOM")], {
      released: [
        { key: "PERSON\u0000beispielmann bernd", value: "Bernd Beispielmann", type: "PERSON" },
      ],
      alwaysRedact: ["herr"],
    });
    expect(marks.find((m) => m.value === "Bernd Beispielmann")?.state).toBe("released");
    expect(marks.find((m) => m.value === "Herr")?.state).toBe("manual");
    expect(marks.find((m) => m.value === "Musterstraße 12")?.state).toBe("redacted");
  });
});

describe("segment", () => {
  it("marks every occurrence, longest value first, never inside a longer word", () => {
    const marks = buildMarks(
      [span("Beispielmann", "PERSON"), span("Bernd Beispielmann", "PERSON")],
      EMPTY_SELECTION,
    );
    const segs = segment(TEXT, marks);
    expect(segs.filter((s) => s.mark).map((s) => s.text)).toEqual([
      "Beispielmann",
      "Bernd Beispielmann",
    ]);
    expect(segs.map((s) => s.text).join("")).toBe(TEXT);
  });

  it("matches across a different whitespace run", () => {
    const marks = buildMarks([span("Musterstraße 12", "ADDRESS")], EMPTY_SELECTION);
    const segs = segment("in der Musterstraße\n12.", marks);
    expect(segs.find((s) => s.mark)?.text).toBe("Musterstraße\n12");
  });

  it("returns the text unmarked when there is nothing to mark", () => {
    expect(segment("nichts", [])).toEqual([{ text: "nichts", mark: null }]);
  });
});

describe("toggle and addRedaction", () => {
  it("releases a redacted value and redacts it again", () => {
    const [mark] = buildMarks([span("Bernd Beispielmann", "PERSON")], EMPTY_SELECTION);
    const released = toggle(mark, EMPTY_SELECTION);
    expect(released.released).toEqual([
      { key: mark.keys[0], value: "Bernd Beispielmann", type: "PERSON" },
    ]);
    const [again] = buildMarks([], released);
    expect(again.state).toBe("released");
    expect(toggle(again, released).released).toEqual([]);
  });

  it("drops a manual value from the list when it is clicked", () => {
    const sel = { released: [], alwaysRedact: ["Herr"] };
    const [mark] = buildMarks([span("Herr", "CUSTOM")], sel);
    expect(toggle(mark, sel).alwaysRedact).toEqual([]);
  });

  it("adds a selection once, and a released value goes back to redacted", () => {
    const sel = {
      released: [{ key: "k", value: "Bernd Beispielmann", type: "PERSON" }],
      alwaysRedact: [],
    };
    const next = addRedaction(" Bernd Beispielmann ", sel);
    expect(next).toEqual({ released: [], alwaysRedact: ["Bernd Beispielmann"] });
    expect(addRedaction("bernd beispielmann", next)).toEqual(next);
  });
});
