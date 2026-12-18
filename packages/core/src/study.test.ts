import { describe, expect, it } from "vitest";
import type { ExamEvent, ExamId, Flashcard, FlashcardId } from "@hayzen/contracts";
import { createDemoSemester } from "./demo.js";
import { isFlashcardDue, scheduleFlashcardReview } from "./fsrs.js";
import {
  classifyMaterialCategory,
  extractTextFromPdfStream,
  naturalCompare,
  organizeCourseMaterials,
  segmentTextDocument,
} from "./materials.js";
import { checkExamConflicts, computeWorkloadHeatmap, rankStudyRoi } from "./study-roi.js";

describe("FSRS spaced repetition", () => {
  const baseCard: Flashcard = {
    id: "fc_1" as FlashcardId,
    front: "What is B+ tree search complexity?",
    back: "O(log_B N)",
    tags: ["comp3005"],
    state: "new",
    dueAt: "2026-10-01T12:00:00.000Z",
    stability: 0,
    difficulty: 5,
    reps: 0,
    lapses: 0,
    createdAt: "2026-10-01T12:00:00.000Z",
  };

  it("schedules Easy > Good > Hard > Again intervals on a new card", () => {
    const now = new Date("2026-10-01T12:00:00.000Z");
    const again = scheduleFlashcardReview(baseCard, 1, now);
    const hard = scheduleFlashcardReview(baseCard, 2, now);
    const good = scheduleFlashcardReview(baseCard, 3, now);
    const easy = scheduleFlashcardReview(baseCard, 4, now);

    expect(Date.parse(again.dueAt)).toBeLessThan(Date.parse(hard.dueAt));
    expect(Date.parse(hard.dueAt)).toBeLessThan(Date.parse(good.dueAt));
    expect(Date.parse(good.dueAt)).toBeLessThan(Date.parse(easy.dueAt));
    expect(good.state).toBe("review");
    expect(again.state).toBe("learning");
    expect(isFlashcardDue({ dueAt: baseCard.dueAt }, now)).toBe(true);
    expect(isFlashcardDue({ dueAt: good.dueAt }, now)).toBe(false);
  });

  it("records lapses and shortens relearning interval when forgotten", () => {
    const t0 = new Date("2026-10-01T12:00:00.000Z");
    const first = scheduleFlashcardReview(baseCard, 3, t0);
    const t1 = new Date(Date.parse(first.dueAt));
    const forgotten = scheduleFlashcardReview({ ...baseCard, ...first }, 1, t1);
    expect(forgotten.lapses).toBe(1);
    expect(forgotten.state).toBe("relearning");
    expect(forgotten.intervalDays).toBe(0);
  });
});

describe("Study ROI, workload heatmap, and exam conflicts", () => {
  it("ranks open deliverables deterministically and ignores graded/excused work", () => {
    const demo = createDemoSemester();
    const now = new Date("2026-12-05T15:00:00.000Z");
    const roi = rankStudyRoi(demo, now, "America/Toronto");
    expect(roi.length).toBeGreaterThan(0);
    for (let i = 1; i < roi.length; i++) {
      expect(roi[i - 1]!.priorityScore).toBeGreaterThanOrEqual(roi[i]!.priorityScore);
    }
    const heatmap = computeWorkloadHeatmap(demo, now, "America/Toronto", 4);
    expect(heatmap).toHaveLength(4);
  });

  it("detects direct exam overlaps and 3-in-24h conflicts", () => {
    const exams: ExamEvent[] = [
      {
        id: "ex1" as ExamId,
        courseCode: "COMP 3005",
        title: "Database Systems",
        examType: "Final",
        date: "2026-12-14",
        startTime: "09:00",
        endTime: "12:00",
        delivery: "in_person",
        alternate: false,
        sourceIds: [],
      },
      {
        id: "ex2" as ExamId,
        courseCode: "SYSC 2310",
        title: "Digital Systems",
        examType: "Final",
        date: "2026-12-14",
        startTime: "11:00",
        endTime: "14:00",
        delivery: "in_person",
        alternate: false,
        sourceIds: [],
      },
      {
        id: "ex3" as ExamId,
        courseCode: "STAT 2507",
        title: "Stats",
        examType: "Final",
        date: "2026-12-15",
        startTime: "09:00",
        endTime: "11:00",
        delivery: "in_person",
        alternate: false,
        sourceIds: [],
      },
    ];
    const findings = checkExamConflicts(exams);
    expect(findings.some((f) => f.kind === "direct_overlap")).toBe(true);
    expect(findings.some((f) => f.kind === "three_in_24h")).toBe(true);
  });

  it("detects direct overlaps for late evening exams ending at midnight", () => {
    const exams: ExamEvent[] = [
      {
        id: "ex_late_1" as ExamId,
        courseCode: "COMP 3005",
        title: "Database Systems",
        examType: "Final",
        date: "2026-12-14",
        startTime: "21:00",
        endTime: "00:00",
        delivery: "online",
        alternate: false,
        sourceIds: [],
      },
      {
        id: "ex_late_2" as ExamId,
        courseCode: "STAT 2507",
        title: "Stats",
        examType: "Final",
        date: "2026-12-14",
        startTime: "22:00",
        endTime: "23:30",
        delivery: "online",
        alternate: false,
        sourceIds: [],
      },
    ];
    const findings = checkExamConflicts(exams);
    expect(findings.some((f) => f.kind === "direct_overlap")).toBe(true);
  });
});

