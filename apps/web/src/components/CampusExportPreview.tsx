import {
  BANNER_EXPORT_MAX_BYTES,
  previewBannerScheduleExport,
  previewDegreeWorksCredits,
  type BannerScheduleEntry,
} from "@hayzen/core/campus-exports";
import { CalendarDays, ChevronRight, FileText, FolderInput } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { useHayzen } from "~/state/store";

const SHOWN = 50;
const KIND_PREFIX = { single: "", series: "Series starts: ", exception: "Edited occurrence: " };
const BANNER_ERRORS = {
  too_large: "This preview accepts up to 512 KB and 512 calendar entries.",
  invalid_calendar: "This isn’t a supported iCalendar 2.0 export. Choose the original .ics file.",
};
const DEGREE_WORKS_ERRORS = {
  missing_credit_fields: "Hayzen needs both labeled figures. Paste the two lines from one block.",
  choose_one_block: "More than one figure has the same label. Preview one block at a time.",
  too_large: "Paste just the credit lines from the block you want to review.",
};
const FIELD =
  "block w-full min-w-0 rounded-md border border-border/70 bg-background/25 text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function dateLabel({ start, end }: BannerScheduleEntry): string {
  if (!start.time) return `${start.date} · All day`;
  const from = `${start.date} · ${start.time}`;
  if (!end?.time) return `${from} ${start.timeZone}`;
  if (end.date === start.date && end.timeZone === start.timeZone)
    return `${from}–${end.time} ${start.timeZone}`;
  return `${from} ${start.timeZone} to ${end.date} · ${end.time} ${end.timeZone}`;
}

function BannerPreview() {
  const timezone = useHayzen().settings?.timezone ?? "America/Toronto";
  const [result, setResult] = useState<ReturnType<typeof previewBannerScheduleExport>>();

  async function preview(file: File) {
    setResult(
      file.size > BANNER_EXPORT_MAX_BYTES
        ? { status: "too_large" }
        : previewBannerScheduleExport(await file.text().catch(() => ""), timezone),
    );
  }

  return (
    <section className="min-w-0 space-y-3">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <CalendarDays size={15} aria-hidden="true" /> Banner 9 schedule
      </h3>
      <p className="text-xs leading-relaxed text-muted-foreground">
        In View Registration Information, save the emailed .ics attachment if your school offers it.
        Times without a zone use {timezone}.
      </p>
      <input
        type="file"
        accept=".ics,text/calendar"
        aria-label="Banner .ics file"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void preview(file);
        }}
        className={`${FIELD} truncate text-muted-foreground file:mr-3 file:cursor-pointer file:border-0 file:bg-muted/60 file:px-3 file:py-2 file:font-medium file:text-foreground`}
      />
      <div aria-live="polite" className="space-y-2 text-xs text-muted-foreground">
        {result && result.status !== "ok" && <p>{BANNER_ERRORS[result.status]}</p>}
        {result?.status === "ok" && (
          <>
            <p>
              {result.entries.length === 0
                ? "No readable events."
                : `${result.entries.length} calendar ${result.entries.length === 1 ? "entry" : "entries"}.`}
              {result.skipped > 0 &&
                ` ${result.skipped} skipped (unreadable, canceled or duplicate).`}
              {result.entries.length > SHOWN && ` Showing the first ${SHOWN}.`}
            </p>
            {result.entries.length > 0 && (
              <ul className="max-h-72 divide-y divide-border/50 overflow-auto rounded-md border border-border/60">
                {result.entries.slice(0, SHOWN).map((entry, index) => (
                  <li key={index} className="space-y-0.5 px-3 py-2.5">
                    <p dir="auto" className="break-words font-medium text-foreground">
                      {entry.title}
                    </p>
                    <p className="tabular-nums">
                      {KIND_PREFIX[entry.kind]}
                      {dateLabel(entry)}
                    </p>
                    {entry.location && (
                      <p dir="auto" className="break-words">
                        {entry.location}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {result.entries.some((entry) => entry.kind === "series") && (
              <p>Recurring entries are shown once. Check Banner for the complete schedule.</p>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function DegreeWorksPreview() {
  const text = useRef<HTMLTextAreaElement>(null);
  const [result, setResult] = useState<ReturnType<typeof previewDegreeWorksCredits>>();

  return (
    <section className="min-w-0 space-y-3">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <FileText size={15} aria-hidden="true" /> Degree Works credit summary
      </h3>
      <p className="text-xs leading-relaxed text-muted-foreground">
        In Student View, choose Print. Copy “Credits required” and “Credits applied” from one block,
        plus “Catalog year” if shown. Skip your name and student number.
      </p>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!text.current) return;
          setResult(previewDegreeWorksCredits(text.current.value));
          text.current.value = "";
        }}
      >
        <textarea
          ref={text}
          required
          rows={3}
          spellCheck={false}
          autoComplete="off"
          aria-label="Degree Works worksheet text"
          placeholder={"Credits required: …\nCredits applied: …\nCatalog year: …"}
          className={`${FIELD} resize-y px-3 py-2.5 font-mono placeholder:text-muted-foreground`}
        />
        <Button size="sm" type="submit" variant="outline">
          Preview credits
        </Button>
      </form>
      <div aria-live="polite" className="space-y-2 text-xs text-muted-foreground">
        {result && result.status !== "ok" && <p>{DEGREE_WORKS_ERRORS[result.status]}</p>}
        {result?.status === "ok" && (
          <>
            <dl className="grid grid-cols-2 gap-3 rounded-md border border-border/60 px-3 py-2.5">
              {(
                [
                  ["Credits required", result.creditsRequired],
                  ["Credits applied", result.creditsApplied],
                  ["Catalog year", result.catalogYear],
                ] as const
              ).map(
                ([label, value]) =>
                  value !== undefined && (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd className="mt-0.5 text-base font-medium text-foreground tabular-nums">
                        {value}
                      </dd>
                    </div>
                  ),
              )}
            </dl>
            <p>
              Applied credits can include classes you’re taking now. This is not a graduation check.
            </p>
          </>
        )}
      </div>
    </section>
  );
}

/** Reads user-chosen exports in memory only; closing the panel unmounts and discards them. */
export function CampusExportPreview() {
  const [open, setOpen] = useState(false);
  return (
    <details
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group rounded-xl border border-border/60 bg-card/40 shadow-xs/5"
    >
      <summary className="flex cursor-pointer list-none items-start gap-3 rounded-xl px-4 py-3 focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <FolderInput
          size={17}
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">Preview campus exports</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            Banner 9 schedules and Degree Works credit summaries. Nothing is saved or sent.
          </span>
        </span>
        <ChevronRight
          size={15}
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-muted-foreground group-open:rotate-90"
        />
      </summary>
      {open && (
        <div className="grid gap-5 border-t border-border/60 p-4 md:grid-cols-2">
          <BannerPreview />
          <DegreeWorksPreview />
        </div>
      )}
    </details>
  );
}
