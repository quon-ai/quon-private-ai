/**
 * The toolbar panel: QUON on or off per site, and where the connection stands.
 * Switching a site reloads its open tabs, because a page keeps the scripts it
 * loaded with. Switching off asks first and ends by itself unless the user
 * chooses otherwise: an off site sends everything unredacted.
 */
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { LANG } from "../shared/i18n";
import type { SiteId, StatusInfo } from "../shared/protocol";
import { OFF_MINUTES } from "../shared/sitesOff";
import "../frame/frame.css";
import "./popup.css";

const de = {
  on: "An",
  off: "Aus",
  switchLabel: "QUON auf {site}",
  hereOn: "Was du hier schreibst, schwärzt QUON, bevor es an die KI geht.",
  hereOff: "Aus. Was du hier schreibst, geht ungeschwärzt an die KI.",
  hereOffUntil: "Aus bis {time}. Was du hier schreibst, geht ungeschwärzt an die KI.",
  offUntil: "Aus bis {time}",
  askOff: "QUON auf {site} ausschalten?",
  askOffWhat: "Was du dort schreibst, geht dann ungeschwärzt an die KI.",
  offForAWhile: "Für {n} Minuten",
  offForGood: "Bis ich QUON wieder einschalte",
  cancel: "Abbrechen",
  elsewhere: "QUON arbeitet auf claude.ai und chatgpt.com.",
  reloading: "Offene Tabs mit {site} werden neu geladen.",
  notConnected:
    "Nicht mit deinem QUON-Server verbunden. Solange kann QUON nichts schwärzen und hält deine Nachrichten zurück.",
  settings: "Einstellungen",
};
const en: typeof de = {
  on: "On",
  off: "Off",
  switchLabel: "QUON on {site}",
  hereOn: "What you write here is redacted by QUON before it goes to the AI.",
  hereOff: "Off. What you write here goes to the AI unredacted.",
  hereOffUntil: "Off until {time}. What you write here goes to the AI unredacted.",
  offUntil: "Off until {time}",
  askOff: "Switch QUON off on {site}?",
  askOffWhat: "What you write there then goes to the AI unredacted.",
  offForAWhile: "For {n} minutes",
  offForGood: "Until I switch QUON back on",
  cancel: "Cancel",
  elsewhere: "QUON works on claude.ai and chatgpt.com.",
  reloading: "Open {site} tabs are reloading.",
  notConnected:
    "Not connected to your QUON server. Until it is, QUON cannot redact and holds your messages back.",
  settings: "Settings",
};
const T = LANG === "en" ? en : de;
document.documentElement.lang = LANG;

interface State {
  sites: { id: SiteId; label: string; on: boolean; until?: number }[];
  current: SiteId | null;
  status: StatusInfo;
}

declare const __QUON_TEST__: boolean;
// Tests open the panel as a tab, so they name the tab it speaks about.
const tabParam = __QUON_TEST__ ? new URLSearchParams(location.search).get("tab") : null;
// A test cannot wait half an hour for a site to come back on.
const minutesParam = __QUON_TEST__ ? new URLSearchParams(location.search).get("minutes") : null;
const offMinutes = minutesParam ? Number(minutesParam) : OFF_MINUTES;

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString(LANG, { hour: "2-digit", minute: "2-digit" });

function send<R>(msg: unknown): Promise<R> {
  return chrome.runtime.sendMessage(msg) as Promise<R>;
}

function Popup() {
  const [state, setState] = useState<State | null>(null);
  const [reloading, setReloading] = useState<string | null>(null);
  const [asking, setAsking] = useState<SiteId | null>(null);

  useEffect(() => {
    void send<State>({ kind: "popup:get", tabId: tabParam ? Number(tabParam) : undefined }).then(
      setState,
    );
  }, []);

  if (!state) return null;
  const toggle = async (id: SiteId, on: boolean, minutes: number | null = null) => {
    setAsking(null);
    setState({ ...state, sites: state.sites.map((s) => (s.id === id ? { ...s, on } : s)) });
    setReloading(state.sites.find((s) => s.id === id)!.label);
    const next = await send<State>({ kind: "popup:set", site: id, on, minutes });
    setState({ ...next, current: state.current });
    setTimeout(() => setReloading(null), 2500);
  };
  const here = state.sites.find((s) => s.id === state.current);
  const askingSite = state.sites.find((s) => s.id === asking);
  const connected = state.status.state === "ok" || state.status.state === "degraded";

  return (
    <main className="popup">
      <header>
        <strong>QUON</strong>
      </header>
      <ul className="sites">
        {state.sites.map((s) => (
          <li key={s.id} className={s.id === state.current ? "current" : undefined}>
            <span className="label">{s.label}</span>
            <span className="state">
              {s.on ? T.on : s.until ? T.offUntil.replace("{time}", clock(s.until)) : T.off}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={s.on}
              aria-label={T.switchLabel.replace("{site}", s.label)}
              className="switch"
              onClick={() => (s.on ? setAsking(s.id) : void toggle(s.id, true))}
            >
              <span />
            </button>
          </li>
        ))}
      </ul>
      {askingSite && (
        <div className="ask" role="alertdialog" aria-labelledby="ask-title">
          <strong id="ask-title">{T.askOff.replace("{site}", askingSite.label)}</strong>
          <p>{T.askOffWhat}</p>
          <button
            type="button"
            className="primary"
            autoFocus
            onClick={() => void toggle(askingSite.id, false, offMinutes)}
          >
            {T.offForAWhile.replace("{n}", String(OFF_MINUTES))}
          </button>
          <button type="button" onClick={() => void toggle(askingSite.id, false, null)}>
            {T.offForGood}
          </button>
          <button type="button" className="link" onClick={() => setAsking(null)}>
            {T.cancel}
          </button>
        </div>
      )}
      <p className={here && !here.on ? "hint warn" : "hint"}>
        {here
          ? here.on
            ? T.hereOn
            : here.until
              ? T.hereOffUntil.replace("{time}", clock(here.until))
              : T.hereOff
          : T.elsewhere}
      </p>
      {reloading && <p className="hint">{T.reloading.replace("{site}", reloading)}</p>}
      {!connected && <p className="hint warn">{T.notConnected}</p>}
      <footer>
        <button
          type="button"
          className="link"
          onClick={() => void chrome.runtime.openOptionsPage()}
        >
          {T.settings}
        </button>
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Popup />);
