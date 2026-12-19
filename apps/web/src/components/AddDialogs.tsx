import type {
  Assessment,
  AssessmentKind,
  AssessmentState,
  CategoryId,
  CourseColor,
  CourseId,
  DueAt,
  GradeCategory,
  IsoDate,
} from "@hayzen/contracts";
import { getLocalParts } from "@hayzen/core";
import { AlertCircle, Check, ExternalLink, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { COURSE_COLOR, cx, makeDueAt, parseScoreInput, pct, submittedLabel } from "~/lib/format";
import { openExternal } from "~/lib/external";
import { useRestoreFocusOnUnmount } from "~/lib/focus";
import { errorMessage } from "~/rpc/client";
import { useHayzen, useNow, useUi, type EditorRequest } from "~/state/store";
import { DatePicker, TimeSelect } from "./controls";

const KINDS: ReadonlyArray<{ value: AssessmentKind; label: string }> = [
  { value: "Assignment", label: "Assignment" },
  { value: "Quiz", label: "Quiz" },
  { value: "Lab", label: "Lab" },
  { value: "Project", label: "Project" },
  { value: "Exam", label: "Test or exam" },
];

/** The states a student can set by hand. "Missing" and "Missed" come from Brightspace and the clock. */
const STATES: ReadonlyArray<{ value: AssessmentState; label: string }> = [
  { value: "upcoming", label: "Not submitted" },
  { value: "submitted", label: "Submitted" },
  { value: "graded", label: "Graded" },
  { value: "excused", label: "Excused" },
];

const COLORS: ReadonlyArray<CourseColor> = ["moss", "plum", "denim", "ochre", "rose"];

function trackedStatus(a: Assessment, tz: string | undefined): string {
  if (a.state === "graded" || a.score !== null)
    return a.displayedGrade ? `Graded · ${a.displayedGrade}` : "Graded";
  if (a.state === "excused") return "Excused";
  return (
    submittedLabel(a, tz) ?? (a.state === "missed" ? "Not submitted · closed" : "Not submitted yet")
  );
}

/** Synced assessments come back on the next sync, so only hand-added ones can be deleted. */
export function isManualAssessment(a: Assessment): boolean {
  return !a.brightspaceKey && a.sourceIds.length === 0;
}

/** Explains how a category-graded course weights an item inside `category`. */
export function describeCategoryShare(category: GradeCategory, totalActiveItems: number): string {
  if (category.itemWeighting === "weighted") {
    return `Weighted inside ${category.name} (${pct(category.weight)} of course).`;
  }
  const dropCount = Math.min(category.dropLowest, Math.max(0, totalActiveItems - 1));
  const kept = Math.max(1, totalActiveItems - dropCount);
  const each = category.weight / kept;
  const dropNote =
    dropCount === 1 ? ", lowest dropped" : dropCount > 1 ? `, lowest ${dropCount} dropped` : "";
  if (kept === 1 && dropCount === 0) {
    return `Counts ${pct(each)} (${category.name} is ${pct(category.weight)} of course).`;
  }
  return `Counts ${pct(each)} (${pct(category.weight)} split equally across ${kept} counted ${kept === 1 ? "item" : "items"}${dropNote}).`;
}

function splitDue(
  due: DueAt | undefined,
  tz: string,
): { date: IsoDate | null; time: string | null } {
  if (!due) return { date: null, time: null };
  if (due.instant && !due.dateOnly) {
    const parts = getLocalParts(new Date(due.instant), due.tz || tz);
    return { date: parts.date as IsoDate, time: parts.time };
  }
  return { date: (due.date ?? null) as IsoDate | null, time: null };
}

function Field(props: {
  readonly label: string;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <label className={cx("block space-y-1", props.className)}>
      <span className="block text-xs font-medium text-foreground">{props.label}</span>
      {props.children}
    </label>
  );
}

function Choice<V extends string>(props: {
  readonly label: string;
  readonly value: V;
  readonly options: ReadonlyArray<{ readonly value: V; readonly label: string }>;
  readonly onChange: (v: V) => void;
}) {
  return (
    <Select value={props.value} onValueChange={(v) => v && props.onChange(v as V)}>
      <SelectTrigger aria-label={props.label}>
        <SelectValue>
          {props.options.find((o) => o.value === props.value)?.label ?? props.label}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {props.options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Delete with a second click to confirm, so a stray click never loses anything. */
function DeleteButton({
  label,
  onDelete,
  disabled,
}: {
  readonly label: string;
  readonly onDelete: () => void;
  readonly disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(t);
  }, [armed]);
  return (
    <Button
      type="button"
      variant={armed ? "destructive" : "ghost"}
      className={cx("mr-auto", !armed && "text-muted-foreground hover:text-destructive-foreground")}
      disabled={disabled}
      onClick={() => (armed ? onDelete() : setArmed(true))}
    >
      <Trash2 /> {armed ? `Really delete this ${label}?` : "Delete"}
    </Button>
  );
}

/** One dialog for creating and editing tasks and assessments, and for a course's own details. */
export function AddDialogs() {
  const { addDialog, setAddDialog } = useUi();
  useRestoreFocusOnUnmount();
  // Keep the last editor on screen while the dialog animates closed.
  const last = useRef<EditorRequest | null>(null);
  if (addDialog) last.current = addDialog;
  const shown = addDialog ?? last.current;
  return (
    <Dialog open={addDialog !== null} onOpenChange={(o) => !o && setAddDialog(null)}>
      <DialogPopup className="max-w-md">
        {shown && <Editor key={editorKey(shown)} req={shown} close={() => setAddDialog(null)} />}
      </DialogPopup>
    </Dialog>
  );
}

function editorKey(req: EditorRequest): string {
  if (req.kind === "course") return `course:${req.courseId}`;
  if (req.kind === "task") return `task:${req.taskId ?? "new"}`;
  return `assessment:${req.assessmentId ?? "new"}`;
}

function Editor({ req, close }: { readonly req: EditorRequest; readonly close: () => void }) {
  if (req.kind === "course") return <CourseEditor courseId={req.courseId} close={close} />;
  return <ItemEditor req={req} close={close} />;
}

function ItemEditor({
  req,
  close,
}: {
  readonly req: Extract<EditorRequest, { kind: "task" | "assessment" }>;
  readonly close: () => void;
}) {
  const { semester, mutate, settings } = useHayzen();
  const now = useNow();
  const tz = settings?.timezone ?? "America/Toronto";
  const today = getLocalParts(now, tz).date;
  const courses = semester?.courses ?? [];
  const isTask = req.kind === "task";
  const task = isTask && req.taskId ? semester?.tasks.find((t) => t.id === req.taskId) : undefined;
  const assessment =
    !isTask && req.assessmentId
      ? semester?.assessments.find((a) => a.id === req.assessmentId)
      : undefined;
  const editing = Boolean(task ?? assessment);
  const existingDue = splitDue(task?.due ?? assessment?.due, tz);

  const [title, setTitle] = useState(task?.title ?? assessment?.title ?? "");
  const [courseId, setCourseId] = useState<string>(
    task?.courseId ??
      assessment?.courseId ??
      req.courseId ??
      (isTask ? "none" : (courses[0]?.id ?? "none")),
  );
  const [kind, setKind] = useState<AssessmentKind>(assessment?.kind ?? "Assignment");
  const [state, setState] = useState<AssessmentState>(assessment?.state ?? "upcoming");
  const [date, setDate] = useState<IsoDate | null>(existingDue.date);
  const [time, setTime] = useState<string | null>(
    editing ? existingDue.time : isTask ? null : "23:59",
  );
  const [weight, setWeight] = useState(assessment?.weight != null ? String(assessment.weight) : "");
  const categories = courses.find((c) => c.id === courseId)?.grading?.categories ?? [];
  const [categoryChoice, setCategoryChoice] = useState<string>(
    assessment ? (assessment.categoryId ?? "none") : "",
  );
  // Category-graded courses count an item only through its category, so a new one starts in the first.
  const categoryId =
    categories.length === 0
      ? null
      : categoryChoice === "none" || categories.some((c) => c.id === categoryChoice)
        ? categoryChoice
        : categories[0]!.id;
  const categoryOptions = [
    ...(assessment && !assessment.categoryId
      ? [{ value: "none", label: "No category (not counted)" }]
      : []),
    ...categories.map((c) => ({ value: c.id as string, label: `${c.name} · ${c.weight}%` })),
  ];
  const selectedCategory =
    categoryId && categoryId !== "none" ? categories.find((c) => c.id === categoryId) : undefined;
  const categoryManaged = Boolean(selectedCategory);
  const otherInCategory = selectedCategory
    ? (semester?.assessments ?? []).filter(
        (a) =>
          a.courseId === courseId &&
          a.categoryId === selectedCategory.id &&
          a.state !== "excused" &&
          a.id !== assessment?.id,
      ).length
    : 0;
  const categoryTotalActive = otherInCategory + (state === "excused" ? 0 : 1);
  const [notes, setNotes] = useState(assessment?.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      close();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = title.trim();
    if (!t) {
      setError("Give it a title.");
      return;
    }
    const due = date ? makeDueAt(date, time, tz) : undefined;
    if (isTask) {
      const course = courseId !== "none" ? (courseId as CourseId) : undefined;
      void run(() =>
        task
          ? mutate("task.update", {
              id: task.id,
              title: t,
              courseId: course ?? null,
              due: due ?? null,
            })
          : mutate("task.create", {
              title: t,
              ...(course ? { courseId: course } : {}),
              ...(due ? { due } : {}),
            }),
      );
      return;
    }
    let w: number | null;
    if (categoryManaged) {
      w = assessment?.weight ?? null;
    } else {
      const parsed = parseScoreInput(weight);
      if (parsed === "invalid" || (parsed !== null && parsed > 100)) {
        setError("Weight must be a number between 0 and 100.");
        return;
      }
      w = parsed;
    }
    if (courseId === "none") {
      setError("Pick the course it belongs to.");
      return;
    }
    void run(() =>
      assessment
        ? mutate("assessment.update", {
            id: assessment.id,
            title: t,
            kind,
            weight: w,
            due: due ?? null,
            notes: notes.trim(),
            ...(state !== assessment.state ? { state } : {}),
            ...(categoryId && categoryId !== "none" && categoryId !== assessment.categoryId
              ? { categoryId: categoryId as CategoryId }
              : {}),
          })
        : mutate("assessment.create", {
            courseId: courseId as CourseId,
            title: t,
            kind,
            weight: w,
            ...(due ? { due } : {}),
            ...(notes.trim() ? { notes: notes.trim() } : {}),
            ...(categoryId && categoryId !== "none"
              ? { categoryId: categoryId as CategoryId }
              : {}),
          }),
    );
  };

  const courseOptions = [
    ...(isTask ? [{ value: "none", label: "No course" }] : []),
    ...courses.map((c) => ({ value: c.id as string, label: `${c.code} · ${c.name}` })),
  ];
  const noun = isTask ? "task" : "assessment";
  const missing = (isTask && req.taskId && !task) || (!isTask && req.assessmentId && !assessment);

  if (missing) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>This {noun} is gone</DialogTitle>
          <DialogDescription>It was deleted or replaced by a sync.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={close}>Close</Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{editing ? `Edit ${noun}` : `New ${noun}`}</DialogTitle>
        {assessment && !isManualAssessment(assessment) && (
          <DialogDescription>
            From your school. Your edits stay until a sync finds a different value, which comes to
            your Inbox first.
          </DialogDescription>
        )}
      </DialogHeader>
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        <DialogPanel className="space-y-4">
          <Field label="Title">
            <Input
              autoFocus
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (error) setError(null);
              }}
              placeholder={isTask ? "Review lecture 9 notes" : "Assignment 4: Transactions"}
              maxLength={240}
            />
          </Field>

          {courseOptions.length > 0 && !assessment && (
            <Field label="Course">
              <Choice
                label="Course"
                value={courseId}
                options={courseOptions}
                onChange={(v) => {
                  setCourseId(v);
                  if (error) setError(null);
                }}
              />
            </Field>
          )}

          {!isTask &&
            (categoryManaged ? (
              <Field label="Kind">
                <Choice label="Kind" value={kind} options={KINDS} onChange={setKind} />
              </Field>
            ) : (
              <div className="grid grid-cols-[1fr_7rem] gap-3">
                <Field label="Kind">
                  <Choice label="Kind" value={kind} options={KINDS} onChange={setKind} />
                </Field>
                <Field label="Weight">
                  <div className="relative">
                    <Input
                      className="pr-6"
                      font="mono"
                      inputMode="decimal"
                      value={weight}
                      onChange={(e) => {
                        setWeight(e.target.value);
                        if (error) setError(null);
                      }}
                      placeholder="—"
                      aria-label="Weight"
                    />
                    <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                      %
                    </span>
                  </div>
                </Field>
              </div>
            ))}

          {!isTask && categoryId && (
            <Field label="Counts toward">
              <Choice
                label="Grading category"
                value={categoryId}
                options={categoryOptions}
                onChange={setCategoryChoice}
              />
              {selectedCategory && (
                <p className="nums text-xs text-muted-foreground">
                  {describeCategoryShare(selectedCategory, categoryTotalActive)}
                </p>
              )}
            </Field>
          )}

          <div className="grid grid-cols-[1fr_9rem] gap-3">
            <Field label="Due">
              <DatePicker label="Due date" value={date} onChange={setDate} today={today} />
            </Field>
            <Field label="Time">
              <TimeSelect
                label="Due time"
                value={date ? time : null}
                onChange={setTime}
                disabled={!date}
              />
            </Field>
          </div>

          {assessment?.submissionTracked && (
            <Field label="Status">
              <div className="flex items-start justify-between gap-3">
                <p className="text-[0.8125rem] text-fg-muted">
                  {trackedStatus(assessment, settings?.timezone)}
                  <span className="block text-xs text-fg-subtle">
                    Your LMS reports this one, so it updates on each sync.
                  </span>
                </p>
                {assessment.url && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="flex-none"
                    onClick={() => openExternal(assessment.url)}
                  >
                    <ExternalLink /> Open in the LMS
                  </Button>
                )}
              </div>
            </Field>
          )}

          {assessment?.feedback && (
            <Field label="Feedback">
              <p className="max-h-40 overflow-y-auto whitespace-pre-line text-[0.8125rem] text-fg-muted">
                {assessment.feedback}
              </p>
            </Field>
          )}

          {assessment && !assessment.submissionTracked && (
            <Field label="Status">
              <Choice
                label="Status"
                value={STATES.some((s) => s.value === state) ? state : "upcoming"}
                options={STATES}
                onChange={setState}
              />
            </Field>
          )}

          {!isTask && (
            <Field label="Notes">
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={4000}
                rows={3}
                placeholder="Rubric points, what the TA said, which chapters…"
              />
            </Field>
          )}

          {error && (
            <Alert variant="error">
              <AlertCircle />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </DialogPanel>

        <DialogFooter>
          {task && (
            <DeleteButton
              label="task"
              disabled={busy}
              onDelete={() => void run(() => mutate("task.delete", { id: task.id }))}
            />
          )}
          {assessment && isManualAssessment(assessment) && (
            <DeleteButton
              label="assessment"
              disabled={busy}
              onDelete={() => void run(() => mutate("assessment.delete", { id: assessment.id }))}
            />
          )}
          <Button type="button" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Saving…" : editing ? "Save" : isTask ? "Add task" : "Add assessment"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function CourseEditor({
  courseId,
  close,
}: {
  readonly courseId: CourseId;
  readonly close: () => void;
}) {
  const { semester, mutate } = useHayzen();
  const course = semester?.courses.find((c) => c.id === courseId);
  const [name, setName] = useState(course?.name ?? "");
  const [instructor, setInstructor] = useState(course?.instructor ?? "");
  const [color, setColor] = useState<CourseColor>(course?.color ?? "denim");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!course) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("A course needs a name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await mutate("course.update", {
        id: course.id,
        name: name.trim(),
        color,
        instructor: instructor.trim(),
      });
      close();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{course.code}</DialogTitle>
        <DialogDescription>How this course appears everywhere in Hayzen.</DialogDescription>
      </DialogHeader>
      <form onSubmit={(e) => void submit(e)} className="flex min-h-0 flex-1 flex-col">
        <DialogPanel className="space-y-4">
          <Field label="Name">
            <Input
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              maxLength={180}
            />
          </Field>
          <Field label="Instructor">
            <Input
              value={instructor}
              onChange={(e) => setInstructor(e.target.value)}
              maxLength={120}
              placeholder="Not listed"
            />
          </Field>
          <Field label="Colour">
            <div role="radiogroup" aria-label="Course colour" className="flex flex-wrap gap-2">
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={color === c}
                  aria-label={c}
                  onClick={() => setColor(c)}
                  className={cx(
                    "chip cursor-pointer gap-1.5 font-mono tracking-tight outline-none ring-offset-2 ring-offset-popover focus-visible:ring-2 focus-visible:ring-ring",
                    COURSE_COLOR[c].chip,
                    color === c && "ring-2 ring-current",
                  )}
                >
                  <span aria-hidden className={cx("size-1.5 rounded-full", COURSE_COLOR[c].bar)} />
                  {course.code}
                  {color === c && <Check className="size-3" />}
                </button>
              ))}
            </div>
          </Field>
          {error && (
            <Alert variant="error">
              <AlertCircle />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
