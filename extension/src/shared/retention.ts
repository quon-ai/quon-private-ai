/**
 * How long a conversation's ledger is kept on this device.
 *
 * A chat the user returned to within the retention period keeps its values.
 * A draft that was never sent has no chat to return to: nothing can ask for
 * its values again, so it goes after a day.
 */
import { DRAFT_SCOPE_PREFIX } from "./protocol";

const DAY_MS = 86_400_000;
export const DRAFT_RETENTION_DAYS = 1;

export function scopeExpired(
  scope: string,
  lastUsed: number,
  now: number,
  retentionDays: number,
): boolean {
  const days = scope.startsWith(DRAFT_SCOPE_PREFIX)
    ? Math.min(DRAFT_RETENTION_DAYS, retentionDays)
    : retentionDays;
  return lastUsed < now - days * DAY_MS;
}
