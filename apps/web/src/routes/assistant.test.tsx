import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EmptyStateView } from "./assistant";

describe("EmptyStateView", () => {
  it("uses safe min-h-full centering instead of fixed 16vh top padding so short viewports do not clip", () => {
    const html = renderToStaticMarkup(
      createElement(EmptyStateView, {
        termLabel: "Fall 2026",
        starters: [],
        onStarter: () => undefined,
        blocked: createElement("div", null, "Connect an AI provider to start"),
      }),
    );

    expect(html).not.toContain("pt-[min(16vh,128px)]");
    expect(html).toContain("min-h-full");
    expect(html).toContain("my-auto");
    expect(html).toContain("What should Hayzen do?");
    expect(html).toContain("Connect an AI provider to start");
  });
});
