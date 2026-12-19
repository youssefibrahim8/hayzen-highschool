import { useMemo, useState } from "react";
import type {
  DegreeAuditSummary,
  DegreeRuleGraph,
  GraduationPlan,
  TranscriptCourse,
} from "@hayzen/contracts";
import { COURSE_CODE_PATTERN } from "@hayzen/contracts/protocol";
import {
  checkGraduationPlan,
  degreeFacts,
  plannerCourseCode,
  plannerTerm,
  type PlannedCourseResult,
} from "@hayzen/core";
import { CalendarRange, Plus, X } from "lucide-react";
import { Section } from "~/components/bits";
import { Select } from "~/components/controls";
import { Button } from "~/components/ui/button";
import { cx } from "~/lib/format";

type Rule = "unknown" | "none" | "all" | "choose";
type DraftCourse = {
  id: number;
  code: string;
  credits: string;
  rule: Rule;
  needs: string;
  count: string;
};
type DraftTerm = { id: number; label: string; courses: DraftCourse[] };

const RULES = [
  { value: "unknown", label: "Prereqs unknown" },
  { value: "none", label: "No prereqs" },
  { value: "all", label: "Needs all of" },
  { value: "choose", label: "Needs N of" },
] as const;
const STATUS: Record<PlannedCourseResult["state"], readonly [string, string]> = {
  met: ["Prerequisites met", "text-ok"],
  planned: ["Met by an earlier draft", "text-ok"],
  unmet: ["Prerequisite missing", "text-bad"],
  unknown: ["Needs verification", "text-warn"],
  cycle: ["Circular rule", "text-bad"],
  already_earned: ["Already earned", "text-fg-muted"],
};
const SEASONS = ["Winter", "Spring", "Summer", "Fall"];
const MAX = 12;

let lastId = 0;
const isCode = (text: string) => COURSE_CODE_PATTERN.test(text);

/** The semester after `label`, skipping Spring, which few calendars use. */
function nextTerm(label: string): string {
  const term = plannerTerm(label);
  if (!term) return "";
  const order = term.order + (term.order % 4 === 0 ? 2 : 1);
  return `${SEASONS[order % 4]} ${Math.floor(order / 4)}`;
}

function toPlan(terms: readonly DraftTerm[]): { plan: GraduationPlan; issues: string[] } {
  const issues: string[] = [];
  const plan: GraduationPlan = { terms: [], prerequisites: [] };
  for (const term of terms) {
    const courses: GraduationPlan["terms"][number]["courses"] = [];
    for (const c of term.courses) {
      const code = c.code.trim();
      if (!code) continue;
      if (!isCode(code)) {
        issues.push(`“${code}” is not one course code.`);
        continue;
      }
      const credits = c.credits.trim() ? Number(c.credits) : undefined;
      if (credits !== undefined && !(credits > 0 && credits <= 20))
        issues.push(`Credits for ${code} must be between 0 and 20, or blank.`);
      courses.push(credits === undefined ? { code } : { code, credits });
      if (c.rule === "none") plan.prerequisites.push({ code, rule: null });
      if (c.rule !== "all" && c.rule !== "choose") continue;
      const needs = c.needs
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const count = c.rule === "all" ? needs.length : Number(c.count);
      if (!needs.length || !needs.every(isCode))
        issues.push(`List ${code}'s prerequisites as course codes separated by commas.`);
      else if (!Number.isInteger(count) || count < 1 || count > needs.length)
        issues.push(`Pick how many of ${code}'s ${needs.length} prerequisites are required.`);
      else {
        const children = needs.map((_, i) => `c${i}`);
        const rule: DegreeRuleGraph = {
          root: "root",
          rules: [
            c.rule === "all"
              ? { id: "root", kind: "all_of", children }
              : { id: "root", kind: "n_of", children, count },
            ...needs.map((need, i) => ({ id: children[i]!, kind: "course" as const, code: need })),
          ],
        };
        plan.prerequisites.push({ code, rule });
      }
    }
    plan.terms.push({ label: term.label, courses });
  }
  return { plan, issues };
}

