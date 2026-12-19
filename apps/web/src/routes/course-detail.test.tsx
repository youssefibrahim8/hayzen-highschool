import { createDemoSemester, evaluateCourseGrades } from "@hayzen/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OfflinePreviewTransport } from "~/rpc/offline";
import { assessmentRestoreInput, LmsUpdates, validateNumberCell } from "./course-detail";

describe("course-detail assessment undo restore", () => {
  it("preserves grading category and keeps course weights at 100% after delete + undo", async () => {
    const transport = new OfflinePreviewTransport();
    const initial = await transport.call("semester.get");
    const comp = initial.courses.find((c) => c.code === "COMP 3005")!;
    const assignmentsCat = comp.grading!.categories[0]!;

    const created = await transport.call("assessment.create", {
      courseId: comp.id,
      title: "Undo Category Regression",
      kind: "Assignment",
      weight: 5,
      categoryId: assignmentsCat.id,
    });
    expect(created.categoryId).toBe(assignmentsCat.id);

    await transport.call("assessment.delete", { id: created.id });
    const restored = await transport.call("assessment.create", assessmentRestoreInput(created));

    expect(restored.categoryId).toBe(assignmentsCat.id);

    const after = await transport.call("semester.get");
    const compItems = after.assessments.filter((a) => a.courseId === comp.id);
    const grades = evaluateCourseGrades(comp, compItems);
    expect(grades.summary.totalWeight).toBe(100);
    expect(grades.notes.some((n) => n.includes("Grading weights total"))).toBe(false);
  });
});

describe("course-detail inline number cell validation", () => {
  it("rejects non-numeric and out-of-range inputs with explicit range messages while allowing bonus scores up to 150%", () => {
    expect(validateNumberCell("abc", 150)).toEqual({ ok: false, message: "Enter 0–150%" });
    expect(validateNumberCell("-1", 150)).toEqual({ ok: false, message: "Enter 0–150%" });
    expect(validateNumberCell("151", 150)).toEqual({ ok: false, message: "Enter 0–150%" });
    expect(validateNumberCell("105", 100)).toEqual({ ok: false, message: "Enter 0–100%" });

    expect(validateNumberCell("", 150)).toEqual({ ok: true, value: null });
    expect(validateNumberCell("88.5%", 150)).toEqual({ ok: true, value: 88.5 });
    expect(validateNumberCell("110", 150)).toEqual({ ok: true, value: 110 });
    expect(validateNumberCell("100", 100)).toEqual({ ok: true, value: 100 });
  });
});

describe("course-detail demo LMS updates guard", () => {
  it("renders demo LMS counters as non-clickable spans instead of external Brightspace buttons", () => {
    const demo = createDemoSemester(new Date("2026-10-14T14:00:00-04:00"));
    const comp = demo.courses.find((c) => c.code === "COMP 3005")!;
    const stat = demo.courses.find((c) => c.code === "STAT 2507")!;

    const demoCompHtml = renderToStaticMarkup(<LmsUpdates course={comp} demo />);
    expect(demoCompHtml).toContain("1 new feedback");
    expect(demoCompHtml).toContain("3 unread posts");
    expect(demoCompHtml).toContain("Sample data");
    expect(demoCompHtml).not.toContain("<button");

    const demoStatHtml = renderToStaticMarkup(<LmsUpdates course={stat} demo />);
    expect(demoStatHtml).toContain("1 unattempted quiz");
    expect(demoStatHtml).not.toContain("<button");

    const liveCompHtml = renderToStaticMarkup(<LmsUpdates course={comp} demo={false} />);
    expect(liveCompHtml).toContain("<button");
    expect(liveCompHtml).toContain("Open assignment feedback on Brightspace");
  });
});
