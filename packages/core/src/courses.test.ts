import { describe, expect, it } from "vitest";
import type { ClassMeeting, CourseId, ExamEvent, ExamId, MeetingId } from "@hayzen/contracts";
import { cleanCourseTitle } from "./clean.js";
import {
  classifyDateWindow,
  classifyTermRelativeToDate,
  extractCompanionShellInfo,
  extractCourseCode,
  extractRegisteredCourseCodes,
  isLikelyAcademicCourse,
  parseAcademicTerm,
  pickCurrentSemesterOrgUnit,
  selectCurrentTermCourseGroups,
  selectCurrentTermCourses,
  type EnrollmentCandidate,
} from "./courses.js";

const DEC_5_2026 = new Date("2026-12-05T14:00:00-05:00");

function makeEnrollment(
  overrides: Partial<EnrollmentCandidate> & { orgId: string },
): EnrollmentCandidate {
  return {
    code: "CS 101",
    name: "Intro to Computer Science",
    term: "Fall 2026",
    canAccess: true,
    isActive: true,
    orgUnitTypeId: 3,
    ...overrides,
  };
}

describe("course code & academic term extraction", () => {
  it("extracts course codes across university formats while rejecting term/club false positives", () => {
    expect(extractCourseCode("Merged COMP 3005 A:B Database Systems (LEC) Fall 2026 [34469]")).toBe(
      "COMP 3005",
    );
    expect(extractCourseCode("CS 101 - Introduction to Computing (Fall 2026)")).toBe("CS 101");
    expect(extractCourseCode("PHYS 201A Classical Mechanics")).toBe("PHYS 201A");
    expect(extractCourseCode("202630-MATH-1004-B")).toBe("MATH 1004");
    expect(extractCourseCode("COMP3005A_202630")).toBe("COMP 3005");
    expect(extractCourseCode("EECS2030 Fall 2026")).toBe("EECS 2030");
    expect(extractCourseCode("PHIL 2001 Symbolic Logic")).toBe("PHIL 2001");

    expect(extractCourseCode("Academic Integrity Training 2026")).toBeNull();
    expect(extractCourseCode("Engineering Student Society Club")).toBeNull();
    expect(extractCourseCode("WHMIS 2026 Safety Module")).toBeNull();
    expect(extractCourseCode("Fall 2026 Orientation")).toBeNull();
    expect(extractCourseCode("CLUB_ROBOTICS_2026")).toBeNull();
  });

  it("parses English, French, shorthand, Banner, and full-year term labels", () => {
    expect(parseAcademicTerm("COMP 2401 Fall 2026")).toMatchObject({
      season: "fall",
      year: 2026,
      label: "Fall 2026",
    });
    expect(parseAcademicTerm("MAT 1320 Automne 2026")).toMatchObject({
      season: "fall",
      year: 2026,
      label: "Fall 2026",
    });
    expect(parseAcademicTerm("MATH 1004_W26")).toMatchObject({
      season: "winter",
      year: 2026,
      label: "Winter 2026",
    });
    expect(parseAcademicTerm("202630-ECOR-1041")).toMatchObject({
      season: "fall",
      year: 2026,
      termCode: "202630",
    });
    // uOttawa: PeopleSoft term code ending the name, or season letter + full year.
    expect(parseAcademicTerm("BIO1130  A00  Biology II  [ LEC ]  20269")).toMatchObject({
      season: "fall",
      year: 2026,
      label: "Fall 2026",
    });
    expect(parseAcademicTerm("BIO1130 A00 Biology II [ LEC ] 20271")).toMatchObject({
      season: "winter",
      year: 2027,
    });
    expect(parseAcademicTerm("BIO1130 A00 Biology II 20265")).toMatchObject({
      season: "summer",
      year: 2026,
    });
    expect(parseAcademicTerm("MAT1341 - Linear Algebra - W2027")).toMatchObject({
      season: "winter",
      year: 2027,
      label: "Winter 2027",
    });
    // Full-year courses written with season letters stay full-year.
    for (const name of [
      "CSI4900 - Honours Project - F2026/W2027",
      "CSI4900 - Honours Project - F2026-W2027",
      "CSI4900 F2026-27",
    ]) {
      expect(parseAcademicTerm(name)).toMatchObject({
        season: "full_year",
        year: 2026,
        endYear: 2027,
      });
    }
    // A season-letter code in the middle of a name is not a term.
    expect(parseAcademicTerm("FA2020 Drawing Studio")).toBeNull();
    // A five-digit number that is not the last token is not a term.
    expect(parseAcademicTerm("BIO 1130 section 20269 notes")).toBeNull();
    expect(parseAcademicTerm("HIST 2000 Fall/Winter 2026-2027")).toMatchObject({
      season: "full_year",
      year: 2026,
      endYear: 2027,
    });
  });

  it("classifies terms and Access date windows accurately on 2026-12-05", () => {
    expect(classifyTermRelativeToDate(parseAcademicTerm("Fall 2026")!, DEC_5_2026)).toBe("current");
    expect(classifyTermRelativeToDate(parseAcademicTerm("Winter 2026")!, DEC_5_2026)).toBe("past");
    expect(classifyTermRelativeToDate(parseAcademicTerm("Summer 2026")!, DEC_5_2026)).toBe("past");
    expect(classifyTermRelativeToDate(parseAcademicTerm("Fall 2025")!, DEC_5_2026)).toBe("past");
    expect(classifyTermRelativeToDate(parseAcademicTerm("Winter 2027")!, DEC_5_2026)).toBe(
      "future",
    );
    expect(classifyTermRelativeToDate(parseAcademicTerm("2026-2027")!, DEC_5_2026)).toBe("current");

    // Current Fall window
    expect(classifyDateWindow("2026-09-01T04:00:00Z", "2026-12-22T04:59:00Z", DEC_5_2026)).toBe(
      "current",
    );
    // Recently ended classes still inside final-exam grace window
    expect(classifyDateWindow("2026-09-01T04:00:00Z", "2026-12-02T04:59:00Z", DEC_5_2026)).toBe(
      "current",
    );
    // Old Fall 2025 course left with EndDate = null
    expect(classifyDateWindow("2025-09-01T04:00:00Z", undefined, DEC_5_2026)).toBe("past");
    // Evergreen multi-year orientation shell
    expect(classifyDateWindow("2024-09-01T00:00:00Z", "2030-12-31T00:00:00Z", DEC_5_2026)).toBe(
      "evergreen",
    );
    // Pre-enrolled Winter 2027 course (>14 days ahead)
    expect(classifyDateWindow("2027-01-06T05:00:00Z", "2027-04-30T04:00:00Z", DEC_5_2026)).toBe(
      "future",
    );
  });
});

