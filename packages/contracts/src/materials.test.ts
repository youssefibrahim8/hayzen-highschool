import { describe, expect, it } from "vitest";
import { ChatContextItemSchema } from "./materials.js";
import { CONTEXT_EXCERPT_MAX_CHARS } from "./protocol.js";

describe("ChatContextItemSchema", () => {
  const selection = {
    kind: "selection",
    id: "sel_lecture4_7",
    label: "Sequential circuits",
    materialId: "lecture4",
    pageNumber: 7,
  };

  it("takes a selection excerpt up to the shared limit and no longer", () => {
    const at = { ...selection, excerpt: "a".repeat(CONTEXT_EXCERPT_MAX_CHARS) };
    const over = { ...selection, excerpt: "a".repeat(CONTEXT_EXCERPT_MAX_CHARS + 1) };
    expect(ChatContextItemSchema.safeParse(at).success).toBe(true);
    expect(ChatContextItemSchema.safeParse(over).success).toBe(false);
  });
});
