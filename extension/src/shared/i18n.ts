/**
 * UI copy of the extension. German first; every key exists in both languages.
 * Vocabulary as in the app: schwärzen (before sending), freigeben (send one
 * value in clear), de-anonymisieren (show a real value in an answer).
 */

const de = {
  placeholder: "Schreib deine Nachricht – QUON schwärzt persönliche Daten, bevor sie gesendet wird",
  send: "Senden",
  sending: "Wird gesendet …",
  redacting: "Wird geschwärzt …",
  redactingPieces: "Wird geschwärzt … ({done} von {total})",
  willRedact: "{n} Angaben werden geschwärzt",
  willRedactOne: "1 Angabe wird geschwärzt",
  nothingFound: "Keine persönlichen Daten gefunden",
  sent: "Gesendet · {n} Angaben geschwärzt",
  sentOne: "Gesendet · 1 Angabe geschwärzt",
  sentNone: "Gesendet · nichts zu schwärzen",
  show: "Ansehen",
  hide: "Ausblenden",
  review: "Prüfen",
  reviewTitle: "Das geht an die KI",
  reviewHint: "Hake an, was du im Klartext senden willst.",
  reviewDegraded:
    "Die Namenserkennung ist gerade nicht vollständig. Sieh dir die Nachricht an, bevor du sie sendest.",
  release: "freigeben",
  addTerm: "Weiteres Wort schwärzen",
  addTermButton: "Schwärzen",
  sendReviewed: "Jetzt senden",
  cancel: "Abbrechen",
  amountsKept: "{n} Beträge bleiben sichtbar",
  birthYear: "Geburtsdatum wird auf das Jahr gekürzt",

  statusOk: "Geschützt",
  statusNames: "Die Namenserkennung lädt noch – sieh dir die Nachricht vor dem Senden an",
  statusNamesOff:
    "Die Namenserkennung ist auf diesem Server aus – sieh dir jede Nachricht vor dem Senden an",
  statusNotReady: "Der Server startet noch. Senden ist gesperrt, bis er bereit ist.",
  statusUnreachable: "Server nicht erreichbar. Senden ist gesperrt, dein Text bleibt erhalten.",
  statusUnauthorized: "Der Verbindungsschlüssel gilt nicht mehr. Erstell in QUON einen neuen.",
  statusDisabled: "Dieser QUON-Server lässt keine Erweiterung zu.",
  statusUnconfigured: "Noch nicht verbunden.",
  connect: "Verbinden",
  unguarded: "Der Schutz dieser Seite ist nicht aktiv. Lade die Seite neu, bevor du sendest.",
  statusHeld: "Das Senden ist in diesem Tab angehalten.",
  resume: "Fortsetzen",
  foreignText:
    "Text ist direkt im Eingabefeld der Seite gelandet, etwa durch Diktieren oder eine andere Erweiterung. QUON hat ihn entfernt, gesendet wurde nichts.",
  pickerRefused:
    "Die Seite wollte eine Datei an QUON vorbei öffnen. QUON hat das verhindert, gesendet wurde nichts. Zieh die Datei stattdessen in dieses Feld.",

  errUnreachable:
    "Der QUON-Server ist nicht erreichbar. Nichts wurde gesendet, dein Text bleibt hier.",
  errTimeout:
    "Der QUON-Server hat zu lange gebraucht. Nichts wurde gesendet – versuch es noch einmal.",
  errUnauthorized: "Der Verbindungsschlüssel wird nicht angenommen. Nichts wurde gesendet.",
  errTooLarge: "Der Text ist zu lang für den Server. Nichts wurde gesendet.",
  errRateLimited:
    "Zu viele Anfragen in kurzer Zeit. Warte einen Moment und sende dann noch einmal.",
  errServer: "Beim Schwärzen ist etwas schiefgegangen. Nichts wurde gesendet.",
  errNotReady: "Der Server startet noch. Nichts wurde gesendet.",
  errDegraded: "Die Namenserkennung ist gerade nicht vollständig. Nichts wurde gesendet.",
  errIntegrity:
    "Die Antwort des Servers passt nicht zu deinem Text. Zur Sicherheit wurde nichts gesendet.",
  errSurvivor: "Ein bekannter Wert stand noch im Text. Zur Sicherheit wurde nichts gesendet.",
  errUnguarded: "Der Schutz dieser Seite ist nicht aktiv. Nichts wurde gesendet.",
  errUnconfigured: "QUON ist noch nicht verbunden. Nichts wurde gesendet.",
  errBusy: "Es wird gerade schon gesendet.",
  errInsert:
    "QUON konnte den geschwärzten Text nicht in das Eingabefeld der Seite setzen. Kopier ihn und füg ihn selbst ein.",
  errSendDocs:
    "Das Dokument ist angehängt, aber QUON konnte nicht bestätigen, dass es gesendet wurde. Schau im Chat nach, ob es angekommen ist.",
  copyRedacted: "Geschwärzten Text kopieren",
  copied: "Kopiert. Füg ihn mit ⌘V oder Strg+V in das Eingabefeld ein und drück Enter.",

  docReading: "Wird gelesen …",
  docReadingPages: "Wird gelesen … Seite {done} von {total}",
  docRedacting: "Wird geschwärzt …",
  docAttaching: "Wird angehängt …",
  docAttached: "Angehängt · {n} Angaben geschwärzt",
  docAttachedNone: "Angehängt · nichts zu schwärzen",
  docTables: "{n} Tabellen erkannt",
  docTablesOne: "1 Tabelle erkannt",
  docRemove: "Entfernen",
  docNotAttached: "Nicht angehängt",
  docWait: "Warte, bis die Dokumente fertig sind.",
  docAttachFailed: "Die Seite hat die geschwärzte Datei nicht angenommen.",
  docErrPassword:
    "Die PDF ist passwortgeschützt. Entferne das Passwort und häng sie noch einmal an.",
  docErrScanned:
    "Die PDF enthält gescannte Seiten ohne Text. Die kann QUON noch nicht schwärzen, deshalb wurde nichts angehängt.",
  docErrUnsupported: "Dieses Dateiformat kann QUON nicht schwärzen. Nichts wurde angehängt.",
  docErrSpreadsheet:
    "Tabellen aus Excel und Co. kann QUON noch nicht schwärzen. Speichere sie als CSV und häng die an.",
  docErrImage: "Bilder kann QUON nicht schwärzen. Nichts wurde angehängt.",
  docErrUnreadable: "Die Datei lässt sich nicht lesen. Nichts wurde angehängt.",
  docErrEmpty: "Die Datei ist leer.",
  docErrDegraded:
    "Die Namenserkennung war für dieses Dokument nicht vollständig. Es wurde nicht angehängt.",
  docErrNames:
    "Die Namenserkennung lädt noch. Das Dokument wurde nicht angehängt – versuch es gleich noch einmal.",
  docErrNamesOff:
    "Auf diesem Server ist die Namenserkennung ausgeschaltet. Dokumente hängt QUON nur an, wenn sie läuft.",
  docRetry: "Noch einmal versuchen",
  docName: "Dokument {n}",
  docReady: "{n} Angaben geschwärzt · wird mit der Nachricht angehängt",
  docReadyOne: "1 Angabe geschwärzt · wird mit der Nachricht angehängt",
  docReadyNone: "Nichts zu schwärzen · wird mit der Nachricht angehängt",
  errAttach: "Ein Dokument ließ sich nicht anhängen. Gesendet wurde nichts.",

  pvOpen: "Vorschau",
  pvDocTitle: "{doc} – Vorschau",
  pvDone: "Fertig",
  pvClose: "Schließen",
  pvOriginal: "Original",
  pvText: "Text",
  pvSent: "Was die KI sieht",
  pvMsgTitle: "Nachricht prüfen",
  pvCount: "{n} Angaben geschwärzt",
  pvCountOne: "1 Angabe geschwärzt",
  pvReleased: "{n} freigegeben",
  pvHint:
    "Markiere Text, um ihn zusätzlich zu schwärzen. Klick auf eine Markierung, um den Wert freizugeben.",
  pvListTitle: "Geschwärzte Angaben",
  pvListHint: "Hake an, was du im Klartext senden willst.",
  pvManual: "Von dir geschwärzt",
  pvMarkRedacted: "{type} – zum Freigeben klicken",
  pvMarkReleased: "Freigegeben – zum Schwärzen klicken",
  pvLoading: "Wird geladen …",
  pvPage: "Seite {n}",
  pvPdfFailed: "Die Seiten lassen sich nicht darstellen. Wechsle zur Ansicht „Text“.",
  selRedact: "Schwärzen",
  selRedacted: "Das ist schon geschwärzt.",
  selEmpty: "Markiere zuerst den Text, den du schwärzen willst.",
  selNotFound:
    "Diese Stelle findet QUON im Text nicht. Markiere sie in der Ansicht „Text“ oder tipp sie unten ein.",

  type_PERSON: "Name",
  type_EMAIL: "E-Mail",
  type_PHONE: "Telefon",
  type_IBAN: "IBAN",
  type_ROUTING: "Bankleitzahl",
  type_FINANCIAL_AMOUNT: "Betrag",
  type_DATE: "Datum",
  type_BIRTH_DATE: "Geburtsdatum",
  type_PIN: "PIN",
  type_INTERNAL_URL: "Interne Adresse",
  type_CREDENTIAL: "Zugangsdaten",
  type_TAX_ID: "Steuer-ID",
  type_INSURANCE_ID: "Versicherungsnummer",
  type_ADDRESS: "Adresse",
  type_CUSTOM: "Eigener Begriff",
};

