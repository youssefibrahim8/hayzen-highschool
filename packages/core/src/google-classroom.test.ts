import { describe, expect, it } from "vitest";
import { evaluateCourseGrades } from "./grades.js";
import {
  buildClassroomSync,
  classroomDueAt,
  extractSecondaryCourseCode,
  parseClassroomAnnouncements,
  parseClassroomCourses,
  parseClassroomCourseWork,
  parseClassroomSubmissions,
  schoolYearLabel,
  selectActiveClassroomCourses,
  type ClassroomCourseWork,
} from "./google-classroom.js";
import { getUniversity, listUniversitySummaries, universityLetterGrade } from "./universities.js";

// Anonymized, hand-written fixtures shaped like Classroom API v1 responses. No real student data.
const NOW = new Date("2026-11-20T15:00:00.000Z");
const TZ = "America/Toronto";

const coursesPage = {
  courses: [
    {
      id: "700000000001",
      name: "MCR3U1-01 Functions",
      section: "Period 2",
      courseState: "ACTIVE",
      alternateLink: "https://classroom.google.com/c/AAA",
      creationTime: "2026-09-02T12:00:00Z",
      gradebookSettings: { calculationType: "TOTAL_POINTS" },
    },
    {
      id: "700000000002",
      name: "English",
      section: "ENG3U-03",
      courseState: "ACTIVE",
      creationTime: "2026-09-02T12:00:00Z",
      gradebookSettings: {
        calculationType: "WEIGHTED_CATEGORIES",
        gradeCategories: [
          { id: "c1", name: "Term work", weight: 700000 },
          { id: "c2", name: "Final evaluation", weight: 300000 },
        ],
      },
    },
    { id: "700000000003", name: "Old class", courseState: "ARCHIVED" },
    { id: "bad id!", name: "Bad" },
  ],
  nextPageToken: "tok2",
};

const functionsWork: ClassroomCourseWork[] = parseClassroomCourseWork({
  courseWork: [
    {
      id: "11",
      courseId: "700000000001",
      title: "Unit 1 Test",
      state: "PUBLISHED",
      // 11:59 PM Toronto on Nov 3 (EST) → Nov 4 04:59 UTC
      dueDate: { year: 2026, month: 11, day: 4 },
      dueTime: { hours: 4, minutes: 59 },
      maxPoints: 40,
      workType: "ASSIGNMENT",
      alternateLink: "https://classroom.google.com/c/AAA/a/11/details",
      creationTime: "2026-10-20T12:00:00Z",
    },
    {
      id: "12",
      courseId: "700000000001",
      title: "Homework 3",
      state: "PUBLISHED",
      dueDate: { year: 2026, month: 12, day: 1 },
      dueTime: { hours: 4, minutes: 59 },
      maxPoints: 10,
      creationTime: "2026-11-15T12:00:00Z",
    },
    {
      id: "13",
      courseId: "700000000001",
      title: "Exit ticket",
      state: "PUBLISHED",
      workType: "SHORT_ANSWER_QUESTION",
      dueDate: { year: 2026, month: 11, day: 10 },
      creationTime: "2026-11-09T12:00:00Z",
    },
    { id: "14", courseId: "700000000001", title: "Draft (not published)", state: "DRAFT" },
  ],
}).items;

