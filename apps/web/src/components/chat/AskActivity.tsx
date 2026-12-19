import { ChevronRight, CircleAlert, CircleDashed, CircleDot } from "lucide-react";
import { memo } from "react";
import { Elapsed } from "./Elapsed";
import "./AskActivity.css";

export interface ToolActivity {
  readonly id: string;
  readonly name: string;
  readonly summary: string | null;
}

interface ActivityProps {
  readonly tools: readonly ToolActivity[];
  readonly running: boolean;
  readonly stopping?: boolean;
  readonly hasText?: boolean;
  readonly error?: string | null;
  readonly startedAt?: number | undefined;
}

// A result can be “Course not found” or a proposal, not a completed edit. Use
// the present tense while waiting and a neutral subject beside the actual result.
const labels: Readonly<Record<string, readonly [active: string, subject: string]>> = {
  get_today: ["Checking today’s work", "Today’s work"],
  search_semester: ["Searching your semester", "Semester search"],
  get_course: ["Checking course details", "Course details"],
  get_assessment: ["Checking an assessment", "Assessment"],
  get_source: ["Reading a source", "Source"],
  consolidate_course: ["Reviewing the course outline", "Course outline"],
  simulate_grade: ["Calculating your grade", "Grade calculation"],
  simulate_cgpa: ["Projecting your CGPA", "CGPA projection"],
  get_class_schedule: ["Checking your timetable", "Class timetable"],
  get_exam_schedule: ["Checking your exam schedule", "Exam schedule"],
  get_transcript_and_cgpa: ["Reading your transcript", "Transcript and CGPA"],
  get_degree_audit: ["Checking degree requirements", "Degree audit"],
  find_study_slots: ["Looking for study time", "Study time"],
  propose_change: ["Drafting a change for review", "Change proposal"],
  university_guide: ["Checking university guidance", "University guidance"],
  propose_exam_deferral: ["Drafting an exam date change", "Exam date proposal"],
  material_list: ["Finding course files", "Course files"],
  material_outline: ["Checking the file outline", "File outline"],
  material_search: ["Searching course materials", "Course material search"],
  material_read_pages: ["Reading course pages", "Course pages"],
  annotations_list: ["Reading your annotations", "Annotations"],
  annotation_add_ai_note: ["Adding a margin note", "Margin note"],
  flashcard_create_batch: ["Making flashcards", "Flashcards"],
  flashcard_due_list: ["Checking cards due for review", "Flashcard queue"],
  flashcard_review_record: ["Recording a review", "Flashcard review"],
  optimize_study_roi: ["Ranking study priorities", "Study priorities"],
  workload_heatmap: ["Mapping your workload", "Workload"],
  exam_conflict_check: ["Checking for exam conflicts", "Exam conflicts"],
  compile_study_sheet: ["Building a study sheet", "Study sheet"],
  draft_professor_email: ["Preparing an email draft", "Email draft"],
  browser: ["Using the browser", "Browser"],
  tool_search: ["Finding a tool", "Tool search"],
  tool_call: ["Running a tool", "Tool call"],
};

function label(name: string, active: boolean): string {
  if (Object.hasOwn(labels, name)) return labels[name]![active ? 0 : 1];
  const subject = name.replace(/[_.-]+/g, " ").trim() || "tool";
  return active ? `Running ${subject}` : subject.charAt(0).toUpperCase() + subject.slice(1);
}

// The wire format has no success flag. Only flag explicit failure messages;
// never infer success from the mere arrival of a tool-result event.
function failed({ name, summary }: ToolActivity): boolean {
  return (
    summary === "Tool failed" ||
    summary === "Invalid tool input" ||
    (name === "browser" && !!summary?.endsWith(" failed"))
  );
}

function Step({
  tool,
  active,
  stopping,
}: {
  tool: ToolActivity;
  active: boolean;
  stopping: boolean;
}) {
  const pending = tool.summary === null && active;
  const issue = failed(tool);
  const Icon = issue ? CircleAlert : pending || !tool.summary ? CircleDashed : CircleDot;
  const result = pending ? (stopping ? "Stopping" : null) : tool.summary || "No result";
  return (
    <li className="ask-step relative flex items-start gap-2 pb-2 last:pb-0">
      <Icon
        aria-hidden="true"
        className={`mt-1 size-3 shrink-0 ${issue ? "text-warn" : pending && !stopping ? "ask-pending text-brand-ink" : "text-fg-muted"}`}
      />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <span className="font-medium text-fg">{label(tool.name, pending && !stopping)}</span>
        {result && <p className={issue ? "text-warn" : "text-fg-muted"}>{result}</p>}
      </div>
    </li>
  );
}

export const ToolActivityRow = memo(function ToolActivityRow({
  tools,
  running,
  stopping = false,
  hasText = false,
  error,
  startedAt,
}: ActivityProps) {
  const active = running && error == null;
  const current = active ? tools.findLast((tool) => tool.summary === null) : undefined;
  const phase = !active
    ? null
    : stopping
      ? "Stopping"
      : current
        ? label(current.name, true)
        : !hasText
          ? "Thinking"
          : null;
  if (!phase && !tools.length) return null;

  const count = tools.length === 1 ? "1 step" : `${tools.length} steps`;
  const summary = tools.length === 1 ? label(tools[0]!.name, false) : count;
  const failures = tools.filter(failed).length;
  const missing = !active && tools.some((tool) => !tool.summary);
  const status = (
    <>
      <span className={phase && !stopping ? "ask-sweep font-medium" : ""} key={phase}>
        {phase ?? summary}
      </span>
      {phase && (!current || tools.length > 1) && tools.length > 0 && <span>· {count}</span>}
      {failures > 0 && <span className="text-warn">· {failures} failed</span>}
      {missing && <span>· No result{tools.length > 1 ? " for some steps" : ""}</span>}
      {phase && startedAt !== undefined && (
        <span aria-hidden="true" className="empty:hidden">
          <Elapsed startedAt={startedAt} />
        </span>
      )}
    </>
  );
  if (!tools.length) {
    return (
      <p role="status" className="flex min-h-6 items-center gap-2 text-[0.8125rem] text-fg-muted">
        {status}
      </p>
    );
  }
  return (
    <details className="ask-activity mb-2 text-xs leading-5 text-fg-muted">
      <summary className="flex min-h-6 w-fit max-w-full cursor-pointer list-none items-center gap-1 rounded-md hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <span
          aria-live={active ? "polite" : "off"}
          aria-atomic="true"
          className="flex min-w-0 flex-wrap items-center gap-x-2 [overflow-wrap:anywhere]"
        >
          {status}
        </span>
        <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />
      </summary>
      <ol aria-label="Steps" className="mt-1.5 pl-0.5">
        {tools.map((tool) => (
          <Step key={tool.id} tool={tool} active={active} stopping={stopping} />
        ))}
      </ol>
    </details>
  );
});
