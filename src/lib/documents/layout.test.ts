import { describe, expect, it } from "vitest";

import { jsPDF } from "jspdf";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

import { delimitedToMarkdown, htmlToMarkdown } from "./htmlToMarkdown";
import { itemsFromTextContent, layoutPage, type TextItem } from "./layout";

/** One text item per cell, positioned like a PDF writer would. Amounts are
 *  right-aligned at `right`, as on a real payslip. */
function row(y: number, cells: Array<{ text: string; x?: number; right?: number }>): TextItem[] {
  return cells.map((c) => {
    const width = c.text.length * 5;
    const x = c.right !== undefined ? c.right - width : (c.x ?? 0);
    return { str: c.text, x, y, width, height: 10 };
  });
}

/** A synthetic payslip: names and numbers are invented. */
function payslipItems(): TextItem[] {
  return [
    ...row(800, [{ text: "Entgeltabrechnung Mai 2026", x: 50 }]),
    ...row(780, [{ text: "Herr Bernd Beispielmann, Musterweg 12, 12345 Musterstadt", x: 50 }]),
    ...row(740, [
      { text: "Lohnart", x: 50 },
      { text: "Bezeichnung", x: 110 },
      { text: "Betrag", right: 500 },
    ]),
    ...row(725, [
      { text: "1000", x: 50 },
      { text: "Gehalt", x: 110 },
      { text: "4.812,50", right: 500 },
    ]),
    ...row(710, [
      { text: "2310", x: 50 },
      { text: "Vermögenswirksame Leistung", x: 110 },
      { text: "40,00", right: 500 },
    ]),
    ...row(695, [
      { text: "9100", x: 50 },
      { text: "Rentenversicherung AN-Anteil 9,3 %", x: 110 },
      { text: "-451,28", right: 500 },
    ]),
    ...row(650, [{ text: "Auszahlungsbetrag 3.120,44 EUR", x: 50 }]),
  ];
}

describe("layoutPage", () => {
  it("rebuilds a payslip table with every amount on its label's row", () => {
    const r = layoutPage(payslipItems());
    expect(r.layout).toBe("table");
    expect(r.tables).toBe(1);
    const lines = r.markdown.split("\n");
    expect(lines).toContain("| Lohnart | Bezeichnung | Betrag |");
    expect(lines).toContain("| 1000 | Gehalt | 4.812,50 |");
    expect(lines).toContain("| 2310 | Vermögenswirksame Leistung | 40,00 |");
    expect(lines).toContain("| 9100 | Rentenversicherung AN-Anteil 9,3 % | -451,28 |");
    expect(r.markdown).toContain("Auszahlungsbetrag 3.120,44 EUR");
  });

  it("does not claim a table for two aligned lines", () => {
    const r = layoutPage([
      ...row(700, [
        { text: "Datum", x: 50 },
        { text: "01.05.2026", x: 300 },
      ]),
      ...row(680, [
        { text: "Seite", x: 50 },
        { text: "1 von 2", x: 300 },
      ]),
    ]);
    expect(r.layout).toBe("rows");
    expect(r.markdown).toBe("Datum\t01.05.2026\nSeite\t1 von 2");
  });

  it("keeps prose as prose", () => {
    const r = layoutPage([
      { str: "Sehr geehrte Frau Beispiel,", x: 50, y: 700, width: 130, height: 10 },
      { str: "anbei Ihre Renteninformation.", x: 50, y: 686, width: 140, height: 10 },
    ]);
    expect(r.layout).toBe("flat");
    expect(r.markdown).toBe("Sehr geehrte Frau Beispiel,\nanbei Ihre Renteninformation.");
  });

  it("joins items of one word written in pieces", () => {
    const r = layoutPage([
      { str: "Renten", x: 50, y: 700, width: 30, height: 10 },
      { str: "information", x: 80, y: 700, width: 55, height: 10 },
    ]);
    expect(r.markdown).toBe("Renteninformation");
  });
});

describe("a real PDF through pdf.js", () => {
  it("takes the table path for a generated statement", async () => {
    const doc = new jsPDF({ unit: "pt", format: "a4" });
    doc.setFontSize(10);
    doc.text("Renteninformation 2026 (synthetisch)", 50, 60);
    const rows = [
      ["Zeitraum", "Entgeltpunkte", "Beitrag"],
      ["01.09.1980 - 31.12.1990", "8,4123", "21.340,00 EUR"],
      ["01.01.1991 - 31.12.2010", "23,9011", "98.112,40 EUR"],
      ["01.01.2011 - 31.12.2025", "17,2004", "121.780,15 EUR"],
    ];
    rows.forEach((r, i) => {
      const y = 100 + i * 16;
      doc.text(r[0], 50, y);
      doc.text(r[1], 260, y);
      doc.text(r[2], 520, y, { align: "right" });
    });
    const data = new Uint8Array(doc.output("arraybuffer"));
    const pdf = await pdfjs.getDocument({ data }).promise;
    const page = await pdf.getPage(1);
    const content = await page.getTextContent();
    const r = layoutPage(itemsFromTextContent(content.items));

    expect(r.layout).toBe("table");
    expect(r.markdown).toContain("| Zeitraum | Entgeltpunkte | Beitrag |");
    expect(r.markdown).toContain("| 01.01.1991 - 31.12.2010 | 23,9011 | 98.112,40 EUR |");
  });
});

describe("htmlToMarkdown", () => {
  it("keeps a mammoth table as a table", () => {
    const html =
      "<h2>Versicherungsschein</h2><p>Versicherungsnehmer: Bernd Beispielmann</p>" +
      "<table><tr><td><p>Baustein</p></td><td><p>Beitrag monatlich</p></td></tr>" +
      "<tr><td><p>Berufsunfähigkeit</p></td><td><p>48,20 &euro;</p></td></tr>" +
      "<tr><td><p>Risikoleben</p></td><td><p>12,90 &#8364;</p></td></tr></table>" +
      "<ul><li>Laufzeit bis 2041</li><li>Dynamik 3&nbsp;%</li></ul>";
    expect(htmlToMarkdown(html)).toBe(
      [
        "## Versicherungsschein",
        "Versicherungsnehmer: Bernd Beispielmann",
        "| Baustein | Beitrag monatlich |\n| --- | --- |\n| Berufsunfähigkeit | 48,20 € |\n| Risikoleben | 12,90 € |",
        "- Laufzeit bis 2041",
        "- Dynamik 3 %",
      ].join("\n\n"),
    );
  });
});

describe("delimitedToMarkdown", () => {
  it("reads a German CSV export", () => {
    const csv =
      'ISIN;Bezeichnung;Stück;Kurswert\nDE0000000001;"Musterfonds; thesaurierend";12,5;1.840,20\n';
    expect(delimitedToMarkdown(csv, ";")).toBe(
      "| ISIN | Bezeichnung | Stück | Kurswert |\n| --- | --- | --- | --- |\n| DE0000000001 | Musterfonds; thesaurierend | 12,5 | 1.840,20 |",
    );
  });
});
