import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ToolActivityRow, type ToolActivity } from "./AskActivity";

const grade: ToolActivity = { id: "grade", name: "simulate_grade", summary: null };
const pages: ToolActivity = {
  id: "file",
  name: "material_read_pages",
  summary: "Read outline p.3",
};
const header = (html: string) => html.split("</summary>")[0];

describe("Ask activity", () => {
  it("shows one thinking status, keeps the timer out of announcements and gets out of the way as text arrives", () => {
    const waiting = renderToStaticMarkup(
      <ToolActivityRow tools={[]} running startedAt={Date.now() - 5500} />,
    );
    expect(waiting).toContain('role="status"');
    expect(waiting).toContain("Thinking");
    expect(waiting).toContain("ask-sweep");
    expect(waiting).toMatch(/aria-hidden="true".*\d+s</);
    expect(waiting).not.toContain("<summary");
    expect(renderToStaticMarkup(<ToolActivityRow tools={[]} running hasText />)).toBe("");
    expect(renderToStaticMarkup(<ToolActivityRow tools={[]} running={false} />)).toBe("");
  });

  it("tracks the pending step through out-of-order results even after the answer starts", () => {
    const html = renderToStaticMarkup(<ToolActivityRow tools={[grade, pages]} running hasText />);
    expect(header(html)).toContain("Calculating your grade");
    expect(header(html)).toContain("2 steps");
    expect(html).toContain("Read outline p.3");
    expect(html).not.toContain("simulate_grade");
    expect(html).not.toContain("Thinking");
  });

  it("keeps the previous results available without pretending another tool is running", () => {
    const html = renderToStaticMarkup(<ToolActivityRow tools={[pages]} running />);
    expect(header(html)).toContain("Thinking");
    expect(html).not.toContain("ask-pending");
    const done = renderToStaticMarkup(<ToolActivityRow tools={[pages]} running={false} />);
    expect(header(done)).toContain("Course pages");
    expect(done).toContain("<details");
    expect(done).not.toContain("ask-sweep");
  });

  it("stops live animation immediately and never marks an interrupted call successful", () => {
    const stopping = renderToStaticMarkup(
      <ToolActivityRow tools={[grade]} running stopping hasText />,
    );
    expect(header(stopping)).toContain("Stopping");
    expect(stopping).not.toMatch(/ask-sweep|ask-pending|Calculating/);
    const interrupted = renderToStaticMarkup(
      <ToolActivityRow tools={[grade]} running={false} error="Stopped." />,
    );
    expect(header(interrupted)).toContain("No result");
    expect(interrupted).not.toMatch(/ask-sweep|ask-pending|Calculating/);
  });

  it("surfaces explicit tool failures and displays summaries as text, not markup", () => {
    const html = renderToStaticMarkup(
      <ToolActivityRow
        tools={[
          { ...grade, summary: "Tool failed" },
          { ...pages, name: "new_tool", summary: "<b>notes</b>" },
        ]}
        running={false}
      />,
    );
    expect(header(html)).toContain("1 failed");
    expect(html).toContain("Tool failed");
    expect(html).toContain("New tool");
    expect(html).toContain("&lt;b&gt;notes&lt;/b&gt;");
  });
});
