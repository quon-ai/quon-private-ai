import { createFileRoute, Link } from "@tanstack/react-router";

import { Fill, LegalShell, Section } from "@/components/quon/LegalPage";
import { OPERATOR } from "@/lib/operator";

export const Route = createFileRoute("/imprint")({
  component: ImprintPage,
});

function ImprintPage() {
  // The VAT section exists only when there is a number to print, so the
  // sections after it are numbered from here.
  const after = OPERATOR.vatId ? 4 : 3;
  return (
    <LegalShell title="Impressum" current="/imprint">
      <Section n={1} title="Angaben gemäß § 5 DDG">
        <p>
          <Fill value={OPERATOR.name} missing="Anbieter: Name / Firma" />
          <br />
          <Fill
            value={[OPERATOR.representativeLabel, OPERATOR.representative]
              .filter(Boolean)
              .join(": ")}
            missing="Inhaber bzw. Rechtsform und Vertretungsberechtigte(r): Vor- und Nachname"
          />
          <br />
          <Fill value={OPERATOR.street} missing="Straße und Hausnummer" />
          <br />
          <Fill value={OPERATOR.city} missing="PLZ und Ort" />
          <br />
          <Fill value={OPERATOR.country} missing="Land" />
        </p>
        {OPERATOR.register && <p>{OPERATOR.register}</p>}
      </Section>

      <Section n={2} title="Kontakt">
        <p>
          E-Mail:{" "}
          {OPERATOR.email ? (
            <a href={`mailto:${OPERATOR.email}`} className="text-quon-indigo hover:underline">
              {OPERATOR.email}
            </a>
          ) : (
            <Fill value="" missing="Kontakt-E-Mail" />
          )}
          {OPERATOR.phone && (
            <>
              <br />
              Telefon: {OPERATOR.phone}
            </>
          )}
        </p>
      </Section>

      {OPERATOR.vatId && (
        <Section n={3} title="Umsatzsteuer">
          <p>Umsatzsteuer-Identifikationsnummer gemäß § 27 a UStG: {OPERATOR.vatId}</p>
        </Section>
      )}

      <Section n={after} title="Verantwortlich für den Inhalt nach § 18 Abs. 2 MStV">
        <p>
          <Fill
            value={OPERATOR.representative}
            missing="Vor- und Nachname der verantwortlichen Person"
          />
          , Anschrift wie oben.
        </p>
      </Section>

      <Section n={after + 1} title="Verbraucherstreitbeilegung">
        <p>
          Wir sind nicht bereit und nicht verpflichtet, an Streitbeilegungsverfahren vor einer
          Verbraucherschlichtungsstelle teilzunehmen.
        </p>
      </Section>

      <Section n={after + 2} title="Datenschutz">
        <p>
          Informationen zur Verarbeitung personenbezogener Daten finden Sie in unserer{" "}
          <Link to="/privacy" className="text-quon-indigo hover:underline">
            Datenschutzerklärung
          </Link>
          .
        </p>
      </Section>
    </LegalShell>
  );
}
