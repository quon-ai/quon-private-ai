import { describe, expect, it } from "vitest";

import { dueSites, OFF_MINUTES, switchSite } from "./sitesOff";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const none = { sitesOff: [], sitesOffUntil: {} };

describe("switchSite", () => {
  it("switches a site off for a while", () => {
    const s = switchSite(none, "claude", false, NOW, OFF_MINUTES);
    expect(s.sitesOff).toEqual(["claude"]);
    expect(s.sitesOffUntil).toEqual({ claude: NOW + 30 * MIN });
  });

  it("switches a site off without an end", () => {
    const s = switchSite(none, "claude", false, NOW, null);
    expect(s).toEqual({ sitesOff: ["claude"], sitesOffUntil: {} });
  });

  it("forgets the end when the site is switched on or off again", () => {
    const timed = switchSite(none, "claude", false, NOW, 30);
    expect(switchSite(timed, "claude", true, NOW)).toEqual(none);
    expect(switchSite(timed, "claude", false, NOW, null).sitesOffUntil).toEqual({});
  });

  it("leaves the other site as it is", () => {
    const both = switchSite(
      switchSite(none, "chatgpt", false, NOW, null),
      "claude",
      false,
      NOW,
      30,
    );
    expect(switchSite(both, "claude", true, NOW)).toEqual({
      sitesOff: ["chatgpt"],
      sitesOffUntil: {},
    });
  });
});

describe("dueSites", () => {
  const timed = switchSite(switchSite(none, "chatgpt", false, NOW, null), "claude", false, NOW, 30);

  it("names nothing before the end", () => {
    expect(dueSites(timed, NOW + 29 * MIN)).toEqual([]);
  });

  it("names the site once its time is over, and never one without an end", () => {
    expect(dueSites(timed, NOW + 30 * MIN)).toEqual(["claude"]);
    expect(dueSites(timed, NOW + 30 * 24 * 60 * MIN)).toEqual(["claude"]);
  });
});