describe("Google Classroom parsing", () => {
  it("keeps only active courses with valid ids and reads the gradebook", () => {
    const page = parseClassroomCourses(coursesPage);
    expect(page.nextPageToken).toBe("tok2");
    expect(page.items.map((c) => c.id)).toEqual(["700000000001", "700000000002"]);
    expect(page.items[0]!.calculationType).toBe("TOTAL_POINTS");
    expect(page.items[1]!.gradeCategories).toEqual([
      { id: "c1", name: "Term work", weightPercent: 70 },
      { id: "c2", name: "Final evaluation", weightPercent: 30 },
    ]);
  });

  it("skips drafts and keeps due time only alongside a due date", () => {
    expect(functionsWork.map((w) => w.id)).toEqual(["11", "12", "13"]);
    expect(functionsWork[2]!.dueTime).toBeUndefined();
    expect(functionsWork[2]!.maxPoints).toBeNull();
  });

  it("reads proto3 times with omitted zero fields as midnight UTC", () => {
    const w = parseClassroomCourseWork({
      courseWork: [
        {
          id: "1",
          courseId: "2",
          title: "T",
          dueDate: { year: 2026, month: 1, day: 5 },
          dueTime: {},
        },
      ],
    }).items[0]!;
    expect(w.dueTime).toEqual({ hours: 0, minutes: 0 });
  });

  it("converts UTC due dates to the student's local calendar date", () => {
    const due = classroomDueAt({ year: 2026, month: 11, day: 4 }, { hours: 4, minutes: 59 }, TZ)!;
    expect(due.instant).toBe("2026-11-04T04:59:00.000Z");
    expect(due.date).toBe("2026-11-03");
    expect(due.dateOnly).toBe(false);
    expect(classroomDueAt({ year: 2026, month: 11, day: 10 }, undefined, TZ)).toEqual({
      date: "2026-11-10",
      tz: TZ,
      dateOnly: true,
    });
  });

  it("finds the latest turn-in time and ignores unknown submission fields", () => {
    const subs = parseClassroomSubmissions({
      studentSubmissions: [
        {
          courseWorkId: "11",
          userId: "someone",
          state: "RETURNED",
          assignedGrade: 34,
          submissionHistory: [
            { stateHistory: { state: "TURNED_IN", stateTimestamp: "2026-11-02T20:00:00Z" } },
            {
              stateHistory: {
                state: "RECLAIMED_BY_STUDENT",
                stateTimestamp: "2026-11-02T21:00:00Z",
              },
            },
            { stateHistory: { state: "TURNED_IN", stateTimestamp: "2026-11-03T01:00:00Z" } },
            { gradeHistory: { pointsEarned: 34 } },
          ],
        },
      ],
    }).items;
    expect(subs[0]).toMatchObject({
      courseWorkId: "11",
      state: "RETURNED",
      assignedGrade: 34,
      turnedInAt: "2026-11-03T01:00:00.000Z",
    });
  });

  it("drops unpublished announcements", () => {
    const page = parseClassroomAnnouncements({
      announcements: [
        {
          id: "a1",
          text: "Test moved to Friday\nBring a calculator.",
          state: "PUBLISHED",
          creationTime: "2026-11-18T14:00:00Z",
        },
        { id: "a2", text: "Draft", state: "DRAFT", creationTime: "2026-11-18T14:00:00Z" },
      ],
    });
    expect(page.items.map((a) => a.id)).toEqual(["a1"]);
  });
});

describe("secondary course codes and school years", () => {
  it("extracts Ontario course codes from names or sections", () => {
    expect(extractSecondaryCourseCode("MCR3U1-01 Functions")).toBe("MCR3U");
    expect(extractSecondaryCourseCode("English", "ENG3U-03")).toBe("ENG3U");
    expect(extractSecondaryCourseCode("Grade 9 Science SNC1W")).toBe("SNC1W");
    expect(extractSecondaryCourseCode("GRADE 10 HISTORY")).toBeNull();
    expect(extractSecondaryCourseCode("AP Biology")).toBeNull();
  });

  it("labels the school year from September", () => {
    expect(schoolYearLabel(new Date("2026-09-01T16:00:00Z"), TZ)).toBe("2026–27");
    expect(schoolYearLabel(new Date("2027-06-20T16:00:00Z"), TZ)).toBe("2026–27");
    expect(schoolYearLabel(new Date("2026-08-31T16:00:00Z"), TZ)).toBe("2025–26");
  });
});

