import { describe, expect, it, vi } from "vitest";
import { PROVIDER_CATALOG, probeProvider } from "./providers.js";

const fixture = (body: object) => vi.fn<typeof fetch>(async () => Response.json(body));

describe("provider model catalogs", () => {
  it("uses Gemini's current Flash-Lite ID and migrates the deprecated saved alias", () => {
    expect(PROVIDER_CATALOG.gemini.defaultModel).toBe("gemini-3.5-flash-lite");
    expect(PROVIDER_CATALOG.gemini.retiredModels).toContain("gemini-2.5-flash");
  });

  it("uses exact Gemini IDs with separate names and excludes embedding-only models", async () => {
    const fetch = fixture({
      models: [
        {
          name: "models/gemini-3.5-flash-lite",
          displayName: "Gemini 3.5 Flash-Lite",
          supportedGenerationMethods: ["generateContent"],
        },
        { name: "models/gemini-embedding-2", supportedGenerationMethods: ["embedContent"] },
        {
          name: "models/gemini-3.8-flash",
          displayName: "Gemini 3.8 Flash",
          supportedGenerationMethods: ["generateContent", "countTokens"],
        },
      ],
    });
    const result = await probeProvider(
      { id: "gemini", model: "gemini-3.5-flash-lite", apiKey: "fake-test-key" },
      fetch,
    );
    expect(result.models).toEqual(["gemini-3.5-flash-lite", "gemini-3.8-flash"]);
    expect(result.modelNames?.["gemini-3.5-flash-lite"]).toBe("Gemini 3.5 Flash-Lite");
  });

  it("preserves Claude's dated or exact model ID and official display name", async () => {
    const result = await probeProvider(
      { id: "anthropic", model: "claude-opus-5-5" },
      fixture({
        data: [
          { id: "claude-opus-5-5", display_name: "Claude Opus 5.5" },
          { id: "claude-fable-5-2", display_name: "Claude Fable 5.2" },
        ],
      }),
    );
    expect(result.models).toEqual(["claude-opus-5-5", "claude-fable-5-2"]);
    expect(result.modelNames).toMatchObject({ "claude-opus-5-5": "Claude Opus 5.5" });
  });

  it("does not add models to an account's catalog or rewrite compatible endpoint IDs", async () => {
    const result = await probeProvider(
      { id: "openai_compat", model: "gpt-6.3-astra" },
      fixture({
        data: [
          { id: "gpt-6.3-astra" },
          { id: "org/custom-model:free" },
          { id: "text-embedding-3-small" },
          { id: "gpt-4o-mini-tts" },
        ],
      }),
    );
    expect(result.models).toEqual(["gpt-6.3-astra", "org/custom-model:free"]);
  });

  it("only lists ChatGPT models exposed to the signed-in account", async () => {
    const result = await probeProvider(
      { id: "chatgpt_oauth", model: "default" },
      fixture({
        models: [
          { slug: "gpt-6.3-astra", visibility: "list", display_name: "GPT-6.3 Astra" },
          { slug: "gpt-hidden-model", visibility: "hidden" },
        ],
      }),
    );
    expect(result.models).toEqual(["gpt-6.3-astra"]);
    expect(result.modelNames).toEqual({ "gpt-6.3-astra": "GPT-6.3 Astra" });
  });
});