describe("current-term course selection", () => {
  it("filters out old terms, future pre-enrollments, non-course shells, and deduplicates retakes", () => {
    const enrollments: EnrollmentCandidate[] = [
      // Current Fall 2026 courses
      makeEnrollment({
        orgId: "4001",
        code: "CS 201",
        name: "Data Structures",
        rawName: "CS 201 A Data Structures Fall 2026",
        term: "Fall 2026",
        startDate: "2026-09-01T04:00:00Z",
        endDate: "2026-12-22T04:59:00Z",
      }),
      makeEnrollment({
        orgId: "4002",
        code: "MATH 210",
        name: "Linear Algebra",
        rawName: "MATH 210 B Linear Algebra Fall 2026",
        term: "Fall 2026",
        startDate: "2026-09-01T04:00:00Z",
        endDate: "2026-12-22T04:59:00Z",
      }),
      // Retake: current attempt in Fall 2026
      makeEnrollment({
        orgId: "4003",
        code: "PHYS 105",
        name: "Mechanics",
        rawName: "PHYS 105 A Mechanics Fall 2026",
        term: "Fall 2026",
        startDate: "2026-09-01T04:00:00Z",
        endDate: "2026-12-22T04:59:00Z",
      }),
      // Retake: OLD attempt from Fall 2025 with EndDate left null
      makeEnrollment({
        orgId: "2003",
        code: "PHYS 105",
        name: "Mechanics",
        rawName: "PHYS 105 B Mechanics Fall 2025",
        term: "Fall 2025",
        startDate: "2025-09-01T04:00:00Z",
      }),
      // Past Winter 2026 & Summer 2026 courses
      makeEnrollment({
        orgId: "3101",
        code: "CS 102",
        name: "Discrete Math",
        rawName: "CS 102 Winter 2026",
        term: "Winter 2026",
        startDate: "2026-01-05T05:00:00Z",
        endDate: "2026-04-30T04:00:00Z",
      }),
      makeEnrollment({
        orgId: "3501",
        code: "STAT 200",
        name: "Probability",
        rawName: "STAT 200 Summer 2026",
        term: "Summer 2026",
        startDate: "2026-05-04T04:00:00Z",
        endDate: "2026-08-20T04:00:00Z",
      }),
      // Pre-enrolled future Winter 2027 course
      makeEnrollment({
        orgId: "5001",
        code: "CS 301",
        name: "Algorithms",
        rawName: "CS 301 Winter 2027",
        term: "Winter 2027",
        startDate: "2027-01-06T05:00:00Z",
        endDate: "2027-04-30T04:00:00Z",
      }),
      // Non-course shells: club, orientation, evergreen training, inactive, non-type-3, no gradebook
      makeEnrollment({
        orgId: "9001",
        code: "CLUB_ENG",
        rawCode: "CLUB_ENG",
        name: "Engineering Student Society Club",
        rawName: "Engineering Student Society Club",
        term: "Current Semester",
      }),
      makeEnrollment({
        orgId: "9002",
        code: "ORIENT_2026",
        rawCode: "ORIENT_2026",
        name: "Undergraduate Orientation 2026",
        rawName: "Undergraduate Orientation 2026",
        term: "Current Semester",
        startDate: "2024-09-01T00:00:00Z",
        endDate: "2030-12-31T00:00:00Z",
      }),
      makeEnrollment({
        orgId: "9003",
        code: "WHMIS_TRN",
        rawCode: "TRN_WHMIS",
        name: "WHMIS Lab Safety Training",
        rawName: "WHMIS Lab Safety Training",
        term: "Current Semester",
        startDate: "2026-09-01T04:00:00Z",
        endDate: "2026-12-22T04:59:00Z",
      }),
      makeEnrollment({
        orgId: "9004",
        code: "HIST 100",
        rawName: "HIST 100 World History Fall 2026",
        isActive: false,
        startDate: "2026-09-01T04:00:00Z",
        endDate: "2026-12-22T04:59:00Z",
      }),
      makeEnrollment({
        orgId: "9005",
        code: "ECON 101",
        rawName: "ECON 101 Microeconomics Fall 2026",
        orgUnitTypeId: 2,
        startDate: "2026-09-01T04:00:00Z",
        endDate: "2026-12-22T04:59:00Z",
      }),
      makeEnrollment({
        orgId: "9006",
        code: "ART 110",
        rawName: "ART 110 Studio Noticeboard Fall 2026",
        hasGradebook: false,
        startDate: "2026-09-01T04:00:00Z",
        endDate: "2026-12-22T04:59:00Z",
      }),
    ];

    const selected = selectCurrentTermCourses(enrollments, { now: DEC_5_2026 });
    expect(selected.map((c) => c.orgId).sort()).toEqual(["4001", "4002", "4003"]);
    expect(selected.filter((c) => c.code === "PHYS 105")).toHaveLength(1);
    expect(isLikelyAcademicCourse(enrollments.find((e) => e.orgId === "9001")!)).toBe(false);
    expect(isLikelyAcademicCourse(enrollments.find((e) => e.orgId === "9003")!)).toBe(false);
  });

  it("cross-checks against authoritative Banner SIS timetable and excludes dropped courses", () => {
    const meetings: ClassMeeting[] = [
      {
        id: "m1" as MeetingId,
        courseId: "c1" as CourseId,
        courseCode: "CS 201",
        kind: "Lecture",
        day: "Mon",
        startTime: "10:00",
        endTime: "11:20",
        startDate: "2026-09-08",
        endDate: "2026-12-08",
      },
    ];
    const exams: ExamEvent[] = [
      {
        id: "ex1" as ExamId,
        courseCode: "MATH 210",
        title: "Linear Algebra Final",
        examType: "Final",
        date: "2026-12-16",
        startTime: "14:00",
        endTime: "17:00",
        delivery: "in_person",
        alternate: false,
        sourceIds: [],
      },
    ];

    const registered = extractRegisteredCourseCodes({ meetings, exams, now: DEC_5_2026 });
    expect([...registered].sort()).toEqual(["CS201", "MATH210"]);

    const enrollments: EnrollmentCandidate[] = [
      makeEnrollment({
        orgId: "4001",
        code: "CS 201",
        rawName: "CS 201 Fall 2026",
        startDate: "2026-09-01T04:00:00Z",
        endDate: "2026-12-22T04:59:00Z",
      }),
      makeEnrollment({
        orgId: "4002",
        code: "MATH 210",
        rawName: "MATH 210 Fall 2026",
        startDate: "2026-09-01T04:00:00Z",
        endDate: "2026-12-22T04:59:00Z",
      }),
      // Dropped course that still lingers in Brightspace
      makeEnrollment({
        orgId: "4099",
        code: "BIOL 101",
        rawName: "BIOL 101 Fall 2026",
        startDate: "2026-09-01T04:00:00Z",
        endDate: "2026-12-22T04:59:00Z",
      }),
      // Old retake of CS 201 from Fall 2025
      makeEnrollment({
        orgId: "2001",
        code: "CS 201",
        rawName: "CS 201 Fall 2025",
        term: "Fall 2025",
        startDate: "2025-09-01T04:00:00Z",
        endDate: "2025-12-20T04:59:00Z",
      }),
    ];

    const selected = selectCurrentTermCourses(enrollments, {
      now: DEC_5_2026,
      registeredCourseCodes: registered,
    });
    expect(selected.map((c) => c.orgId).sort()).toEqual(["4001", "4002"]);
  });

  it("ignores stale Banner meetings from a past term and falls back cleanly to Brightspace", () => {
    const staleMeetings: ClassMeeting[] = [
      {
        id: "m_old" as MeetingId,
        courseId: "c_old" as CourseId,
        courseCode: "OLD 100",
        kind: "Lecture",
        day: "Mon",
        startTime: "10:00",
        endTime: "11:20",
        startDate: "2026-01-06",
        endDate: "2026-04-10",
      },
    ];
    const registered = extractRegisteredCourseCodes({ meetings: staleMeetings, now: DEC_5_2026 });
    expect(registered.size).toBe(0);
  });

  it("picks the current parent Semester org unit (orgUnitTypeId=5) and filters by semesterId", () => {
    const semesters = [
      {
        orgId: "501",
        name: "Fall 2025",
        startDate: "2025-09-01T00:00:00Z",
        endDate: "2025-12-23T00:00:00Z",
        isActive: true,
      },
      {
        orgId: "502",
        name: "Fall 2026",
        startDate: "2026-09-01T00:00:00Z",
        endDate: "2026-12-23T00:00:00Z",
        isActive: true,
      },
      {
        orgId: "503",
        name: "Winter 2027",
        startDate: "2027-01-06T00:00:00Z",
        endDate: "2027-04-30T00:00:00Z",
        isActive: true,
      },
    ];
    const active = pickCurrentSemesterOrgUnit(semesters, DEC_5_2026);
    expect(active?.orgId).toBe("502");

    const enrollments = [
      makeEnrollment({
        orgId: "10",
        code: "CHEM 101",
        name: "Chemistry",
        term: "Current Semester",
        semesterId: "502",
      }),
      makeEnrollment({
        orgId: "11",
        code: "CHEM 101",
        name: "Chemistry",
        term: "Current Semester",
        semesterId: "501",
      }),
      makeEnrollment({
        orgId: "12",
        code: "CHEM 201",
        name: "Organic Chem",
        term: "Current Semester",
        semesterId: "503",
      }),
    ];

    const selected = selectCurrentTermCourses(enrollments, { now: DEC_5_2026, semesters });
    expect(selected.map((e) => e.orgId)).toEqual(["10"]);
  });

  it("extracts glued lab shells like SYSC2310L4E (34477.202630) and groups them under parent SYSC 2310", () => {
    expect(extractCourseCode("SYSC2310L4E Intro to Digital Systems")).toBe("SYSC 2310");
    expect(extractCourseCode("COMP3005L01 Database Management Systems")).toBe("COMP 3005");
    expect(extractCourseCode("ECOR1031T2 Programming and Data Management")).toBe("ECOR 1031");
    expect(extractCompanionShellInfo("SYSC2310L4E Intro to Digital Systems")).toEqual({
      kind: "Lab",
      section: "L4E",
    });
    expect(cleanCourseTitle("SYSC2310L4E Intro to Digital Systems", "SYSC 2310")).toBe(
      "Intro to Digital Systems",
    );

    const enrollments: EnrollmentCandidate[] = [
      makeEnrollment({
        orgId: "9001",
        code: "SYSC 2310",
        name: "Intro to Digital Systems",
        rawName: "SYSC2310L4E Intro to Digital Systems",
        rawCode: "34477.202630",
        term: "Fall 2026",
        startDate: "2026-09-01T04:00:00Z",
        endDate: "2026-12-22T04:59:00Z",
      }),
      makeEnrollment({
        orgId: "9002",
        code: "SYSC 2310",
        name: "Intro to Digital Systems",
        rawName: "SYSC2310A Intro to Digital Systems (LEC) Fall 2026",
        rawCode: "34476.202630",
        term: "Fall 2026",
        startDate: "2026-09-01T04:00:00Z",
        endDate: "2026-12-22T04:59:00Z",
      }),
    ];

    const groups = selectCurrentTermCourseGroups(enrollments, { now: DEC_5_2026 });
    expect(groups).toHaveLength(1);
    expect(groups[0]!.primary.orgId).toBe("9002");
    expect(groups[0]!.companions.map((c) => c.orgId)).toEqual(["9001"]);
  });
});
