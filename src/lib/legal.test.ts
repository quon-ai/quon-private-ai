import { describe, expect, it } from "vitest";

import { showsDraftNotice, TERMS_IS_DRAFT } from "./legal";

describe("showsDraftNotice", () => {
  it("shows the notice while the operator file is blank", () => {
    expect(showsDraftNotice({ name: "" })).toBe(true);
  });

  it("leaves it to the flag once the operator is named", () => {
    expect(showsDraftNotice({ name: "Example GmbH" })).toBe(TERMS_IS_DRAFT);
  });
});
