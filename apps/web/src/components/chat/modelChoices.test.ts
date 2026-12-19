import { describe, expect, it } from "vitest";
import { modelChoices } from "./providers";

describe("model picker catalog", () => {
  it("uses the IDs returned by an available provider, not stale saved choices", () => {
    expect(
      modelChoices(
        { models: ["gpt-6.3-astra", "gpt-6.3-astra", "org/custom:free"], names: {}, error: null },
        "old",
        "not-returned",
      ),
    ).toEqual(["gpt-6.3-astra", "org/custom:free"]);
  });
  it("does not treat a verified empty list as a successful fallback", () => {
    expect(modelChoices({ models: [], names: {}, error: null }, "saved", "saved")).toEqual([]);
  });
  it("can display saved choices when discovery is unavailable", () => {
    expect(modelChoices({ models: [], names: {}, error: "Offline" }, "saved", "saved")).toEqual([
      "saved",
    ]);
  });
});
