import type { DegreeAuditRequirement, StudentHold, TranscriptCourse } from "@hayzen/contracts";
import {
  auditEntryUrl,
  computeCgpaSummary,
  evaluateCourseGrades,
  getUniversity,
  simulateCgpa,
  universityLetterGrade,
} from "@hayzen/core";
import { Link } from "@tanstack/react-router";
import {
  AlertOctagon,
  BadgeCheck,
  ChevronRight,
  CircleDashed,
  CircleDot,
  ExternalLink,
  FlaskConical,
  GraduationCap,
  ListChecks,
  Plus,
  RotateCcw,
  ScrollText,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { EmptyNote, PageHeader, Progress, Section, SourceChip, Stat } from "~/components/bits";
import { GraduationPlanner } from "~/components/GraduationPlanner";
import { Select } from "~/components/controls";
import { Button, buttonVariants } from "~/components/ui/button";
import { connectionOf } from "~/lib/connections";
import { openExternal } from "~/lib/external";
import { cx } from "~/lib/format";
import { cgpaOf } from "~/lib/schedule";
import { useHayzen, useSemester, useUi } from "~/state/store";

function fmtGpa(v: number | null | undefined): string {
  return v === null || v === undefined ? "—" : v.toFixed(2);
}

function fmtCredits(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  return Number.isInteger(v) ? v.toFixed(1) : String(Math.round(v * 100) / 100);
}

// ── Holds ────────────────────────────────────────────────────────────────────
function HoldsBanner({ holds }: { readonly holds: ReadonlyArray<StudentHold> }) {
  if (holds.length === 0) return null;
  const blocking = holds.some((h) => h.blocksRegistration);
  return (
    <div
      role="alert"
      className="mb-6 overflow-hidden rounded-[10px] border border-bad/30 bg-bad-soft"
    >
      <div className="flex items-center gap-2 px-4 py-2.5 text-[0.8125rem] font-semibold text-bad">
        <AlertOctagon size={15} />
        {holds.length} hold{holds.length === 1 ? "" : "s"} on your account
        {blocking && <span className="chip ml-auto bg-bad text-bg">Blocks registration</span>}
      </div>
      <ul className="divided border-t border-bad/20 bg-surface/60">
        {holds.map((h) => (
          <li key={h.id} className="px-4 py-2.5 text-[0.78rem]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-fg">{h.holdType}</span>
              {h.blocksRegistration && (
                <span className="chip bg-bad-soft text-bad">Registration</span>
              )}
              {(h.fromDate || h.toDate) && (
                <span className="nums ml-auto text-[0.7rem] text-fg-subtle">
                  {h.fromDate ?? "—"} → {h.toDate ?? "open"}
                </span>
              )}
            </div>
            {h.reason && <p className="mt-0.5 text-fg-muted">{h.reason}</p>}
            {h.originator && (
              <p className="mt-0.5 text-[0.7rem] text-fg-subtle">Contact: {h.originator}</p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Profile ──────────────────────────────────────────────────────────────────
function ProfileCard() {
  const semester = useSemester();
  const profile = semester.profile;
  const cgpa = cgpaOf(semester);
  const uni = getUniversity(semester.universityId);
  const earned = profile?.totalEarnedCredits ?? semester.degreeAudit?.earnedCredits;
  const required = semester.degreeAudit?.requiredCredits;
  const rows: ReadonlyArray<readonly [string, string | undefined]> = [
    ["Major", profile?.major],
    ["Concentration", profile?.concentration],
    ["Faculty", profile?.college],
    ["Level", profile?.level],
    ["Campus", profile?.campus],
    ["Admitted", profile?.admitTerm],
    ["Catalog", profile?.catalogTerm ?? semester.degreeAudit?.catalogYear],
  ];
  const shown = rows.filter(([, v]) => v);

  return (
    <div className="card mb-7 overflow-hidden">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-4 px-4 py-4">
        <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
          <span className="grid size-10 flex-none place-items-center rounded-lg bg-brand-soft text-brand-ink">
            <GraduationCap size={18} />
          </span>
          <div className="min-w-0">
            <p className="text-[0.95rem] font-semibold leading-snug">
              {profile?.program ?? semester.degreeAudit?.program ?? "Program not synced yet"}
            </p>
            <p className="mt-0.5 text-[0.75rem] text-fg-muted">{uni.name}</p>
            {profile?.academicStanding && (
              <span
                className={cx(
                  "chip mt-2",
                  /good|clear|satisfactory/i.test(profile.academicStanding)
                    ? "bg-ok-soft text-ok"
                    : "bg-warn-soft text-warn",
                )}
              >
                <BadgeCheck size={11} /> {profile.academicStanding}
              </span>
            )}
          </div>
        </div>
        <div className="grid flex-none grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-3">
          <Stat
            label="CGPA"
            value={cgpa.value === null ? "—" : `${cgpa.value.toFixed(2)}`}
            sub={`out of ${cgpa.scale}`}
            tone="accent"
          />
          <Stat
            label="Credits earned"
            value={fmtCredits(earned)}
            sub={required ? `of ${fmtCredits(required)} required` : "total"}
          />
          {semester.degreeAudit?.inProgressCredits !== undefined && (
            <Stat
              label="In progress"
              value={fmtCredits(semester.degreeAudit.inProgressCredits)}
              sub="this term"
            />
          )}
        </div>
      </div>
      {earned !== undefined && required !== undefined && required > 0 && (
        <div className="px-4 pb-3">
          <div className="relative h-1.5 overflow-hidden rounded-full bg-surface-3">
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-brand"
              style={{ width: `${Math.min(100, (earned / required) * 100)}%` }}
            />
            {semester.degreeAudit?.inProgressCredits !== undefined && (
              <div
                className="absolute inset-y-0 rounded-full bg-brand/35"
                style={{
                  left: `${Math.min(100, (earned / required) * 100)}%`,
                  width: `${Math.max(0, Math.min(100 - (earned / required) * 100, (semester.degreeAudit.inProgressCredits / required) * 100))}%`,
                }}
              />
            )}
          </div>
          <p className="nums mt-1 text-[0.68rem] text-fg-subtle">
            {Math.round((earned / required) * 100)}% of degree credits complete
          </p>
        </div>
      )}
      {shown.length > 0 && (
        <dl className="grid grid-cols-2 gap-px border-t border-line bg-line sm:grid-cols-4">
          {shown.map(([k, v]) => (
            <div key={k} className="bg-surface px-4 py-2">
              <dt className="text-[0.62rem] font-medium uppercase tracking-[0.06em] text-fg-subtle">
                {k}
              </dt>
              <dd className="truncate text-[0.78rem]" title={v}>
                {v}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {profile && profile.registrationWindows.length > 0 && (
        <div className="border-t border-line px-4 py-2.5 text-[0.75rem]">
          <span className="eyebrow mr-2 text-[0.6rem]">Registration opens</span>
          {profile.registrationWindows.map((w) => (
            <span key={`${w.from}-${w.beginTime}`} className="nums mr-3 text-fg-muted">
              {w.from} · {w.beginTime}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Transcript ───────────────────────────────────────────────────────────────
function gradeTone(grade: string): string {
  const g = grade.trim().toUpperCase();
  if (g.startsWith("A")) return "text-ok";
  if (g.startsWith("B")) return "text-fg";
  if (g.startsWith("C")) return "text-warn";
  if (g.startsWith("D") || g === "F" || g === "E") return "text-bad";
  return "text-fg-muted";
}

const RECENT_TERMS_OPEN = 2;

function Transcript() {
  const semester = useSemester();
  const transcript = semester.transcript ?? [];
  const summary = useMemo(
    () => computeCgpaSummary(transcript, semester.universityId),
    [transcript, semester.universityId],
  );
  const byTerm = useMemo(() => {
    const m = new Map<string, TranscriptCourse[]>();
    for (const c of transcript) m.set(c.termCode, [...(m.get(c.termCode) ?? []), c]);
    return m;
  }, [transcript]);
  // Terms arrive newest first; the two most recent stay open unless the student says otherwise.
  const [openOverride, setOpenOverride] = useState<ReadonlyMap<string, boolean>>(new Map());
  const isOpen = (termCode: string, index: number) =>
    openOverride.get(termCode) ?? index < RECENT_TERMS_OPEN;
  const canBulk = summary.terms.length > RECENT_TERMS_OPEN;
  const allOpen = summary.terms.every((t, i) => isOpen(t.termCode, i));
  const toggleTerm = (termCode: string, index: number) =>
    setOpenOverride(new Map(openOverride).set(termCode, !isOpen(termCode, index)));
  const bulk = () =>
    setOpenOverride(
      allOpen ? new Map() : new Map(summary.terms.map((t) => [t.termCode, true] as const)),
    );

  const gradesHold = (semester.holds ?? []).find((h) =>
    /marks|transcript|grade/i.test(`${h.holdType} ${h.reason}`),
  );
  const sisConnected = connectionOf(semester.connections, "banner_sis")?.state === "connected";

  return (
    <Section
      title="Official transcript"
      icon={<ScrollText size={13} />}
      aside={
        transcript.length > 0 ? (
          <span className="flex items-center gap-2">
            <span className="nums">
              {transcript.length} courses · {fmtCredits(summary.totalEarnedCredits)} credits
            </span>
            {canBulk && (
              <button
                type="button"
                onClick={bulk}
                className="cursor-pointer font-medium text-brand-ink hover:underline"
              >
                {allOpen ? "Collapse older" : "Expand all"}
              </button>
            )}
          </span>
        ) : undefined
      }
    >
      {transcript.length === 0 ? (
        <EmptyNote>
          {gradesHold
            ? `Your university is holding official grades (${gradesHold.holdType}). Final grades will sync here once that hold clears.`
            : sisConnected
              ? "No posted final grades were returned by your SIS yet."
              : "Final grades from your SIS appear here after you connect and sync."}
        </EmptyNote>
      ) : (
        <div className="space-y-3">
          {summary.terms.map((term, index) => {
            const open = isOpen(term.termCode, index);
            return (
              <div key={term.termCode} className="card overflow-hidden">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => toggleTerm(term.termCode, index)}
                  className={cx(
                    "flex w-full cursor-pointer items-center gap-3 bg-surface-2/60 px-4 py-2 text-left transition-colors hover:bg-hover",
                    open && "border-b border-line",
                  )}
                >
                  <ChevronRight
                    size={13}
                    className={cx(
                      "-ml-1 flex-none text-fg-subtle transition-transform",
                      open && "rotate-90",
                    )}
                  />
                  <span className="text-[0.8125rem] font-semibold">{term.termLabel}</span>
                  <span className="nums text-[0.7rem] text-fg-subtle">
                    {term.courseCount} course{term.courseCount === 1 ? "" : "s"} ·{" "}
                    {fmtCredits(term.earnedCredits)} credits
                  </span>
                  <span className="nums ml-auto text-[0.72rem] text-fg-muted">
                    Term GPA <span className="font-semibold text-fg">{fmtGpa(term.termGpa)}</span>
                  </span>
                </button>
                {open && (
                  <table className="w-full border-collapse text-[0.78rem]">
                    <tbody>
                      {(byTerm.get(term.termCode) ?? []).map((c) => (
                        <tr
                          key={`${c.courseCode}-${c.section ?? ""}-${c.crn ?? ""}`}
                          className="border-b border-line last:border-b-0"
                        >
                          <td className="w-[7.5rem] py-1.5 pl-4 pr-2 font-mono text-[0.72rem] font-semibold">
                            {c.courseCode}
                          </td>
                          <td className="min-w-0 px-2 py-1.5 text-fg-muted">
                            <span className="line-clamp-1">{c.title}</span>
                          </td>
                          <td className="nums w-16 px-2 py-1.5 text-right text-fg-subtle">
                            {fmtCredits(c.earnedCredits)} cr
                          </td>
                          <td
                            className={cx(
                              "nums w-14 py-1.5 pl-2 pr-4 text-right font-mono font-semibold",
                              gradeTone(c.finalGrade),
                            )}
                          >
                            {c.finalGrade}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}

// ── CGPA what-if ─────────────────────────────────────────────────────────────
interface PlannedRow {
  readonly key: string;
  readonly code: string;
  readonly credits: string;
  readonly grade: string;
}

function CgpaSimulator() {
  const semester = useSemester();
  const uni = getUniversity(semester.universityId);
  const gradeOptions = useMemo(
    () =>
      Object.entries(uni.gradePoints)
        .sort((a, b) => b[1] - a[1])
        .map(([g, pts]) => ({ value: g, label: `${g} · ${pts}` })),
    [uni],
  );
  const defaultCredits = useMemo(() => {
    const credits = (semester.transcript ?? []).map((c) => c.attemptedCredits).filter((n) => n > 0);
    if (credits.length === 0) return uni.gpaMaximum === 12 ? "0.5" : "3";
    const counts = new Map<number, number>();
    for (const c of credits) counts.set(c, (counts.get(c) ?? 0) + 1);
    return String([...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0.5);
  }, [semester.transcript, uni.gpaMaximum]);

  const initialRows = useMemo<PlannedRow[]>(() => {
    const fallback = gradeOptions[Math.min(3, gradeOptions.length - 1)]?.value ?? "B+";
    return semester.courses.map((course) => {
      const items = semester.assessments.filter((a) => a.courseId === course.id);
      const current = evaluateCourseGrades(course, items).summary.currentPercent;
      const letter =
        current !== null ? universityLetterGrade(current, course.universityId) : fallback;
      return {
        key: course.id,
        code: course.code,
        credits: defaultCredits,
        grade: uni.gradePoints[letter] !== undefined ? letter : fallback,
      };
    });
  }, [semester.courses, semester.assessments, defaultCredits, gradeOptions, uni.gradePoints]);

  const [rows, setRows] = useState<PlannedRow[] | null>(null);
  const planned = rows ?? initialRows;
  const setPlanned = (next: PlannedRow[]) => setRows(next);

  const result = useMemo(
    () =>
      simulateCgpa(
        semester.transcript ?? [],
        planned.map((r) => ({
          courseCode: r.code,
          credits: Number(r.credits) || 0,
          expectedGrade: r.grade,
        })),
        semester.universityId,
      ),
    [semester.transcript, semester.universityId, planned],
  );

  const delta = result.delta;
  const hasTranscript = (semester.transcript ?? []).length > 0;

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <FlaskConical size={13} className="text-fg-subtle" />
        <h2 className="text-[0.8125rem] font-semibold">CGPA what-if</h2>
        <span className="text-[0.68rem] text-fg-subtle">
          {uni.shortName} {uni.gpaMaximum}-point scale
        </span>
        {rows !== null && (
          <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setRows(null)}>
            <RotateCcw /> Reset
          </Button>
        )}
      </div>

      <div className="grid grid-cols-3 gap-px bg-line">
        <div className="bg-surface px-4 py-3">
          <Stat label="Current" value={fmtGpa(result.currentGpa)} />
        </div>
        <div className="bg-surface px-4 py-3">
          <Stat label="Projected" value={fmtGpa(result.projectedGpa)} tone="accent" />
        </div>
        <div className="bg-surface px-4 py-3">
          <Stat
            label="Change"
            value={delta === null ? "—" : `${delta > 0 ? "+" : ""}${delta.toFixed(2)}`}
            tone={delta === null || delta === 0 ? "default" : delta > 0 ? "ok" : "bad"}
            sub={`${fmtCredits(result.projectedTotalCredits)} credits after`}
          />
        </div>
      </div>

      <div className="border-t border-line px-4 py-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="eyebrow text-[0.6rem]">Planned courses</span>
          <div className="flex gap-1">
            {gradeOptions.slice(0, 4).map((g) => (
              <button
                key={g.value}
                type="button"
                className="rounded px-1.5 py-0.5 font-mono text-[0.65rem] text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
                title={`Set every planned course to ${g.value}`}
                onClick={() => setPlanned(planned.map((r) => ({ ...r, grade: g.value })))}
              >
                all {g.value}
              </button>
            ))}
          </div>
        </div>
        {planned.length === 0 && (
          <p className="py-2 text-[0.75rem] text-fg-subtle">
            Add the courses you're taking to project your CGPA.
          </p>
        )}
        <ul className="space-y-1.5">
          {planned.map((r, i) => (
            <li
              key={r.key}
              className="grid grid-cols-[minmax(0,1fr)_4.25rem_6.5rem_1.75rem] items-center gap-1.5"
            >
              <input
                className="field h-7 font-mono text-[0.72rem]"
                value={r.code}
                aria-label="Course code"
                placeholder="COURSE 1234"
                onChange={(e) =>
                  setPlanned(planned.map((x, j) => (j === i ? { ...x, code: e.target.value } : x)))
                }
              />
              <input
                className="field nums h-7 text-right text-[0.72rem]"
                value={r.credits}
                inputMode="decimal"
                aria-label={`Credits for ${r.code}`}
                aria-invalid={!(Number(r.credits) > 0)}
                onChange={(e) =>
                  setPlanned(
                    planned.map((x, j) => (j === i ? { ...x, credits: e.target.value } : x)),
                  )
                }
              />
              <Select
                label={`Expected grade for ${r.code}`}
                value={r.grade}
                options={gradeOptions}
                className="h-7 font-mono text-[0.72rem]"
                onChange={(v) =>
                  setPlanned(planned.map((x, j) => (j === i ? { ...x, grade: v } : x)))
                }
              />
              <button
                type="button"
                className="btn btn-ghost btn-icon size-7 hover:!text-bad"
                aria-label={`Remove ${r.code}`}
                onClick={() => setPlanned(planned.filter((_, j) => j !== i))}
              >
                <Trash2 size={12} />
              </button>
            </li>
          ))}
        </ul>
        <Button
          size="xs"
          variant="ghost"
          className="mt-2"
          onClick={() =>
            setPlanned([
              ...planned,
              {
                key: `row_${Date.now()}`,
                code: "",
                credits: defaultCredits,
                grade: gradeOptions[3]?.value ?? "B+",
              },
            ])
          }
        >
          <Plus /> Add course
        </Button>
        {result.unmappedGrades.length > 0 && (
          <p className="mt-2 text-[0.72rem] text-warn">
            Ignored unknown grades: {result.unmappedGrades.join(", ")}
          </p>
        )}
        {!hasTranscript && (
          <p className="mt-2 text-[0.72rem] text-fg-subtle">
            No transcript yet — the projection covers only the courses above.
          </p>
        )}
      </div>
      <p className="border-t border-line px-4 py-2 text-[0.68rem] text-fg-subtle">
        Calculated on this computer with {uni.shortName}'s grade-point table. Nothing here is saved.
      </p>
    </div>
  );
}

// ── Degree audit ─────────────────────────────────────────────────────────────
const REQ_STATUS: Readonly<
  Record<
    DegreeAuditRequirement["status"],
    {
      readonly label: string;
      readonly cls: string;
      readonly icon: ReactNode;
      readonly tone: "ok" | "accent" | "warn";
    }
  >
> = {
  complete: {
    label: "Complete",
    cls: "bg-ok-soft text-ok",
    icon: <BadgeCheck size={14} className="text-ok" />,
    tone: "ok",
  },
  in_progress: {
    label: "In progress",
    cls: "bg-brand-soft text-brand-ink",
    icon: <CircleDot size={14} className="text-brand-ink" />,
    tone: "accent",
  },
  incomplete: {
    label: "Incomplete",
    cls: "bg-warn-soft text-warn",
    icon: <CircleDashed size={14} className="text-warn" />,
    tone: "warn",
  },
};

function RequirementRow({ r }: { readonly r: DegreeAuditRequirement }) {
  const st = REQ_STATUS[r.status];
  const ratio = r.requiredCredits
    ? (r.earnedCredits ?? 0) / r.requiredCredits
    : r.status === "complete"
      ? 1
      : 0;
  return (
    <li className="px-4 py-3">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex-none">{st.icon}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[0.8125rem] font-medium">{r.title}</span>
            <span className={cx("chip", st.cls)}>{st.label}</span>
            {r.requiredCredits !== undefined && (
              <span className="nums ml-auto text-[0.72rem] text-fg-muted">
                {fmtCredits(r.earnedCredits ?? 0)} / {fmtCredits(r.requiredCredits)} cr
              </span>
            )}
          </div>
          {r.requiredCredits !== undefined && (
            <Progress value={ratio} tone={st.tone} className="mt-2 h-1" />
          )}
          {r.summary && (
            <p className="mt-1.5 font-mono text-[0.68rem] text-fg-subtle">{r.summary}</p>
          )}
          {r.remainingCourses.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1">
              <span className="mr-1 text-[0.65rem] text-fg-subtle">Still needed</span>
              {r.remainingCourses.map((c) => (
                <span key={c} className="chip bg-surface-2 font-mono text-fg-muted">
                  {c}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

const REQ_FILTER_MIN = 6;

/** Case- and space-insensitive, so "sysc2310" finds "SYSC 2310". */
function requirementMatches(r: DegreeAuditRequirement, query: string): boolean {
  const q = query.toLowerCase();
  const qTight = q.replace(/\s+/g, "");
  return [r.title, r.summary ?? "", ...r.remainingCourses].some((text) => {
    const t = text.toLowerCase();
    return t.includes(q) || (qTight.length > 0 && t.replace(/\s+/g, "").includes(qTight));
  });
}

function DegreeAudit() {
  const semester = useSemester();
  const audit = semester.degreeAudit;
  const [filter, setFilter] = useState<"all" | DegreeAuditRequirement["status"]>("all");
  const [query, setQuery] = useState("");
  const [completedPref, setCompletedPref] = useState<boolean | null>(null);
  if (!audit) {
    const auditConn = connectionOf(semester.connections, "uachieve_audit");
    const uni = getUniversity(semester.universityId);
    const auditUrl = auditEntryUrl(uni);
    return (
      <Section title="Degree audit" icon={<ListChecks size={13} />}>
        <EmptyNote
          action={
            auditConn?.state === "connected" && auditUrl ? (
              <Button size="sm" variant="outline" onClick={() => openExternal(auditUrl)}>
                <ExternalLink size={12} /> Open degree audit
              </Button>
            ) : undefined
          }
        >
          {auditConn?.state === "connected"
            ? "Connected, but no completed audit was found on your account yet. Open your degree audit portal, run a declared-program audit, then sync again."
            : "Your degree audit appears here once the audit platform is connected and synced."}
        </EmptyNote>
      </Section>
    );
  }
  const counts = {
    complete: audit.requirements.filter((r) => r.status === "complete").length,
    in_progress: audit.requirements.filter((r) => r.status === "in_progress").length,
    incomplete: audit.requirements.filter((r) => r.status === "incomplete").length,
  };
  const showSearch = audit.requirements.length > REQ_FILTER_MIN;
  const q = showSearch ? query.trim() : "";
  const searching = q.length > 0;
  const byStatus =
    filter === "all" ? audit.requirements : audit.requirements.filter((r) => r.status === filter);
  const reqs = searching ? byStatus.filter((r) => requirementMatches(r, q)) : byStatus;
  // On "All", what's left to graduate leads; finished requirements fold away underneath.
  const remaining = reqs.filter((r) => r.status !== "complete");
  const done = reqs.filter((r) => r.status === "complete");
  const grouped = filter === "all" && remaining.length > 0 && done.length > 0;
  const completedOpen = searching || (completedPref ?? !(counts.complete > 3));

  return (
    <Section
      title="Degree audit"
      icon={<ListChecks size={13} />}
      aside={
        <span className="flex items-center gap-2">
          {audit.sourceId && <SourceChip sourceId={audit.sourceId} label="Audit report" />}
          {audit.runDate && <span className="nums">Run {audit.runDate}</span>}
        </span>
      }
    >
      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-line px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[0.8125rem] font-semibold">
              {audit.program ?? "Degree requirements"}
            </p>
            {audit.catalogYear && (
              <p className="text-[0.7rem] text-fg-subtle">Catalog {audit.catalogYear}</p>
            )}
          </div>
          <Stat label="Overall GPA" value={fmtGpa(audit.overallGpa)} />
          <Stat label="Major GPA" value={fmtGpa(audit.majorGpa)} />
          <Stat
            label="Credits"
            value={`${fmtCredits(audit.earnedCredits)} / ${fmtCredits(audit.requiredCredits)}`}
            sub={
              audit.inProgressCredits
                ? `+${fmtCredits(audit.inProgressCredits)} in progress`
                : undefined
            }
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5 border-b border-line px-3 py-1.5">
          <div role="group" aria-label="Filter requirements" className="flex gap-1">
            {(
              [
                ["all", `All ${audit.requirements.length}`],
                ["incomplete", `Incomplete ${counts.incomplete}`],
                ["in_progress", `In progress ${counts.in_progress}`],
                ["complete", `Complete ${counts.complete}`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                aria-pressed={filter === k}
                onClick={() => setFilter(k)}
                className={cx(
                  "nums rounded px-2 py-1 text-[0.72rem] font-medium transition-colors",
                  filter === k ? "bg-surface-3 text-fg" : "text-fg-subtle hover:text-fg",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {showSearch && (
            <div className="relative w-full sm:ml-auto sm:w-60">
              <Search
                size={12}
                aria-hidden
                className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-fg-subtle"
              />
              <input
                type="search"
                value={query}
                maxLength={120}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setQuery("");
                }}
                placeholder="Filter requirements or course code…"
                aria-label="Filter requirements or course code"
                className="field h-7 pl-6.5 text-[0.72rem] [&::-webkit-search-cancel-button]:hidden"
              />
            </div>
          )}
        </div>
        <ul className="divided">
          {(grouped ? remaining : reqs).map((r, i) => (
            <RequirementRow key={`${r.title}:${i}`} r={r} />
          ))}
          {grouped && (
            <>
              <li>
                <button
                  type="button"
                  aria-expanded={completedOpen}
                  onClick={() => setCompletedPref(!completedOpen)}
                  className="flex w-full cursor-pointer items-center gap-1.5 bg-surface-2/60 px-4 py-1.5 text-left text-[0.72rem] font-medium text-fg-muted transition-colors hover:bg-hover hover:text-fg"
                >
                  <ChevronRight
                    size={12}
                    className={cx("flex-none transition-transform", completedOpen && "rotate-90")}
                  />
                  Completed requirements{" "}
                  <span className="nums text-fg-subtle">({done.length})</span>
                </button>
              </li>
              {completedOpen &&
                done.map((r, i) => <RequirementRow key={`${r.title}:${i}`} r={r} />)}
            </>
          )}
          {reqs.length === 0 && (
            <li className="px-4 py-4 text-[0.75rem] text-fg-subtle">
              {searching ? `No requirements match “${q}”.` : "Nothing in this filter."}
            </li>
          )}
        </ul>
      </div>
    </Section>
  );
}

export default function DegreePage() {
  const semester = useSemester();
  const { mode } = useHayzen();
  const { setConnectOpen } = useUi();
  const nothing =
    !semester.profile && !semester.degreeAudit && (semester.transcript ?? []).length === 0;

  return (
    <div className="enter">
      <PageHeader
        title="Degree & Transcript"
        actions={
          <Link
            to="/ask"
            search={{
              q: "Using my degree audit and transcript, what should I take next term to stay on track?",
              send: true,
            }}
            className={buttonVariants({ size: "sm", variant: "outline" })}
          >
            <Sparkles size={13} /> Plan next term
          </Link>
        }
      />
      <HoldsBanner holds={semester.holds ?? []} />
      {nothing ? (
        <EmptyNote
          className="mb-7"
          action={
            mode === "live" ? (
              <Button size="sm" onClick={() => setConnectOpen(true)}>
                Connect your university
              </Button>
            ) : undefined
          }
        >
          Your program, transcript and degree audit appear here after your SIS and audit are
          connected.
        </EmptyNote>
      ) : (
        <ProfileCard />
      )}
      <div className="grid gap-x-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0">
          <DegreeAudit />
          <Transcript />
        </div>
        <div className="min-w-0">
          <div className="xl:sticky xl:top-0">
            <CgpaSimulator />
          </div>
        </div>
      </div>
      <GraduationPlanner
        key={`${semester.origin}:${semester.universityId}`}
        audit={semester.degreeAudit}
        transcript={semester.transcript}
        currentTerm={semester.termLabel}
      />
    </div>
  );
}
