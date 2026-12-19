import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { moodleCoursesCall, moodleEventsCall } from "@hayzen/core/moodle";
import { buildMoodleApiScript } from "./moodle-session-fetch.js";
const origin = "https://example.invalid";
const config = { driver: "moodle_lms", origin, basePath: "/learn", timeZone: "UTC" } as const;
it("restricts Moodle requests to a signed-in campus dashboard and the two read methods", async () => {
  expect(buildMoodleApiScript(config, moodleEventsCall(1, -1))).toBeNull();
  expect(buildMoodleApiScript(config, moodleCoursesCall.replace("inprogress", "all"))).toBeNull();
  const script = buildMoodleApiScript(config, moodleCoursesCall)!;
  const fetch = vi.fn(async () => Response.json([{ error: false, data: { courses: [] } }]));
  const location = { origin, pathname: "/my/" };
  const ctx = {
    location,
    fetch,
    URL,
    AbortSignal,
    TextDecoder,
    document: { querySelector: () => ({ value: "synthetic" }) },
  };
  await runInNewContext(script, ctx);
  expect(fetch).not.toHaveBeenCalled();
  location.pathname = "/learn/my/";
  const result = await runInNewContext(script, ctx);
  expect(result.isJson).toBe(true);
  expect(fetch).toHaveBeenCalledWith(
    new URL(origin + "/learn/lib/ajax/service.php?sesskey=synthetic"),
    expect.objectContaining({
      mode: "same-origin",
      redirect: "manual",
      credentials: "same-origin",
      method: "POST",
    }),
  );
  expect(JSON.stringify(result)).not.toContain("synthetic");
});
