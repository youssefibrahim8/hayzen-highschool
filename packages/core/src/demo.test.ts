import { describe, expect, it } from "vitest";
import { computeCgpaSummary } from "./cgpa.js";
import { resolveQuoteAnchor } from "./citations.js";
import { createDemoSemester } from "./demo.js";
import { DEFAULT_TIMEZONE, getLocalParts } from "./time.js";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

describe("demo semester integrity", () => {
  // A Thursday, a Saturday and a Monday: the announcement copy must follow the computed dates.
  const nows = ["2026-12-17T15:00:00Z", "2026-12-19T15:00:00Z", "2026-12-21T15:00:00Z"].map(
    (iso) => new Date(iso),
  );

  it("anchors every source quote in its archived text", () => {
    for (const now of nows) {
      for (const source of createDemoSemester(now).sources) {
        expect(source.anchor, source.id).toBeDefined();
        expect(resolveQuoteAnchor(source.fullText!, source.anchor!), source.id).not.toBeNull();
      }
    }
  });

  it("names the weekday the pending deadline change actually moves to", () => {
    for (const now of nows) {
      const demo = createDemoSemester(now);
      const change = demo.changes.find((c) => c.field === "due")!;
      const due = change.newValue as { instant: string };
      const short = getLocalParts(new Date(due.instant), DEFAULT_TIMEZONE).weekday;
      const day = WEEKDAYS.find((d) => d.startsWith(short))!;
      const announcement = demo.announcements.find(
        (a) => a.sourceId && change.sourceIds.includes(a.sourceId),
      )!;
      expect(announcement.title).toContain(day);
      expect(announcement.body).toContain(`to ${day} at 11:59 PM`);
      for (const other of WEEKDAYS.filter((d) => d !== day))
        expect(announcement.title).not.toContain(other);
    }
  });

  it("keeps every assessment open until at least its proposed due date", () => {
    const demo = createDemoSemester(nows[0]);
    for (const change of demo.changes.filter((c) => c.field === "due")) {
      const a = demo.assessments.find((x) => x.id === change.entityId)!;
      if (a.closesAt?.instant)
        expect(Date.parse(a.closesAt.instant)).toBeGreaterThanOrEqual(
          Date.parse((change.newValue as { instant: string }).instant),
        );
    }
  });

  it("leaves flat-weighted courses at 100% after every pending change is approved", () => {
    const demo = createDemoSemester(nows[0]);
    const weights = new Map(demo.assessments.map((a) => [a.id, a.weight ?? 0]));
    for (const c of demo.changes.filter((x) => x.field === "weight"))
      weights.set(c.entityId as never, c.newValue as number);
    for (const course of demo.courses.filter((c) => !c.grading?.categories?.length)) {
      const total = demo.assessments
        .filter((a) => a.courseId === course.id)
        .reduce((sum, a) => sum + (weights.get(a.id) ?? 0), 0);
      expect(total, course.code).toBe(100);
    }
  });

  it("keeps demo transcript credits and CGPA aligned with profile and degree audit", () => {
    const demo = createDemoSemester(nows[0]);
    const summary = computeCgpaSummary(demo.transcript, demo.universityId);
    expect(summary.totalEarnedCredits).toBe(demo.profile!.totalEarnedCredits);
    expect(summary.totalEarnedCredits).toBe(demo.degreeAudit!.earnedCredits);
    expect(summary.cumulativeGpa).toBe(demo.profile!.cumulativeGpa);
    expect(summary.cumulativeGpa).toBe(demo.degreeAudit!.overallGpa);
    expect(summary.terms.length).toBeGreaterThan(2);
    const transcriptCodes = new Set(demo.transcript.map((c) => c.courseCode));
    expect(transcriptCodes.size).toBe(demo.transcript.length);
    for (const c of demo.courses) expect(transcriptCodes.has(c.code)).toBe(false);
  });
});
