/**
 * Connect keys for the QUON browser extension. Shown only when the server
 * accepts them (/health api_tokens_enabled); a key can call POST /scrub and
 * nothing else. The secret is displayed once, right after it is created.
 */
import { useEffect, useState } from "react";
import { Check, Copy, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useQuonHealth } from "@/hooks/useQuonHealth";
import { ApiError } from "@/lib/api/http";
import {
  connectTokensApi,
  connectTokensEnabled,
  isTokenExpired,
  type ConnectToken,
  type CreatedConnectToken,
} from "@/lib/api/connectTokensApi";
import { useT } from "@/lib/i18n/i18n";
import { QUON_API_URL } from "@/lib/quonApi";

const FIELD =
  "min-w-0 flex-1 rounded-lg border border-quon-border bg-quon-surface-2 px-3 py-2 text-xs text-quon-text placeholder:text-quon-muted/60 focus:border-quon-indigo focus:outline-none";

function serverAddress(): string {
  if (typeof window === "undefined") return QUON_API_URL;
  try {
    return new URL(QUON_API_URL, window.location.origin).href.replace(/\/$/, "");
  } catch {
    return QUON_API_URL;
  }
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      aria-label={label}
      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-quon-border px-2 py-1 text-[10px] font-semibold text-quon-text hover:border-quon-indigo"
    >
      {copied ? <Check className="h-3 w-3 text-quon-green" /> : <Copy className="h-3 w-3" />}
      {copied ? t("settings.extensionCopied") : t("settings.extensionCopy")}
    </button>
  );
}

export function ExtensionTokensCard() {
  const { health } = useQuonHealth();
  if (!connectTokensEnabled(health)) return null;
  return <ExtensionTokensCardBody />;
}

function ExtensionTokensCardBody() {
  const { t, lang } = useT();
  const [tokens, setTokens] = useState<ConnectToken[] | null>(null);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<CreatedConnectToken | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ConnectToken | null>(null);

  useEffect(() => {
    connectTokensApi
      .list()
      .then(setTokens)
      .catch(() => setTokens([]));
  }, []);

  const locale = lang === "de" ? "de-DE" : "en-US";
  const date = (ms: number) =>
    new Date(ms).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });

  async function create() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await connectTokensApi.create(label);
      setFresh(created);
      setLabel("");
      setTokens((list) => [created, ...(list ?? [])]);
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 409
          ? t("settings.extensionTooMany")
          : t("settings.extensionFailed"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function revoke(token: ConnectToken) {
    setError(null);
    try {
      await connectTokensApi.revoke(token.id);
    } catch (e) {
      // 404: already gone on the server, so the row goes either way.
      if (!(e instanceof ApiError && e.status === 404)) {
        setError(t("settings.extensionFailed"));
        return;
      }
    }
    setTokens((list) => (list ?? []).filter((x) => x.id !== token.id));
    if (fresh?.id === token.id) setFresh(null);
  }

  const now = Date.now();

  return (
    <section className="rounded-xl border border-quon-border bg-quon-surface p-4">
      <div className="flex items-center gap-2">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-quon-indigo/20 text-quon-indigo">
          <KeyRound className="h-4 w-4" />
        </div>
        <div className="text-sm font-semibold text-quon-text">{t("settings.extensionTitle")}</div>
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-quon-muted">
        {t("settings.extensionDesc")}
      </p>

      <div className="mt-3 flex items-center gap-2 rounded-lg border border-quon-border bg-quon-surface-2 px-3 py-2">
        <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-quon-muted">
          {t("settings.extensionServer")}
        </span>
        <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-quon-text">
          {serverAddress()}
        </code>
        <CopyButton value={serverAddress()} label={t("settings.extensionServer")} />
      </div>

      {fresh && (
        <div className="mt-3 rounded-lg border border-quon-indigo/40 bg-quon-indigo/10 p-3">
          <p className="text-[11px] font-semibold text-quon-text">
            {t("settings.extensionShownOnce")}
          </p>
          <div className="mt-2 flex items-center gap-2">
            <code
              aria-label={t("settings.extensionKeyAria")}
              className="min-w-0 flex-1 break-all rounded bg-quon-surface-2 px-2 py-1 font-mono text-[11px] text-quon-text"
            >
              {fresh.token}
            </code>
            <CopyButton value={fresh.token} label={t("settings.extensionKeyAria")} />
          </div>
          <button
            onClick={() => setFresh(null)}
            className="mt-2 text-[10px] font-semibold text-quon-indigo hover:text-quon-indigo-hover"
          >
            {t("settings.extensionDone")}
          </button>
        </div>
      )}

      <div className="mt-3 space-y-2">
        {tokens === null && <Loader2 className="h-3.5 w-3.5 animate-spin text-quon-muted" />}
        {tokens?.length === 0 && (
          <p className="text-[10px] text-quon-muted">{t("settings.extensionEmpty")}</p>
        )}
        {tokens?.map((tok) => (
          <div
            key={tok.id}
            className="flex items-center gap-2 rounded-lg border border-quon-border bg-quon-surface-2 p-2.5"
          >
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-quon-text">
                {tok.label || t("settings.extensionUnnamed")}
              </div>
              <div className="text-[10px] text-quon-muted">
                {t("settings.extensionCreatedOn", { date: date(tok.created_at) })}
                {" · "}
                {tok.last_used_at
                  ? t("settings.extensionLastUsed", { date: date(tok.last_used_at) })
                  : t("settings.extensionNeverUsed")}
                {" · "}
                {isTokenExpired(tok, now) ? (
                  <span className="text-quon-rose">{t("settings.extensionExpired")}</span>
                ) : (
                  t("settings.extensionValidUntil", { date: date(tok.expires_at) })
                )}
              </div>
            </div>
            <button
              onClick={() => setRevokeTarget(tok)}
              aria-label={t("settings.extensionRevoke")}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-quon-border px-2 py-1 text-[10px] text-quon-muted hover:text-destructive"
            >
              <Trash2 className="h-3 w-3" />
              {t("settings.extensionRevoke")}
            </button>
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void create();
          }}
          maxLength={64}
          aria-label={t("settings.extensionLabelField")}
          placeholder={t("settings.extensionLabelPlaceholder")}
          className={FIELD}
        />
        <button
          onClick={() => void create()}
          disabled={busy}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-quon-indigo px-3 py-2 text-xs font-semibold text-white transition hover:bg-quon-indigo-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Plus className="h-3.5 w-3.5" />
          )}
          {t("settings.extensionCreate")}
        </button>
      </div>
      {error && <p className="mt-2 text-[10px] text-red-400">{error}</p>}

      <AlertDialog open={revokeTarget !== null} onOpenChange={(o) => !o && setRevokeTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.extensionRevokeTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("settings.extensionRevokeConfirm")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-quon-rose text-white hover:bg-quon-rose/90"
              onClick={() => {
                const target = revokeTarget;
                setRevokeTarget(null);
                if (target) void revoke(target);
              }}
            >
              {t("settings.extensionRevoke")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
