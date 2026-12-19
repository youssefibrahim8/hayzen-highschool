import { describe, expect, it } from "vitest";
import {
  BANNER_EXPORT_MAX_BYTES,
  DEGREE_WORKS_EXCERPT_MAX_LENGTH,
  previewBannerScheduleExport,
  previewDegreeWorksCredits,
} from "./campus-exports.js";

const TZ = "America/Toronto";
const calendar = (...entries: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...entries, "END:VCALENDAR"].join("\r\n");
const event = (...props: string[]) => ["BEGIN:VEVENT", ...props, "END:VEVENT"].join("\r\n");
const basic = ["UID:synthetic-01", "DTSTART:20270111T143000Z", "SUMMARY:Systems seminar"];

describe("Banner exported calendar preview", () => {
  it("reads only selected fields, unfolding lines and stripping escapes and bidi marks", () => {
    const result = previewBannerScheduleExport(
      calendar(
        event(
          ...basic.slice(0, 2),
          "SUMMARY:Systems\u202E seminar\\, with an\\nintentionally",
          "  folded title",
          'LOCATION;ALTREP="https://external.invalid/location":Synthetic building\\; room 4',
          "DESCRIPTION:ignored description marker",
          "ATTACH:https://external.invalid/attachment",
          "ORGANIZER:mailto:staff@example.invalid",
          "ATTENDEE:mailto:student@example.invalid",
          "URL:https://external.invalid/link",
          "DTEND:20270111T153000Z",
          "BEGIN:VALARM",
          "SUMMARY:ignored alarm marker",
          "END:VALARM",
        ),
      ),
      TZ,
    );
    expect(result).toEqual({
      status: "ok",
      skipped: 0,
      entries: [
        {
          title: "Systems seminar, with an intentionally folded title",
          start: {
            date: "2027-01-11",
            time: "14:30",
            timeZone: "UTC",
            instant: "2027-01-11T14:30:00.000Z",
          },
          end: {
            date: "2027-01-11",
            time: "15:30",
            timeZone: "UTC",
            instant: "2027-01-11T15:30:00.000Z",
          },
          location: "Synthetic building; room 4",
          kind: "single",
        },
      ],
    });
  });

  it("preserves floating times and IANA time zones without guessing unsupported zones", () => {
    const events = [
      event("UID:floating", "DTSTART:20270704T100000", "SUMMARY:Floating"),
      event("UID:explicit", 'DTSTART;TZID="America/Vancouver":20270704T090000', "SUMMARY:Explicit"),
      event("UID:unknown", "DTSTART;TZID=Unknown/Zone:20270111T100000", "SUMMARY:Skip"),
      event("UID:gap", "DTSTART;TZID=America/Toronto:20270314T023000", "SUMMARY:Skip DST gap"),
    ];
    expect(previewBannerScheduleExport(calendar(...events), TZ)).toMatchObject({
      status: "ok",
      skipped: 2,
      entries: [
        {
          title: "Floating",
          start: { time: "10:00", timeZone: TZ, instant: "2027-07-04T14:00:00.000Z" },
        },
        {
          title: "Explicit",
          start: {
            time: "09:00",
            timeZone: "America/Vancouver",
            instant: "2027-07-04T16:00:00.000Z",
          },
        },
      ],
    });
  });

  it("keeps all-day entries, series roots and exceptions distinct without inventing occurrences", () => {
    const result = previewBannerScheduleExport(
      calendar(
        event(...basic, "RRULE:FREQ=WEEKLY;COUNT=12", "EXDATE:20270118T143000Z"),
        event(
          "UID:synthetic-01",
          "RECURRENCE-ID:20270125T143000Z",
          "DTSTART:20270126T143000Z",
          "SUMMARY:Moved session",
        ),
        event(
          "UID:day",
          "DTSTART;VALUE=DATE:20270110",
          "DTEND;VALUE=DATE:20270111",
          "SUMMARY:All day",
        ),
      ),
      TZ,
    );
    expect(result).toMatchObject({
      status: "ok",
      skipped: 0,
      entries: [
        {
          title: "All day",
          kind: "single",
          start: { date: "2027-01-10" },
          end: { date: "2027-01-11" },
        },
        { title: "Systems seminar", kind: "series" },
        { title: "Moved session", kind: "exception" },
      ],
    });
  });

  it("skips cancelled, duplicate, impossible, ambiguous, and reversed dates", () => {
    const valid = event(...basic);
    expect(
      previewBannerScheduleExport(
        calendar(
          valid,
          valid,
          event(...basic, "STATUS:CANCELLED"),
          event("UID:impossible", "SUMMARY:Skip", "DTSTART:20270230T100000Z"),
          event("UID:value-incorrect", "SUMMARY:Skip", "DTSTART;VALUE=DATE:20270228T100000Z"),
          event(
            "UID:ambiguous",
            "SUMMARY:Skip",
            "DTSTART:20270228T100000Z",
            "DTSTART:20270228T120000Z",
          ),
          event(
            "UID:reverse",
            "SUMMARY:Skip",
            "DTSTART:20270111T100000Z",
            "DTEND:20270111T095900Z",
          ),
        ),
        TZ,
      ),
    ).toMatchObject({ status: "ok", skipped: 6, entries: [{ title: "Systems seminar" }] });
  });

  it("rejects malformed, cancellation and oversized input", () => {
    for (const bad of [
      "not a calendar",
      "BEGIN:VCALENDAR\nVERSION:2.0",
      calendar("BEGIN:VEVENT"),
      calendar("METHOD:CANCEL", event(...basic)),
      `${calendar()}\n${calendar()}`,
    ])
      expect(previewBannerScheduleExport(bad, TZ)).toEqual({ status: "invalid_calendar" });
    expect(previewBannerScheduleExport("é".repeat(BANNER_EXPORT_MAX_BYTES / 2 + 1), TZ)).toEqual({
      status: "too_large",
    });
    expect(
      previewBannerScheduleExport(calendar(...Array.from({ length: 513 }, () => event())), TZ),
    ).toEqual({ status: "too_large" });
  });
});

