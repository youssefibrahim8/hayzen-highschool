import { describe, expect, it } from "vitest";
import { OfflinePreviewTransport } from "./offline";

describe("OfflinePreviewTransport notifications & calendar export", () => {
  it("returns default settings with notifications and theme-pack fields, and merges notification patches", async () => {
    const transport = new OfflinePreviewTransport();
    const initial = await transport.call("settings.get");
    expect(initial.reminders).toBe(false);
    expect(initial.notifications.showGrades).toBe(false);
    expect(initial.notifications.deadlineLeads).toEqual([1440, 120]);
    expect(initial.installedThemes).toEqual([]);
    expect(initial.themePackId).toBeNull();

    const updated = await transport.call("settings.update", {
      reminders: true,
      notifications: { ...initial.notifications, showGrades: true, quietHours: false },
    });
    expect(updated.reminders).toBe(true);
    expect(updated.notifications.showGrades).toBe(true);
    expect(updated.notifications.quietHours).toBe(false);
    expect(updated.notifications.deadlines).toBe(true);
  });

  it("honestly reports notifications.test as not shown in offline preview", async () => {
    const transport = new OfflinePreviewTransport();
    await expect(transport.call("notifications.test")).resolves.toEqual({ shown: false });
  });

  it("exports an RFC 5545 .ics calendar for the demo semester", async () => {
    const transport = new OfflinePreviewTransport();
    const file = await transport.call("calendar.exportIcs");
    expect(file.filename).toMatch(/^hayzen-.+\.ics$/);
    expect(file.eventCount).toBeGreaterThan(0);
    expect(file.ics).toContain("BEGIN:VCALENDAR\r\n");
    expect(file.ics).toContain("VERSION:2.0\r\n");
    expect(file.ics).toContain("BEGIN:VTIMEZONE\r\n");
    expect(file.ics).toContain("BEGIN:VEVENT\r\n");
    expect(file.ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });

  it("supports notebook page lifecycle edits and snapshots in offline preview", async () => {
    const transport = new OfflinePreviewTransport();
    const book = await transport.call("notebooks.create", { title: "Demo notes", paper: "lined" });
    const firstId = book.notebook!.pages[0]!.id!;
    await transport.call("annotations.upsert", {
      materialId: book.id,
      pageNumber: 1,
      pageId: firstId,
      kind: "note",
      comment: "Page one note",
    });
    const inserted = await transport.call("notebooks.pages.edit", {
      id: book.id,
      expectedRevision: 0,
      edit: { kind: "insert", position: 1, paper: "grid" },
    });
    expect(inserted.pageCount).toBe(2);
    const snap = await transport.call("notebooks.pages.snapshot", {
      id: book.id,
      expectedRevision: 1,
    });
    expect(snap.annotations[0]).toMatchObject({ pageId: firstId, pageNumber: 2 });
    await transport.call("notebooks.pages.edit", {
      id: book.id,
      expectedRevision: 1,
      edit: { kind: "remove", pageId: firstId },
    });
    expect(
      (await transport.call("notebooks.pages.snapshot", { id: book.id, expectedRevision: 2 }))
        .annotations,
    ).toEqual([]);
  });
});
