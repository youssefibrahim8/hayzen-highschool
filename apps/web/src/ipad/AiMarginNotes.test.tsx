import type { AnnotationId, MaterialAnnotation, MaterialId } from "@hayzen/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AiMarginNotes, aiNotesForPage } from "./AiMarginNotes";

const materialId = "mat_fixture_ai_margin" as MaterialId;
function note(id: string, fields: Partial<MaterialAnnotation>): MaterialAnnotation {
  return {
    id: id as AnnotationId,
    materialId,
    pageNumber: 2,
    layer: "ai",
    kind: "ai_note",
    color: "yellow",
    tag: "key",
    rects: [],
    strokes: [],
    createdAt: "2026-12-17T12:00:00Z",
    updatedAt: "2026-12-17T12:00:00Z",
    ...fields,
  };
}
const notes = [
  note("ann_ai_here", { quote: "Synthetic quote", comment: "Review the <angle> here." }),
  note("ann_hidden", { pageHidden: true, comment: "Hidden page" }),
  note("ann_other_page", { pageNumber: 3, comment: "Wrong page" }),
  note("ann_student", { layer: "student", kind: "note", comment: "Student note" }),
  note("ann_other_doc", { materialId: "elsewhere" as MaterialId, comment: "Wrong side" }),
];

it("shows only AI margin notes for this material and currently visible page", () => {
  expect(aiNotesForPage(notes, materialId, 2).map((n) => n.id)).toEqual(["ann_ai_here"]);
  const html = renderToStaticMarkup(
    createElement(AiMarginNotes, { annotations: notes, materialId, page: 2 }),
  );
  expect(html).toContain("<details");
  expect(html).not.toContain("<details open");
  expect(html).toContain("AI notes on page 2");
  expect(html).toContain("Review the &lt;angle&gt; here.");
  expect(html).not.toMatch(
    /Wrong page|Wrong side|Hidden page|Student note|<button|<input|<textarea/,
  );
  expect(
    renderToStaticMarkup(createElement(AiMarginNotes, { annotations: notes, materialId, page: 1 })),
  ).toBe("");
});
