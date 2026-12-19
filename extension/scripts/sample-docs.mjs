/**
 * Writes synthetic documents for trying the extension by hand: a pension
 * statement and a payslip, laid out like the real ones. Every value is
 * invented. Output: .tmp/samples/ (git-ignored).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { jsPDF } from "jspdf";

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../.tmp/samples");
mkdirSync(OUT, { recursive: true });

const PERSON = {
  name: "Bernd Beispielmann",
  street: "Musterstraße 12",
  city: "12345 Musterstadt",
  born: "14.03.1968",
  rvnr: "65 140368 B 512",
  iban: "DE02 1203 0000 0000 2020 51",
  taxId: "12 345 678 903",
};

function table(doc, x, y, widths, rows) {
  rows.forEach((row, r) => {
    let cx = x;
    row.forEach((cell, c) => {
      if (r === 0) doc.setFont("helvetica", "bold");
      doc.text(String(cell), c === row.length - 1 ? cx + widths[c] - 2 : cx, y + r * 7, {
        align: c === row.length - 1 ? "right" : "left",
      });
      doc.setFont("helvetica", "normal");
      cx += widths[c];
    });
  });
  return y + rows.length * 7;
}

// --- pension statement ----------------------------------------------------------
{
  const doc = new jsPDF();
  doc.setFontSize(9);
  doc.text("Rentenversicherung Musterland · 99999 Beispielstadt", 15, 15);
  doc.setFontSize(11);
  doc.text([PERSON.name, PERSON.street, PERSON.city], 15, 30);
  doc.text(
    [`Versicherungsnummer: ${PERSON.rvnr}`, `Geburtsdatum: ${PERSON.born}`, "Datum: 02.06.2026"],
    120,
    30,
  );
  doc.setFontSize(15);
  doc.text("Renteninformation 2026", 15, 58);
  doc.setFontSize(11);
  doc.text(
    doc.splitTextToSize(
      `Sehr geehrter Herr Beispielmann, diese Renteninformation gibt Ihnen einen Überblick über Ihre bisher erworbenen Rentenanwartschaften. Ihre Regelaltersgrenze erreichen Sie am 01.04.2035.`,
      180,
    ),
    15,
    68,
  );
  let y = table(
    doc,
    15,
    90,
    [110, 70],
    [
      ["Leistung", "Monatlich"],
      ["Rente wegen voller Erwerbsminderung", "1.512,44 €"],
      ["Regelaltersrente aus bisherigen Beiträgen", "1.388,10 €"],
      ["Regelaltersrente bei Beiträgen wie im Ø der letzten 5 Jahre", "1.764,92 €"],
    ],
  );
  doc.text(
    doc.splitTextToSize(
      "Rentenanpassungen: Bei einer jährlichen Anpassung von 1 % ergäbe sich eine Rente von 2.006,30 €, bei 2 % von 2.278,55 €.",
      180,
    ),
    15,
    y + 8,
  );
  doc.addPage();
  doc.setFontSize(13);
  doc.text("Versicherungsverlauf (Auszug)", 15, 20);
  doc.setFontSize(10);
  const rows = [["Zeitraum", "Art", "Entgelt", "Entgeltpunkte"]];
  for (let i = 0; i < 18; i++) {
    const yr = 2008 + i;
    rows.push([
      `01.01.${yr} – 31.12.${yr}`,
      "Pflichtbeitrag",
      `${(48000 + i * 1650).toLocaleString("de-DE")} €`,
      (1.02 + i * 0.013).toFixed(4).replace(".", ","),
    ]);
  }
  table(doc, 15, 32, [55, 45, 45, 35], rows);
  doc.text(`Beitragskonto: ${PERSON.iban}`, 15, 170);
  writeFileSync(
    resolve(OUT, "Renteninformation-Beispiel.pdf"),
    Buffer.from(doc.output("arraybuffer")),
  );
}

// --- payslip ----------------------------------------------------------------------
{
  const doc = new jsPDF();
  doc.setFontSize(9);
  doc.text("Beispiel GmbH · Industriestraße 5 · 54321 Werkstadt", 15, 15);
  doc.setFontSize(11);
  doc.text([PERSON.name, PERSON.street, PERSON.city], 15, 28);
  doc.text(
    [
      "Personalnr.: 004711",
      `Steuer-ID: ${PERSON.taxId}`,
      `SV-Nummer: ${PERSON.rvnr}`,
      "Steuerklasse: 3",
    ],
    120,
    28,
  );
  doc.setFontSize(15);
  doc.text("Entgeltabrechnung Mai 2026", 15, 58);
  doc.setFontSize(10);
  let y = table(
    doc,
    15,
    70,
    [120, 60],
    [
      ["Bezeichnung", "Betrag"],
      ["Gehalt", "5.850,00 €"],
      ["Vermögenswirksame Leistung AG", "40,00 €"],
      ["Gesamtbrutto", "5.890,00 €"],
      ["Lohnsteuer", "-812,41 €"],
      ["Solidaritätszuschlag", "0,00 €"],
      ["Kirchensteuer", "-64,99 €"],
      ["Rentenversicherung", "-547,77 €"],
      ["Arbeitslosenversicherung", "-76,57 €"],
      ["Krankenversicherung", "-484,40 €"],
      ["Pflegeversicherung", "-106,02 €"],
      ["Nettobezug", "3.797,84 €"],
    ],
  );
  doc.text(`Überweisung an: ${PERSON.iban}`, 15, y + 10);
  writeFileSync(
    resolve(OUT, "Gehaltsabrechnung-Beispiel.pdf"),
    Buffer.from(doc.output("arraybuffer")),
  );
}

console.log(`synthetic documents in ${OUT}`);
