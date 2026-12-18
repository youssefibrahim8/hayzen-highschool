import type {
  Announcement,
  AnnouncementId,
  Assessment,
  AssessmentId,
  CourseId,
} from "@hayzen/contracts";
import { describe, expect, it } from "vitest";
import {
  brightspaceAnnouncementsUrl,
  brightspaceDropboxUrl,
  brightspaceQuizzesListUrl,
  createCompletionLookup,
  describeAvailabilityWindow,
  isSubmittedLate,
  MAX_ANNOUNCEMENT_BODY_CHARS,
  MAX_ANNOUNCEMENTS_PER_COURSE,
  mergeSyncedAssessment,
  parseBrightspaceAnnouncements,
  parseBrightspaceInstructors,
  parseBrightspaceMyItems,
  parseBrightspaceUpdates,
  sameOriginNextPath,
  selectRecentAnnouncements,
} from "./lms-activity.js";

describe("Brightspace Work To Do completion", () => {
  const page = {
    Objects: [
      {
        OrgUnitId: "500",
        ItemId: 9001,
        ActivityType: 3,
        ItemName: "Lab 1  Report",
        DueDate: "2026-09-22T18:30:00.000Z",
        DateCompleted: "2026-09-21T20:00:00.000Z",
        IsExempt: false,
      },
      {
        OrgUnitId: "500",
        ItemId: 9002,
        ActivityType: 4,
        ItemName: "Quiz 1",
        DueDate: "2026-09-29T03:59:59.000Z",
        DateCompleted: null,
        IsExempt: false,
      },
      {
        OrgUnitId: "500",
        ItemId: 9003,
        ActivityType: 1,
        ItemName: "Week 1 notes",
        DueDate: null,
        DateCompleted: null,
      },
      {
        OrgUnitId: "500",
        ItemId: 9004,
        ActivityType: 3,
        ItemName: "Reflection",
        DueDate: "2026-10-01T03:59:00.000Z",
        DateCompleted: "2026-09-30T01:00:00.000Z",
      },
      {
        OrgUnitId: "500",
        ItemId: 9005,
        ActivityType: 3,
        ItemName: "Reflection",
        DueDate: "2026-11-01T03:59:00.000Z",
        DateCompleted: null,
      },
      {
        OrgUnitId: "501",
        ItemId: 9006,
        ActivityType: 3,
        ItemName: "Lab 1 Report",
        DueDate: null,
        DateCompleted: null,
        IsExempt: true,
      },
    ],
    Next: "https://lms.example.edu/d2l/api/le/1.100/content/myItems/?bookmark=abc",
  };

  it("keeps only dropboxes and quizzes, with completion dates", () => {
    const parsed = parseBrightspaceMyItems(page);
    expect(parsed.items.map((i) => [i.activity, i.name, i.completedAt ?? null])).toEqual([
      ["dropbox", "Lab 1  Report", "2026-09-21T20:00:00.000Z"],
      ["quiz", "Quiz 1", null],
      ["dropbox", "Reflection", "2026-09-30T01:00:00.000Z"],
      ["dropbox", "Reflection", null],
      ["dropbox", "Lab 1 Report", null],
    ]);
    expect(parsed.next).toContain("bookmark=abc");
    expect(parseBrightspaceMyItems({ nope: true }).items).toEqual([]);
  });

  it("matches by course, kind and name, using the due date only to split duplicates", () => {
    const lookup = createCompletionLookup(parseBrightspaceMyItems(page).items);
    expect(lookup.find("500", "dropbox", "lab 1 report")?.completedAt).toBe(
      "2026-09-21T20:00:00.000Z",
    );
    expect(lookup.find("500", "quiz", "Lab 1 Report")).toBeUndefined();
    expect(lookup.find("501", "dropbox", "Lab 1 Report")?.exempt).toBe(true);
    expect(lookup.find("500", "dropbox", "Reflection")).toBeUndefined();
    expect(
      lookup.find("500", "dropbox", "Reflection", "2026-11-01T03:59:00Z")?.completedAt,
    ).toBeUndefined();
    expect(
      lookup.find("500", "dropbox", "Reflection", "2026-10-01T03:59:00.000Z")?.completedAt,
    ).toBe("2026-09-30T01:00:00.000Z");
  });

  it("follows Next links only on the LMS origin", () => {
    expect(sameOriginNextPath(page.Next, "https://lms.example.edu")).toBe(
      "/d2l/api/le/1.100/content/myItems/?bookmark=abc",
    );
    expect(
      sameOriginNextPath("/d2l/api/le/1.100/content/myItems/?b=1", "https://lms.example.edu"),
    ).toBe("/d2l/api/le/1.100/content/myItems/?b=1");
    expect(
      sameOriginNextPath("https://evil.example.com/d2l/api/x", "https://lms.example.edu"),
    ).toBeNull();
  });
});

