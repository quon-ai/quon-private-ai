import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { LANG, typeLabel } from "../shared/i18n";
import { KNOWN_TYPES, type ExtSettings, type StatusInfo } from "../shared/protocol";
import "../frame/frame.css";
import "./options.css";

const de = {
  title: "QUON verbinden",
  intro:
    "Die Erweiterung schwärzt deine Nachrichten und Dateien auf claude.ai und chatgpt.com, bevor sie gesendet werden. Erkannt wird auf deinem eigenen QUON-Server – auf diesem Gerät bleibt, welcher Platzhalter für welchen Wert steht.",
  server: "Server-Adresse",
  serverHint: "Steht in QUON unter Einstellungen → Erkennung → Browser-Erweiterung.",
  token: "Verbindungsschlüssel",
  tokenSaved: "Gespeichert. Gib einen neuen ein, um ihn zu ersetzen.",
  tokenHint: "Erstell ihn an derselben Stelle in QUON. Er wird nur einmal angezeigt.",
  save: "Speichern und prüfen",
  saving: "Wird geprüft …",
  disconnect: "Trennen",
  permissionDenied: "Ohne Zugriff auf deinen Server kann die Erweiterung nicht schwärzen.",
  badUrl: "Das ist keine gültige Adresse. Sie beginnt mit https://",
  insecure: "Unverschlüsselte Adressen (http://) gehen nur für localhost.",
  types: "Was geschwärzt wird",
  typesHint: "Nimmst du einen Haken raus, geht diese Art von Angaben im Klartext an die KI.",
  typesOff: "Nicht geschwärzt: {list}. Diese Angaben gehen im Klartext an die KI.",
  birthYear: "Geburtsdatum trotzdem aufs Jahr kürzen",
  display: "Werte in Antworten",
  display_inline: "Direkt in der Antwort de-anonymisieren",
  display_frame: "Nur Platzhalter zeigen",
  alwaysReview: "Vor jedem Senden zeigen, was an die KI geht",
  sample: "Probe",
  state_ok: "Verbunden",
  state_degraded: "Verbunden – die Namenserkennung lädt noch",
  state_degraded_starting: "Verbunden – der Server startet noch",
  state_degraded_off:
    "Verbunden – auf dem Server ist die Namenserkennung ausgeschaltet. Nachrichten zeigt QUON dir vor dem Senden, Dokumente nimmt es so nicht an. Wer den Server betreibt, schaltet sie mit GLINER_ENABLED=true ein.",
  state_unreachable: "Der Server ist nicht erreichbar.",
  state_unauthorized: "Der Schlüssel wird nicht angenommen.",
  state_disabled:
    "Dieser Server lässt keine Erweiterung zu. Wer ihn betreibt, kann es mit API_TOKENS_ENABLED=true einschalten.",
  state_unconfigured: "Noch nicht verbunden.",
  retention: "Zuordnungen löschen nach",
  days: "Tagen",
  deleteAll: "Alle Zuordnungen löschen",
  deleteAllHint:
    "Danach zeigen ältere Antworten nur noch Platzhalter. Auf dem Server ist nichts davon gespeichert.",
  deleted: "Gelöscht.",
};
const en: typeof de = {
  title: "Connect QUON",
  intro:
    "The extension redacts your messages and files on claude.ai and chatgpt.com before they are sent. Detection runs on your own QUON server; which placeholder stands for which value stays on this device.",
  server: "Server address",
  serverHint: "Shown in QUON under Settings → Detection → Browser extension.",
  token: "Connect key",
  tokenSaved: "Saved. Enter a new one to replace it.",
  tokenHint: "Create it in the same place in QUON. It is shown only once.",
  save: "Save and check",
  saving: "Checking …",
  disconnect: "Disconnect",
  permissionDenied: "Without access to your server the extension cannot redact.",
  badUrl: "That is not a valid address. It starts with https://",
  insecure: "Unencrypted addresses (http://) work for localhost only.",
  types: "What gets redacted",
  typesHint: "Whatever you untick goes to the AI in plain text.",
  typesOff: "Not redacted: {list}. These go to the AI in plain text.",
  birthYear: "Still reduce the date of birth to the year",
  display: "Values in answers",
  display_inline: "De-anonymise directly in the answer",
  display_frame: "Show placeholders only",
  alwaysReview: "Show what goes to the AI before every send",
  sample: "Sample",
  state_ok: "Connected",
  state_degraded: "Connected – name detection is still loading",
  state_degraded_starting: "Connected – the server is still starting",
  state_degraded_off:
    "Connected – name detection is switched off on the server. QUON shows you messages before sending and does not take documents this way. The server's operator turns it on with GLINER_ENABLED=true.",
  state_unreachable: "The server is unreachable.",
  state_unauthorized: "The key was not accepted.",
  state_disabled:
    "This server does not allow extensions. Its operator can turn them on with API_TOKENS_ENABLED=true.",
  state_unconfigured: "Not connected yet.",
  retention: "Delete mappings after",
  days: "days",
  deleteAll: "Delete all mappings",
  deleteAllHint:
    "Older answers will then show placeholders only. None of this is stored on the server.",
  deleted: "Deleted.",
};
const T = LANG === "en" ? en : de;

function send<R>(msg: unknown): Promise<R> {
  return chrome.runtime.sendMessage(msg);
}

