import { describe, expect, it } from "vitest";
import { segmentHtmlDocument } from "./materials.js";

const textOf = (html: string) =>
  segmentHtmlDocument(html)
    .map((p) => p.textContent)
    .join("\n");

describe("segmentHtmlDocument", () => {
  it("drops HTML comments and keeps the text around them", () => {
    const text = textOf("<p>before <!-- hidden note --> after</p>");
    expect(text).toContain("before");
    expect(text).toContain("after");
    expect(text).not.toContain("hidden note");
  });

  it("keeps text after an unterminated comment opener", () => {
    expect(textOf("<p>kept <!-- also kept</p>")).toContain("also kept");
  });

  it("stays linear on many unterminated comment openers", { timeout: 2_000 }, () => {
    expect(() => segmentHtmlDocument("<!--".repeat(100_000))).not.toThrow();
  });
});
