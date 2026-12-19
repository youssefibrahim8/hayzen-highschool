import { describe, expect, it } from "vitest";
import { AssessmentSchema, CourseSchema, SourceSchema } from "@hayzen/contracts";
import {
  canvasAnnouncementsPath,
  canvasAssignmentsPath,
  canvasCoursesPath,
  canvasNextPath,
  isCanvasApiPath,
  parseCanvasAnnouncements,
  parseCanvasAssignments,
  parseCanvasCourses,
} from "./canvas.js";
import { getUniversity, isSessionLmsHomeUrl, registerUniversity } from "./universities.js";

const context = {
  universityId: "canvas-fixture",
  origin: "https://canvas.example.invalid",
  timeZone: "America/Toronto",
};
const observedAt = "2026-10-10T12:00:00Z";
const id = "9007199254740993";
const fixture = {
  id,
  name: "Synthetic Circuits",
  course_code: "SYN 1234",
  time_zone: "America/Vancouver",
  term: { name: "Fall 2026" },
  enrollments: [{ type: "student", user_id: "non-persisted" }],
};

describe("Canvas data mapping", () => {
  it("validates wide IDs, uses the course timezone and discards inaccessible or privileged courses", () => {
    const rows = parseCanvasCourses(
      [
        fixture,
        { ...fixture, id: 43, concluded: true },
        { ...fixture, id: 44, access_restricted_by_date: true },
        { ...fixture, id: 45, enrollments: [{ type: "student" }, { type: "teacher" }] },
      ],
      context,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      canvasId: id,
      tz: "America/Vancouver",
      course: {
        id: `course_canvas_canvas-fixture_${id}`,
        name: fixture.name,
        code: fixture.course_code,
        term: "Fall 2026",
        lmsUrl: `${context.origin}/courses/${id}`,
      },
    });
    expect(CourseSchema.safeParse(rows[0]?.course).success).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("non-persisted");
    expect(() => parseCanvasCourses([{ ...fixture, id: Number(id) }], context)).toThrow();
  });

  it("maps the student's effective due timestamp and own released grade, without inventing a weight", () => {
    const course = parseCanvasCourses([fixture], context)[0]!;
    const [row] = parseCanvasAssignments(
      [
        {
          id: 17,
          course_id: id,
          name: "Week 2 quiz",
          due_at: "2026-10-10T03:00:00Z",
          points_possible: 20,
          is_quiz_assignment: true,
          quiz_id: 27,
          html_url: "https://unrelated.example.invalid/link",
          submission: {
            score: 18,
            grade: "18",
            posted_at: "2026-10-10T09:00:00Z",
            submitted_at: "2026-10-10T02:00:00Z",
            user_id: "non-persisted",
          },
        },
      ],
      course,
      context,
      observedAt,
    );
    expect(row?.assessment).toMatchObject({
      id: `asmt_canvas_canvas-fixture_${id}_17`,
      due: {
        instant: "2026-10-10T03:00:00.000Z",
        date: "2026-10-09",
        dateOnly: false,
        tz: "America/Vancouver",
      },
      kind: "Quiz",
      submissionTracked: true,
      score: 90,
      weight: null,
      state: "graded",
      url: `${context.origin}/courses/${id}/assignments/17`,
    });
    expect(row?.source.quote).toContain("18 / 20 points");
    expect(AssessmentSchema.safeParse(row?.assessment).success).toBe(true);
    expect(SourceSchema.safeParse(row?.source).success).toBe(true);
    expect(JSON.stringify(row)).not.toContain("non-persisted");
  });

  it("does not treat an unposted grade or inaccessible work as a posted assessment", () => {
    const course = parseCanvasCourses([fixture], context)[0]!;
    const rows = parseCanvasAssignments(
      [
        {
          id: 1,
          name: "Not posted",
          points_possible: 100,
          submission: { score: 0, posted_at: null, workflow_state: "submitted" },
        },
        { id: 2, name: "Excused", submission: { excused: true, score: 0, posted_at: observedAt } },
        { id: 3, name: "Hidden", submission: { assignment_visible: false } },
        { id: 4, name: "Unpublished", published: false },
        {
          id: 5,
          name: "Actual zero",
          points_possible: 20,
          submission: { score: 0, posted_at: observedAt },
        },
        {
          id: 6,
          name: "Practice",
          points_possible: 0,
          submission: { score: 1, posted_at: observedAt },
        },
        {
          id: 7,
          name: "Essay quiz",
          submission_types: ["online_quiz"],
          submission: { workflow_state: "pending_review" },
        },
        {
          id: 8,
          name: "In-class exam",
          submission_types: ["on_paper"],
          submission: { workflow_state: "unsubmitted" },
        },
      ],
      course,
      context,
      observedAt,
    ).map((row) => row.assessment);
    expect(
      rows.map(({ title, score, state, submissionTracked }) => ({
        title,
        score,
        state,
        submissionTracked,
      })),
    ).toEqual([
      { title: "Not posted", score: null, state: "submitted", submissionTracked: true },
      { title: "Excused", score: null, state: "excused", submissionTracked: true },
      { title: "Actual zero", score: 0, state: "graded", submissionTracked: true },
      { title: "Practice", score: null, state: "graded", submissionTracked: true },
      { title: "Essay quiz", score: null, state: "submitted", submissionTracked: true },
      { title: "In-class exam", score: null, state: "upcoming", submissionTracked: undefined },
    ]);
    expect(() => parseCanvasCourses("not-an-array", context)).toThrow();
    expect(() =>
      parseCanvasAssignments(
        [{ id: 9, name: "Bad date", due_at: "2026-02-30T00:00:00Z" }],
        course,
        context,
        observedAt,
      ),
    ).toThrow();
    expect(() =>
      parseCanvasAssignments(
        [{ id: 10, name: "Negative", points_possible: -5 }],
        course,
        context,
        observedAt,
      ),
    ).toThrow();
  });

  it("strips announcement HTML, authors and payload links; ignores future and unpublished notices", () => {
    const course = parseCanvasCourses([fixture], context)[0]!;
    const notice = {
      id: 5,
      context_code: `course_${id}`,
      title: "Lab room moved",
      message: "<p>Room &amp; time updated</p><script>findThisScript();</script>",
      posted_at: observedAt,
      author: { email: "private-placeholder" },
      html_url: "https://unrelated.example.invalid/link",
    };
    const rows = parseCanvasAnnouncements(
      [
        notice,
        { ...notice, id: 6, posted_at: "2027-01-01T00:00:00Z" },
        { ...notice, id: 7, published: false },
      ],
      course,
      context,
      observedAt,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.announcement).toMatchObject({
      body: "Room & time updated",
      url: `${context.origin}/courses/${id}/discussion_topics/5`,
    });
    const data = JSON.stringify(rows);
    for (const unwanted of ["findThisScript", "private-placeholder", "unrelated.example"]) {
      expect(data).not.toContain(unwanted);
    }
    expect(() =>
      parseCanvasAnnouncements(
        [{ ...notice, context_code: "course_2" }],
        course,
        context,
        observedAt,
      ),
    ).toThrow();
    expect(() =>
      parseCanvasAssignments(
        [{ id: 1, course_id: 2, name: "Wrong context" }],
        course,
        context,
        observedAt,
      ),
    ).toThrow();
  });
});

