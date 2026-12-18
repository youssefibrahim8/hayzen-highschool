import type { ChatContextItem, CourseMaterial, MaterialId, SemesterView } from "@hayzen/contracts";
import { getLocalParts, selectToday } from "@hayzen/core";
import {
  assessmentContextItem,
  courseContextItem,
  examContextItem,
  materialContextItem,
} from "./studyContext";

export interface AttachOption {
  readonly key: string;
  readonly item: ChatContextItem;
  readonly title: string;
  readonly code?: string | undefined;
  /** Why it's offered, or when it's due. */
  readonly hint?: string | undefined;
}

export interface AttachMenuModel {
  readonly suggested: ReadonlyArray<AttachOption>;
  readonly files: ReadonlyArray<AttachOption>;
  readonly deadlines: ReadonlyArray<AttachOption>;
  readonly courses: ReadonlyArray<AttachOption>;
}

const MAX_SUGGESTED = 3;
const MAX_LISTED = 10;

function fileOption(m: CourseMaterial, semester: SemesterView, hint?: string): AttachOption {
  const course = semester.courses.find((c) => c.id === m.courseId);
  return {
    key: `material:${m.id}`,
    item: materialContextItem(m, course),
    title: m.title,
    code: course?.code,
    hint,
  };
}

/**
 * What the composer's + menu offers. Suggestions come first and are about right now: the document
 * that's open, the newest lecture for the class you're in or heading to, and the next thing due.
 */
export function attachMenuModel(input: {
  readonly semester: SemesterView;
  readonly materials: ReadonlyArray<CourseMaterial>;
  readonly openMaterialId: MaterialId | null;
  readonly now: Date;
  readonly tz: string;
  readonly dueLabel: (due: NonNullable<SemesterView["assessments"][number]["due"]>) => string;
}): AttachMenuModel {
  const { semester, materials, openMaterialId, now, tz } = input;
  const snap = selectToday(semester, now, tz);
  const today = getLocalParts(now, tz).date;

  const lectures = materials
    .filter((m) => m.sourceKind !== "notebook")
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  const recent = materials.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const due = [...snap.urgentAssessments, ...snap.upcomingAssessments].filter(
    (r) => r.assessment.due && !r.missed,
  );
  const deadlines: AttachOption[] = due.map((r) => ({
    key: `assessment:${r.assessment.id}`,
    item: assessmentContextItem(r.assessment, r.course),
    title: r.assessment.title,
    code: r.course?.code,
    hint: r.assessment.due ? `Due ${input.dueLabel(r.assessment.due)}` : undefined,
  }));
  const exams: AttachOption[] = (semester.exams ?? [])
    .filter((e) => e.date >= today)
    .toSorted((a, b) => a.date.localeCompare(b.date))
    .map((e) => ({
      key: `exam:${e.id}`,
      item: examContextItem(e),
      title: `${e.examType} exam`,
      code: e.courseCode,
      hint: e.date,
    }));

  const suggested: AttachOption[] = [];
  const open = openMaterialId ? materials.find((m) => m.id === openMaterialId) : undefined;
  if (open) suggested.push(fileOption(open, semester, "Open now"));
  const cls = snap.nextClass;
  const classLecture = cls ? lectures.find((m) => m.courseId === cls.course?.id) : undefined;
  if (cls && classLecture)
    suggested.push(
      fileOption(
        classLecture,
        semester,
        cls.status === "in_progress" ? "In class now" : "Next class",
      ),
    );
  const firstDue = deadlines[0];
  if (firstDue) suggested.push(firstDue);

  const seen = new Set<string>();
  const uniqueSuggested = suggested
    .filter((o) => (seen.has(o.key) ? false : (seen.add(o.key), true)))
    .slice(0, MAX_SUGGESTED);

  return {
    suggested: uniqueSuggested,
    files: recent.slice(0, MAX_LISTED).map((m) => fileOption(m, semester)),
    deadlines: [...deadlines, ...exams].slice(0, MAX_LISTED),
    courses: semester.courses.map((c) => ({
      key: `course:${c.id}`,
      item: courseContextItem(c),
      title: c.name,
      code: c.code,
    })),
  };
}
