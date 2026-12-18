import { describe, expect, it } from "vitest";
import type { Assessment, AssessmentId, CourseId } from "@hayzen/contracts";
import {
  addCalendarDays,
  classifyUrgency,
  cleanAssessmentTitle,
  cleanCourseTitle,
  computeCgpaSummary,
  createDemoSemester,
  createQuoteAnchor,
  diffCalendarDays,
  evaluateCourseGrades,
  getUniversity,
  inferAssessmentKind,
  isAssessmentMissed,
  KeyedLock,
  meetingsOverlap,
  parseDueAt,
  resolveEffectiveAssessmentState,
  resolveQuoteAnchor,
  selectToday,
  simulateCgpa,
  tidyTitle,
  universityLetterGrade,
  verifyCitations,
} from "./index.js";

describe("time & DST handling (America/Toronto)", () => {
  it("parses UTC instants into America/Toronto dates across DST spring-forward and fall-back", () => {
    // 2026-03-08 is spring-forward in America/Toronto (EST -05:00 -> EDT -04:00)
    expect(parseDueAt("2026-02-30T12:00:00Z")).toBeUndefined();
    expect(parseDueAt("2026-04-31T23:59:00-04:00")).toBeUndefined();
    const beforeDst = parseDueAt("2026-03-08T04:30:00Z"); // 23:30 EST Mar 7
    const afterDst = parseDueAt("2026-03-08T07:30:00Z"); // 03:30 EDT Mar 8
    expect(beforeDst?.date).toBe("2026-03-07");
    expect(beforeDst?.dateOnly).toBe(false);
    expect(afterDst?.date).toBe("2026-03-08");
    expect(diffCalendarDays("2026-03-07", "2026-03-08")).toBe(1);
    expect(addCalendarDays("2026-03-07", 2)).toBe("2026-03-09");
  });

  it("handles date-only DueAt without inventing a clock time", () => {
    const due = parseDueAt("2026-10-15");
    expect(due).toEqual({ date: "2026-10-15", tz: "America/Toronto", dateOnly: true });
  });

  it("detects overlapping class meetings accurately", () => {
    expect(
      meetingsOverlap(
        { day: "Mon", startTime: "10:05", endTime: "11:25" },
        { day: "Mon", startTime: "11:00", endTime: "12:00" },
      ),
    ).toBe(true);
    expect(
      meetingsOverlap(
        { day: "Mon", startTime: "10:05", endTime: "11:25" },
        { day: "Mon", startTime: "11:25", endTime: "12:45" },
      ),
    ).toBe(false);
  });
});

