import { AppSettingsSchema, type Connection } from "@hayzen/contracts";
import { describe, expect, it, vi } from "vitest";
import { createBackgroundSync } from "./background-sync.js";

const NOON = Date.parse("2026-12-17T12:00:00Z");
const minutesAgo = (m: number) => new Date(NOON - m * 60_000).toISOString();

function fixture() {
  const state = {
    settings: AppSettingsSchema.parse({ backgroundSync: true, timezone: "UTC" }),
    origin: "real" as "demo" | "real",
    connection: {
      provider: "brightspace",
      universityId: "carleton",
      state: "connected",
      lastSuccessAt: minutesAgo(31),
      lastAttemptAt: minutesAgo(31),
      courseCount: 2,
    } as Connection,
  };
  const reconcile = vi.fn(async () => {});
  const refresh = vi.fn(async () => {});
  const bg = createBackgroundSync({
    store: {
      getSettings: async () => state.settings,
      getOrigin: async () => state.origin,
      getConnection: async () => state.connection,
    },
    reconcile,
    refresh,
    now: () => new Date(NOON),
    autoStart: false,
  });
  return { state, reconcile, refresh, bg };
}

describe("background LMS refresh", () => {
  it("is off by default and skips demo data and quiet hours without touching the session", async () => {
    const { state, reconcile, refresh, bg } = fixture();
    state.settings = AppSettingsSchema.parse({ timezone: "UTC" });
    await bg.check();
    state.settings = AppSettingsSchema.parse({ backgroundSync: true, timezone: "UTC" });
    state.origin = "demo";
    await bg.check();
    state.origin = "real";
    state.settings.notifications.quietStart = "11:00";
    state.settings.notifications.quietEnd = "13:00";
    await bg.check();
    expect(reconcile).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes a connected campus 30 minutes after its last attempt, one run at a time", async () => {
    const { state, refresh, bg } = fixture();
    state.connection = { ...state.connection, lastAttemptAt: minutesAgo(10) };
    await bg.check();
    expect(refresh).not.toHaveBeenCalled();
    state.connection = { ...state.connection, lastAttemptAt: minutesAgo(31) };
    await Promise.all([bg.check(), bg.check()]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stays off once the session needs sign-in, and never runs for a campus that never synced", async () => {
    const { state, reconcile, refresh, bg } = fixture();
    reconcile.mockImplementationOnce(async () => {
      state.connection = { ...state.connection, state: "needs_reauth" };
    });
    await bg.check();
    await bg.check();
    state.connection = {
      provider: "brightspace",
      universityId: "carleton",
      state: "connected",
      courseCount: 0,
    };
    await bg.check();
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("does not start a pending refresh after shutdown", async () => {
    const { bg, refresh } = fixture();
    const pending = bg.check();
    bg.close();
    await pending;
    expect(refresh).not.toHaveBeenCalled();
  });

  it("backs off to two hours after a failed sync and survives a refresh that throws", async () => {
    const { state, refresh, bg } = fixture();
    state.connection = { ...state.connection, state: "error", lastAttemptAt: minutesAgo(60) };
    await bg.check();
    expect(refresh).not.toHaveBeenCalled();
    state.connection = { ...state.connection, lastAttemptAt: minutesAgo(121) };
    refresh.mockRejectedValueOnce(new Error("offline"));
    await expect(bg.check()).resolves.toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
