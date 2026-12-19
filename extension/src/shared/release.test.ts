import { describe, expect, it } from "vitest";

import { documentBlock, namesDegraded } from "./release";

const ok = { state: "ok" } as const;
const off = { state: "degraded", detail: "names-off" } as const;
const loading = { state: "degraded", detail: "names" } as const;
const starting = { state: "degraded", detail: "not-ready" } as const;

describe("documentBlock", () => {
  it("lets a fully scrubbed document through on a healthy server", () => {
    expect(documentBlock({ fallbackMode: false, namesComplete: true }, ok)).toBeNull();
  });

  it("blocks a document that was scrubbed in fallback mode", () => {
    expect(documentBlock({ fallbackMode: true, namesComplete: true }, ok)).toBe("fallback");
  });

  it("blocks a document the name model did not score in full", () => {
    expect(documentBlock({ fallbackMode: false, namesComplete: false }, ok)).toBe("fallback");
  });

  it("blocks before any scrub when name detection is off or still loading", () => {
    expect(documentBlock(null, off)).toBe("names-off");
    expect(documentBlock(null, loading)).toBe("names");
    expect(documentBlock({ fallbackMode: false, namesComplete: true }, off)).toBe("names-off");
  });

  it("names the server state over the scrub result", () => {
    expect(documentBlock({ fallbackMode: true, namesComplete: true }, off)).toBe("names-off");
  });
});

describe("namesDegraded", () => {
  it("is true for name detection off or loading, and for nothing else", () => {
    expect(namesDegraded(off)).toBe(true);
    expect(namesDegraded(loading)).toBe(true);
    expect(namesDegraded(starting)).toBe(false);
    expect(namesDegraded(ok)).toBe(false);
    expect(namesDegraded(null)).toBe(false);
  });
});
