import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Fill } from "./LegalPage";

describe("Fill", () => {
  it("prints an operator field that is set", () => {
    expect(renderToStaticMarkup(<Fill value="Example GmbH" missing="Name / Firma" />)).toBe(
      "Example GmbH",
    );
  });

  it("marks an empty field as a placeholder naming what is missing", () => {
    const html = renderToStaticMarkup(<Fill value="" missing="Name / Firma" />);
    expect(html).toContain("[Name / Firma]");
    expect(html).toContain("<span");
  });
});
