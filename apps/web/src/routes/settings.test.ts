import { describe, expect, it } from "vitest";
import { pickActiveSettingsSection, providerModelSubtitle } from "./settings";

const SECTIONS = [
  { id: "appearance", top: 100 },
  { id: "notifications", top: 700 },
  { id: "university", top: 1300 },
  { id: "ai", top: 1900 },
  { id: "devices", top: 2600 },
  { id: "data", top: 3200 },
];

describe("pickActiveSettingsSection", () => {
  it("picks the first section at the top of the scroller", () => {
    expect(
      pickActiveSettingsSection(
        SECTIONS,
        { top: 48, scrollTop: 0, clientHeight: 700, scrollHeight: 3800 },
        72,
      ),
    ).toBe("appearance");
  });

  it("picks the last section that has crossed below the sticky nav", () => {
    const scrolled = SECTIONS.map((s) => ({ id: s.id, top: s.top - 1250 }));
    expect(
      pickActiveSettingsSection(
        scrolled,
        { top: 48, scrollTop: 1250, clientHeight: 700, scrollHeight: 3800 },
        72,
      ),
    ).toBe("university");
  });

  it("selects the final section when scrolled to the bottom even if it is short", () => {
    const nearBottom = SECTIONS.map((s) => ({ id: s.id, top: s.top - 3100 }));
    expect(
      pickActiveSettingsSection(
        nearBottom,
        { top: 48, scrollTop: 3100, clientHeight: 700, scrollHeight: 3800 },
        72,
      ),
    ).toBe("data");
  });

  it("returns null when no sections are present", () => {
    expect(
      pickActiveSettingsSection(
        [],
        { top: 48, scrollTop: 200, clientHeight: 700, scrollHeight: 3800 },
        72,
      ),
    ).toBeNull();
  });
});

describe("providerModelSubtitle", () => {
  it("omits the redundant Default model subtitle and blank values", () => {
    expect(providerModelSubtitle("default")).toBeNull();
    expect(providerModelSubtitle("  ")).toBeNull();
  });

  it("shows the friendly name for explicit model IDs and aliases", () => {
    expect(providerModelSubtitle("claude-sonnet-4-6")).toBe("Claude Sonnet 4.6");
    expect(providerModelSubtitle("opus")).toBe("Claude Opus");
  });
});
