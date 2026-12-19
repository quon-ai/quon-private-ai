import { describe, expect, it } from "vitest";

import {
  drawable,
  markdownToPdfDefinition,
  PDF_MAX_CHARS,
  renderMarkdownPdf,
  type PdfNode,
} from "./markdownPdf";

const runs = (node: PdfNode) => node.text as PdfNode[];

describe("markdownToPdfDefinition", () => {
  it("maps headings and paragraphs, keeping inline styles on the runs", () => {
    const def = markdownToPdfDefinition("# Kündigung\n\nHiermit **kündige** ich *fristgerecht*.");
    expect(def.content[0]).toMatchObject({ style: "h1" });
    expect(runs(def.content[0])[0].text).toBe("Kündigung");
    expect(runs(def.content[1])).toEqual([
      { text: "Hiermit " },
      { text: "kündige", bold: true },
      { text: " ich " },
      { text: "fristgerecht", italics: true },
      { text: "." },
    ]);
  });

  it("nests styles: bold inside italic carries both", () => {
    const def = markdownToPdfDefinition("*kursiv und **fett***");
    expect(runs(def.content[0])).toContainEqual({ text: "fett", italics: true, bold: true });
  });

  it("builds bullet, numbered and nested lists", () => {
    const def = markdownToPdfDefinition("- eins\n- zwei\n  1. a\n  2. b\n\n3. drei\n4. vier");
    const ul = def.content[0].ul as PdfNode[];
    expect(ul).toHaveLength(2);
    const nested = (ul[1].stack as PdfNode[])[1];
    expect(nested.ol).toHaveLength(2);
    expect(def.content[1]).toMatchObject({ start: 3 });
  });

  it("marks task items in plain characters the font has", () => {
    const def = markdownToPdfDefinition("- [x] erledigt\n- [ ] offen");
    const [done, open] = def.content[0].ul as PdfNode[];
    expect(runs(done)[0].text).toBe("[x] ");
    expect(runs(open)[0].text).toBe("[ ] ");
  });

  it("lays a table out with a repeated, shaded header and column alignment", () => {
    const def = markdownToPdfDefinition("| Posten | Betrag |\n| --- | ---: |\n| Miete | 900 € |");
    const t = def.content[0].table as { headerRows: number; widths: string[]; body: PdfNode[][] };
    expect(t.headerRows).toBe(1);
    expect(t.widths).toEqual(["*", "*"]);
    expect(t.body[0][0]).toMatchObject({ bold: true });
    expect(t.body[1][1]).toMatchObject({ alignment: "right" });
    expect(runs(t.body[1][1])[0].text).toBe("900 €");
  });

  it("pads a short table row instead of producing a ragged body", () => {
    const def = markdownToPdfDefinition("| a | b | c |\n| - | - | - |\n| 1 |");
    const t = def.content[0].table as { body: PdfNode[][] };
    expect(t.body.every((row) => row.length === 3)).toBe(true);
  });

  it("keeps web and mail links and drops every other scheme", () => {
    const def = markdownToPdfDefinition(
      "[ok](https://example.org) [mail](mailto:a@example.org) [nein](javascript:alert(1))",
    );
    const r = runs(def.content[0]);
    expect(r.find((x) => x.text === "ok")).toMatchObject({ link: "https://example.org" });
    expect(r.find((x) => x.text === "mail")).toMatchObject({ link: "mailto:a@example.org" });
    expect(r.find((x) => x.text === "nein")).not.toHaveProperty("link");
  });

  it("turns quotes, code blocks and rules into blocks of their own", () => {
    const def = markdownToPdfDefinition("> Zitat\n\n```\n  eingerückt\n```\n\n---\n\nEnde");
    expect(def.content).toHaveLength(4);
    const code = (def.content[1].table as { body: PdfNode[][] }).body[0][0];
    expect(code).toMatchObject({ text: "  eingerückt", preserveLeadingSpaces: true });
    expect(def.content[2]).toHaveProperty("canvas");
  });

  it("strips HTML tags and keeps the text", () => {
    const def = markdownToPdfDefinition("Zeile eins<br>Zeile zwei\n\n<div>Block</div>");
    expect(
      runs(def.content[0])
        .map((x) => x.text)
        .join(""),
    ).toBe("Zeile eins\nZeile zwei");
    expect(def.content[1]).toMatchObject({ text: "Block" });
  });

  it("numbers pages only when there is more than one", () => {
    const def = markdownToPdfDefinition("Text", "Titel");
    expect(def.info.title).toBe("Titel");
    expect(def.footer(1, 1)).toBeNull();
    expect(def.footer(2, 3)).toMatchObject({ text: "2 / 3" });
  });
});

describe("drawable", () => {
  it("replaces symbols the font lacks and drops emoji", () => {
    expect(drawable("A → B ✓ fertig 🎉")).toBe("A -> B √ fertig ");
    expect(drawable("Größe: 5 € – „gut“")).toBe("Größe: 5 € – „gut“");
  });
});

describe("renderMarkdownPdf", () => {
  it("returns a PDF", async () => {
    const bytes = await renderMarkdownPdf(
      "# Titel\n\nText mit äöü und einer | Tabelle |\n",
      "Titel",
    );
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(2000);
  });

  it("refuses empty and oversized input", async () => {
    await expect(renderMarkdownPdf("  ")).rejects.toThrow(/nothing/);
    await expect(renderMarkdownPdf("x".repeat(PDF_MAX_CHARS + 1))).rejects.toThrow(/too long/);
  });
});
