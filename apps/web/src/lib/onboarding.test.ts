import type { Connection, SemesterView } from "@hayzen/contracts";
import { describe, expect, it } from "vitest";
import { hasOwnSemester, isFreshWorkspace, resolveFirstRun, tourPosition } from "./onboarding";

type Shape = Pick<SemesterView, "origin" | "courses" | "connections">;

const course = { id: "c1" } as unknown as SemesterView["courses"][number];

function conn(partial: Partial<Connection>): Connection {
  return {
    provider: "brightspace",
    universityId: "carleton",
    state: "disconnected",
    courseCount: 0,
    ...partial,
  };
}

const demo: Shape = { origin: "demo", courses: [course], connections: [] };
const wiped: Shape = { origin: "real", courses: [], connections: [] };
const synced: Shape = {
  origin: "real",
  courses: [course],
  connections: [conn({ state: "connected", lastSuccessAt: "2026-12-01T10:00:00.000Z" })],
};

describe("resolveFirstRun", () => {
  it("waits for settings and the semester", () => {
    expect(resolveFirstRun({ mode: "live", settings: null, semester: demo }).decision).toBe(
      "pending",
    );
    expect(
      resolveFirstRun({ mode: "live", settings: { onboardingCompletedAt: null }, semester: null })
        .decision,
    ).toBe("pending");
  });

  it("never opens setup in the offline preview", () => {
    expect(resolveFirstRun({ mode: "offline", settings: null, semester: demo })).toEqual({
      decision: "app",
      persistCompletion: false,
    });
  });

  it("opens setup on a fresh install that starts on the demo", () => {
    expect(
      resolveFirstRun({ mode: "live", settings: { onboardingCompletedAt: null }, semester: demo }),
    ).toEqual({
      decision: "welcome",
      persistCompletion: false,
    });
  });

  it("respects a finished or skipped setup", () => {
    const settings = { onboardingCompletedAt: "2026-12-06T12:00:00.000Z" };
    expect(resolveFirstRun({ mode: "live", settings, semester: demo })).toEqual({
      decision: "app",
      persistCompletion: false,
    });
  });

  it("marks setup as seen for students who used Hayzen before it existed", () => {
    expect(
      resolveFirstRun({
        mode: "live",
        settings: { onboardingCompletedAt: null },
        semester: synced,
      }),
    ).toEqual({
      decision: "app",
      persistCompletion: true,
    });
  });
});

describe("isFreshWorkspace", () => {
  it("treats demo data and a wiped workspace as fresh", () => {
    expect(isFreshWorkspace(demo)).toBe(true);
    expect(isFreshWorkspace(wiped)).toBe(true);
  });

  it("resumes after a canceled first sign-in, unless the student skipped setup", () => {
    const lastAttemptAt = "2026-12-01T10:00:00.000Z";
    for (const base of [demo, wiped]) {
      const semester = { ...base, connections: [conn({ lastAttemptAt })] };
      expect(
        resolveFirstRun({ mode: "live", settings: { onboardingCompletedAt: null }, semester }),
      ).toEqual({ decision: "welcome", persistCompletion: false });
      expect(
        resolveFirstRun({
          mode: "live",
          settings: { onboardingCompletedAt: lastAttemptAt },
          semester,
        }),
      ).toEqual({ decision: "app", persistCompletion: false });
    }
  });

  it("keeps real courses and prior successful connections out of setup after a cancel", () => {
    const lastAttemptAt = "2026-12-01T10:00:00.000Z";
    const lastSuccessAt = "2026-11-30T10:00:00.000Z";
    expect(isFreshWorkspace({ ...synced, connections: [conn({ lastAttemptAt })] })).toBe(false);
    expect(
      isFreshWorkspace({ ...wiped, connections: [conn({ lastAttemptAt, lastSuccessAt })] }),
    ).toBe(false);
    expect(
      isFreshWorkspace({ ...wiped, connections: [conn({ lastAttemptAt, courseCount: 3 })] }),
    ).toBe(false);
  });

  it("preserves the existing migration for errors and expired sessions", () => {
    expect(
      isFreshWorkspace({
        ...demo,
        connections: [conn({ state: "error", lastAttemptAt: "2026-12-01T10:00:00.000Z" })],
      }),
    ).toBe(false);
    expect(isFreshWorkspace({ ...demo, connections: [conn({ state: "needs_reauth" })] })).toBe(
      false,
    );
  });

  it("is not fresh with a real semester", () => {
    expect(isFreshWorkspace(synced)).toBe(false);
  });
});

describe("hasOwnSemester", () => {
  it("ignores the demo", () => {
    expect(hasOwnSemester(demo)).toBe(false);
  });

  it("needs real courses or a live connection", () => {
    expect(hasOwnSemester(wiped)).toBe(false);
    expect(hasOwnSemester(synced)).toBe(true);
    expect(
      hasOwnSemester({ origin: "real", courses: [], connections: [conn({ state: "connected" })] }),
    ).toBe(true);
  });
});

describe("tourPosition", () => {
  const card = { width: 368, height: 220 };
  const viewport = { width: 1280, height: 720 };

  it("leaves titlebar tabs visible above the card", () => {
    const p = tourPosition({ left: 290, top: 4, width: 75, height: 36 }, card, viewport);
    expect(p.panel.top).toBeGreaterThan(40);
    expect(p.focus).toEqual({ left: 286, top: 0, width: 83, height: 44 });
  });

  it("places a sidebar label next to the card and clamps to the bottom of the window", () => {
    const p = tourPosition({ left: 8, top: 670, width: 228, height: 32 }, card, viewport);
    expect(p.panel.left).toBeGreaterThan(236);
    expect(p.panel.top + card.height).toBeLessThanOrEqual(704);
  });

  it("keeps the card reachable without a phantom highlight on a missing or offscreen target", () => {
    const hidden = { left: -240, top: 38, width: 220, height: 32 };
    const p = tourPosition(hidden, card, viewport);
    expect(p.focus).toBeNull();
    expect(p).toEqual(tourPosition(null, card, viewport));
    expect(p.panel).toEqual({ left: 456, top: 250 });
  });

  it("keeps narrow titlebar targets and the entire coach card onscreen", () => {
    const p = tourPosition(
      { left: 282, top: 3, width: 70, height: 32 },
      { ...card, width: 328 },
      { width: 360, height: 640 },
    );
    expect(p.panel.left).toBe(16);
    expect(p.panel.top).toBeGreaterThan(35);
  });
});