export function GraduationPlanner(props: {
  readonly audit: DegreeAuditSummary | undefined;
  readonly transcript: readonly TranscriptCourse[];
  readonly currentTerm: string;
}) {
  const { audit, transcript, currentTerm } = props;
  const [terms, setTerms] = useState<DraftTerm[]>(() => [
    { id: ++lastId, label: nextTerm(currentTerm), courses: [] },
  ]);
  const preview = useMemo(() => {
    const { plan, issues } = toPlan(terms);
    if (issues.length) return { issues, terms: [] };
    return checkGraduationPlan(plan, degreeFacts(transcript, audit), currentTerm);
  }, [terms, transcript, audit, currentTerm]);
  // Codes are unique across a checked plan: a duplicate is an issue and blanks every result.
  const results = new Map(
    preview.terms.flatMap((t) => t.courses.map((c) => [plannerCourseCode(c.code), c] as const)),
  );
  const editTerm = (id: number, edit: (t: DraftTerm) => DraftTerm) =>
    setTerms((prev) => prev.map((t) => (t.id === id ? edit(t) : t)));
  const editCourse = (termId: number, id: number, patch: Partial<DraftCourse>) =>
    editTerm(termId, (t) => ({
      ...t,
      courses: t.courses.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    }));

  return (
    <Section
      title="Graduation planner"
      icon={<CalendarRange size={13} />}
      aside={
        <Button
          size="xs"
          variant="ghost"
          disabled={terms.length >= MAX}
          onClick={() =>
            setTerms([
              ...terms,
              { id: ++lastId, label: nextTerm(terms.at(-1)?.label ?? currentTerm), courses: [] },
            ])
          }
        >
          <Plus /> Add term
        </Button>
      }
    >
      <div className="space-y-3">
        {preview.issues.length > 0 && (
          <ul
            aria-live="polite"
            className="rounded-md bg-warn-soft px-3 py-2 text-[0.72rem] text-warn"
          >
            {preview.issues.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
        )}
        {terms.map((t) => (
          <div key={t.id} className="card overflow-hidden">
            <div className="flex items-center gap-2 border-b border-line px-3 py-2">
              <input
                className="field h-7 w-36 text-[0.72rem] font-semibold"
                value={t.label}
                maxLength={40}
                placeholder="Fall 2027"
                aria-label="Semester"
                onChange={(e) => editTerm(t.id, (x) => ({ ...x, label: e.target.value }))}
              />
              <Button
                size="xs"
                variant="ghost"
                className="ml-auto"
                disabled={t.courses.length >= MAX}
                onClick={() =>
                  editTerm(t.id, (x) => ({
                    ...x,
                    courses: [
                      ...x.courses,
                      {
                        id: ++lastId,
                        code: "",
                        credits: "",
                        rule: "unknown",
                        needs: "",
                        count: "1",
                      },
                    ],
                  }))
                }
              >
                <Plus /> Add course
              </Button>
              {terms.length > 1 && (
                <Button
                  size="icon-xs"
                  variant="ghost-destructive"
                  aria-label={`Remove ${t.label || "term"}`}
                  onClick={() => setTerms(terms.filter((x) => x.id !== t.id))}
                >
                  <X />
                </Button>
              )}
            </div>
            <ul className="divided">
              {t.courses.map((c) => {
                const result = results.get(plannerCourseCode(c.code));
                const [status, tone] = result ? STATUS[result.state] : [];
                return (
                  <li key={c.id} className="px-3 py-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        className="field h-7 w-28 font-mono text-[0.72rem]"
                        value={c.code}
                        maxLength={20}
                        placeholder="EXAM 101"
                        aria-label="Course code"
                        onChange={(e) => editCourse(t.id, c.id, { code: e.target.value })}
                      />
                      <input
                        className="field nums h-7 w-16 text-right text-[0.72rem]"
                        value={c.credits}
                        inputMode="decimal"
                        placeholder="Credits"
                        aria-label={`Credits for ${c.code || "course"}`}
                        onChange={(e) => editCourse(t.id, c.id, { credits: e.target.value })}
                      />
                      <Select
                        label={`Prerequisite rule for ${c.code || "course"}`}
                        value={c.rule}
                        options={RULES}
                        className="h-7 w-36 text-[0.72rem]"
                        onChange={(rule) => editCourse(t.id, c.id, { rule })}
                      />
                      {(c.rule === "all" || c.rule === "choose") && (
                        <input
                          className="field h-7 min-w-40 flex-1 font-mono text-[0.72rem]"
                          value={c.needs}
                          maxLength={1000}
                          placeholder="EXAM 101, EXAM 120"
                          aria-label={`Prerequisites for ${c.code || "course"}, comma separated`}
                          onChange={(e) => editCourse(t.id, c.id, { needs: e.target.value })}
                        />
                      )}
                      {c.rule === "choose" && (
                        <input
                          className="field nums h-7 w-12 text-right text-[0.72rem]"
                          value={c.count}
                          inputMode="numeric"
                          aria-label="How many are required"
                          onChange={(e) => editCourse(t.id, c.id, { count: e.target.value })}
                        />
                      )}
                      <Button
                        size="icon-xs"
                        variant="ghost-destructive"
                        className="ml-auto"
                        aria-label={`Remove ${c.code || "course"}`}
                        onClick={() =>
                          editTerm(t.id, (x) => ({
                            ...x,
                            courses: x.courses.filter((y) => y.id !== c.id),
                          }))
                        }
                      >
                        <X />
                      </Button>
                    </div>
                    {result && (
                      <p className="mt-1 text-[0.7rem] text-fg-muted">
                        <span className={cx("font-medium", tone)}>{status}:</span> {result.detail}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        <p className="text-[0.68rem] text-fg-subtle">
          What-if only. Enter prerequisites from your academic calendar: unknown rules never count
          as met, and a course only counts toward later terms. Nothing here is saved.
        </p>
      </div>
    </Section>
  );
}
