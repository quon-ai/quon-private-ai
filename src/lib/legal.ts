/**
 * Single source of truth for the legal agreement the user accepts at sign-up.
 *
 * `TERMS_VERSION` is sent to the server on /auth/register and stored alongside
 * the acceptance timestamp (users.terms_version / terms_accepted_at, migration
 * 0008) so we can later prove *which* wording a given account agreed to. Bump it
 * whenever the substance of the Nutzungsvereinbarung (src/routes/terms.tsx)
 * changes - existing accounts keep the version they accepted; only new sign-ups
 * (or a future re-consent flow) record the new one.
 *
 * It does not change when only the legal pages' operator details are edited.
 */
export const TERMS_VERSION = "2026-07-09";

/** Date of the last edit to the legal pages, shown as "Stand: ...". */
export const TERMS_EFFECTIVE_DATE = "16. November 2026";

/** Forces the draft notice on the legal pages while the wording is still open. */
export const TERMS_IS_DRAFT = false;

/** The notice also shows while the operator file is blank: the pages then
 *  carry placeholders, and the notice says what they are. */
export function showsDraftNotice(operator: { name: string }): boolean {
  return TERMS_IS_DRAFT || !operator.name;
}
