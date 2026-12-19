import { createHash } from "node:crypto";
import { z } from "zod";

export const MAX_ARCHIVED_TERMS = 20;
const id = z.string().min(1).max(180);
const label = z.string().min(1).max(240);
const date = z.iso.date();
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const instant = z.iso.datetime({ offset: true });
const credit = z.number().min(0).max(10_000);
const gpa = z.number().min(0).max(12);
const due = z
  .object({
    date: date.optional(),
    instant: instant.optional(),
    tz: id.default("America/Toronto"),
    dateOnly: z.boolean(),
  })
  .refine((value) => value.date !== undefined || value.instant !== undefined);

// Freeze the portable v1 projection separately from evolving SQLite and application schemas.
// No URLs, provider/account data, settings, freeform notes, feedback, or connector state are selected.
export const AcademicSnapshotSchema = z.object({
  origin: z.enum(["real", "demo"]),
  universityId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  termLabel: label,
  archivedTermId: z.uuid().optional(),
  courses: z
    .array(z.object({ id, code: z.string().min(1).max(40), name: label, term: label }))
    .max(500),
  assessments: z
    .array(
      z.object({
        id,
        courseId: id,
        title: label,
        kind: z.enum(["Assignment", "Quiz", "Lab", "Project", "Exam"]),
        due: due.optional(),
        weight: z.number().min(0).max(100).nullable(),
        score: z.number().min(0).max(150).nullable(),
        state: z.enum(["upcoming", "submitted", "graded", "missing", "missed", "excused"]),
      }),
    )
    .max(8_000),
  meetings: z
    .array(
      z.object({
        id,
        courseId: id,
        courseCode: z.string().max(40).optional(),
        kind: z.enum(["Lecture", "Lab", "Tutorial", "Seminar", "OfficeHours"]),
        day: z.enum(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]),
        startTime: clock,
        endTime: clock,
        startDate: date.optional(),
        endDate: date.optional(),
      }),
    )
    .max(4_000),
  exams: z
    .array(
      z.object({
        id,
        courseId: id.optional(),
        courseCode: z.string().min(1).max(40),
        title: label,
        date,
        startTime: clock,
        endTime: clock,
        examType: z.enum(["Final", "Midterm", "Deferred", "Other"]).default("Final"),
        delivery: z.enum(["in_person", "online", "tba"]).default("in_person"),
      }),
    )
    .max(1_000)
    .default([]),
  transcript: z
    .array(
      z.object({
        termCode: z.string().min(1).max(24),
        termLabel: z.string().min(1).max(80),
        courseCode: z.string().min(1).max(40),
        title: label,
        finalGrade: z.string().min(1).max(24),
        attemptedCredits: credit,
        earnedCredits: credit,
        gpaHours: credit,
        qualityPoints: credit,
      }),
    )
    .max(4_000)
    .default([]),
  tasks: z
    .array(
      z.object({
        id,
        title: label,
        due: due.optional(),
        done: z.boolean(),
        courseId: id.optional(),
        assessmentId: id.optional(),
        createdAt: instant,
        completedAt: instant.optional(),
      }),
    )
    .max(8_000),
  degreeAudit: z
    .object({
      program: z.string().max(240).optional(),
      catalogYear: z.string().max(40).optional(),
      overallGpa: gpa.optional(),
      majorGpa: gpa.optional(),
      earnedCredits: credit.optional(),
      inProgressCredits: credit.optional(),
      requiredCredits: credit.optional(),
      requirements: z
        .array(
          z.object({
            title: label,
            status: z.enum(["complete", "in_progress", "incomplete"]),
            earnedCredits: credit.optional(),
            requiredCredits: credit.optional(),
            gpa: gpa.optional(),
          }),
        )
        .max(1_000),
    })
    .optional(),
});

export type AcademicSnapshot = z.infer<typeof AcademicSnapshotSchema>;
export const projectAcademicSnapshot = (input: unknown) =>
  AcademicSnapshotSchema.safeParse(
    typeof input === "object" && input !== null && "semester" in input ? input.semester : input,
  );

export const hashSnapshot = (snapshot: AcademicSnapshot) =>
  createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");

export interface AcademicInventory {
  readonly origin: AcademicSnapshot["origin"];
  readonly universityId: string;
  readonly termLabel: string;
  readonly scope: "active" | "archived";
  readonly records: {
    readonly courses: number;
    readonly assessments: number;
    readonly meetings: number;
    readonly exams: number;
    readonly transcript: number;
    readonly tasks: number;
    readonly degreeRequirements: number;
  };
}

export function inventory(snapshot: AcademicSnapshot): AcademicInventory {
  return {
    origin: snapshot.origin,
    universityId: snapshot.universityId,
    termLabel: snapshot.termLabel,
    scope: snapshot.archivedTermId ? "archived" : "active",
    records: {
      courses: snapshot.courses.length,
      assessments: snapshot.assessments.length,
      meetings: snapshot.meetings.length,
      exams: snapshot.exams.length,
      transcript: snapshot.transcript.length,
      tasks: snapshot.tasks.length,
      degreeRequirements: snapshot.degreeAudit?.requirements.length ?? 0,
    },
  };
}