describe("Brightspace title cleaning", () => {
  it("strips term, section, and delivery noise from course names", () => {
    expect(
      cleanCourseTitle(
        "Merged COMP 3005 A:B Database Management Systems (LEC) Fall 2026 [34469]",
        "COMP 3005",
      ),
    ).toBe("Database Management Systems");
  });

  it("cleans boilerplate submission titles and infers kinds", () => {
    expect(cleanAssessmentTitle("Assignment 1_Place to Upload Your Complete Solution_F26")).toBe(
      "Assignment 1",
    );
    expect(cleanAssessmentTitle("ECOR 1031 - Lab3_Designing a decoder_F26")).toBe(
      "Lab 3: Designing a decoder",
    );
    expect(inferAssessmentKind("Midterm 1 (Brightspace Quiz)")).toBe("Exam");
    expect(inferAssessmentKind("Weekly Quiz 5")).toBe("Quiz");
  });

  it("never mistakes words ending in term-like digits for a term tag", () => {
    for (const title of [
      "COMP 1405 HW25",
      "Deploy to AWS26",
      "Read PDF25",
      "Intro to OS25",
      "Chapter 3 Rainfall25",
    ]) {
      expect(tidyTitle(title)).toBe(title);
    }
    expect(tidyTitle("COMP 1405 Fall 2023")).toBe("COMP 1405");
    expect(tidyTitle("Assignment 1 (F23)")).toBe("Assignment 1");
  });

  it("keeps a closing bracket that is not part of a trailing annotation", () => {
    expect(cleanCourseTitle("[Sec A] Intro to CS]")).toBe("[Sec A] Intro to CS]");
    expect(cleanCourseTitle("Intro to CS [Sec A]")).toBe("Intro to CS");
  });

  it("cleans uOttawa Brightspace names: section, [ LEC ], term codes, edge commas and title case", () => {
    expect(
      cleanCourseTitle(
        "BIO1130  A00  Introduction To Organismal Biology Ii  [ LEC ]  20269",
        "BIO 1130",
      ),
    ).toBe("Introduction to Organismal Biology II");
    expect(cleanCourseTitle("MAT1341 - Introduction To Linear Algebra - W2027", "MAT 1341")).toBe(
      "Introduction to Linear Algebra",
    );
    expect(cleanCourseTitle("PSY1101E, Introduction to Psychology, Fall 2026", "PSY 1101")).toBe(
      "Introduction to Psychology",
    );
    // Words that only look like small words or numerals keep their case.
    expect(cleanCourseTitle("COMP 1405 A Topics In AI Part A", "COMP 1405")).toBe(
      "Topics in AI Part A",
    );
    expect(cleanCourseTitle("HIS 2101 Vikings And Visigoths", "HIS 2101")).toBe(
      "Vikings and Visigoths",
    );
    // Subtitles keep their capital; mixed edge punctuation goes in one pass.
    expect(cleanCourseTitle("COMP 3005 Database Systems: The Relational Model", "COMP 3005")).toBe(
      "Database Systems: The Relational Model",
    );
    expect(cleanCourseTitle("PHIL 2001 Ethics - On Duty And Virtue", "PHIL 2001")).toBe(
      "Ethics - On Duty and Virtue",
    );
    expect(cleanCourseTitle("PSY1101E - Introduction to Psychology, - Fall 2026", "PSY 1101")).toBe(
      "Introduction to Psychology",
    );
    // Full-year tags written with season letters go as a whole.
    for (const name of [
      "CSI4900 - Honours Project - F2026/W2027",
      "CSI4900 - Honours Project - F2026-W2027",
      "CSI4900 Honours Project F2026-27",
    ]) {
      expect(cleanCourseTitle(name, "CSI 4900")).toBe("Honours Project");
    }
    // A parenthesised season term goes with its parenthesis; a season before the title keeps the title.
    expect(
      cleanCourseTitle("COMP 1405 A Introduction to Computer Science I (Fall 2026)", "COMP 1405"),
    ).toBe("Introduction to Computer Science I");
    expect(cleanCourseTitle("COMP 2402 A Abstract Data Types (Winter 2027)", "COMP 2402")).toBe(
      "Abstract Data Types",
    );
    expect(cleanCourseTitle("COMP 2402 Fall 2026 Abstract Data Types", "COMP 2402")).toBe(
      "Abstract Data Types",
    );
  });

  it("cleans long hostile course names in linear time", () => {
    const started = performance.now();
    cleanCourseTitle(`${"-".repeat(50_000)}X`);
    cleanCourseTitle(`ABC 1234 ${", ".repeat(25_000)}F2026`);
    expect(performance.now() - started).toBeLessThan(250);
  });
});

describe("deterministic grade simulator", () => {
  it("evaluates category drop-lowest and minimum-exam rules accurately", () => {
    const demo = createDemoSemester(new Date("2026-10-14T14:00:00-04:00"));
    const comp = demo.courses[0]!;
    const compAssessments = demo.assessments.filter((a) => a.courseId === comp.id);

    const res = evaluateCourseGrades(comp, compAssessments, 85);
    expect(res.categoryMode).toBe(true);
    expect(res.summary.complete).toBe(true);
    expect(res.examBlocked).toBe(false);
    expect(res.simulation.requiredOnOpen).not.toBeNull();

    // Failing the 50% final exam minimum blocks passing even with high weights elsewhere
    const blocked = evaluateCourseGrades(comp, compAssessments, 70, {
      asmt_demo_comp_a3: 100,
      asmt_demo_comp_a4: 100,
      asmt_demo_comp_proj: 100,
      asmt_demo_comp_final: 45,
    });
    expect(blocked.examBlocked).toBe(true);
    expect(universityLetterGrade(86, "carleton")).toBe("A");
    expect(universityLetterGrade(84.6, "uottawa", true)).toBe("A");
  });
});

