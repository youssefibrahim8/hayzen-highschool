import { describe, expect, it } from "vitest";
import { createCompletionLookup, evaluateCourseGrades } from "@hayzen/core";
import {
  computeTrustedWeights,
  enrollmentToCourse,
  parseBrightspaceEnrollments,
  parseBrightspaceGradebook,
  parseBrightspaceSemesters,
  parseCourseBrightspacePayload,
  selectCurrentTermEnrollments,
} from "./parser.js";

describe("Brightspace D2L parser", () => {
  it("cleans course enrollments and ignores inaccessible org units", () => {
    const parsed = parseBrightspaceEnrollments({
      Items: [
        {
          OrgUnit: {
            Id: 123456,
            Name: "Merged COMP 3005 A:B Database Management Systems (LEC) Fall 2026 [34469]",
            Code: "COMP3005A",
          },
          Access: { CanAccess: true },
        },
        {
          OrgUnit: { Id: 999999, Name: "Archived Old Course", Code: "OLD1000" },
          Access: { CanAccess: false },
        },
      ],
      PagingInfo: { Bookmark: null, HasMoreItems: false },
    });

    expect(parsed.enrollments.length).toBe(1);
    const course = enrollmentToCourse(parsed.enrollments[0]!, 0, "carleton");
    expect(course.code).toBe("COMP 3005");
    expect(course.name).toBe("Database Management Systems");
    expect(course.term).toBe("Fall 2026");
  });

  it("trusts weights only in Weighted gradebooks and never guesses in Points gradebooks", () => {
    const weightedBook = parseBrightspaceGradebook({ GradingSystem: "Weighted" }, [
      {
        Weight: 30,
        ExcludeFromFinalGrade: false,
        NumberOfLowestToDrop: 0,
        NumberOfHighestToDrop: 0,
        Grades: [
          { Id: 101, Weight: 50, IsBonus: false, ExcludeFromFinalGradeCalculation: false },
          { Id: 102, Weight: 50, IsBonus: false, ExcludeFromFinalGradeCalculation: false },
        ],
      },
    ]);
    const rows = [
      { GradeObjectType: 1, GradeObjectIdentifier: "101", WeightedDenominator: 50 },
      { GradeObjectType: 1, GradeObjectIdentifier: "102", WeightedDenominator: 50 },
    ];
    const weights = computeTrustedWeights(rows, weightedBook);
    expect(weights.get("101")).toBe(15);
    expect(weights.get("102")).toBe(15);

    const pointsBook = parseBrightspaceGradebook({ GradingSystem: "Points" }, null);
    expect(computeTrustedWeights(rows, pointsBook).size).toBe(0);
  });

  it("merges Brightspace assignments, grades, and announcements with archived sources", () => {
    const course = enrollmentToCourse(
      {
        orgId: "555",
        code: "SYSC 2310",
        name: "Digital Systems",
        term: "Fall 2026",
        canAccess: true,
      },
      1,
      "carleton",
    );
    const payload = parseCourseBrightspacePayload({
      course,
      universityId: "carleton",
      timezone: "America/Toronto",
      observedAt: "2026-10-14T18:00:00.000Z",
      announcementsRaw: [
        { Id: 77, Title: "Lab 4 update", Body: { Html: "<p>Pre-lab due before lab.</p>" } },
      ],
      assignmentsRaw: [
        {
          Id: 10,
          Name: "Assignment 1_Place to Upload Your Complete Solution_F26",
          DueDate: "2026-10-20T03:59:00Z",
        },
      ],
      gradesRaw: [
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "20",
          GradeObjectName: "Assignment 1",
          PointsNumerator: 18,
          PointsDenominator: 20,
          DisplayedGrade: "90%",
        },
      ],
    });

    expect(payload.assessments.length).toBe(1);
    expect(payload.assessments[0]!.title).toBe("Assignment 1");
    expect(payload.assessments[0]!.score).toBe(90);
    expect(payload.assessments[0]!.state).toBe("graded");
    expect(payload.sources.length).toBe(3); // announcement + assignment + grade
  });

  it("parses D2L OrgUnit.Type, IsActive, Semesters, and filters to current-term offerings only", () => {
    const raw = {
      Items: [
        {
          OrgUnit: {
            Id: 5001,
            Name: "CS 201 A Data Structures Fall 2026",
            Code: "CS201A_202630",
            Type: { Id: 3, Code: "Course Offering" },
          },
          Access: {
            CanAccess: true,
            IsActive: true,
            StartDate: "2026-09-01T04:00:00Z",
            EndDate: "2026-12-22T04:59:00Z",
          },
        },
        {
          OrgUnit: {
            Id: 2001,
            Name: "CS 201 B Data Structures Fall 2025",
            Code: "CS201B_202530",
            Type: { Id: 3, Code: "Course Offering" },
          },
          Access: {
            CanAccess: true,
            IsActive: true,
            StartDate: "2025-09-01T04:00:00Z",
            EndDate: null,
          },
        },
        {
          OrgUnit: {
            Id: 8801,
            Name: "Robotics Club Community Hub",
            Code: "CLUB_ROBO",
            Type: { Id: 3, Code: "Course Offering" },
          },
          Access: { CanAccess: true, IsActive: true },
        },
        {
          OrgUnit: {
            Id: 8802,
            Name: "MATH 210 B Linear Algebra Fall 2026",
            Code: "MATH210B_202630",
            Type: { Id: 3, Code: "Course Offering" },
          },
          Access: {
            CanAccess: true,
            IsActive: false,
            StartDate: "2026-09-01T04:00:00Z",
            EndDate: "2026-12-22T04:59:00Z",
          },
        },
      ],
      PagingInfo: { Bookmark: null, HasMoreItems: false },
    };

    const parsed = parseBrightspaceEnrollments(raw);
    expect(parsed.enrollments).toHaveLength(4);
    const current = selectCurrentTermEnrollments(parsed.enrollments, {
      now: new Date("2026-12-05T14:00:00-05:00"),
    });
    expect(current.map((e) => e.orgId)).toEqual(["5001"]);

    const semesters = parseBrightspaceSemesters({
      Items: [
        {
          OrgUnit: { Id: 901, Name: "Fall 2026", Code: "202630", Type: { Id: 5 } },
          Access: {
            CanAccess: true,
            IsActive: true,
            StartDate: "2026-09-01T00:00:00Z",
            EndDate: "2026-12-23T00:00:00Z",
          },
        },
      ],
      PagingInfo: { Bookmark: null, HasMoreItems: false },
    });
    expect(semesters).toHaveLength(1);
    expect(semesters[0]!.orgId).toBe("901");
  });

  it("marks closed or far-past unsubmitted Brightspace dropboxes and quizzes as missed, not overdue", () => {
    const course = enrollmentToCourse(
      { orgId: "700", code: "CS 201", name: "Data Structures", term: "Fall 2026", canAccess: true },
      0,
      "carleton",
    );
    const payload = parseCourseBrightspacePayload({
      course,
      universityId: "carleton",
      timezone: "America/Toronto",
      observedAt: "2026-12-05T19:00:00.000Z",
      assignmentsRaw: [
        // September lab with no submission -> missed
        {
          Id: 1,
          Name: "Lab 1",
          DueDate: "2026-09-20T03:59:00Z",
          Availability: { EndDate: "2026-09-22T03:59:00Z" },
        },
        // Due 2 days ago, late window still open -> stays upcoming (actionable overdue in Today)
        {
          Id: 2,
          Name: "Lab 5",
          DueDate: "2026-12-04T04:59:00Z",
          Availability: { EndDate: "2026-12-08T04:59:00Z" },
        },
        // September lab that WAS graded -> transitions cleanly to graded
        {
          Id: 3,
          Name: "Lab 2",
          DueDate: "2026-09-27T03:59:00Z",
          Availability: { EndDate: "2026-09-29T03:59:00Z" },
        },
      ],
      quizzesRaw: [
        {
          QuizId: 91,
          Name: "Quiz 1",
          IsActive: true,
          DueDate: "2026-10-01T03:59:00Z",
          EndDate: "2026-10-01T03:59:00Z",
        },
      ],
      gradesRaw: [
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "300",
          GradeObjectName: "Lab 2",
          PointsNumerator: 9,
          PointsDenominator: 10,
          DisplayedGrade: "90%",
        },
      ],
    });

    const byTitle = new Map(payload.assessments.map((a) => [a.title, a]));
    expect(byTitle.get("Lab 1")?.state).toBe("missed");
    expect(byTitle.get("Lab 1")?.submittable).toBe(false);
    expect(byTitle.get("Lab 1")?.closesAt?.date).toBe("2026-09-21");

    expect(byTitle.get("Lab 5")?.state).toBe("upcoming");
    expect(byTitle.get("Lab 5")?.submittable).toBe(true);

    expect(byTitle.get("Lab 2")?.state).toBe("graded");
    expect(byTitle.get("Lab 2")?.score).toBe(90);

    expect(byTitle.get("Quiz 1")?.state).toBe("missed");
    expect(byTitle.get("Quiz 1")?.submittable).toBe(false);
  });

  it("extracts category NumberOfLowestToDrop from Brightspace grade setup and drops an unattempted missed lab", () => {
    const course = enrollmentToCourse(
      { orgId: "810", code: "ECE 220", name: "Circuits", term: "Fall 2026", canAccess: true },
      0,
      "carleton",
    );
    const gradebook = parseBrightspaceGradebook({ GradingSystem: "Weighted" }, [
      {
        Id: 11,
        Name: "Labs",
        Weight: 20,
        WeightDistributionType: 2,
        ExcludeFromFinalGrade: false,
        NumberOfLowestToDrop: 1,
        NumberOfHighestToDrop: 0,
        Grades: [
          {
            Id: 201,
            Name: "Lab 1",
            Weight: 25,
            IsBonus: false,
            ExcludeFromFinalGradeCalculation: false,
          },
          {
            Id: 202,
            Name: "Lab 2",
            Weight: 25,
            IsBonus: false,
            ExcludeFromFinalGradeCalculation: false,
          },
          {
            Id: 203,
            Name: "Lab 3",
            Weight: 25,
            IsBonus: false,
            ExcludeFromFinalGradeCalculation: false,
          },
          {
            Id: 204,
            Name: "Lab 4",
            Weight: 25,
            IsBonus: false,
            ExcludeFromFinalGradeCalculation: false,
          },
          {
            Id: 205,
            Name: "Lab 5",
            Weight: 25,
            IsBonus: false,
            ExcludeFromFinalGradeCalculation: false,
          },
        ],
      },
    ]);

    const payload = parseCourseBrightspacePayload({
      course,
      universityId: "carleton",
      timezone: "America/Toronto",
      observedAt: "2026-12-05T19:00:00.000Z",
      assignmentsRaw: [
        {
          Id: 1,
          Name: "Lab 1",
          DueDate: "2026-09-18T03:59:00Z",
          Availability: { EndDate: "2026-09-20T03:59:00Z" },
        },
        {
          Id: 2,
          Name: "Lab 2",
          DueDate: "2026-10-02T03:59:00Z",
          Availability: { EndDate: "2026-10-04T03:59:00Z" },
        },
        {
          Id: 3,
          Name: "Lab 3",
          DueDate: "2026-10-16T03:59:00Z",
          Availability: { EndDate: "2026-10-18T03:59:00Z" },
        },
        {
          Id: 4,
          Name: "Lab 4",
          DueDate: "2026-11-06T04:59:00Z",
          Availability: { EndDate: "2026-11-08T04:59:00Z" },
        },
        {
          Id: 5,
          Name: "Lab 5",
          DueDate: "2026-11-20T04:59:00Z",
          Availability: { EndDate: "2026-11-22T04:59:00Z" },
        },
      ],
      gradesRaw: [
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "202",
          GradeObjectName: "Lab 2",
          PointsNumerator: 9,
          PointsDenominator: 10,
          DisplayedGrade: "90%",
        },
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "203",
          GradeObjectName: "Lab 3",
          PointsNumerator: 8.5,
          PointsDenominator: 10,
          DisplayedGrade: "85%",
        },
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "204",
          GradeObjectName: "Lab 4",
          PointsNumerator: 9.5,
          PointsDenominator: 10,
          DisplayedGrade: "95%",
        },
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "205",
          GradeObjectName: "Lab 5",
          PointsNumerator: 9,
          PointsDenominator: 10,
          DisplayedGrade: "90%",
        },
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "301",
          GradeObjectName: "Midterm",
          PointsNumerator: 24,
          PointsDenominator: 30,
          WeightedDenominator: 30,
          DisplayedGrade: "80%",
        },
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "302",
          GradeObjectName: "Final Exam",
          PointsNumerator: null,
          PointsDenominator: 50,
          WeightedDenominator: 50,
          DisplayedGrade: "",
        },
      ],
      gradebook,
    });

    expect(payload.grading?.categories).toHaveLength(1);
    expect(payload.grading?.categories[0]).toMatchObject({
      name: "Labs",
      weight: 20,
      dropLowest: 1,
    });
    // The parser must not mutate its input course; callers apply payload.grading.
    expect(course.grading).toBeUndefined();
    const gradedCourse = { ...course, grading: payload.grading };

    const lab1 = payload.assessments.find((a) => a.title === "Lab 1")!;
    expect(lab1.state).toBe("missed");
    expect(lab1.categoryId).toBe(payload.grading?.categories[0]?.id);

    const grades = evaluateCourseGrades(gradedCourse, payload.assessments, 85);
    expect(grades.summary.complete).toBe(true);
    expect(grades.droppedAssessmentIds).toEqual([lab1.id]);
    expect(grades.summary.earned).toBeCloseTo(42, 5);
    expect(grades.summary.currentPercent).toBeCloseTo(84, 5);
  });

  it("applies syllabus drop-lowest rules when Brightspace gradebook does not set NumberOfLowestToDrop", () => {
    const course = enrollmentToCourse(
      { orgId: "811", code: "ECE 221", name: "Signals", term: "Fall 2026", canAccess: true },
      0,
      "carleton",
    );
    const gradebook = parseBrightspaceGradebook({ GradingSystem: "Weighted" }, [
      {
        Id: 12,
        Name: "Labs",
        Weight: 20,
        ExcludeFromFinalGrade: false,
        NumberOfLowestToDrop: 0,
        NumberOfHighestToDrop: 0,
        Grades: [
          {
            Id: 1,
            Name: "Lab 1",
            Weight: 20,
            IsBonus: false,
            ExcludeFromFinalGradeCalculation: false,
          },
          {
            Id: 2,
            Name: "Lab 2",
            Weight: 20,
            IsBonus: false,
            ExcludeFromFinalGradeCalculation: false,
          },
          {
            Id: 3,
            Name: "Lab 3",
            Weight: 20,
            IsBonus: false,
            ExcludeFromFinalGradeCalculation: false,
          },
          {
            Id: 4,
            Name: "Lab 4",
            Weight: 20,
            IsBonus: false,
            ExcludeFromFinalGradeCalculation: false,
          },
          {
            Id: 5,
            Name: "Lab 5",
            Weight: 20,
            IsBonus: false,
            ExcludeFromFinalGradeCalculation: false,
          },
        ],
      },
    ]);

    const payload = parseCourseBrightspacePayload({
      course,
      universityId: "carleton",
      timezone: "America/Toronto",
      observedAt: "2026-12-05T19:00:00.000Z",
      syllabusText: "Course Evaluation: 5 Labs (20% total, worst lab dropped). Final Exam: 80%.",
      gradesRaw: [
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "1",
          GradeObjectName: "Lab 1",
          PointsNumerator: 2,
          PointsDenominator: 10,
          DisplayedGrade: "20%",
        },
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "2",
          GradeObjectName: "Lab 2",
          PointsNumerator: 10,
          PointsDenominator: 10,
          DisplayedGrade: "100%",
        },
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "3",
          GradeObjectName: "Lab 3",
          PointsNumerator: 10,
          PointsDenominator: 10,
          DisplayedGrade: "100%",
        },
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "4",
          GradeObjectName: "Lab 4",
          PointsNumerator: 10,
          PointsDenominator: 10,
          DisplayedGrade: "100%",
        },
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "5",
          GradeObjectName: "Lab 5",
          PointsNumerator: 10,
          PointsDenominator: 10,
          DisplayedGrade: "100%",
        },
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "6",
          GradeObjectName: "Final Exam",
          PointsNumerator: 80,
          PointsDenominator: 100,
          WeightedDenominator: 80,
          DisplayedGrade: "80%",
        },
      ],
      gradebook,
    });

    expect(payload.grading?.categories[0]?.dropLowest).toBe(1);
    const grades = evaluateCourseGrades(
      { ...course, grading: payload.grading },
      payload.assessments,
      80,
    );
    expect(grades.summary.complete).toBe(true);
    expect(grades.droppedAssessmentIds).toEqual(["asmt_bs_811_grade_1"]);
    // Labs: 100% * 20% = 20; Final: 80% * 80% = 64 -> 84%
    expect(grades.summary.earned).toBeCloseTo(84, 5);
  });
  it("never marks a same-named folder submitted from another folder's Work To Do item", () => {
    const course = enrollmentToCourse(
      {
        orgId: "720",
        code: "CS 210",
        name: "Synthetic Systems",
        term: "Fall 2026",
        canAccess: true,
      },
      0,
      "carleton",
    );
    // Work To Do only lists the folder with a due date in its window; the resubmission folder
    // shares the name but is a different hand-in the student has not made.
    const completions = createCompletionLookup([
      {
        orgId: "720",
        activity: "dropbox",
        name: "Lab Report",
        due: "2026-10-01T03:59:00.000Z",
        completedAt: "2026-09-30T20:00:00.000Z",
        exempt: false,
      },
    ]);
    const payload = parseCourseBrightspacePayload({
      course,
      universityId: "carleton",
      timezone: "America/Toronto",
      observedAt: "2026-10-14T18:00:00.000Z",
      assignmentsRaw: [
        { Id: 1, Name: "Lab Report", DueDate: "2026-10-01T03:59:00Z" },
        { Id: 2, Name: "Lab Report", DueDate: "2026-10-29T03:59:00Z" },
        { Id: 3, Name: "Lab Report" },
      ],
      completions,
    });
    const byId = (id: string) =>
      payload.assessments.find((a) => a.id === `asmt_bs_720_drop_${id}`)!;
    expect(byId("1")).toMatchObject({ state: "submitted", submissionTracked: true });
    expect(byId("2").state).toBe("upcoming");
    expect(byId("2").submissionTracked).toBeUndefined();
    expect(byId("3").submissionTracked).toBeUndefined();
  });

  it("shows a quiz and its show-your-work dropbox as one item that takes the quiz grade", () => {
    const course = enrollmentToCourse(
      {
        orgId: "740",
        code: "MATH 1104",
        name: "Synthetic Algebra",
        term: "Fall 2026",
        canAccess: true,
      },
      0,
      "carleton",
    );
    const payload = parseCourseBrightspacePayload({
      course,
      universityId: "carleton",
      timezone: "America/Toronto",
      observedAt: "2026-10-14T18:00:00.000Z",
      assignmentsRaw: [
        {
          Id: 11,
          Name: "Assignment 1 - Submit your show your work PDF",
          DueDate: "2026-10-09T03:59:00Z",
        },
        {
          Id: 12,
          Name: "Assignment 2 - Submit your show your work PDF",
          DueDate: "2026-10-23T03:59:00Z",
        },
      ],
      quizzesRaw: [
        {
          QuizId: 21,
          Name: "Assignment 1 (Multiple Choice)",
          IsActive: true,
          DueDate: "2026-10-09T03:59:00Z",
          GradeItemId: 900,
        },
        {
          QuizId: 22,
          Name: "Assignment 2 (Multiple Choice)",
          IsActive: true,
          DueDate: "2026-10-23T03:59:00Z",
          GradeItemId: 901,
        },
      ],
      gradesRaw: [
        {
          GradeObjectType: 1,
          GradeObjectIdentifier: "900",
          GradeObjectName: "Assignment 1",
          PointsNumerator: 17,
          PointsDenominator: 20,
          DisplayedGrade: "85 %",
        },
      ],
    });

    expect(payload.assessments.map((a) => a.title)).toEqual(["Assignment 1", "Assignment 2"]);
    expect(payload.assessments[0]).toMatchObject({
      id: "asmt_bs_740_drop_11",
      state: "graded",
      score: 85,
      sourceIds: ["src_bs_740_asmt_11", "src_bs_740_quiz_21", "src_bs_740_grade_900"],
    });
    expect(payload.assessments[1]).toMatchObject({
      id: "asmt_bs_740_drop_12",
      state: "upcoming",
      score: null,
    });
    expect(payload.absorbed).toEqual([
      { id: "asmt_bs_740_quiz_21", into: "asmt_bs_740_drop_11" },
      { id: "asmt_bs_740_quiz_22", into: "asmt_bs_740_drop_12" },
    ]);
  });

  it("extracts availability windows for dropboxes and quizzes and structured announcements", () => {
    const course = enrollmentToCourse(
      {
        orgId: "730",
        code: "CS 220",
        name: "Synthetic Algorithms",
        term: "Fall 2026",
        canAccess: true,
      },
      0,
      "carleton",
    );
    const payload = parseCourseBrightspacePayload({
      course,
      universityId: "carleton",
      timezone: "America/Toronto",
      observedAt: "2026-10-14T18:00:00.000Z",
      announcementsRaw: [
        {
          Id: 501,
          Title: "Quiz 2 window",
          Body: { Html: "<p>Quiz 2 opens <strong>Thursday at 8:00 AM</strong>.</p>" },
          StartDate: "2026-10-14T15:00:00Z",
          CreatedBy: "student@example.edu",
        },
      ],
      assignmentsRaw: [
        {
          Id: 10,
          Name: "Assignment 2",
          DueDate: "2026-10-18T03:59:00Z",
          Availability: {
            StartDate: "2026-10-15T12:00:00Z",
            EndDate: "2026-10-20T03:59:00Z",
          },
        },
      ],
      quizzesRaw: [
        {
          QuizId: 20,
          Name: "Quiz 2",
          IsActive: true,
          StartDate: "2026-10-15T12:00:00Z",
          DueDate: "2026-10-16T03:59:00Z",
          EndDate: "2026-10-16T03:59:00Z",
        },
      ],
    });

    expect(payload.announcements).toHaveLength(1);
    expect(payload.announcements[0]).toMatchObject({
      courseId: course.id,
      title: "Quiz 2 window",
      body: "Quiz 2 opens Thursday at 8:00 AM.",
      postedAt: "2026-10-14T15:00:00.000Z",
      externalId: "730:news:501",
      sourceId: "src_bs_730_ann_501",
    });
    expect(JSON.stringify(payload.announcements[0])).not.toContain("student@example.edu");

    const asmt = payload.assessments.find((a) => a.title === "Assignment 2")!;
    expect(asmt.availableFrom?.date).toBe("2026-10-15");
    expect(asmt.closesAt?.date).toBe("2026-10-19");
    // Folder hasn't opened yet -> deep link falls back to folders_list.d2l to avoid 403
    expect(asmt.url).toContain("folders_list.d2l?ou=730");

    const quiz = payload.assessments.find((a) => a.title === "Quiz 2")!;
    expect(quiz.availableFrom?.date).toBe("2026-10-15");
    expect(quiz.closesAt?.date).toBe("2026-10-15");
  });
});
