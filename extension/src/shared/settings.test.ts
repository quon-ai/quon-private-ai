import { describe, expect, it } from "vitest";

import { DEFAULT_SETTINGS } from "./protocol";
import { readSettings, sameServer } from "./settings";

describe("readSettings", () => {
  it("fills in the defaults for a fresh install", () => {
    expect(readSettings(undefined)).toEqual(DEFAULT_SETTINGS);
  });

  it("turns an old profile into the same per-type choice", () => {
    expect(readSettings({ profile: "strict" })).toMatchObject({
      disabledTypes: [],
      birthDateToYear: false,
    });
    expect(readSettings({ profile: "general" })).toMatchObject({
      disabledTypes: ["FINANCIAL_AMOUNT"],
      birthDateToYear: false,
    });
    expect(readSettings({ profile: "finance" })).toMatchObject({
      disabledTypes: ["FINANCIAL_AMOUNT", "DATE"],
      birthDateToYear: true,
    });
    expect(readSettings({ profile: "strict" })).not.toHaveProperty("profile");
  });

  it("keeps a per-type choice over a leftover profile", () => {
    expect(readSettings({ profile: "strict", disabledTypes: ["PERSON"] }).disabledTypes).toEqual([
      "PERSON",
    ]);
  });
});

describe("sameServer", () => {
  it("is the same server while only the path changes", () => {
    expect(sameServer("https://quon.example.org/api", "https://quon.example.org/api/")).toBe(true);
    expect(sameServer("https://quon.example.org/api", "https://quon.example.org")).toBe(true);
  });

  it("is another server when host, port or scheme change", () => {
    expect(sameServer("https://quon.example.org/api", "https://quon.example.net/api")).toBe(false);
    expect(sameServer("http://localhost:8000", "http://localhost:8001")).toBe(false);
    expect(sameServer("http://quon.example.org", "https://quon.example.org")).toBe(false);
  });

  it("treats a first address as a new server", () => {
    expect(sameServer("", "https://quon.example.org/api")).toBe(false);
    expect(sameServer("", "")).toBe(true);
  });
});
