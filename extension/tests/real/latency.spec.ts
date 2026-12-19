/**
 * Time from pressing Enter (or attaching) to the provider receiving the
 * redacted copy, against the real scrubber. Synthetic text, unique per run so
 * no cache answers. Prints one line per case; scripts/e2e-real.sh runs it, and
 * the numbers go into tests/real/LATENCY.md by hand with the machine noted.
 */
import { jsPDF } from "jspdf";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connect, expect, openSite, recorded, reset, test } from "../e2e/harness";

const NAMES = [
  "Bernd Beispielmann",
  "Erika Musterfrau",
  "Jonas Probe",
  "Hanna Testmann",
  "Petra Platzhalter",
];

function prose(chars: number, run: number): string {
  const out: string[] = [];
  let i = 0;
  while (out.join(" ").length < chars) {
    const n = NAMES[i % NAMES.length];
    out.push(
      `${n} hat am ${(i % 27) + 1}.0${(i % 9) + 1}.2025 den Vertrag ${run}-${i}-4711 unterschrieben und zahlt monatlich ${120 + i},50 Euro ein.`,
      `Die Rente ab 67 liegt laut Bescheid bei ${1400 + i * 3},20 Euro, die Lücke zum Bedarf ist zu klären.`,
    );
    i++;
  }
  return out.join(" ").slice(0, chars);
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const RUNS = 3;

for (const chars of [400, 2000, 8000]) {
  test(`typed message, ${chars} characters`, async ({ context, extensionId }) => {
    test.setTimeout(240_000);
    await connect(context, extensionId);
    const { frame } = await openSite(context);
    const times: number[] = [];
    for (let run = 0; run < RUNS; run++) {
      await reset();
      await frame.locator("textarea").fill(prose(chars, run));
      const t0 = Date.now();
      await frame.locator("textarea").press("Enter");
      await expect
        .poll(async () => (await recorded()).recorded.some((r) => r.path === "/api/send"), {
          timeout: 120_000,
          intervals: [50],
        })
        .toBe(true);
      times.push(Date.now() - t0);
      await expect(frame.locator("textarea")).toHaveValue("");
    }
    console.log(
      `LATENCY typed ${chars} chars: median ${median(times)} ms (runs ${times.join(", ")})`,
    );
  });
}

test("three-page PDF statement", async ({ context, extensionId }) => {
  test.setTimeout(240_000);
  await connect(context, extensionId);
  const { page, frame } = await openSite(context);
  const times: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    await reset();
    const doc = new jsPDF();
    for (let p = 0; p < 3; p++) {
      if (p) doc.addPage();
      doc.setFontSize(10);
      doc.text(
        `Renteninformation ${run}-${p} für ${NAMES[p]}, Musterstraße ${p + 3}, 12345 Musterstadt`,
        15,
        15,
      );
      for (let r = 0; r < 30; r++) {
        doc.text(`${(r % 28) + 1}.0${(r % 9) + 1}.2026`, 15, 30 + r * 8);
        doc.text(`Beitrag ${NAMES[r % NAMES.length]} Vertrag ${run}-${p}-${r}`, 45, 30 + r * 8);
        doc.text(`${100 + r},${10 + r}`, 175, 30 + r * 8);
      }
    }
    const file = join(mkdtempSync(join(tmpdir(), "quon-lat-")), `statement-${run}.pdf`);
    writeFileSync(file, Buffer.from(doc.output("arraybuffer")));
    const before = await frame.locator(".doc.ready").count();
    const t0 = Date.now();
    await page.setInputFiles('[data-testid="file-upload"]', file);
    try {
      // Redacted and ready; attaching now happens when the message is sent.
      await expect(frame.locator(".doc.ready")).toHaveCount(before + 1, { timeout: 120_000 });
    } catch (e) {
      console.log("DOCS:", JSON.stringify(await frame.locator(".docs").innerText()));
      throw e;
    }
    times.push(Date.now() - t0);
  }
  console.log(`LATENCY pdf 3 pages: median ${median(times)} ms (runs ${times.join(", ")})`);
});