describe("Brightspace course extras", () => {
  it("reads unread feedback, discussion, and unattempted quiz counts", () => {
    expect(
      parseBrightspaceUpdates({
        UnreadAssignmentFeedback: 4,
        UnreadDiscussions: 8,
        UnattemptedQuizzes: 2,
      }),
    ).toEqual({
      unreadFeedback: 4,
      unreadDiscussions: 8,
      unattemptedQuizzes: 2,
    });
    expect(parseBrightspaceUpdates({ UnreadAssignmentFeedback: -1 })).toEqual({
      unreadFeedback: 0,
      unreadDiscussions: 0,
      unattemptedQuizzes: 0,
    });
    expect(parseBrightspaceUpdates({ UnattemptedQuizzes: 3 })).toEqual({
      unreadFeedback: 0,
      unreadDiscussions: 0,
      unattemptedQuizzes: 3,
    });
    expect(parseBrightspaceUpdates(null)).toBeNull();
  });

  it("keeps instructors and drops every other role", () => {
    const rows = [
      { RoleId: 109, DisplayName: "Ada Example", Email: "ada@example.edu" },
      { RoleId: 110, DisplayName: "A Classmate", Email: "classmate@example.edu" },
      { RoleId: 109, FirstName: "Alan", LastName: "Sample", Email: "not-an-email" },
    ];
    expect(parseBrightspaceInstructors({ Objects: rows }, [109])).toEqual({
      instructor: "Ada Example, Alan Sample",
      email: "ada@example.edu",
    });
    expect(parseBrightspaceInstructors({ Objects: rows }, [])).toEqual({});
  });

  it("links open dropboxes to their submit page and closed ones to the list", () => {
    expect(brightspaceDropboxUrl("https://lms.example.edu", "500", "77", true)).toBe(
      "https://lms.example.edu/d2l/lms/dropbox/user/folder_submit_files.d2l?db=77&ou=500",
    );
    expect(brightspaceDropboxUrl("https://lms.example.edu", "500", "77", false)).toBe(
      "https://lms.example.edu/d2l/lms/dropbox/user/folders_list.d2l?ou=500",
    );
    expect(brightspaceQuizzesListUrl("https://lms.example.edu", "500")).toBe(
      "https://lms.example.edu/d2l/lms/quizzing/user/quizzes_list.d2l?ou=500",
    );
    expect(brightspaceAnnouncementsUrl("https://lms.example.edu", "500")).toBe(
      "https://lms.example.edu/d2l/lms/news/main.d2l?ou=500",
    );
    expect(brightspaceAnnouncementsUrl("javascript:alert(1)", "500")).toBeUndefined();
  });
});