describe("Material segmentation & PDF text extraction", () => {
  it("segments Markdown notes into heading-aware pages", () => {
    const md = `# Lecture 4: B+ Trees\n${"x".repeat(700)}\n## Split Algorithm\nLeaf nodes split when full.`;
    const pages = segmentTextDocument(md);
    expect(pages.length).toBe(2);
    expect(pages[0]!.heading).toBe("Lecture 4: B+ Trees");
    expect(pages[1]!.heading).toBe("Split Algorithm");
  });

  it("extracts readable text from PDF Tj/TJ stream operators", () => {
    const stream = "BT /F1 12 Tf 72 720 Td (B+ Tree) Tj [(Node) -200 (Split)] TJ ET";
    expect(extractTextFromPdfStream(stream)).toContain("B+ Tree");
    expect(extractTextFromPdfStream(stream)).toContain("Node Split");
  });

  it("organizes course materials naturally by folder and smart category", () => {
    expect(["Lecture 10", "Lecture 2", "Lecture 1"].sort(naturalCompare)).toEqual([
      "Lecture 1",
      "Lecture 2",
      "Lecture 10",
    ]);

    const files = [
      {
        id: "m1",
        title: "Lab 10 Synthesis",
        fileName: "lab10.pdf",
        modulePath: "Labs",
        mimeType: "application/pdf",
      },
      {
        id: "m2",
        title: "Lab 2 Multiplexers",
        fileName: "lab2.pdf",
        modulePath: "Labs",
        mimeType: "application/pdf",
      },
      {
        id: "m3",
        title: "Course Outline Fall 2026",
        fileName: "outline.pdf",
        modulePath: "Course Info",
        mimeType: "application/pdf",
      },
      {
        id: "m4",
        title: "Midterm Review Sheet",
        fileName: "midterm_review.pdf",
        modulePath: "Exams",
        mimeType: "application/pdf",
      },
      {
        id: "m5",
        title: "Lecture 12 FSM",
        fileName: "lec12.pptx",
        modulePath: "Lectures",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      },
      {
        id: "m6",
        title: "Lecture 3 Karnaugh Maps",
        fileName: "lec3.pptx",
        modulePath: "Lectures",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      },
    ];

    expect(classifyMaterialCategory(files[2]!)).toBe("syllabus");
    expect(classifyMaterialCategory(files[3]!)).toBe("exams");
    expect(classifyMaterialCategory(files[0]!)).toBe("labs");
    expect(classifyMaterialCategory(files[4]!)).toBe("lectures");

    const byFolder = organizeCourseMaterials(files, { mode: "folder", courseCode: "SYSC 2310" });
    expect(byFolder.map((g) => g.label)).toEqual(["Course Info", "Lectures", "Labs", "Exams"]);
    expect(byFolder[1]!.items.map((x) => x.id)).toEqual(["m6", "m5"]);
    expect(byFolder[2]!.items.map((x) => x.id)).toEqual(["m2", "m1"]);

    const byCat = organizeCourseMaterials(files, { mode: "category" });
    expect(byCat.map((g) => g.category)).toEqual(["syllabus", "lectures", "labs", "exams"]);
  });
});
