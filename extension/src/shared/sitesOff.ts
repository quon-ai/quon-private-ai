/**
 * Switching QUON off for a site, with an end.
 *
 * A site that is off sends unredacted. Off for a while is the default, so a
 * switch that was meant for one message does not stay off for weeks; off until
 * further notice has no entry in `sitesOffUntil`.
 */
import type { ExtSettings, SiteId } from "./protocol";

export const OFF_MINUTES = 30;

type Switches = Pick<ExtSettings, "sitesOff" | "sitesOffUntil">;

/** The switches after turning a site on, or off for `minutes` (null: no end). */
export function switchSite(
  s: Switches,
  id: SiteId,
  on: boolean,
  now: number,
  minutes: number | null = null,
): Switches {
  const sitesOffUntil = { ...s.sitesOffUntil };
  delete sitesOffUntil[id];
  if (on) return { sitesOff: s.sitesOff.filter((x) => x !== id), sitesOffUntil };
  if (minutes !== null) sitesOffUntil[id] = now + minutes * 60_000;
  return { sitesOff: [...new Set([...s.sitesOff, id])], sitesOffUntil };
}

/** Sites whose time off has ended. */
export function dueSites(s: Switches, now: number): SiteId[] {
  return s.sitesOff.filter((id) => {
    const until = s.sitesOffUntil[id];
    return until !== undefined && until <= now;
  });
}