describe("parseBrightspaceAnnouncements", () => {
  const courseId = "course_bs_500" as CourseId;
  const observedAt = "2026-10-15T16:00:00.000Z";

  it("strips HTML, drops hidden/draft items, caps body length, and ignores author/classmate fields", () => {
    const longBody = `<p>Welcome to <strong>Week 6</strong>!<script>alert(1)</script></p><p>${"Details ".repeat(260)}</p>`;
    const parsed = parseBrightspaceAnnouncements(
      [
        {
          Id: 401,
          Title: "Lab 3 <em>rescheduled</em>",
          Body: { Html: longBody, Text: "" },
          StartDate: "2026-10-14T14:00:00Z",
          CreatedDate: "2026-10-13T10:00:00Z",
          AuthorId: 99911,
          CreatedBy: "classmate@example.edu",
          IsHidden: false,
          IsPublished: true,
        },
        {
          Id: 402,
          Title: "Hidden draft",
          Body: { Text: "Should not appear" },
          IsHidden: true,
          IsPublished: true,
        },
        {
          Id: 403,
          Title: "Unpublished notice",
          Body: { Text: "Should not appear" },
          IsPublished: false,
        },
        {
          Id: 404,
          Title: "Midterm review sheet",
          Body: { Text: "Check x < 5 && y > 2 on page 3.\r\n\r\n\r\nBring a pencil." },
          CreatedDate: "2026-10-15T12:00:00Z",
        },
      ],
      { courseId, orgId: "500", origin: "https://lms.example.edu", observedAt },
    );

    expect(parsed).toHaveLength(2);
    // Newest first (Oct 15 before Oct 14)
    expect(parsed[0]!.announcement.externalId).toBe("500:news:404");
    expect(parsed[0]!.announcement.body).toBe("Check x < 5 && y > 2 on page 3.\n\nBring a pencil.");
    expect(parsed[0]!.announcement.postedAt).toBe("2026-10-15T12:00:00.000Z");

    const ann = parsed[1]!.announcement;
    expect(ann.title).toBe("Lab 3 rescheduled");
    expect(ann.body).not.toContain("<script>");
    expect(ann.body).not.toContain("alert(1)");
    expect(ann.body.length).toBeLessThanOrEqual(MAX_ANNOUNCEMENT_BODY_CHARS);
    expect(ann.body.endsWith("…")).toBe(true);
    expect(ann.postedAt).toBe("2026-10-14T14:00:00.000Z");
    expect(ann.url).toBe("https://lms.example.edu/d2l/lms/news/main.d2l?ou=500");
    expect(ann.sourceId).toBe("src_bs_500_ann_401");
    expect(JSON.stringify(ann)).not.toContain("classmate@example.edu");
    expect(JSON.stringify(ann)).not.toContain("99911");
  });

  it("caps announcement count per course to MAX_ANNOUNCEMENTS_PER_COURSE", () => {
    const raw = Array.from({ length: MAX_ANNOUNCEMENTS_PER_COURSE + 10 }, (_, idx) => ({
      Id: idx + 1,
      Title: `Notice ${idx + 1}`,
      Body: { Text: `Body ${idx + 1}` },
      StartDate: new Date(Date.UTC(2026, 9, 1, idx)).toISOString(),
    }));
    const parsed = parseBrightspaceAnnouncements(raw, {
      courseId,
      orgId: "500",
      origin: "https://lms.example.edu",
      observedAt,
    });
    expect(parsed).toHaveLength(MAX_ANNOUNCEMENTS_PER_COURSE);
    expect(parsed[0]!.announcement.title).toBe(`Notice ${MAX_ANNOUNCEMENTS_PER_COURSE + 10}`);
  });

  it("selects recent non-dismissed announcements within the last 7 days", () => {
    const now = new Date("2026-10-15T18:00:00.000Z");
    const list: Announcement[] = [
      {
        id: "ann_1" as AnnouncementId,
        courseId,
        title: "Old",
        body: "",
        postedAt: "2026-10-01T12:00:00.000Z",
        externalId: "500:news:1",
      },
      {
        id: "ann_2" as AnnouncementId,
        courseId,
        title: "Dismissed",
        body: "",
        postedAt: "2026-10-14T12:00:00.000Z",
        externalId: "500:news:2",
        dismissed: true,
      },
      {
        id: "ann_3" as AnnouncementId,
        courseId,
        title: "Recent A",
        body: "",
        postedAt: "2026-10-12T12:00:00.000Z",
        externalId: "500:news:3",
      },
      {
        id: "ann_4" as AnnouncementId,
        courseId,
        title: "Recent B",
        body: "",
        postedAt: "2026-10-15T10:00:00.000Z",
        externalId: "500:news:4",
      },
    ];
    expect(selectRecentAnnouncements(list, now).map((a) => a.title)).toEqual([
      "Recent B",
      "Recent A",
    ]);
  });
});

