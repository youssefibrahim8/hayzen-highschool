import { describe, it, expect } from "vitest";
import { StudyStateSchema, StudyRecordSchema, ChatMessageSchema } from "@hayzen/contracts";
import { bisect, practice } from "./practice.js";
import { recordStudyAnswer, sortingRounds, studyProgress } from "./study.js";

describe("local practice", () => {
  it("keeps the sign-changing half and stops at an exact root", () => {
    expect(bisect("x**2-4", 0, 3, 1)).toMatchObject({ lo: 1.5, hi: 3, mid: 2.25 });
    expect(bisect("4-x**2", 0, 4, 10)).toMatchObject({ mid: 2, value: 0, round: 0 });
    expect(() => bisect("x**2+1", -2, 3, 1)).toThrow(/opposite/);
  });
  it("traces a function, lists and loops without host access", () => {
    const example = practice(`def digits(n):
    total = 0
    while n > 0:
        if n % 2 == 1:
            total += n % 10
        n //= 10
    return total
a = [3, 1, 2]
b = a
c = b.sort()
print(a, c)
for i in range(2):
    print(digits(7352)+i)`).execute();
    expect(example.output).toBe("[1, 2, 3] None\n15\n16\n");
    expect(example.trace).toContain("n = 735");
    expect(() => practice("while True:\n    a = 1").execute()).toThrow(/limit/);
    for (const input of [
      "import os",
      "open('file')",
      "eval('1')",
      "fetch('https://example.org')",
      "x.__class__",
    ])
      expect(() => practice(input).execute()).toThrow();
  });
  it("plots bounded numeric expressions only", () => {
    expect(practice("a*x**2-4", true).sample(3, 2)).toBe(14);
    expect(practice("sin(pi/2)", true).sample(0, 0)).toBeCloseTo(1);
    expect(() => practice("print(42)", true).sample(0, 0)).toThrow();
  });
  it("distinguishes the first passes and sorts duplicate values", () => {
    expect(sortingRounds([5, 3, 8, 1, 4], "Bubble")[2]).toEqual([3, 1, 4, 5, 8]);
    expect(sortingRounds([5, 3, 8, 1, 4], "Selection")[1]).toEqual([1, 3, 8, 5, 4]);
    expect(sortingRounds([5, 3, 8, 1, 4], "Insertion")[1]).toEqual([3, 5, 8, 1, 4]);
    for (const method of ["Bubble", "Selection", "Insertion"] as const)
      expect(sortingRounds([4, -2, 2, 4], method).at(-1)).toEqual([-2, 2, 4, 4]);
  });
  it("grades exact sets and numeric tolerance, keeps writing separate, and never exceeds the clock", () => {
    const now = new Date("2026-01-01T01:00:00Z");
    let state = StudyStateSchema.parse({
      blocks: [
        {
          type: "plan",
          title: "Review",
          until: "2026-01-01T01:13:00Z",
          modules: [
            { name: "A", minutes: 20, sections: 2 },
            { name: "B", minutes: 20 },
          ],
        },
        {
          type: "quiz",
          title: "Quick",
          questions: [
            { skill: "A", prompt: "Which?", options: ["one", "two", "three"], answer: [1, 2] },
            { skill: "B", prompt: "Approximate", answer: 3.14, tolerance: 0.01 },
            { skill: "A", prompt: "Write it", written: true, answer: "Rubric" },
          ],
        },
      ],
      records: [],
    });
    const answer = (block: number, item: number, value: unknown) =>
      StudyRecordSchema.parse({ threadId: "t", messageId: "m", block, item, value });
    expect(recordStudyAnswer(state, answer(1, 0, [1, 1]), now)).toBeNull();
    for (const input of [
      answer(0, 0, 1),
      answer(1, 0, [2, 1]),
      answer(1, 1, "3.142"),
      answer(1, 2, "unsure"),
    ])
      state = recordStudyAnswer(state, input, now)!;
    expect(state.records.map((r) => r.correct)).toEqual([undefined, true, true, undefined]);
    const m = ChatMessageSchema.parse({
      id: "m",
      threadId: "t",
      role: "assistant",
      content: "",
      verifiedSourceIds: [],
      createdAt: now.toISOString(),
      study: state,
    });
    const progress = studyProgress([m], now);
    expect(progress.schedule[0]).toMatchObject({ done: 1, weak: true });
    expect(progress.schedule.reduce((n, m) => n + m.minutes, 0)).toBe(13);
    expect(progress.evidence).toHaveLength(3);
  });
});