describe("selectActiveClassroomCourses", () => {
  it("drops classes with no recent activity and keeps ones with recent or upcoming work", () => {
    const courses = parseClassroomCourses({
      courses: [
        { id: "1", name: "Last year", creationTime: "2025-09-02T12:00:00Z" },
        { id: "2", name: "This year", creationTime: "2025-09-02T12:00:00Z" },
        { id: "3", name: "New", creationTime: "2026-11-01T12:00:00Z" },
      ],
    }).items;
    const work = new Map<string, ClassroomCourseWork[]>([
      [
        "2",
        parseClassroomCourseWork({
          courseWork: [
            { id: "9", courseId: "2", title: "Essay", updateTime: "2026-10-30T12:00:00Z" },
          ],
        }).items,
      ],
    ]);
    expect(selectActiveClassroomCourses(courses, work, { now: NOW }).map((c) => c.id)).toEqual([
      "3",
      "2",
    ]);
  });
});

describe("buildClassroomSync", () => {
  const courses = parseClassroomCourses(coursesPage).items;
  const englishWork = parseClassroomCourseWork({
    courseWork: [
      {
        id: "21",
        courseId: "700000000002",
        title: "Essay 1",
        maxPoints: 20,
        gradeCategory: { id: "c1" },
        dueDate: { year: 2026, month: 10, day: 1 },
      },
      {
        id: "22",
        courseId: "700000000002",
        title: "Presentation",
        maxPoints: 30,
        gradeCategory: { id: "c1" },
        dueDate: { year: 2026, month: 12, day: 5 },
      },
      {
        id: "23",
        courseId: "700000000002",
        title: "Final exam",
        maxPoints: 100,
        gradeCategory: { id: "c2" },
        dueDate: { year: 2027, month: 1, day: 25 },
      },
    ],
  }).items;
  const out = buildClassroomSync({
    courses,
    workByCourse: new Map([
      ["700000000001", functionsWork],
      ["700000000002", englishWork],
    ]),
    submissionsByCourse: new Map([
      [
        "700000000001",
        parseClassroomSubmissions({
          studentSubmissions: [
            { courseWorkId: "11", state: "RETURNED", assignedGrade: 34 },
            {
              courseWorkId: "12",
              state: "TURNED_IN",
              submissionHistory: [
                { stateHistory: { state: "TURNED_IN", stateTimestamp: "2026-11-19T22:00:00Z" } },
              ],
            },
            { courseWorkId: "13", state: "CREATED" },
          ],
        }).items,
      ],
      [
        "700000000002",
        parseClassroomSubmissions({
          studentSubmissions: [{ courseWorkId: "21", state: "RETURNED", assignedGrade: 16 }],
        }).items,
      ],
    ]),
    announcementsByCourse: new Map([
      [
        "700000000001",
        parseClassroomAnnouncements({
          announcements: [
            {
              id: "a1",
              text: "Test moved to Friday\nBring a calculator.",
              creationTime: "2026-11-18T14:00:00Z",
            },
          ],
        }).items,
      ],
    ]),
    universityId: "ocdsb",
    timezone: TZ,
    now: NOW,
    hash: (t) => `h${t.length}`,
  });

  it("builds courses with codes, names, school-year term and Classroom ids", () => {
    expect(out.courses.map((c) => [c.id, c.code, c.name, c.term])).toEqual([
      ["course_gc_700000000001", "MCR3U", "Functions", "2026–27"],
      ["course_gc_700000000002", "ENG3U", "English", "2026–27"],
    ]);
  });

  it("maps submissions to states and returned grades to percent scores", () => {
    const byId = new Map(out.assessments.map((a) => [a.id, a]));
    const test = byId.get("asmt_gc_700000000001_11" as never)!;
    expect(test).toMatchObject({
      kind: "Exam",
      state: "graded",
      score: 85,
      displayedGrade: "34/40",
      submissionTracked: true,
    });
    expect(test.due?.date).toBe("2026-11-03");
    const hw = byId.get("asmt_gc_700000000001_12" as never)!;
    expect(hw).toMatchObject({
      state: "submitted",
      submittedAt: "2026-11-19T22:00:00.000Z",
      score: null,
    });
    const ticket = byId.get("asmt_gc_700000000001_13" as never)!;
    // Past due by 10 days, not handed in: still actionable (inside the late window), and a question → Quiz.
    expect(ticket).toMatchObject({ kind: "Quiz", state: "upcoming", weight: null });
  });

  it("weights total-points courses by each item's share of the points", () => {
    const fn = out.assessments.filter((a) => a.courseId === "course_gc_700000000001");
    expect(fn.map((a) => a.weight)).toEqual([80, 20, null]);
    const course = out.courses[0]!;
    // Classroom would show 34/40 = 85% with only the test returned.
    expect(evaluateCourseGrades(course, fn).summary.currentPercent).toBeCloseTo(85, 5);
  });

  it("turns weighted categories into Hayzen categories with point shares", () => {
    const english = out.courses[1]!;
    expect(english.grading?.categories.map((c) => [c.name, c.weight, c.itemWeighting])).toEqual([
      ["Term work", 70, "weighted"],
      ["Final evaluation", 30, "weighted"],
    ]);
    const items = out.assessments.filter((a) => a.courseId === english.id);
    expect(items.map((a) => a.categoryWeight)).toEqual([40, 60, 100]);
    const grades = evaluateCourseGrades(english, items);
    expect(grades.categoryMode).toBe(true);
    expect(grades.summary.currentPercent).toBeCloseTo(80, 5);
  });

  it("creates announcements with first-line titles and citable sources", () => {
    expect(out.announcements).toHaveLength(1);
    expect(out.announcements[0]).toMatchObject({
      title: "Test moved to Friday",
      externalId: "gc:700000000001:ann:a1",
      sourceId: "src_gc_700000000001_ann_a1",
    });
    const kinds = new Set(out.sources.map((s) => s.kind));
    expect(kinds).toEqual(new Set(["classroom_coursework", "classroom_announcement"]));
    expect(out.sources.every((s) => s.contentHash?.startsWith("h"))).toBe(true);
  });
});

