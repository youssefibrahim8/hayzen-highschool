import type { Connection, SemesterView } from "@hayzen/contracts";
import { describe, expect, it } from "vitest";
import { hasOwnSemester, isFreshWorkspace, resolveFirstRun } from "./onboarding";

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

  it("is not fresh once any sign-in was attempted, even a failed one", () => {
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
