import type { CourseId, CourseMaterial, MaterialId } from "@hayzen/contracts";
import { createDemoSemester, selectToday } from "@hayzen/core";
import { describe, expect, it } from "vitest";
import { attachMenuModel } from "./attachMenu";

const TZ = "America/Toronto";
const now = new Date("2026-12-11T15:50:00.000Z");
const semester = createDemoSemester(now);
const cls = selectToday(semester, now, TZ).nextClass;

function material(
  id: string,
  courseId: string | undefined,
  extra: Partial<CourseMaterial> = {},
): CourseMaterial {
  return {
    id: id as MaterialId,
    courseId: courseId as CourseId | undefined,
    sourceKind: "brightspace_content",
    modulePath: "",
    title: id,
    fileName: `${id}.pdf`,
    mimeType: "application/pdf",
    sha256: "a".repeat(64),
    byteSize: 1,
    pageCount: 1,
    downloadState: "cached",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...extra,
  } as CourseMaterial;
}

const model = (materials: CourseMaterial[], openMaterialId: string | null = null) =>
  attachMenuModel({
    semester,
    materials,
    openMaterialId: openMaterialId as MaterialId | null,
    now,
    tz: TZ,
    dueLabel: () => "soon",
  });

describe("attachMenuModel", () => {
  it("has a class to suggest for in the demo", () => {
    expect(cls?.course).toBeDefined();
  });

  it("suggests the open document, the class's newest lecture, then the next thing due", () => {
    const classId = cls!.course!.id;
    const other = semester.courses.find((c) => c.id !== classId)!.id;
    const m = model(
      [
        material("old-lecture", classId, { createdAt: "2026-11-01T00:00:00.000Z" }),
        material("new-lecture", classId, { createdAt: "2026-12-09T00:00:00.000Z" }),
        material("their-notes", classId, {
          sourceKind: "notebook",
          createdAt: "2026-12-10T00:00:00.000Z",
        }),
        material("open-doc", other),
      ],
      "open-doc",
    );
    expect(m.suggested.map((o) => o.title)).toEqual([
      "open-doc",
      "new-lecture",
      m.deadlines[0]!.title,
    ]);
    expect(m.suggested[0]!.hint).toBe("Open now");
    expect(m.suggested[1]!.hint).toMatch(/class/);
    expect(m.suggested[2]!.hint).toBe("Due soon");
    expect(m.suggested[2]!.item.kind).toBe("assessment");
  });

  it("doesn't suggest the same lecture twice when it's the one already open", () => {
    const classId = cls!.course!.id;
    const m = model([material("lecture", classId)], "lecture");
    expect(m.suggested.filter((o) => o.title === "lecture")).toHaveLength(1);
  });

  it("lists recent files newest first and every course", () => {
    const m = model([
      material("a", undefined, { updatedAt: "2026-12-01T00:00:00.000Z" }),
      material("b", undefined, { updatedAt: "2026-12-05T00:00:00.000Z" }),
    ]);
    expect(m.files.map((o) => o.title)).toEqual(["b", "a"]);
    expect(m.courses).toHaveLength(semester.courses.length);
  });
});