describe("high-school school profiles", () => {
  it("lists Ontario VLE boards as secondary schools on Brightspace with Classroom available", () => {
    const summaries = listUniversitySummaries();
    const ocdsb = summaries.find((s) => s.id === "ocdsb")!;
    expect(ocdsb).toMatchObject({
      level: "secondary",
      region: "Ontario",
      signInProvider: "microsoft",
    });
    expect(ocdsb.drivers).toEqual(["brightspace_d2l", "google_classroom"]);
    expect(ocdsb.capabilities).toMatchObject({
      lms: true,
      timetable: false,
      degreeAudit: false,
      googleClassroom: true,
    });
    expect(getUniversity("tdsb").lms?.origin).toBe("https://tdsb.elearningontario.ca");
    expect(summaries.filter((s) => s.region === "Ontario").length).toBeGreaterThanOrEqual(50);
  });

  it("tags exactly the boards whose VLE sign-in lands on Google (probed live in Electron)", () => {
    const google = listUniversitySummaries()
      .filter((s) => s.region === "Ontario" && s.signInProvider === "google")
      .map((s) => s.id)
      .sort();
    expect(google).toEqual(["hdsb", "hscdsb", "sncdsb", "ugdsb", "wecdsb"]);
  });

  it("keeps universities as universities without Classroom", () => {
    const carleton = listUniversitySummaries().find((s) => s.id === "carleton")!;
    expect(carleton.level).toBe("university");
    expect(carleton.capabilities.googleClassroom).toBe(false);
  });

  it("offers a Classroom-only profile with no LMS", () => {
    const c = listUniversitySummaries().find((s) => s.id === "classroom")!;
    expect(c.capabilities).toMatchObject({ lms: false, googleClassroom: true });
  });

  it("uses Ontario achievement levels with R below 50%", () => {
    expect(universityLetterGrade(96, "ocdsb")).toBe("Level 4+");
    expect(universityLetterGrade(74, "ocdsb")).toBe("Level 3");
    expect(universityLetterGrade(42, "ocdsb")).toBe("R");
    expect(universityLetterGrade(42, "carleton")).toBe("F");
  });
});
