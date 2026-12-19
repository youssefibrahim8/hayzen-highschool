import { describe, expect, it } from "vitest";
import {
  GradePlanSchema,
  type Assessment,
  type AssessmentId,
  type CourseId,
  type CourseMaterial,
  type MaterialId,
} from "@hayzen/contracts";
import {
  canScanSyllabus,
  extractSyllabusDraft,
  isNamedSyllabus,
  isOutlineCandidate,
  SYLLABUS_PAGE_LIMIT,
} from "./syllabus-draft.js";

const courseId = "crs_1" as CourseId;
const assessment = (id: string, title: string): Assessment => ({
  id: id as AssessmentId,
  courseId,
  title,
  kind: "Exam",
  weight: null,
  score: null,
  state: "upcoming",
  sourceIds: [],
});

const baseMaterial = (over: Partial<CourseMaterial> = {}): CourseMaterial => ({
  id: "mat_1" as MaterialId,
  courseId,
  sourceKind: "local_import",
  modulePath: "Imported",
  title: "Course Outline",
  fileName: "course-outline.pdf",
  mimeType: "application/pdf",
  sha256: "a".repeat(64),
  pdfTextVersion: 1,
  byteSize: 100,
  pageCount: 2,
  downloadState: "indexed",
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
  ...over,
});

describe("syllabus draft detection and extraction", () => {
  it("recognizes named outlines and page-1 headings while rejecting quizzes and legacy PDFs", () => {
    expect(isNamedSyllabus({ title: "COMP 2404 Syllabus", fileName: "outline.pdf" })).toBe(true);
    expect(isNamedSyllabus({ title: "Syllabus quiz", fileName: "syllabus-quiz.pdf" })).toBe(false);
    expect(
      isOutlineCandidate({ title: "Syllabus quiz", fileName: "syllabus-quiz.pdf" }, [
        { pageNumber: 1, textContent: "Course outline\nMidterm Exam: 40%" },
      ]),
    ).toBe(false);
    expect(
      isOutlineCandidate({ title: "week-zero", fileName: "week-zero.pdf" }, [
        { pageNumber: 1, textContent: "Course outline\nInstructor: Dr. Example" },
      ]),
    ).toBe(true);
    expect(
      isOutlineCandidate({ title: "Lecture 1", fileName: "lec1.pdf" }, [
        { pageNumber: 1, textContent: "See the syllabus for grading details." },
      ]),
    ).toBe(false);

    expect(canScanSyllabus(baseMaterial())).toBe(true);
    expect(canScanSyllabus(baseMaterial({ pdfTextVersion: undefined }))).toBe(false);
    expect(canScanSyllabus(baseMaterial({ courseId: undefined }))).toBe(false);
    expect(
      canScanSyllabus(
        baseMaterial({
          mimeType: "text/plain",
          fileName: "outline.txt",
          pdfTextVersion: undefined,
        }),
      ),
    ).toBe(true);
  });

  it("strips heading markup in linear time on long whitespace runs", () => {
    const heading = `| Grading${"\t".repeat(200_000)}x`;
    expect(extractSyllabusDraft([{ pageNumber: 1, heading, textContent: "" }], []).facts).toEqual(
      [],
    );
    expect(
      isOutlineCandidate({ title: "notes", fileName: "notes.pdf" }, [
        { pageNumber: 1, heading: "## | Course Outline : |", textContent: "" },
      ]),
    ).toBe(true);
  });

  it("extracts exact quotes and proposes a valid GradePlan only on clean 100% unique matches", () => {
    const assessments = [assessment("a1", "Midterm Exam"), assessment("a2", "Final Exam")];
    const markdown =
      "| Assessment | Weight |\n| --- | --- |\n| Midterm Exam | 40% |\n| Final Exam | 60% |";
    const draft = extractSyllabusDraft([{ pageNumber: 1, textContent: markdown }], assessments);
    expect(draft.plan).toBeDefined();
    expect(GradePlanSchema.parse(draft.plan)).toEqual({
      components: [
        {
          name: "Midterm Exam",
          weight: 40,
          items: [{ title: "Midterm Exam", assessmentId: "a1" }],
        },
        { name: "Final Exam", weight: 60, items: [{ title: "Final Exam", assessmentId: "a2" }] },
      ],
      minimums: [],
    });

    // Spaced ASCII hyphen separates title cleanly without leaving a trailing dash.
    const hyphen = extractSyllabusDraft(
      [{ pageNumber: 2, textContent: "Grading scheme\nMidterm Exam - 40%\nFinal Exam - 60%" }],
      assessments,
    );
    expect(hyphen.plan?.components.map((c) => c.name)).toEqual(["Midterm Exam", "Final Exam"]);
  });

  it("keeps quoted facts and withholds plans for conditional, incomplete, duplicate, unlinked, or partial scans", () => {
    const assessments = [assessment("a1", "Midterm Exam"), assessment("a2", "Final Exam")];
    const markdown =
      "| Assessment | Weight |\n| --- | --- |\n| Midterm Exam | 40% |\n| Final Exam | 60% |";

    const conditional = extractSyllabusDraft(
      [
        {
          pageNumber: 1,
          textContent:
            markdown +
            "\nThe lowest midterm score is dropped.\nAttendance policy: Notify the instructor before class.",
        },
      ],
      assessments,
    );
    expect(conditional).not.toHaveProperty("plan");
    expect(conditional.gradeWeightsNeedReview).toBe(true);
    expect(conditional.facts).toContainEqual({
      topic: "Policy",
      page: 1,
      detail: "Attendance policy: Notify the instructor before class.",
    });

    expect(
      extractSyllabusDraft(
        [{ pageNumber: 1, textContent: markdown.replace("60%", "55%") }],
        assessments,
      ),
    ).not.toHaveProperty("plan");

    expect(
      extractSyllabusDraft([{ pageNumber: 1, textContent: markdown }], assessments.slice(0, 1)),
    ).not.toHaveProperty("plan");

    expect(
      extractSyllabusDraft(
        [{ pageNumber: 1, textContent: markdown }],
        [...assessments, assessment("a3", "Midterm Exam")],
      ),
    ).not.toHaveProperty("plan");

    // Partial scan (> SYLLABUS_PAGE_LIMIT pages) retains facts but never asserts a complete plan.
    const tooManyPages = [
      { pageNumber: 1, textContent: markdown },
      ...Array.from({ length: SYLLABUS_PAGE_LIMIT }, (_, i) => ({
        pageNumber: i + 2,
        textContent: "Appendix",
      })),
    ];
    expect(extractSyllabusDraft(tooManyPages, assessments)).not.toHaveProperty("plan");
  });
});