describe("university grade scales", () => {
  it("uses uOttawa's official numeric values (Academic Regulation A-3.1)", () => {
    expect(getUniversity("uottawa").gradePoints).toEqual({
      "A+": 10,
      A: 9,
      "A-": 8,
      "B+": 7,
      B: 6,
      "C+": 5,
      C: 4,
      "D+": 3,
      D: 2,
      E: 1,
      F: 0,
    });
  });

  it("gives every letter a university awards a grade point, and no others", () => {
    for (const id of ["carleton", "uottawa"] as const) {
      const uni = getUniversity(id);
      const awarded = [...uni.letterGrades.map(([letter]) => letter), "F"].sort();
      expect(Object.keys(uni.gradePoints).sort()).toEqual(awarded);
      const points = uni.letterGrades.map(([letter]) => uni.gradePoints[letter]!);
      expect(points).toEqual([...points].sort((a, b) => b - a));
      expect(new Set(points).size).toBe(points.length);
      expect(points[0]).toBe(uni.gpaMaximum);
    }
  });

  it("projects a uOttawa CGPA from those values, and treats B- as not a uOttawa grade", () => {
    const sim = simulateCgpa(
      [],
      [
        { credits: 3, expectedGrade: "C+" },
        { credits: 3, expectedGrade: "E" },
        { credits: 3, expectedGrade: "B-" },
      ],
      "uottawa",
    );
    // (5 × 3 + 1 × 3) / 6
    expect(sim.projectedGpa).toBe(3);
    expect(sim.unmappedGrades).toEqual(["B-"]);
    // E carries a point at uOttawa but fails, so only the C+ earns credit.
    expect(sim.projectedTotalCredits).toBe(3);

    // EIN and ABS count in the CGPA at 0 points and earn nothing: (5 × 3 + 0 × 3 + 0 × 3) / 9
    const zero = simulateCgpa(
      [],
      [
        { credits: 3, expectedGrade: "C+" },
        { credits: 3, expectedGrade: "ein" },
        { credits: 3, expectedGrade: "ABS" },
      ],
      "uottawa",
    );
    expect(zero.projectedGpa).toBe(1.67);
    expect(zero.unmappedGrades).toEqual([]);
    expect(zero.projectedTotalCredits).toBe(3);

    const course = (courseCode: string, finalGrade: string) => ({
      termCode: "202609",
      termLabel: "Fall 2026",
      courseCode,
      title: courseCode,
      finalGrade,
      attemptedCredits: 3,
      earnedCredits: 3,
      gpaHours: 0,
      qualityPoints: 0,
    });
    // No GPA hours on the transcript, so the letter grades decide: (9 + 2) / 2
    expect(
      computeCgpaSummary([course("ITI 1120", "A"), course("MAT 1320", "D")], "uottawa")
        .cumulativeGpa,
    ).toBe(5.5);
  });
});

