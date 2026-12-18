import { describe, expect, it } from "vitest";
import type { Assessment, AssessmentId, CategoryId, Course, CourseId } from "@hayzen/contracts";
import { applyDropRulesToCourse, evaluateCourseGrades, parseSyllabusDropRules } from "./index.js";

describe("syllabus drop-lowest & best-N-of-M parser", () => {
  it("extracts drop-lowest rules across common university phrasings", () => {
    const syllabus = [
      "Evaluation Scheme:",
      "- 5 Labs (20% total, worst lab dropped)",
      "- Weekly Quizzes: 15% (best 8 out of 10 quizzes)",
      "- 4 Assignments — 25% (drop the lowest assignment)",
      "- Midterm Exam: 15%",
      "- Final Exam: 25% (at least 50% required to pass)",
    ].join("\n");

    const rules = parseSyllabusDropRules(syllabus);
    const byKind = new Map(rules.map((r) => [r.kind, r]));

    expect(byKind.get("Lab")).toMatchObject({
      kind: "Lab",
      dropLowest: 1,
      expectedItems: 5,
      weight: 20,
    });
    expect(byKind.get("Quiz")).toMatchObject({
      kind: "Quiz",
      dropLowest: 2,
      expectedItems: 10,
      weight: 15,
    });
    expect(byKind.get("Assignment")).toMatchObject({
      kind: "Assignment",
      dropLowest: 1,
      expectedItems: 4,
      weight: 25,
    });
  });

  it("handles word numerals and 'best N count' phrasing", () => {
    const text =
      "Six labs (24% total; best five count). Your two lowest homework grades will be dropped.";
    const rules = parseSyllabusDropRules(text);
    const byKind = new Map(rules.map((r) => [r.kind, r]));

    expect(byKind.get("Lab")).toMatchObject({ dropLowest: 1, expectedItems: 6, weight: 24 });
    expect(byKind.get("Assignment")).toMatchObject({ dropLowest: 2 });
  });

  it("ignores negated drop-lowest policies instead of falsely creating a drop rule", () => {
    const syllabus = [
      "Evaluation Policy:",
      "- 5 Labs (20%): We do not drop the lowest lab grade.",
      "- Weekly Quizzes (15%): Your worst quiz will not be dropped.",
      "- 4 Assignments (25%): No assignments are dropped in this course.",
      "- Midterm Tests (20%): No drop-lowest policy applies to tests.",
      "- Projects (20%): Students cannot drop your lowest project.",
    ].join("\n");

    expect(parseSyllabusDropRules(syllabus)).toEqual([]);

    const positiveAfterNegation = parseSyllabusDropRules(
      "If you miss a lab and do not file a deferral, your worst lab is dropped.",
    );
    expect(positiveAfterNegation).toHaveLength(1);
    expect(positiveAfterNegation[0]).toMatchObject({ kind: "Lab", dropLowest: 1 });
  });
});

