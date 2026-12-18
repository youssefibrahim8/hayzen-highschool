import { describe, expect, it } from "vitest";
import { ANSWERS_BEFORE_ASKING, countAnswer, markAsked } from "./starPrompt";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

const broken = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

describe("star prompt", () => {
  it("waits for more than five answers before asking", () => {
    const storage = memoryStorage();
    for (let i = 0; i < ANSWERS_BEFORE_ASKING; i++) expect(countAnswer(storage)).toBe(false);
    expect(countAnswer(storage)).toBe(true);
  });

  it("asks only once, ever", () => {
    const storage = memoryStorage();
    for (let i = 0; i <= ANSWERS_BEFORE_ASKING; i++) countAnswer(storage);
    expect(markAsked(storage)).toBe(true);
    expect(markAsked(storage)).toBe(false);
    expect(countAnswer(storage)).toBe(false);
  });

  it("never asks when storage can't remember the answer", () => {
    expect(countAnswer(broken)).toBe(false);
    expect(markAsked(broken)).toBe(false);
  });
});
