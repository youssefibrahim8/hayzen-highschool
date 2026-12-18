import { describe, expect, it } from "vitest";
import { citationOrder, parseBlocks, parseInline } from "./markdown";

it("preserves TeX, code, citations, and prices in a streamed paragraph", () => {
  const parsed = parseInline(
    String.raw`Use $x_i$ and \(m=\frac{a+b}{2}\) or $$y=x^2$$ [S:ref] ` +
      "\x60$a$\x60 costs $5 and $10",
  );
  expect(parsed.filter((t) => t.type === "math").map((t) => t.text)).toEqual([
    "x_i",
    "m=\\frac{a+b}{2}",
    "y=x^2",
  ]);
  expect(parsed).toContainEqual({ type: "code", text: "$a$" });
  expect(parsed).toContainEqual({ type: "cite", id: "ref" });
});

describe("parseBlocks", () => {
  it("splits a lead-in sentence from the list that follows it without a blank line", () => {
    expect(parseBlocks("Here's what's due:\n- Lab 3\n- Quiz 2")).toEqual([
      { type: "paragraph", text: "Here's what's due:" },
      {
        type: "list",
        ordered: false,
        start: 1,
        items: [
          { text: "Lab 3", children: [] },
          { text: "Quiz 2", children: [] },
        ],
      },
    ]);
  });

  it("keeps ordered start numbers, loose items and nesting", () => {
    const [list] = parseBlocks("3. Read ch. 4\n\n4. Do the lab\n   - part a\n   - part b");
    expect(list).toMatchObject({ type: "list", ordered: true, start: 3 });
    if (list?.type !== "list") throw new Error("expected list");
    expect(list.items).toHaveLength(2);
    expect(list.items[1]?.children[0]).toMatchObject({
      type: "list",
      ordered: false,
      items: [{ text: "part a" }, { text: "part b" }],
    });
  });

  it("reads pipe tables with alignment, padding short rows", () => {
    const [table] = parseBlocks("| Item | Weight |\n|:--|--:|\n| Midterm | 25% |\n| Final |");
    expect(table).toEqual({
      type: "table",
      header: ["Item", "Weight"],
      align: ["left", "right"],
      rows: [
        ["Midterm", "25%"],
        ["Final", ""],
      ],
    });
  });

  it("keeps code fences verbatim and marks an unfinished one while streaming", () => {
    expect(parseBlocks("```python\nx = 1\n\n# **not bold**\n```")).toEqual([
      { type: "code", lang: "python", code: "x = 1\n\n# **not bold**", closed: true },
    ]);
    expect(parseBlocks("```js\nconst a")).toEqual([
      { type: "code", lang: "js", code: "const a", closed: false },
    ]);
  });

  it("reads headings, quotes and rules", () => {
    expect(parseBlocks("## Plan\n> Prof said: open book\n\n---")).toEqual([
      { type: "heading", level: 2, text: "Plan" },
      { type: "quote", blocks: [{ type: "paragraph", text: "Prof said: open book" }] },
      { type: "hr" },
    ]);
  });
});

describe("parseInline", () => {
  it("nests citations inside bold and keeps code literal", () => {
    expect(parseInline("**Midterm [S:src_1]** uses `a*b*c`")).toEqual([
      {
        type: "strong",
        children: [
          { type: "text", text: "Midterm " },
          { type: "cite", id: "src_1" },
        ],
      },
      { type: "text", text: " uses " },
      { type: "code", text: "a*b*c" },
    ]);
  });

  it("reads links, bare URLs without trailing punctuation, italics and material pages", () => {
    expect(
      parseInline(
        "See [the outline](https://example.edu/o) or https://example.edu/a. *Soon* [M:mat_1:p12]",
      ),
    ).toEqual([
      { type: "text", text: "See " },
      {
        type: "link",
        href: "https://example.edu/o",
        children: [{ type: "text", text: "the outline" }],
      },
      { type: "text", text: " or " },
      {
        type: "link",
        href: "https://example.edu/a",
        children: [{ type: "text", text: "https://example.edu/a" }],
      },
      { type: "text", text: ". " },
      { type: "em", children: [{ type: "text", text: "Soon" }] },
      { type: "text", text: " " },
      { type: "material", materialId: "mat_1", page: 12 },
    ]);
  });

  it("leaves snake_case and lone asterisks alone", () => {
    expect(parseInline("call get_course_info then 3 * 4")).toEqual([
      { type: "text", text: "call get_course_info then 3 * 4" },
    ]);
  });
});

it("numbers citations by first appearance", () => {
  expect(citationOrder("a [S:x] b [S:y] c [S:x]")).toEqual(["x", "y"]);
});