describe("describeAvailabilityWindow", () => {
  const tz = "America/Toronto";
  const now = new Date("2026-10-14T16:00:00.000Z"); // Wed Oct 14, 12:00 PM EDT
  const base = { state: "upcoming" as const, score: null };

  it("shows Opens when availableFrom is in the future", () => {
    const info = describeAvailabilityWindow(
      {
        ...base,
        availableFrom: {
          date: "2026-10-15",
          instant: "2026-10-15T12:00:00.000Z",
          tz,
          dateOnly: false,
        },
        due: { date: "2026-10-16", instant: "2026-10-17T03:59:00.000Z", tz, dateOnly: false },
      },
      now,
      tz,
    );
    expect(info?.kind).toBe("not_open_yet");
    expect(info?.label).toMatch(/^Opens Tomorrow · 8:00/);
  });

  it("shows Late submissions open until when past due but before closesAt", () => {
    const info = describeAvailabilityWindow(
      {
        ...base,
        due: { date: "2026-10-13", instant: "2026-10-14T03:59:00.000Z", tz, dateOnly: false },
        closesAt: { date: "2026-10-16", instant: "2026-10-17T03:59:00.000Z", tz, dateOnly: false },
        submittable: true,
      },
      now,
      tz,
    );
    expect(info?.kind).toBe("late_open");
    expect(info?.label).toMatch(/^Late submissions open until Fri/);
  });

  it("shows Closes when closesAt differs from due and stays silent when identical", () => {
    const distinct = describeAvailabilityWindow(
      {
        ...base,
        due: { date: "2026-10-15", instant: "2026-10-16T03:59:00.000Z", tz, dateOnly: false },
        closesAt: { date: "2026-10-17", instant: "2026-10-18T03:59:00.000Z", tz, dateOnly: false },
        submittable: true,
      },
      now,
      tz,
    );
    expect(distinct?.kind).toBe("open_until");
    expect(distinct?.label).toMatch(/^Closes Sat/);

    const same = describeAvailabilityWindow(
      {
        ...base,
        due: { date: "2026-10-15", instant: "2026-10-16T03:59:00.000Z", tz, dateOnly: false },
        closesAt: { date: "2026-10-15", instant: "2026-10-16T03:59:00.000Z", tz, dateOnly: false },
        submittable: true,
      },
      now,
      tz,
    );
    expect(same).toBeNull();
  });

  it("shows Closed when closed early and stays quiet on finished or redundantly missed items", () => {
    const closedEarly = describeAvailabilityWindow(
      {
        ...base,
        due: { date: "2026-10-16", instant: "2026-10-17T03:59:00.000Z", tz, dateOnly: false },
        submittable: false,
      },
      now,
      tz,
    );
    expect(closedEarly).toEqual({ kind: "closed", label: "Closed" });

    const missedSameClose = describeAvailabilityWindow(
      {
        state: "missed",
        score: null,
        due: { date: "2026-10-10", instant: "2026-10-11T03:59:00.000Z", tz, dateOnly: false },
        closesAt: { date: "2026-10-10", instant: "2026-10-11T03:59:00.000Z", tz, dateOnly: false },
        submittable: false,
      },
      now,
      tz,
    );
    expect(missedSameClose).toBeNull();

    const graded = describeAvailabilityWindow(
      {
        state: "graded",
        score: 90,
        availableFrom: {
          date: "2026-10-20",
          instant: "2026-10-20T12:00:00.000Z",
          tz,
          dateOnly: false,
        },
      },
      now,
      tz,
    );
    expect(graded).toBeNull();
  });
});