export type MessageKey = keyof typeof de;

const en: Record<MessageKey, string> = {
  placeholder: "Write your message – QUON redacts personal data before it is sent",
  send: "Send",
  sending: "Sending …",
  redacting: "Redacting …",
  redactingPieces: "Redacting … ({done} of {total})",
  willRedact: "{n} items will be redacted",
  willRedactOne: "1 item will be redacted",
  nothingFound: "No personal data found",
  sent: "Sent · {n} items redacted",
  sentOne: "Sent · 1 item redacted",
  sentNone: "Sent · nothing to redact",
  show: "Show",
  hide: "Hide",
  review: "Review",
  reviewTitle: "This is what the AI gets",
  reviewHint: "Tick what you want to send in clear.",
  reviewDegraded:
    "Name detection is not fully available right now. Check the message before you send it.",
  release: "release",
  addTerm: "Redact another word",
  addTermButton: "Redact",
  sendReviewed: "Send like this",
  cancel: "Cancel",
  amountsKept: "{n} amounts stay visible",
  birthYear: "Date of birth is reduced to the year",

  statusOk: "Protected",
  statusNames: "Name detection is still loading – review before sending",
  statusNamesOff: "Name detection is off on this server – review every message before sending",
  statusNotReady: "The server is still starting. Sending is blocked until it is ready.",
  statusUnreachable: "Server unreachable. Sending is blocked; your text stays here.",
  statusUnauthorized: "The connect key is no longer valid. Create a new one in QUON.",
  statusDisabled: "This QUON server does not allow extensions.",
  statusUnconfigured: "Not connected yet.",
  connect: "Connect",
  unguarded: "Protection on this page is not active. Reload the page before you send.",
  statusHeld: "Sending is paused in this tab.",
  resume: "Resume",
  foreignText:
    "Text went straight into the page's input, for example from dictation or another extension. QUON removed it; nothing was sent.",
  pickerRefused:
    "The page tried to open a file without going through QUON. QUON stopped it; nothing was sent. Drop the file into this box instead.",

  errUnreachable: "The QUON server is unreachable. Nothing was sent; your text stays here.",
  errTimeout: "The QUON server took too long. Nothing was sent – try again.",
  errUnauthorized: "The connect key was not accepted. Nothing was sent.",
  errTooLarge: "The text is too long for the server. Nothing was sent.",
  errRateLimited: "Too many requests in a short time. Wait a moment, then send again.",
  errServer: "Something went wrong while redacting. Nothing was sent.",
  errNotReady: "The server is still starting. Nothing was sent.",
  errDegraded: "Name detection is not complete right now. Nothing was sent.",
  errIntegrity: "The server's answer does not match your text. To be safe, nothing was sent.",
  errSurvivor: "A known value was still in the text. To be safe, nothing was sent.",
  errUnguarded: "Protection on this page is not active. Nothing was sent.",
  errUnconfigured: "QUON is not connected yet. Nothing was sent.",
  errBusy: "A message is already being sent.",
  errInsert:
    "QUON could not put the redacted text into the page's input. Copy it and paste it yourself.",
  errSendDocs:
    "The document is attached, but QUON could not confirm that it was sent. Check the chat to see whether it arrived.",
  copyRedacted: "Copy redacted text",
  copied: "Copied. Paste it into the page's input with ⌘V or Ctrl+V and press Enter.",

  docReading: "Reading …",
  docReadingPages: "Reading … page {done} of {total}",
  docRedacting: "Redacting …",
  docAttaching: "Attaching …",
  docAttached: "Attached · {n} items redacted",
  docAttachedNone: "Attached · nothing to redact",
  docTables: "{n} tables found",
  docTablesOne: "1 table found",
  docRemove: "Remove",
  docNotAttached: "Not attached",
  docWait: "Wait until the documents are ready.",
  docAttachFailed: "The page did not accept the redacted file.",
  docErrPassword: "The PDF is password-protected. Remove the password and attach it again.",
  docErrScanned:
    "The PDF has scanned pages without text. QUON cannot redact those yet, so nothing was attached.",
  docErrUnsupported: "QUON cannot redact this file type. Nothing was attached.",
  docErrSpreadsheet: "QUON cannot redact spreadsheets yet. Save it as CSV and attach that.",
  docErrImage: "QUON cannot redact images. Nothing was attached.",
  docErrUnreadable: "The file cannot be read. Nothing was attached.",
  docErrEmpty: "The file is empty.",
  docErrDegraded: "Name detection was not complete for this document. It was not attached.",
  docErrNames:
    "Name detection is still loading. The document was not attached – try again in a moment.",
  docErrNamesOff:
    "Name detection is switched off on this server. QUON attaches documents only when it is running.",
  docRetry: "Try again",
  docName: "Document {n}",
  docReady: "{n} items redacted · attached when you send",
  docReadyOne: "1 item redacted · attached when you send",
  docReadyNone: "Nothing to redact · attached when you send",
  errAttach: "A document could not be attached. Nothing was sent.",

  pvOpen: "Preview",
  pvDocTitle: "{doc} – preview",
  pvDone: "Done",
  pvClose: "Close",
  pvOriginal: "Original",
  pvText: "Text",
  pvSent: "What the AI sees",
  pvMsgTitle: "Review message",
  pvCount: "{n} items redacted",
  pvCountOne: "1 item redacted",
  pvReleased: "{n} released",
  pvHint: "Select text to redact it as well. Click a highlight to release the value.",
  pvListTitle: "Redacted items",
  pvListHint: "Tick what you want to send in clear.",
  pvManual: "Redacted by you",
  pvMarkRedacted: "{type} – click to release",
  pvMarkReleased: "Released – click to redact",
  pvLoading: "Loading …",
  pvPage: "Page {n}",
  pvPdfFailed: "The pages cannot be shown. Switch to the Text view.",
  selRedact: "Redact",
  selRedacted: "That is already redacted.",
  selEmpty: "Select the text you want to redact first.",
  selNotFound:
    "QUON cannot find this spot in the text. Select it in the Text view or type it below.",

  type_PERSON: "Name",
  type_EMAIL: "Email",
  type_PHONE: "Phone",
  type_IBAN: "IBAN",
  type_ROUTING: "Routing number",
  type_FINANCIAL_AMOUNT: "Amount",
  type_DATE: "Date",
  type_BIRTH_DATE: "Date of birth",
  type_PIN: "PIN",
  type_INTERNAL_URL: "Internal address",
  type_CREDENTIAL: "Credentials",
  type_TAX_ID: "Tax ID",
  type_INSURANCE_ID: "Insurance number",
  type_ADDRESS: "Address",
  type_CUSTOM: "Your term",
};

const lang = (globalThis.navigator?.language ?? "de").toLowerCase().startsWith("en") ? "en" : "de";
export const LANG = lang;
const table: Record<MessageKey, string> = lang === "en" ? en : de;

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  let s = table[key];
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

export function typeLabel(type: string): string {
  const key = `type_${type}` as MessageKey;
  return key in table ? table[key] : type;
}

export const _catalogs = { de, en };
