import type { Course, IsoDate, SemesterView } from "@hayzen/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MonthGrid, Timetable } from "./CalendarGrids";

const COURSE: Course = {
  id: "course_comp" as Course["id"],
  code: "COMP 3005",
  name: "Database Management Systems",
  color: "denim",
  term: "Fall 2026",
  universityId: "carleton",
};

const SEMESTER: SemesterView = {
  revision: 1,
  origin: "demo",
  universityId: "carleton",
  termLabel: "Fall 2026",
  courses: [COURSE],
  assessments: [
    {
      id: "asmt_1" as SemesterView["assessments"][number]["id"],
      courseId: COURSE.id,
      title: "Assignment 3: Query Optimization",
      kind: "Assignment",
      due: {
        instant: "2026-12-19T04:59:00.000Z",
        date: "2026-12-18" as IsoDate,
        tz: "America/Toronto",
        dateOnly: false,
      },
      weight: 10,
      score: null,
      state: "upcoming",
      sourceIds: [],
    },
  ],
  meetings: [
    {
      id: "meet_1" as SemesterView["meetings"][number]["id"],
      courseId: COURSE.id,
      courseCode: COURSE.code,
      kind: "Lecture",
      day: "Fri",
      startTime: "10:05" as SemesterView["meetings"][number]["startTime"],
      endTime: "11:25" as SemesterView["meetings"][number]["endTime"],
      location: "Southam Hall 306",
    },
  ],
  exams: [
    {
      id: "exam_1" as NonNullable<SemesterView["exams"]>[number]["id"],
      courseId: COURSE.id,
      courseCode: COURSE.code,
      title: "Final Exam",
      examType: "Final",
      date: "2026-12-18" as IsoDate,
      startTime: "14:00" as NonNullable<SemesterView["exams"]>[number]["startTime"],
      endTime: "17:00" as NonNullable<SemesterView["exams"]>[number]["endTime"],
      delivery: "in_person",
      alternate: false,
      location: "Fieldhouse",
      sourceIds: [],
    },
  ],
  transcript: [],
  holds: [],
  tasks: [],
  announcements: [],
  changes: [],
  sources: [],
  connections: [],
};

const COURSES = new Map<string, Course>([[COURSE.id, COURSE]]);

describe("CalendarGrids interactivity", () => {
  it("renders MonthGrid deadline and exam chips as interactive buttons when onOpenCourse is given", () => {
    const html = renderToStaticMarkup(
      <MonthGrid
        semester={SEMESTER}
        first={"2026-12-01" as IsoDate}
        today={"2026-12-18" as IsoDate}
        courses={COURSES}
        onPickWeek={() => undefined}
        onOpenCourse={() => undefined}
      />,
    );
    expect(html).toMatch(/<button[^>]*title="COMP 3005 Assignment 3: Query Optimization"/);
    expect(html).toMatch(/<button[^>]*title="COMP 3005 Final"/);
  });

  it("renders Timetable class and exam blocks as interactive buttons when onOpenCourse is given", () => {
    const html = renderToStaticMarkup(
      <Timetable
        semester={SEMESTER}
        now={new Date("2026-12-18T14:00:00.000Z")}
        tz="America/Toronto"
        start={"2026-12-14" as IsoDate}
        today={"2026-12-18" as IsoDate}
        courses={COURSES}
        onOpenCourse={() => undefined}
      />,
    );
    expect(html).toMatch(/<button[^>]*title="COMP 3005 Lecture[^"]*"/);
    expect(html).toMatch(/<button[^>]*title="COMP 3005 Final exam[^"]*"/);
  });

  it("gives 7-day Timetable and MonthGrid readable column minimums and scrollable wrappers", () => {
    const weekendSemester: SemesterView = {
      ...SEMESTER,
      assessments: [
        ...SEMESTER.assessments,
        {
          ...SEMESTER.assessments[0]!,
          id: "asmt_sat" as SemesterView["assessments"][number]["id"],
          due: {
            instant: "2026-12-20T04:59:00.000Z",
            date: "2026-12-19" as IsoDate,
            tz: "America/Toronto",
            dateOnly: false,
          },
        },
      ],
    };
    const weekHtml = renderToStaticMarkup(
      <Timetable
        semester={weekendSemester}
        now={new Date("2026-12-18T14:00:00.000Z")}
        tz="America/Toronto"
        start={"2026-12-14" as IsoDate}
        today={"2026-12-18" as IsoDate}
        courses={COURSES}
        onOpenCourse={() => undefined}
      />,
    );
    expect(weekHtml).toContain("min-width:920px");
    expect(weekHtml).toContain("sticky left-0");

    const monthHtml = renderToStaticMarkup(
      <MonthGrid
        semester={weekendSemester}
        first={"2026-12-01" as IsoDate}
        today={"2026-12-18" as IsoDate}
        courses={COURSES}
        onPickWeek={() => undefined}
        onOpenCourse={() => undefined}
      />,
    );
    expect(monthHtml).toContain("overflow-x-auto");
    expect(monthHtml).toContain("min-w-[720px]");
    expect(monthHtml).toContain("line-clamp-2");
  });
});