describe("mergeSyncedAssessment", () => {
  const base: Assessment = {
    id: "asmt_bs_500_drop_1" as AssessmentId,
    courseId: "course_bs_500" as CourseId,
    title: "Lab 1",
    kind: "Lab",
    weight: null,
    score: null,
    state: "upcoming",
    sourceIds: [],
  };

  it("lets the LMS decide status for tracked items", () => {
    const fresh: Assessment = { ...base, submissionTracked: true };
    expect(mergeSyncedAssessment({ ...base, state: "submitted" }, fresh).state).toBe("upcoming");
    const done: Assessment = {
      ...base,
      submissionTracked: true,
      submittedAt: "2026-09-21T20:00:00.000Z",
      state: "submitted",
    };
    expect(mergeSyncedAssessment(base, done).state).toBe("submitted");
  });

  it("keeps what only the student knows", () => {
    const prev: Assessment = {
      ...base,
      state: "submitted",
      notes: "Handed in on paper",
      weight: 5,
    };
    const merged = mergeSyncedAssessment(prev, base);
    expect(merged).toMatchObject({ state: "submitted", notes: "Handed in on paper", weight: 5 });
    expect(
      mergeSyncedAssessment({ ...base, state: "excused" }, { ...base, submissionTracked: true })
        .state,
    ).toBe("excused");
    expect(mergeSyncedAssessment({ ...base, score: 80, state: "graded" }, base)).toMatchObject({
      score: 80,
      state: "graded",
    });
    expect(
      mergeSyncedAssessment({ ...base, state: "excused" }, { ...base, score: 90, state: "graded" })
        .state,
    ).toBe("graded");

    const openWindow = {
      date: "2026-10-15",
      instant: "2026-10-15T12:00:00.000Z",
      tz: "America/Toronto",
      dateOnly: false,
    } as const;
    const closeWindow = {
      date: "2026-10-17",
      instant: "2026-10-18T03:59:00.000Z",
      tz: "America/Toronto",
      dateOnly: false,
    } as const;
    const withWindows = mergeSyncedAssessment(prev, {
      ...base,
      availableFrom: openWindow,
      closesAt: closeWindow,
      submittable: true,
    });
    expect(withWindows).toMatchObject({
      state: "submitted",
      notes: "Handed in on paper",
      weight: 5,
      availableFrom: openWindow,
      closesAt: closeWindow,
      submittable: true,
    });
  });
});

describe("isSubmittedLate", () => {
  const due = {
    date: "2026-10-16",
    instant: "2026-10-17T03:59:00.000Z",
    tz: "America/Toronto",
    dateOnly: false,
  } as const;
  it("compares the LMS hand-in time with the due instant, with a one-minute grace", () => {
    expect(isSubmittedLate({ due, submittedAt: "2026-10-17T03:30:00.000Z" })).toBe(false);
    expect(isSubmittedLate({ due, submittedAt: "2026-10-17T03:59:45.000Z" })).toBe(false);
    expect(isSubmittedLate({ due, submittedAt: "2026-10-17T04:05:00.000Z" })).toBe(true);
  });
  it("treats a date-only due as ending at 23:59:59 local time", () => {
    const dateOnly = { date: "2026-10-16", tz: "America/Toronto", dateOnly: true } as const;
    // 23:30 EDT on the due day is on time; 00:30 the next day is late.
    expect(isSubmittedLate({ due: dateOnly, submittedAt: "2026-10-17T03:30:00.000Z" })).toBe(false);
    expect(isSubmittedLate({ due: dateOnly, submittedAt: "2026-10-17T04:30:00.000Z" })).toBe(true);
  });
  it("says nothing without a submission time or a due date", () => {
    expect(isSubmittedLate({ due })).toBeNull();
    expect(isSubmittedLate({ submittedAt: "2026-10-17T04:05:00.000Z" })).toBeNull();
    expect(isSubmittedLate({ due, submittedAt: "not a date" })).toBeNull();
  });
});
