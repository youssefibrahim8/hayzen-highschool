import type { CourseMaterial, MaterialId } from "@hayzen/contracts";
import { NOTEBOOK_MIME_TYPE } from "@hayzen/contracts/protocol";
import { describe, expect, it } from "vitest";
import { materialSubtitle } from "./MaterialRow";

function makeMaterial(fields: Partial<CourseMaterial>): CourseMaterial {
  return {
    id: "mat_1" as MaterialId,
    sourceKind: "local_import",
    modulePath: "",
    title: "Lecture 4: B+ Trees & Query Indexing",
    fileName: "L04_BPlus_Trees.md",
    mimeType: "text/markdown",
    byteSize: 967,
    pageCount: 2,
    downloadState: "cached",
    createdAt: "2026-12-18T12:00:00Z",
    updatedAt: "2026-12-18T12:00:00Z",
    ...fields,
  };
}

describe("materialSubtitle", () => {
  it("omits the repeated notebook title so page count is shown cleanly", () => {
    const notebook = makeMaterial({
      sourceKind: "notebook",
      mimeType: NOTEBOOK_MIME_TYPE,
      title: "SYSC 2310 Midterm Notes",
      fileName: "SYSC 2310 Midterm Notes",
      byteSize: 0,
      pageCount: 2,
    });

    expect(materialSubtitle(notebook)).toBe("2 pages");
  });

  it("omits fileName when an uploaded file has the same title and fileName", () => {
    const file = makeMaterial({
      title: "Midterm_Review.pdf",
      fileName: "Midterm_Review.pdf",
      mimeType: "application/pdf",
      byteSize: 2048,
      pageCount: 4,
    });

    expect(materialSubtitle(file)).toBe("4 pages · 2.0 KB");
  });

  it("keeps module leaf, distinct fileName, and metadata for standard course materials", () => {
    const lecture = makeMaterial({
      modulePath: "COMP 3005 / Lecture Notes",
      title: "Lecture 4: B+ Trees & Query Indexing",
      fileName: "L04_BPlus_Trees.md",
      byteSize: 967,
      pageCount: 2,
    });

    expect(materialSubtitle(lecture)).toBe("Lecture Notes · L04_BPlus_Trees.md · 2 pages · 967 B");
    expect(materialSubtitle(lecture, true)).toBe("L04_BPlus_Trees.md · 2 pages · 967 B");
  });
});