describe("deterministic grade engine drop-lowest with missed & unattempted work", () => {
  const courseId = "course_synth_labs" as CourseId;
  const catLabs = "cat_labs" as CategoryId;

  function makeCourse(dropLowest = 1): Course {
    return {
      id: courseId,
      code: "CS 210",
      name: "Systems Lab",
      color: "denim",
      term: "Fall 2026",
      universityId: "carleton",
      grading: {
        categories: [{ id: catLabs, name: "Labs", weight: 20, dropLowest, itemWeighting: "equal" }],
      },
    };
  }

  function makeLab(num: number, score: number | null, state: Assessment["state"]): Assessment {
    return {
      id: `asmt_lab_${num}` as AssessmentId,
      courseId,
      title: `Lab ${num}`,
      kind: "Lab",
      categoryId: catLabs,
      weight: 5,
      score,
      state,
      sourceIds: [],
    };
  }

  it("drops the single missed lab as the lowest score and credits the 4 completed labs fully", () => {
    const course = makeCourse(1);
    const assessments: Assessment[] = [
      makeLab(1, null, "missed"), // Unattempted September lab
      makeLab(2, 90, "graded"),
      makeLab(3, 85, "graded"),
      makeLab(4, 95, "graded"),
      makeLab(5, 90, "graded"),
      {
        id: "asmt_mid" as AssessmentId,
        courseId,
        title: "Midterm",
        kind: "Exam",
        weight: 30,
        score: 80,
        state: "graded",
        sourceIds: [],
      },
      {
        id: "asmt_final" as AssessmentId,
        courseId,
        title: "Final Exam",
        kind: "Exam",
        weight: 50,
        score: null,
        state: "upcoming",
        sourceIds: [],
      },
    ];

    const res = evaluateCourseGrades(course, assessments, 85);
    expect(res.summary.complete).toBe(true);
    expect(res.droppedAssessmentIds).toEqual(["asmt_lab_1"]);
    expect(res.effectiveWeights["asmt_lab_1"]).toBe(0);
    expect(res.effectiveWeights["asmt_lab_2"]).toBe(5);

    // Labs: avg(90, 85, 95, 90) = 90% * 20% = 18.0; Midterm: 80% * 30% = 24.0 -> 42.0 / 50% = 84.0%
    expect(res.summary.gradedWeight).toBeCloseTo(50, 5);
    expect(res.summary.earned).toBeCloseTo(42, 5);
    expect(res.summary.currentPercent).toBeCloseTo(84, 5);

    // Missed lab is NOT open: max possible is 42 + 50 (final) = 92, NOT pretending Lab 1 can score 100%
    expect(res.simulation.minimumPossible).toBeCloseTo(42, 5);
    expect(res.simulation.maximumPossible).toBeCloseTo(92, 5);
    // Required on 50% final for 85%: (85 - 42) / 50 = 86%
    expect(res.simulation.requiredOnOpen).toBeCloseTo(86, 1);
  });

  it("counts a second missed lab as 0 when only 1 drop is allowed", () => {
    const course = makeCourse(1);
    const assessments: Assessment[] = [
      makeLab(1, null, "missed"),
      makeLab(2, null, "missed"),
      makeLab(3, 100, "graded"),
      makeLab(4, 100, "graded"),
      makeLab(5, 100, "graded"),
      {
        id: "asmt_exam" as AssessmentId,
        courseId,
        title: "Final Exam",
        kind: "Exam",
        weight: 80,
        score: 80,
        state: "graded",
        sourceIds: [],
      },
    ];

    const res = evaluateCourseGrades(course, assessments, 80);
    expect(res.droppedAssessmentIds).toHaveLength(1);
    // Kept labs: [0, 100, 100, 100] -> avg 75% * 20% = 15; Exam: 64 -> total 79%
    expect(res.summary.earned).toBeCloseTo(79, 5);
    expect(res.simulation.projectedFinal).toBeCloseTo(79, 5);
  });

  it("treats an unattempted open lab as dropped when K labs are already graded, while still allowing it to improve maxPossible", () => {
    const course = makeCourse(1);
    const assessments: Assessment[] = [
      makeLab(1, 80, "graded"),
      makeLab(2, 90, "graded"),
      makeLab(3, 90, "graded"),
      makeLab(4, 100, "graded"),
      makeLab(5, null, "upcoming"), // unattempted open lab
      {
        id: "asmt_exam" as AssessmentId,
        courseId,
        title: "Final Exam",
        kind: "Exam",
        weight: 80,
        score: 80,
        state: "graded",
        sourceIds: [],
      },
    ];

    const res = evaluateCourseGrades(course, assessments, 80);
    // Current standing drops unattempted Lab 5 -> avg(80, 90, 90, 100) = 90% * 20% = 18
    expect(res.droppedAssessmentIds).toEqual(["asmt_lab_5"]);
    expect(res.summary.earned).toBeCloseTo(18 + 64, 5);
    // If student skips Lab 5 (0%): still 82%
    expect(res.simulation.minimumPossible).toBeCloseTo(82, 5);
    // If student gets 100% on Lab 5: Lab 1 (80%) is dropped -> avg(90, 90, 100, 100) = 95% * 20% = 19 -> 83%
    expect(res.simulation.maximumPossible).toBeCloseTo(83, 5);
  });

  it("does not count a kept, still-open lab as a zero in the current standing", () => {
    const course = makeCourse(1);
    const assessments: Assessment[] = [
      makeLab(1, null, "missed"),
      makeLab(2, 90, "graded"),
      makeLab(3, 90, "graded"),
      makeLab(4, 90, "graded"),
      makeLab(5, null, "upcoming"), // not due yet
    ];

    const res = evaluateCourseGrades(course, assessments, 80);
    // The missed lab is the one dropped; Lab 5 fills the 4th counted slot once it is graded.
    expect(res.droppedAssessmentIds).toEqual(["asmt_lab_1"]);
    // So far: 3 of 4 counted slots graded at 90% -> 15% of the 20% graded, 13.5 earned, 90% current.
    expect(res.summary.gradedWeight).toBeCloseTo(15, 5);
    expect(res.summary.earned).toBeCloseTo(13.5, 5);
    expect(res.summary.currentPercent).toBeCloseTo(90, 5);
  });

  it("synthesizes a drop-lowest category from syllabus text on a flat-weighted course", () => {
    const flatCourse: Course = {
      id: courseId,
      code: "CS 210",
      name: "Systems Lab",
      color: "denim",
      term: "Fall 2026",
      universityId: "carleton",
    };
    const flatAssessments: Assessment[] = [
      {
        id: "l1" as AssessmentId,
        courseId,
        title: "Lab 1",
        kind: "Lab",
        weight: 5,
        score: null,
        state: "missed",
        sourceIds: [],
      },
      {
        id: "l2" as AssessmentId,
        courseId,
        title: "Lab 2",
        kind: "Lab",
        weight: 5,
        score: 80,
        state: "graded",
        sourceIds: [],
      },
      {
        id: "l3" as AssessmentId,
        courseId,
        title: "Lab 3",
        kind: "Lab",
        weight: 5,
        score: 90,
        state: "graded",
        sourceIds: [],
      },
      {
        id: "l4" as AssessmentId,
        courseId,
        title: "Lab 4",
        kind: "Lab",
        weight: 5,
        score: 100,
        state: "graded",
        sourceIds: [],
      },
      {
        id: "l5" as AssessmentId,
        courseId,
        title: "Lab 5",
        kind: "Lab",
        weight: 5,
        score: 90,
        state: "graded",
        sourceIds: [],
      },
      {
        id: "ex" as AssessmentId,
        courseId,
        title: "Final Exam",
        kind: "Exam",
        weight: 80,
        score: 85,
        state: "graded",
        sourceIds: [],
      },
    ];

    const rules = parseSyllabusDropRules("Labs: 20% (best 4 of 5 labs count). Final Exam: 80%.");
    const applied = applyDropRulesToCourse(flatCourse, flatAssessments, rules);
    expect(applied.course.grading?.categories).toHaveLength(1);
    expect(applied.course.grading?.categories[0]).toMatchObject({
      name: "Labs",
      weight: 20,
      dropLowest: 1,
      expectedItems: 5,
    });

    const grades = evaluateCourseGrades(applied.course, applied.assessments, 85);
    expect(grades.summary.complete).toBe(true);
    expect(grades.droppedAssessmentIds).toEqual(["l1"]);
    // Labs: avg(80, 90, 100, 90) = 90% * 20% = 18; Final: 85% * 80% = 68 -> 86%
    expect(grades.summary.earned).toBeCloseTo(86, 5);
    expect(grades.simulation.projectedFinal).toBeCloseTo(86, 5);
  });
});
