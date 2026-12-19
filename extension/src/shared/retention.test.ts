import { describe, expect, it } from "vitest";

import { scopeExpired } from "./retention";

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;

describe("scopeExpired", () => {
  it("keeps a conversation for the retention period", () => {
    expect(scopeExpired("claude:abc", NOW - 89 * 24 * HOUR, NOW, 90)).toBe(false);
    expect(scopeExpired("claude:abc", NOW - 91 * 24 * HOUR, NOW, 90)).toBe(true);
  });

  it("drops a draft that was never sent after a day", () => {
    expect(scopeExpired("draft:claude:abc", NOW - 23 * HOUR, NOW, 90)).toBe(false);
    expect(scopeExpired("draft:claude:abc", NOW - 25 * HOUR, NOW, 90)).toBe(true);
  });

  it("never keeps a draft longer than a shorter retention period", () => {
    expect(scopeExpired("draft:claude:abc", NOW - 13 * HOUR, NOW, 0.5)).toBe(true);
  });
});
