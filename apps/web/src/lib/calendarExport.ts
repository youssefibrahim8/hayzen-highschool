import { useCallback, useRef, useState } from "react";
import { downloadText } from "~/lib/download";
import { toast } from "~/lib/toast";
import { errorMessage } from "~/rpc/client";
import { useHayzen } from "~/state/store";

/**
 * Downloads the semester as an RFC 5545 .ics file via `calendar.exportIcs` (works in both the
 * desktop app and the offline preview): weekly classes, upcoming exams and open deadlines.
 * Re-importing updates the same events (stable UIDs + SEQUENCE) instead of duplicating them.
 */
export function useCalendarExport(): {
  readonly exportCalendar: (() => void) | null;
  readonly exporting: boolean;
} {
  const { semester, transport } = useHayzen();
  const [exporting, setExporting] = useState(false);
  const inFlight = useRef(false);

  const run = useCallback(() => {
    if (!semester || inFlight.current) return;
    inFlight.current = true;
    setExporting(true);
    void transport
      .call("calendar.exportIcs")
      .then((file) => {
        if (file.eventCount === 0) {
          toast({ message: "No upcoming classes, exams or open deadlines to export." });
          return;
        }
        downloadText(file.filename, file.ics, "text/calendar;charset=utf-8");
        const count = `${file.eventCount} ${file.eventCount === 1 ? "event" : "events"}`;
        toast({
          message: `${count} saved (${file.filename}). Import it in Google Calendar (Settings → Import & export), Apple Calendar or Outlook.`,
        });
      })
      .catch((err) => {
        toast({ message: errorMessage(err), tone: "error" });
      })
      .finally(() => {
        inFlight.current = false;
        setExporting(false);
      });
  }, [semester, transport]);

  const hasAnything = Boolean(
    semester &&
    (semester.meetings.length > 0 ||
      (semester.exams ?? []).length > 0 ||
      semester.assessments.some(
        (a) =>
          a.due &&
          a.score === null &&
          !a.submittedAt &&
          (a.state === "upcoming" || a.state === "missing"),
      )),
  );
  return { exportCalendar: hasAnything ? run : null, exporting };
}

/** Null while there is nothing to put on a calendar. */
export function useCalendarExportOptional(): (() => void) | null {
  return useCalendarExport().exportCalendar;
}