describe("Canvas API request boundary", () => {
  it("registers a bare HTTPS origin and accepts only matching Canvas landing URLs", () => {
    const base = getUniversity();
    const profile = {
      id: "manifest-fixture",
      name: "Synthetic College",
      shortName: "Synthetic",
      domain: "example.invalid",
      portalName: "Registrar",
      portalUrl: "https://registrar.example.invalid",
      gpaMaximum: base.gpaMaximum,
      courseExample: fixture.course_code,
      letterGrades: base.letterGrades,
      gradePoints: base.gradePoints,
      lms: { driver: "canvas_lms" as const, origin: context.origin, timeZone: "America/Vancouver" },
    };
    registerUniversity(profile);
    for (const path of ["/", "/courses", "/courses/125", "/dashboard"])
      expect(isSessionLmsHomeUrl(context.origin + path, profile)).toBe(true);
    expect(isSessionLmsHomeUrl(`${context.origin}/login/canvas`, profile)).toBe(false);
    expect(isSessionLmsHomeUrl("https://other.example.invalid/courses", profile)).toBe(false);
    expect(() =>
      registerUniversity({
        ...profile,
        lms: { ...profile.lms, origin: context.origin + "/courses" },
      }),
    ).toThrow(/bare origin/);
    expect(() =>
      registerUniversity({ ...profile, lms: { ...profile.lms, timeZone: "Not/AZone" } }),
    ).toThrow(/IANA timezone/);
  });

  it("follows the opaque next Link while keeping the exact course and selection filters", () => {
    const path = canvasAssignmentsPath(id);
    const link = `${context.origin}${path}&page=token%2C1`;
    expect(
      canvasNextPath(
        `<${context.origin}${path}>; rel="current", <${link}>; rel="next"`,
        path,
        context.origin,
      ),
    ).toBe(`${path}&page=token%2C1`);
    for (const unsafe of [
      link.replace(context.origin, "https://other.example.invalid"),
      link.replace(id, "22"),
      link + "&access_token=x",
      link + "&as_user_id=22",
      link.replace("=submission", "=observed_users"),
      link + "&include%5B%5D=observed_users",
      link.replace("per_page=50", "per_page=5000"),
      link + "#fragment",
    ])
      expect(() => canvasNextPath(`<${unsafe}>; rel="next"`, path, context.origin)).toThrow(
        /unsafe/,
      );
    const otherContext = canvasAnnouncementsPath("43");
    expect(() =>
      canvasNextPath(
        `<${context.origin}${otherContext}>; rel="next"`,
        canvasAnnouncementsPath("42"),
        context.origin,
      ),
    ).toThrow(/out-of-scope/);
    expect(isCanvasApiPath(canvasCoursesPath, context.origin)).toBe(true);
    expect(isCanvasApiPath(`${canvasCoursesPath}\x00`, context.origin)).toBe(false);
    expect(isCanvasApiPath("/api/v1/users/self/profile", context.origin)).toBe(false);
    expect(isCanvasApiPath("/api/v1/courses/1/users", context.origin)).toBe(false);
    expect(isCanvasApiPath("//other.example.invalid" + canvasCoursesPath, context.origin)).toBe(
      false,
    );
  });
});
