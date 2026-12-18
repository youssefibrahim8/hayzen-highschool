import type {
  ClassMeeting,
  CourseId,
  CourseMaterial,
  MaterialId,
  MeetingId,
} from "@hayzen/contracts";
import { createDemoSemester, type TodayMeeting } from "@hayzen/core";
import { describe, expect, it } from "vitest";
import { classBar, classMaterials, deskShelf } from "./classMode";

const course = createDemoSemester(new Date("2026-11-18T14:40:00.000Z")).courses[0]!;

function lecture(status: TodayMeeting["status"], start = "10:05", end = "11:25"): TodayMeeting {
  const meeting = {
    id: "m1" as MeetingId,
    courseId: course.id,
    kind: "Lecture",
    day: "Wed",
    startTime: start,
    endTime: end,
  } as ClassMeeting;
  return { meeting, course, status };
}

function material(id: string, extra: Partial<CourseMaterial>): CourseMaterial {
  return {
    id: id as MaterialId,
    courseId: "c1" as CourseId,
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

describe("classBar", () => {
  it("counts down the class in progress", () => {
    expect(classBar(lecture("in_progress"), 10 * 60 + 53)).toMatchObject({
      kind: "now",
      minutesLeft: 32,
    });
  });

  it("shows a class about to start, and not one later in the day", () => {
    expect(classBar(lecture("upcoming"), 9 * 60 + 55)).toMatchObject({
      kind: "soon",
      startsIn: 10,
    });
    expect(classBar(lecture("upcoming"), 9 * 60)).toBeNull();
  });

  it("stays away when the day's classes are done", () => {
    expect(classBar(lecture("done"), 12 * 60)).toBeNull();
    expect(classBar(null, 12 * 60)).toBeNull();
  });
});

describe("classMaterials", () => {
  const c1 = "c1" as CourseId;

  it("picks the newest file you can write on and today's notebook", () => {
    const list = [
      material("week3", { createdAt: "2026-11-04T00:00:00.000Z" }),
      material("week4", { createdAt: "2026-11-11T00:00:00.000Z" }),
      material("slides", {
        createdAt: "2026-11-12T00:00:00.000Z",
        mimeType: "application/vnd.ms-powerpoint",
      }),
      material("other-course", {
        courseId: "c2" as CourseId,
        createdAt: "2026-11-15T00:00:00.000Z",
      }),
      material("today", {
        sourceKind: "notebook",
        title: "Nov 18 notes",
        mimeType: "application/vnd.hayzen.notebook",
      }),
    ];
    const pair = classMaterials(list, c1, "Nov 18 notes");
    expect(pair.lecture?.id).toBe("week4");
    expect(pair.notebook?.id).toBe("today");
  });

  it("leaves the notebook to be made when there isn't one for today", () => {
    expect(classMaterials([material("week4", {})], c1, "Nov 18 notes").notebook).toBeNull();
  });
});

describe("deskShelf", () => {
  const list = [
    material("old-notes", {
      sourceKind: "notebook",
      mimeType: "application/x-hayzen-notebook",
      updatedAt: "2026-11-02T00:00:00.000Z",
    }),
    material("new-notes", {
      sourceKind: "notebook",
      mimeType: "application/x-hayzen-notebook",
      updatedAt: "2026-11-09T00:00:00.000Z",
    }),
    material("week-1", { createdAt: "2026-09-08T00:00:00.000Z" }),
    material("week-9", { createdAt: "2026-11-03T00:00:00.000Z" }),
    material("syllabus.docx", {
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
    material("other-class", { courseId: "c2" as CourseId, createdAt: "2026-11-20T00:00:00.000Z" }),
  ];

  it("lists one class's newest notes and writable lectures first", () => {
    const shelf = deskShelf(list, "c1" as CourseId);
    expect(shelf.notes.map((m) => m.id)).toEqual(["new-notes", "old-notes"]);
    expect(shelf.lectures.map((m) => m.id)).toEqual(["week-9", "week-1"]);
  });

  it("spans every class when none is on, up to the limit", () => {
    expect(deskShelf(list, null, 2).lectures.map((m) => m.id)).toEqual(["other-class", "week-9"]);
  });
});
