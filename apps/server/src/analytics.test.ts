import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AnalyticsReport, AppSettingsSchema, AppSettingsPatchSchema } from "@hayzen/contracts";
import { Analytics } from "./analytics.js";
import { cleanupTempDirs, makeTempDir } from "./test-support.js";

beforeEach(() => {
  for (const key of ["CI", "DO_NOT_TRACK", "HAYZEN_TELEMETRY_ENABLED", "HAYZEN_BENCHMARK_EXIT"])
    vi.stubEnv(key, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  cleanupTempDirs();
});

it("waits for disclosure and honors build and environment overrides", async () => {
  const dir = makeTempDir();
  const send = vi.fn<typeof fetch>();
  const reports = new Analytics(dir, "1.0.0", send);
  reports.configure(AppSettingsSchema.parse({}).shareUsage);
  expect(AppSettingsPatchSchema.parse({})).not.toHaveProperty("shareUsage");
  reports.error();
  await reports.flush();
  expect(send).not.toHaveBeenCalled();
  expect(existsSync(join(dir, "reporting.json"))).toBe(false);
  expect(new Analytics(dir, undefined, send).available).toBe(false);
  vi.stubEnv("DO_NOT_TRACK", "1");
  expect(new Analytics(dir, "1.0.0", send).available).toBe(false);
  vi.stubEnv("DO_NOT_TRACK", undefined);
  vi.stubEnv("HAYZEN_TELEMETRY_ENABLED", "false");
  expect(new Analytics(dir, "1.0.0", send).available).toBe(false);
});

it("separates university and activity IDs, drops custom strings and counts only reported tokens", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => new Response(null, { status: 204 }));
  const reports = new Analytics(makeTempDir(), "2.0.0-alpha.5", send);
  reports.configure(true);
  try {
    const link = {
      state: "connected" as const,
      universityId: "carleton",
      lastSuccessAt: "2026-01-10T00:00:00Z",
    };
    reports.campuses("demo", [link]);
    reports.campuses("real", [{ state: link.state, universityId: "uottawa" }]);
    expect(reports.preview().pending.some((r) => r.kind === "campus")).toBe(false);
    reports.campuses("real", [link, link]);
    reports.paired();
    reports.turn(
      "ollama",
      "private path",
      "private thread",
      { images: 1, toolErrors: 0, input: 20, cached: 10, effort: "high" },
      1,
      140,
      30,
      "ok",
    );
    reports.turn(
      "ollama",
      "private path",
      "private thread",
      { images: 0, toolErrors: 1, effort: "high" },
      1,
      20,
      undefined,
      "limit",
    );
    const batch = reports.preview().pending;
    expect(batch).toHaveLength(4);
    expect(new Set(batch.map((r) => r.id)).size).toBe(4);
    expect(batch.find((r) => r.kind === "ai")).toMatchObject({
      model: "custom",
      sessions: 1,
      conversations: 1,
      turns: 2,
      input: 20,
      inputs: 1,
      cached: 10,
      cacheReports: 1,
      outputs: 0,
      imageReports: 0,
      images: 1,
      failures: 1,
      limits: 1,
      firstCount: 1,
    });
    expect(JSON.stringify(batch)).not.toContain("private");
    expect(AnalyticsReport.safeParse({ ...batch[0], prompt: "private" }).success).toBe(false);
    expect(
      AnalyticsReport.safeParse({ ...batch.find((r) => r.kind === "ai"), model: "private" })
        .success,
    ).toBe(false);
    await reports.flush();
    expect(send.mock.calls.map(([, opt]) => JSON.parse(String(opt?.body)))).toEqual(batch);
    expect(reports.preview().pending).toHaveLength(0);
    reports.campuses("real", [link]);
    reports.turn(
      "ollama",
      "private path",
      "private thread",
      { images: 0, toolErrors: 0, effort: "high" },
      0,
      40,
      30,
      "ok",
    );
    expect(reports.preview().pending).toMatchObject([
      { kind: "ai", turns: 1, sessions: 0, conversations: 0 },
    ]);
  } finally {
    reports.close();
  }
});

it("retries the same batch, aborts in flight and erases the ID on opt-out", async () => {
  const dir = makeTempDir();
  const send = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
  const reports = new Analytics(dir, "1.0.0", send);
  reports.configure(true);
  const batch = reports.preview().pending;
  await reports.flush();
  expect(reports.preview().pending).toEqual(batch);
  const job = reports.flush();
  reports.configure(false);
  await job;
  expect(send.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(true);
  expect(existsSync(join(dir, "reporting.json"))).toBe(false);
  expect(reports.preview().pending).toEqual([]);
  reports.configure(true);
  expect(reports.preview().pending[0]?.id).not.toBe(batch[0]?.id);
  reports.close();
});

it("retains a random installation ID across restarts only for the current UTC month", () => {
  vi.useFakeTimers();
  const dir = makeTempDir();
  const read = () => {
    const reports = new Analytics(dir, "2.0.1-nightly.20261212.14", vi.fn());
    reports.configure(true);
    const id = reports.preview().pending.find((r) => r.kind === "active")?.id;
    reports.close();
    return id;
  };
  vi.setSystemTime(new Date("2026-01-31T23:58Z"));
  const jan = read();
  expect(read()).toBe(jan);
  vi.setSystemTime(new Date("2026-02-01T00:01Z"));
  expect(read()).not.toBe(jan);
});