describe("citations, KeyedLock, and selectToday", () => {
  it("anchors quotes and recovers them even after surrounding text shifts", () => {
    const original = "Header\n\nProf moved Assignment 3 to Friday at 11:59 PM.\n\nFooter";
    const anchor = createQuoteAnchor(original, "Prof moved Assignment 3 to Friday at 11:59 PM.");
    expect(anchor).toBeDefined();

    const shifted = "Extra prefix added during re-parse\n\n" + original;
    const resolved = resolveQuoteAnchor(shifted, anchor!);
    expect(resolved).not.toBeNull();
    expect(shifted.slice(resolved!.start, resolved!.end)).toBe(anchor!.text);
  });

  it("verifies [S:id] citations strictly against turn-returned sources", () => {
    const check = verifyCitations(
      "Moved to Friday [S:src_1] and syllabus [S:src_fake].",
      new Set(["src_1"]),
    );
    expect(check.verifiedSourceIds).toEqual(["src_1"]);
    expect(check.invalidSourceIds).toEqual(["src_fake"]);
  });

  it("serializes same-key work in KeyedLock while running distinct keys concurrently", async () => {
    const lock = new KeyedLock();
    const order: string[] = [];
    await Promise.all([
      lock.run("course-1", async () => {
        order.push("a-start");
        await new Promise((r) => setTimeout(r, 15));
        order.push("a-end");
      }),
      lock.run("course-1", async () => {
        order.push("b-start");
        order.push("b-end");
      }),
    ]);
    expect(order).toEqual(["a-start", "a-end", "b-start", "b-end"]);
  });

  it("builds a complete TodaySnapshot from the demo semester", () => {
    const now = new Date("2026-10-14T14:00:00-04:00");
    const demo = createDemoSemester(now);
    const today = selectToday(demo, now);
    expect(today.pendingChanges.length).toBe(3);
    expect(today.urgentAssessments.length).toBeGreaterThan(0);
    expect(today.openTasks.length).toBe(3);
  });

  it("distinguishes missed vs actionable overdue and keeps missed items out of urgentAssessments", () => {
    const now = new Date("2026-12-05T14:00:00-05:00");
    const courseId = "course_synth_1" as CourseId;
    const base = {
      courseId,
      kind: "Lab" as const,
      weight: 5,
      score: null,
      state: "upcoming" as const,
      sourceIds: [],
    };

    // 1. Far past due (September lab in December) with no submission -> missed, never urgent
    const septLab: Assessment = {
      ...base,
      id: "asmt_sept_lab" as AssessmentId,
      title: "Lab 1",
      due: parseDueAt("2026-09-18T23:59:00-04:00"),
    };
    expect(isAssessmentMissed(septLab, now)).toBe(true);
    expect(resolveEffectiveAssessmentState(septLab, now)).toBe("missed");
    expect(classifyUrgency(septLab, now)).toMatchObject({ status: "missed", missed: true });

    // 2. Due yesterday, dropbox closed yesterday -> missed immediately (not overdue)
    const closedYesterday: Assessment = {
      ...base,
      id: "asmt_closed" as AssessmentId,
      title: "Lab 5",
      due: parseDueAt("2026-12-04T23:59:00-05:00"),
      closesAt: parseDueAt("2026-12-04T23:59:00-05:00"),
      submittable: false,
    };
    expect(isAssessmentMissed(closedYesterday, now)).toBe(true);
    expect(classifyUrgency(closedYesterday, now)).toMatchObject({ status: "missed", missed: true });

    // 3. Due 2 days ago, late dropbox still open until Dec 7 -> actionable overdue
    const lateOpen: Assessment = {
      ...base,
      id: "asmt_late_open" as AssessmentId,
      title: "Assignment 4",
      kind: "Assignment",
      due: parseDueAt("2026-12-03T23:59:00-05:00"),
      closesAt: parseDueAt("2026-12-07T23:59:00-05:00"),
      submittable: true,
    };
    expect(isAssessmentMissed(lateOpen, now)).toBe(false);
    expect(classifyUrgency(lateOpen, now)).toMatchObject({
      urgency: "overdue",
      status: "overdue",
      missed: false,
    });

    // 4. Due 2 days ago with no explicit closesAt (within default 14d late window) -> overdue
    const recentNoClose: Assessment = {
      ...base,
      id: "asmt_recent" as AssessmentId,
      title: "Assignment 5",
      kind: "Assignment",
      due: parseDueAt("2026-12-03T23:59:00-05:00"),
    };
    expect(isAssessmentMissed(recentNoClose, now)).toBe(false);
    expect(classifyUrgency(recentNoClose, now)).toMatchObject({
      urgency: "overdue",
      status: "overdue",
      missed: false,
    });

    // 5. selectToday keeps missed items out of urgentAssessments and puts them in missedAssessments
    const demo = createDemoSemester(now);
    const snapshot = selectToday(
      {
        ...demo,
        assessments: [septLab, closedYesterday, lateOpen, recentNoClose],
      },
      now,
    );
    expect(snapshot.urgentAssessments.map((u) => u.assessment.id).sort()).toEqual([
      "asmt_late_open",
      "asmt_recent",
    ]);
    expect(snapshot.missedAssessments.map((m) => m.assessment.id).sort()).toEqual([
      "asmt_closed",
      "asmt_sept_lab",
    ]);
  });
});
