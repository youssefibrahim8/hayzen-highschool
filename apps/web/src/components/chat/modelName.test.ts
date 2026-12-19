import { describe, expect, it } from "vitest";
import { catalogModelName, modelFullName, modelShortName } from "./modelName";

describe("model names", () => {
  it.each([
    ["claude-opus-5-5", "Claude Opus 5.5", "Opus 5.5"],
    ["claude-sonnet-5-5", "Claude Sonnet 5.5", "Sonnet 5.5"],
    ["claude-3-5-sonnet-20241022", "Claude 3.5 Sonnet", "3.5 Sonnet"],
    ["opus", "Claude Opus", "Opus"],
    ["gpt-6.2", "GPT-6.2", "GPT-6.2"],
    ["gpt-5-mini", "GPT-5 Mini", "GPT-5 Mini"],
    ["o4-mini", "o4 Mini", "o4 Mini"],
    ["gemini-4-neon", "Gemini 4 Neon", "Gemini 4 Neon"],
    ["gemini-2.5-flash", "Gemini 2.5 Flash", "Gemini 2.5 Flash"],
    ["deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "DeepSeek V4.1 Flash"],
    ["llama3.2", "Llama 3.2", "Llama 3.2"],
    ["gpt-6.3-astra", "GPT-6.3 Astra", "6.3 Astra"],
    ["gpt-6-3-astra", "GPT-6.3 Astra", "6.3 Astra"],
    ["google/gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite", "Gemini 3.5 Flash-Lite"],
    ["qwen3:4b", "Qwen 3 4B", "Qwen 3 4B"],
  ])("%s reads %s, short %s", (slug, full, short) => {
    expect(modelFullName(slug)).toBe(full);
    expect(modelShortName(slug)).toBe(short);
  });

  it("humanizes raw labels returned by the provider without touching their IDs", () => {
    expect(catalogModelName("claude-opus-5-5", "Opus-5-5")).toBe("Claude Opus 5.5");
    expect(catalogModelName("gpt-6.3-astra", "GPT‑6.3 Astra")).toBe("GPT‑6.3 Astra");
    expect(catalogModelName("custom-id", "My Local Model")).toBe("My Local Model");
  });

  it("leaves a name that is already written out alone", () => {
    expect(modelFullName("My Local Model")).toBe("My Local Model");
  });
});