/** Accepts "https://host", "https://host/api"; adds /api when the root is the app. */
function normaliseBase(raw: string): { base?: string; error?: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { error: T.badUrl };
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
    return { error: T.insecure };
  return { base: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}

function Options() {
  const [status, setStatus] = useState<StatusInfo | null>(null);
  const [server, setServer] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [sample, setSample] = useState<string | null>(null);
  const [types, setTypes] = useState<string[]>(KNOWN_TYPES);

  useEffect(() => {
    void send<StatusInfo>({ kind: "options:get" }).then((s) => {
      setStatus(s);
      setServer(s.settings.apiBase);
    });
    void send<string[]>({ kind: "options:types" }).then(
      (t) => Array.isArray(t) && t.length && setTypes(t),
    );
  }, []);

  const saveSettings = async (patch: Partial<ExtSettings>) => {
    // Show the change at once; the service worker's answer confirms it.
    setStatus((st) => st && { ...st, settings: { ...st.settings, ...patch } });
    setStatus(await send<StatusInfo>({ kind: "options:save", settings: patch }));
  };

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    setSample(null);
    const { base, error } = normaliseBase(server);
    if (!base) return setMessage(error!);
    const origin = new URL(base).origin;
    const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
    if (!granted) return setMessage(T.permissionDenied);
    setBusy(true);
    try {
      const st = await send<StatusInfo>({
        kind: "options:save",
        settings: { apiBase: base },
        token: token.trim() || undefined,
      });
      setToken("");
      // The saved state says "connected" as soon as the server answers at
      // all; whether it takes the key is only known after the test request.
      const test = await send<{ status: StatusInfo; sample?: string }>({
        kind: "options:test",
      }).catch(() => null);
      setStatus(test?.status ?? st);
      if (test?.sample) setSample(test.sample);
    } finally {
      setBusy(false);
    }
  };

  if (!status) return null;
  const s = status.settings;
  const stateText =
    status.state === "degraded" && status.detail === "names-off"
      ? T.state_degraded_off
      : status.state === "degraded" && status.detail === "not-ready"
        ? T.state_degraded_starting
        : T[`state_${status.state}` as keyof typeof T];

  return (
    <main className="options">
      <h1>{T.title}</h1>
      <p>{T.intro}</p>

      <form onSubmit={connect} className="card">
        <label>
          <span>{T.server}</span>
          <input
            type="url"
            value={server}
            onChange={(e) => setServer(e.target.value)}
            placeholder="https://quon.example.org/api"
            required
          />
          <small>{T.serverHint}</small>
        </label>
        <label>
          <span>{T.token}</span>
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="off"
            placeholder={status.hasToken ? "••••••••" : ""}
            required={!status.hasToken}
          />
          <small>{status.hasToken ? T.tokenSaved : T.tokenHint}</small>
        </label>
        <div className="row">
          <button type="submit" className="primary" disabled={busy}>
            {busy ? T.saving : T.save}
          </button>
          {status.hasToken && (
            <button
              type="button"
              onClick={async () =>
                setStatus(await send<StatusInfo>({ kind: "options:save", settings: {}, token: "" }))
              }
            >
              {T.disconnect}
            </button>
          )}
          <span
            className={`status ${status.state === "ok" ? "ok" : status.state === "degraded" ? "warn" : "bad"}`}
          >
            <i aria-hidden="true" />
            {stateText}
          </span>
        </div>
        {message && <p className="notice error">{message}</p>}
        {sample && (
          <p className="notice info">
            <strong>{T.sample}:</strong> {sample}
          </p>
        )}
      </form>

      <section className="card">
        <fieldset className="types">
          <legend>{T.types}</legend>
          <div className="type-grid">
            {types.map((type) => {
              const on = !s.disabledTypes.includes(type);
              return (
                <label key={type} className="check">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) => {
                      const off = new Set(s.disabledTypes);
                      if (e.target.checked) off.delete(type);
                      else off.add(type);
                      void saveSettings({ disabledTypes: [...off] });
                    }}
                  />
                  <span>{typeLabel(type)}</span>
                </label>
              );
            })}
          </div>
          {s.disabledTypes.includes("DATE") && (
            <label className="check sub">
              <input
                type="checkbox"
                checked={s.birthDateToYear}
                onChange={(e) => void saveSettings({ birthDateToYear: e.target.checked })}
              />
              <span>{T.birthYear}</span>
            </label>
          )}
          <small className={s.disabledTypes.length ? "warn" : ""}>
            {s.disabledTypes.length
              ? T.typesOff.replace("{list}", s.disabledTypes.map(typeLabel).join(", "))
              : T.typesHint}
          </small>
        </fieldset>
        <label>
          <span>{T.display}</span>
          <select
            value={s.display}
            onChange={(e) =>
              void saveSettings({ display: e.target.value as ExtSettings["display"] })
            }
          >
            <option value="inline">{T.display_inline}</option>
            <option value="frame">{T.display_frame}</option>
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={s.alwaysReview}
            onChange={(e) => void saveSettings({ alwaysReview: e.target.checked })}
          />
          <span>{T.alwaysReview}</span>
        </label>
        <label>
          <span>{T.retention}</span>
          <span className="row">
            <input
              type="number"
              min={1}
              max={365}
              value={s.retentionDays}
              onChange={(e) =>
                void saveSettings({
                  retentionDays: Math.max(1, Math.min(365, Number(e.target.value) || 90)),
                })
              }
            />
            {T.days}
          </span>
        </label>
        <div>
          <button
            type="button"
            onClick={async () => {
              await send({ kind: "options:delete-all" });
              setMessage(T.deleted);
            }}
          >
            {T.deleteAll}
          </button>
          <small>{T.deleteAllHint}</small>
        </div>
      </section>
    </main>
  );
}

document.documentElement.lang = LANG;
createRoot(document.getElementById("root")!).render(<Options />);
