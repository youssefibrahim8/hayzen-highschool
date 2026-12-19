import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { canvasCoursesPath } from "@hayzen/core/canvas";
import { buildCanvasApiScript } from "./canvas-session-fetch.js";

const origin = "https://canvas.example.invalid";
const script = buildCanvasApiScript(origin, canvasCoursesPath)!;

function execute(fetch: unknown, pageOrigin = origin): Promise<unknown> {
  return runInNewContext(script, {
    fetch,
    location: { origin: pageOrigin },
    TextDecoder,
    AbortSignal,
  });
}

describe("Canvas isolated-world request", () => {
  it("decodes Canvas browser-session JSON and only passes the named response headers", async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response('while(1);[{"id":"9007199254740993"}]', {
        headers: {
          "content-type": "application/json+canvas-string-ids",
          link: "<next>; rel=next",
          "x-rate-limit-remaining": "10",
          "retry-after": "1",
          "set-cookie": "synthetic-ignored",
        },
      }),
    );
    const result = await execute(fetch);
    expect(fetch).toHaveBeenCalledWith(
      canvasCoursesPath,
      expect.objectContaining({
        method: "GET",
        mode: "same-origin",
        credentials: "same-origin",
        redirect: "manual",
        headers: { accept: "application/json+canvas-string-ids" },
      }),
    );
    expect(result).toEqual({
      status: 200,
      data: [{ id: "9007199254740993" }],
      isJson: true,
      redirectedToSso: false,
      link: "<next>; rel=next",
      rateLimitRemaining: "10",
      retryAfter: "1",
    });
  });

  it("never calls fetch from a different page origin or serves unapproved paths", async () => {
    const fetch = vi.fn();
    expect(await execute(fetch, "https://other.example.invalid")).toMatchObject({
      status: 0,
      data: null,
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(buildCanvasApiScript(origin, "/api/v1/courses/1/users")).toBeNull();
  });

  it("reports an auth redirect, rejects unexpected HTML and bounds large JSON", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.redirect("https://other.example.invalid/login", 302))
      .mockResolvedValueOnce(
        new Response("<html>Sign-in form</html>", { headers: { "content-type": "text/html" } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify("x".repeat(4 * 1024 * 1024)), {
          headers: { "content-type": "application/json" },
        }),
      );
    expect(await execute(fetch)).toMatchObject({ status: 302, data: null, redirectedToSso: true });
    expect(await execute(fetch)).toMatchObject({ status: 200, data: null, redirectedToSso: false });
    expect(await execute(fetch)).toMatchObject({ status: 200, data: null, isJson: false });
  });
});