describe("Degree Works published credit preview", () => {
  it("reads a single block from normal copied text without returning the worksheet contents", () => {
    expect(
      previewDegreeWorksCredits(`
      Student Name: completely synthetic marker
      Student ID: not-real
      Degree in Fictional Systems
      Credits required: 120.5   Credits applied: 87.25
      Catalog Year: 2025–26
      Still needed: 3 classes in SYN 201 or SYN 211
    `),
    ).toEqual({
      status: "ok",
      creditsRequired: 120.5,
      creditsApplied: 87.25,
      catalogYear: "2025–26",
    });
  });

  it("supports wrapped required figures and keeps applied credits exactly as printed", () => {
    expect(
      previewDegreeWorksCredits(
        "Credits required:\r\n60  Credits applied: 72\nCatalog Year: not-a-year",
      ),
    ).toEqual({
      status: "ok",
      creditsRequired: 60,
      creditsApplied: 72,
    });
    expect(previewDegreeWorksCredits("Credits required: 6\nCredits applied: 0")).toEqual({
      status: "ok",
      creditsRequired: 6,
      creditsApplied: 0,
    });
  });

  it("refuses ambiguous blocks and missing or invalid values instead of guessing progress", () => {
    expect(
      previewDegreeWorksCredits(
        "Credits required: 120 Credits applied: 30 Credits required: 4 Credits applied: 3",
      ),
    ).toEqual({ status: "choose_one_block" });
    for (const fragment of [
      "Credits applied: 4",
      "Credits required: 0 Credits applied: 3",
      "Credits required: 6 Credits applied: -2",
      "Credits required: 4 Credits applied: 2e3",
    ]) {
      expect(previewDegreeWorksCredits(fragment)).toEqual({ status: "missing_credit_fields" });
    }
    expect(previewDegreeWorksCredits("x".repeat(DEGREE_WORKS_EXCERPT_MAX_LENGTH + 1))).toEqual({
      status: "too_large",
    });
  });
});
