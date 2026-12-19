import { PROFILES, type ProfileId } from "@/lib/redaction-core";

import { DEFAULT_SETTINGS, type ExtSettings } from "./protocol";

type Stored = Partial<ExtSettings> & { profile?: ProfileId };

/**
 * Settings as stored, completed with the defaults. Settings from before the
 * per-type list name a profile instead; they keep what that profile meant.
 */
export function readSettings(stored: Stored | undefined): ExtSettings {
  const { profile, ...rest } = stored ?? {};
  if (profile && !rest.disabledTypes) {
    const p = PROFILES[profile] ?? PROFILES.finance;
    rest.disabledTypes = [...p.disabledTypes];
    rest.birthDateToYear = p.birthDateToYear;
  }
  return { ...DEFAULT_SETTINGS, ...rest };
}

function originOf(apiBase: string): string | null {
  try {
    return new URL(apiBase).origin;
  } catch {
    return null;
  }
}

/**
 * A connect key belongs to the server it was created on. When the address
 * moves to another origin, the stored key must not be sent there.
 */
export function sameServer(previousBase: string, nextBase: string): boolean {
  return originOf(previousBase) === originOf(nextBase);
}
