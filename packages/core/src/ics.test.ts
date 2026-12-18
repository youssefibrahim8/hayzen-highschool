import { describe, expect, it } from "vitest";
import type { AssessmentId, CourseId, MeetingId, SemesterView } from "@hayzen/contracts";
import { createDemoSemester } from "./demo.js";
import { buildSemesterIcs, icsEscape, icsEventCount, icsFold, icsTimezone } from "./ics.js";

const NOW = new Date("2026-09-14T14:00:00Z");

function unfold(ics: string): string[] {
  return ics.replace(/\r\n /g, "").split("\r\n");
}

describe("icsEscape / icsFold", () => {
  it("escapes the RFC 5545 special characters", () => {
    expect(icsEscape(String.raw`a,b;c\d` + "\ne")).toBe(String.raw`a\,b\;c\\d\ne`);
  });

  it("folds long lines at 75 octets without splitting characters", () => {
    const line = `SUMMARY:${"é".repeat(60)}`;
    const folded = icsFold(line);
    const parts = folded.split("\r\n");
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(new TextEncoder().encode(p).length).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, "")).toBe(line);
  });
});

describe("buildSemesterIcs", () => {
  const base: SemesterView = {
    ...createDemoSemester(NOW),
    courses: [
      {
        id: "c1" as CourseId,
        code: "COMP 1405",
        name: "Intro, to CS",
        color: "denim",
        term: "Fall 2026",
        universityId: "carleton",
      },
    ],
    meetings: [
      {
        id: "m1" as MeetingId,
        courseId: "c1" as CourseId,
        kind: "Lecture",
        day: "Wed",
        startTime: "10:05",
        endTime: "11:25",
        location: "SA 302",
        startDate: "2026-09-08",
        endDate: "2026-12-09",
      },
    ],
    exams: [],
    assessments: [
      {
        id: "a1" as AssessmentId,
        courseId: "c1" as CourseId,
        title: "Assignment 1",
        kind: "Assignment",
        due: {
          instant: "2026-09-25T03:59:00.000Z",
          date: "2026-09-24",
          tz: "America/Toronto",
          dateOnly: false,
        },
        weight: 5,
        score: null,
        state: "upcoming",
        sourceIds: [],
      },
      {
        id: "a2" as AssessmentId,
        courseId: "c1" as CourseId,
        title: "Done already",
        kind: "Assignment",
        due: { date: "2026-09-30", tz: "America/Toronto", dateOnly: true },
        weight: 5,
        score: null,
        state: "submitted",
        sourceIds: [],
      },
    ],
  };

  it("writes a weekly class on its first real day, until the term ends", () => {
    const lines = unfold(buildSemesterIcs(base, { now: NOW, tz: "America/Toronto" }));
    expect(lines).toContain("UID:m1@hayzen");
    expect(lines).toContain("DTSTART;TZID=America/Toronto:20260909T100500");
    expect(lines).toContain("DTEND;TZID=America/Toronto:20260909T112500");
    // 23:59:59 on Dec 9 in Toronto is 04:59:59Z on Dec 10.
    expect(lines).toContain("RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261210T045959Z");
    expect(lines).toContain("SUMMARY:COMP 1405 Lecture");
    expect(lines).toContain(String.raw`DESCRIPTION:Intro\, to CS`);
  });

  it("includes open deadlines only, with a reminder the day before", () => {
    const ics = buildSemesterIcs(base, { now: NOW, tz: "America/Toronto" });
    const lines = unfold(ics);
    expect(lines).toContain("SUMMARY:COMP 1405: Assignment 1 (5%)");
    expect(lines).toContain("DTSTART:20260925T035900Z");
    expect(lines).toContain("TRIGGER:-P1D");
    expect(ics).not.toContain("Done already");
  });

  it("is a well-formed calendar with CRLF line endings and is deterministic", () => {
    const a = buildSemesterIcs(base, { now: NOW });
    const b = buildSemesterIcs(base, { now: NOW });
    expect(a).toBe(b);
    expect(a.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(a.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(a.split("BEGIN:VEVENT").length).toBe(a.split("END:VEVENT").length);
    expect(/[^\r]\n/.test(a)).toBe(false);
  });

  it("never lets a URL or ID start a new calendar line", () => {
    const evil =
      "https://brightspace.example.ca/x\r\nBEGIN:VEVENT\r\nUID:evil\r\nSUMMARY:Pwned\r\nEND:VEVENT";
    const ics = buildSemesterIcs(
      {
        ...base,
        meetings: [],
        assessments: [
          { ...base.assessments[0]!, id: "a1\r\nSUMMARY:Injected" as AssessmentId, url: evil },
        ],
      },
      { now: NOW },
    );
    expect(icsEventCount(ics)).toBe(1);
    expect(unfold(ics)).not.toContain("UID:evil");
    expect(unfold(ics)).not.toContain("SUMMARY:Injected@hayzen");
    expect(unfold(ics)).not.toContain("SUMMARY:Pwned");
  });

  it("can leave out a kind of event", () => {
    const ics = buildSemesterIcs(base, { now: NOW, include: { classes: false } });
    expect(ics).not.toContain("UID:m1@hayzen");
    expect(ics).toContain("UID:a1@hayzen");
  });
});

describe("24-hour clock", () => {
  it("formats class times and due labels either way", async () => {
    const { formatClock, formatDueLabel } = await import("./time.js");
    expect(formatClock("14:05" as never)).toBe("2:05 PM");
    expect(formatClock("14:05" as never, false)).toBe("14:05");
    expect(formatClock("09:30" as never, false)).toBe("09:30");
    const due = {
      instant: "2026-09-25T03:59:00.000Z",
      date: "2026-09-24",
      tz: "America/Toronto",
      dateOnly: false,
    } as const;
    expect(formatDueLabel(due, NOW, "America/Toronto", { hour12: false })).toMatch(/23:59$/);
    expect(formatDueLabel(due, NOW, "America/Toronto")).toMatch(/11:59/);
  });
});

describe("RFC 5545 details", () => {
  const exam = {
    id: "exam_202630_31234_2026-12-10" as never,
    courseId: "c1" as CourseId,
    courseCode: "COMP 1405",
    title: "Final",
    termCode: "202630",
    crn: "31234",
    examType: "Final" as const,
    date: "2026-12-10",
    startTime: "09:00",
    endTime: "12:00",
    location: "Fieldhouse",
    delivery: "in_person" as const,
    alternate: false,
    sourceIds: [],
  };
  const sem = (over: Partial<SemesterView> = {}): SemesterView => ({
    ...createDemoSemester(NOW),
    courses: [
      {
        id: "c1" as CourseId,
        code: "COMP 1405",
        name: "Intro",
        color: "denim",
        term: "Fall 2026",
        universityId: "carleton",
      },
    ],
    meetings: [
      {
        id: "m1" as MeetingId,
        courseId: "c1" as CourseId,
        kind: "Lecture",
        day: "Wed",
        startTime: "10:05",
        endTime: "11:25",
        startDate: "2026-09-08",
        endDate: "2026-12-09",
      },
    ],
    exams: [exam],
    assessments: [],
    tasks: [],
    ...over,
  });

  it("defines a VTIMEZONE for the TZID it uses, with Toronto's real 2026 transitions", () => {
    const lines = unfold(buildSemesterIcs(sem(), { now: NOW, tz: "America/Toronto" }));
    const tzBlock = lines
      .slice(lines.indexOf("BEGIN:VTIMEZONE"), lines.indexOf("END:VTIMEZONE") + 1)
      .join("\n");
    expect(tzBlock).toContain("TZID:America/Toronto");
    expect(tzBlock).toContain(
      "BEGIN:DAYLIGHT\nDTSTART:20260308T020000\nTZOFFSETFROM:-0500\nTZOFFSETTO:-0400\nEND:DAYLIGHT",
    );
    expect(tzBlock).toContain(
      "BEGIN:STANDARD\nDTSTART:20261101T020000\nTZOFFSETFROM:-0400\nTZOFFSETTO:-0500\nEND:STANDARD",
    );
    expect(lines.indexOf("BEGIN:VTIMEZONE")).toBeLessThan(lines.indexOf("BEGIN:VEVENT"));
  });

  it("handles zones without DST and half-hour offsets", () => {
    const kolkata = icsTimezone("Asia/Kolkata", 2026, 2026);
    expect(kolkata).toEqual([
      "BEGIN:VTIMEZONE",
      "TZID:Asia/Kolkata",
      "BEGIN:STANDARD",
      "DTSTART:20260101T053000",
      "TZOFFSETFROM:+0530",
      "TZOFFSETTO:+0530",
      "END:STANDARD",
      "END:VTIMEZONE",
    ]);
  });

  it("gives an exam the same UID when its date moves, so a re-import moves it", () => {
    const a = unfold(buildSemesterIcs(sem(), { now: NOW }));
    const moved = { ...exam, id: "exam_202630_31234_2026-12-12" as never, date: "2026-12-12" };
    const b = unfold(
      buildSemesterIcs(sem({ exams: [moved] }), { now: new Date(NOW.getTime() + 86_400_000) }),
    );
    const uid = (ls: string[]) => ls.filter((l) => l.startsWith("UID:exam"));
    expect(uid(a)).toEqual(["UID:exam-202630-31234-final@hayzen"]);
    expect(uid(b)).toEqual(uid(a));
    expect(b).toContain("DTSTART;TZID=America/Toronto:20261212T090000");
    // A later export carries a higher SEQUENCE so clients treat it as the newer revision.
    const seq = (ls: string[]) => Number(ls.find((l) => l.startsWith("SEQUENCE:"))?.slice(9));
    expect(seq(b)).toBeGreaterThan(seq(a));
  });

  it("writes a timed deadline as a UTC moment with no DTEND, and links the LMS item", () => {
    const lines = unfold(
      buildSemesterIcs(
        sem({
          exams: [],
          meetings: [],
          assessments: [
            {
              id: "a9" as AssessmentId,
              courseId: "c1" as CourseId,
              title: "Lab 2",
              kind: "Lab",
              due: {
                instant: "2026-09-25T03:59:00.000Z",
                date: "2026-09-24",
                tz: "America/Toronto",
                dateOnly: false,
              },
              url: "https://brightspace.example.ca/d2l/lms/dropbox/user/folder_submit_files.d2l?db=1&ou=2",
              weight: null,
              score: null,
              state: "upcoming",
              sourceIds: [],
            },
          ],
        }),
        { now: NOW },
      ),
    );
    const start = lines.indexOf("UID:a9@hayzen");
    const event = lines.slice(start, lines.indexOf("END:VEVENT", start));
    expect(event).toContain("DTSTART:20260925T035900Z");
    expect(event.some((l) => l.startsWith("DTEND"))).toBe(false);
    expect(event).toContain(
      "URL:https://brightspace.example.ca/d2l/lms/dropbox/user/folder_submit_files.d2l?db=1&ou=2",
    );
    // No TZID-based events, so no VTIMEZONE is needed.
    expect(lines).not.toContain("BEGIN:VTIMEZONE");
  });

  it("leaves out work the LMS recorded as handed in", () => {
    const ics = buildSemesterIcs(
      sem({
        assessments: [
          {
            id: "a8" as AssessmentId,
            courseId: "c1" as CourseId,
            title: "Handed in",
            kind: "Assignment",
            due: { date: "2026-09-30", tz: "America/Toronto", dateOnly: true },
            submissionTracked: true,
            submittedAt: "2026-09-29T12:00:00.000Z",
            weight: 5,
            score: null,
            state: "upcoming",
            sourceIds: [],
          },
        ],
      }),
      { now: NOW },
    );
    expect(ics).not.toContain("Handed in");
  });

  it("keeps every physical line within 75 octets and strips control characters", () => {
    const long = sem({
      courses: [
        {
          id: "c1" as CourseId,
          code: "COMP 1405",
          name: `Ünïcödé ${"long name ".repeat(20)}\u0007bell`,
          color: "denim",
          term: "Fall 2026",
          universityId: "carleton",
        },
      ],
    });
    const ics = buildSemesterIcs(long, { now: NOW });
    for (const line of ics.split("\r\n"))
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(ics).not.toContain("\u0007");
    expect(icsEscape("a\rb")).toBe(String.raw`a\nb`);
    expect(icsEventCount(ics)).toBe(2);
  });
});
