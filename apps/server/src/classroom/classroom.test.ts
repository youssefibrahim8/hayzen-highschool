import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { HayzenRpcError } from "@hayzen/contracts";
import type { SecretStore } from "../interfaces.js";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";
import {
  CLASSROOM_SCOPES,
  CLASSROOM_SECRET_KEY,
  createGoogleClassroomAuth,
  describeGoogleAuthError,
  resolveGoogleOAuthClient,
  type GoogleClassroomAuth,
} from "./google-oauth.js";
import { createClassroomService, describeClassroomApiError } from "./service.js";

afterEach(() => cleanupTempDirs());

const CLIENT = {
  clientId: "1234-abc.apps.googleusercontent.com",
  clientSecret: "not-really-secret",
};

function memorySecrets(): SecretStore & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    isEncrypted: false,
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => {
      map.set(k, v);
    },
    delete: async (k) => {
      map.delete(k);
    },
  };
}

const jwt = (claims: Record<string, unknown>) =>
  `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

/** Fake Google token endpoint. Records requests so tests can assert on PKCE and the client secret. */
function fakeTokenEndpoint(response: (body: URLSearchParams) => { status: number; json: unknown }) {
  const calls: URLSearchParams[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith("https://oauth2.googleapis.com/revoke"))
      return new Response("", { status: 200 });
    if (!u.startsWith("https://oauth2.googleapis.com/token")) throw new Error(`unexpected ${u}`);
    const body = new URLSearchParams(String(init?.body ?? ""));
    calls.push(body);
    const r = response(body);
    return new Response(JSON.stringify(r.json), {
      status: r.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** Plays the student's browser: reads the consent URL, then hits the loopback with `params`. */
function fakeBrowser(params: (auth: URL) => Record<string, string>) {
  const opened: URL[] = [];
  const openBrowser = async (raw: string) => {
    const auth = new URL(raw);
    opened.push(auth);
    const redirect = new URL(auth.searchParams.get("redirect_uri")!);
    for (const [k, v] of Object.entries(params(auth))) redirect.searchParams.set(k, v);
    // Like a real browser, follow the redirect after Hayzen's openBrowser call returns.
    setTimeout(() => void fetch(redirect).catch(() => undefined), 5);
  };
  return { openBrowser, opened };
}

describe("Google Classroom OAuth", () => {
  it("reads the client from the environment and ignores malformed ids", () => {
    expect(resolveGoogleOAuthClient({ HAYZEN_GOOGLE_CLIENT_ID: CLIENT.clientId })).toEqual({
      clientId: CLIENT.clientId,
    });
    expect(resolveGoogleOAuthClient({ HAYZEN_GOOGLE_CLIENT_ID: "nope" })).toBeNull();
    expect(resolveGoogleOAuthClient({})).toBeNull();
  });

  it("refuses to start without a configured client", async () => {
    const auth = createGoogleClassroomAuth({ secrets: memorySecrets(), client: null });
    expect(auth.configured).toBe(false);
    await expect(auth.signIn()).rejects.toMatchObject({ code: "Unavailable" });
  });

  it("runs PKCE over loopback, asks only read-only student scopes and stores tokens server-side", async () => {
    const secrets = memorySecrets();
    const token = fakeTokenEndpoint(() => ({
      status: 200,
      json: {
        access_token: "at-1",
        refresh_token: "rt-1",
        expires_in: 3600,
        token_type: "Bearer",
        scope: `openid email ${CLASSROOM_SCOPES.join(" ")}`,
        id_token: jwt({ email: "student@board.example" }),
      },
    }));
    const browser = fakeBrowser((auth) => ({
      code: "the-code",
      state: auth.searchParams.get("state")!,
    }));
    const auth = createGoogleClassroomAuth({
      secrets,
      client: CLIENT,
      openBrowser: browser.openBrowser,
      fetch: token.fetchImpl,
    });

    const creds = await auth.signIn();
    expect(creds).toMatchObject({
      accessToken: "at-1",
      refreshToken: "rt-1",
      email: "student@board.example",
    });

    const consent = browser.opened[0]!;
    expect(consent.origin + consent.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(consent.searchParams.get("code_challenge_method")).toBe("S256");
    expect(consent.searchParams.get("access_type")).toBe("offline");
    expect(new URL(consent.searchParams.get("redirect_uri")!).hostname).toBe("127.0.0.1");
    const scopes = consent.searchParams.get("scope")!.split(" ");
    expect(
      scopes.filter((s) => s !== "openid" && s !== "email").every((s) => s.endsWith(".readonly")),
    ).toBe(true);
    expect(scopes.some((s) => s.includes("rosters"))).toBe(false);

    const exchange = token.calls[0]!;
    expect(exchange.get("grant_type")).toBe("authorization_code");
    expect(exchange.get("code")).toBe("the-code");
    expect(exchange.get("code_verifier")).toMatch(/^[\w-]{43,}$/);
    expect(exchange.get("client_secret")).toBe(CLIENT.clientSecret);
    expect(JSON.parse(secrets.map.get(CLASSROOM_SECRET_KEY)!)).toMatchObject({
      refreshToken: "rt-1",
    });
  });

  it("explains a school admin block instead of a raw OAuth code", async () => {
    const browser = fakeBrowser((auth) => ({
      error: "admin_policy_enforced",
      state: auth.searchParams.get("state")!,
    }));
    const auth = createGoogleClassroomAuth({
      secrets: memorySecrets(),
      client: CLIENT,
      openBrowser: browser.openBrowser,
    });
    await expect(auth.signIn()).rejects.toMatchObject({
      code: "Unauthorized",
      message: describeGoogleAuthError("admin_policy_enforced"),
    });
    expect(describeGoogleAuthError("access_denied")).toMatch(/under 18/);
  });

  it("rejects a grant where the student unticked the classwork permission", async () => {
    const token = fakeTokenEndpoint(() => ({
      status: 200,
      json: {
        access_token: "a",
        expires_in: 3600,
        token_type: "Bearer",
        scope: `openid ${CLASSROOM_SCOPES[0]}`,
      },
    }));
    const browser = fakeBrowser((auth) => ({ code: "c", state: auth.searchParams.get("state")! }));
    const secrets = memorySecrets();
    const auth = createGoogleClassroomAuth({
      secrets,
      client: CLIENT,
      openBrowser: browser.openBrowser,
      fetch: token.fetchImpl,
    });
    await expect(auth.signIn()).rejects.toMatchObject({ code: "Unauthorized" });
    expect(secrets.map.has(CLASSROOM_SECRET_KEY)).toBe(false);
  });

  it("refreshes expired tokens and forgets them when Google revokes the grant", async () => {
    const secrets = memorySecrets();
    let now = 1_000_000;
    await secrets.set(
      CLASSROOM_SECRET_KEY,
      JSON.stringify({
        accessToken: "old",
        refreshToken: "rt",
        expiresAt: now + 10_000,
        email: null,
        scopes: [],
      }),
    );
    let revoked = false;
    const token = fakeTokenEndpoint(() =>
      revoked
        ? { status: 400, json: { error: "invalid_grant" } }
        : { status: 200, json: { access_token: "new", expires_in: 3600, token_type: "Bearer" } },
    );
    const auth = createGoogleClassroomAuth({
      secrets,
      client: CLIENT,
      fetch: token.fetchImpl,
      now: () => now,
    });
    expect(await auth.getAccessToken()).toBe("new");
    expect(token.calls[0]!.get("grant_type")).toBe("refresh_token");
    now += 4_000_000;
    revoked = true;
    await expect(auth.getAccessToken()).rejects.toMatchObject({ code: "Unauthorized" });
    expect(secrets.map.has(CLASSROOM_SECRET_KEY)).toBe(false);
  });
});

describe("Classroom API errors", () => {
  it("turns school-level blocks into readable messages", () => {
    expect(
      describeClassroomApiError(403, {
        error: { message: "@ClassroomApiDisabled The user is not permitted" },
      }).message,
    ).toMatch(/turned off/);
    expect(describeClassroomApiError(401, null).code).toBe("Unauthorized");
  });
});

// ── Full sync against a fake Classroom API and a throwaway SQLite store ──────

const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const ymd = (ms: number) => {
  const d = new Date(ms);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

function fakeClassroomApi(nowMs: number, seen: string[]) {
  const json = (v: unknown, status = 200) =>
    new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  return (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    seen.push(`${u.pathname}${u.search}`);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer token-1");
    if (u.pathname === "/v1/courses") {
      return json({
        courses: [
          {
            id: "501",
            name: "SBI4U1-02 Biology",
            courseState: "ACTIVE",
            creationTime: iso(nowMs - 60 * day),
            gradebookSettings: { calculationType: "TOTAL_POINTS" },
          },
          {
            id: "502",
            name: "Old club",
            courseState: "ACTIVE",
            creationTime: iso(nowMs - 700 * day),
            updateTime: iso(nowMs - 400 * day),
          },
        ],
      });
    }
    if (u.pathname === "/v1/courses/501/courseWork") {
      return json({
        courseWork: [
          {
            id: "1",
            courseId: "501",
            title: "Lab report",
            state: "PUBLISHED",
            maxPoints: 25,
            dueDate: ymd(nowMs - 5 * day),
            dueTime: { hours: 4, minutes: 59 },
            alternateLink: "https://classroom.google.com/c/x/a/1",
          },
          {
            id: "2",
            courseId: "501",
            title: "Unit test",
            state: "PUBLISHED",
            maxPoints: 75,
            dueDate: ymd(nowMs + 6 * day),
            dueTime: { hours: 4, minutes: 59 },
          },
        ],
      });
    }
    if (u.pathname === "/v1/courses/502/courseWork") return json({});
    if (u.pathname === "/v1/courses/501/courseWork/-/studentSubmissions") {
      expect(u.searchParams.get("userId")).toBe("me");
      return json({
        studentSubmissions: [{ courseWorkId: "1", state: "RETURNED", assignedGrade: 20 }],
      });
    }
    if (u.pathname === "/v1/courses/501/announcements") {
      return json({
        announcements: [{ id: "9", text: "Lab moved to room 204", creationTime: iso(nowMs - day) }],
      });
    }
    return json({ error: { message: "not found" } }, 404);
  }) as typeof fetch;
}

function fakeAuth(): GoogleClassroomAuth {
  return {
    configured: true,
    inProgress: () => false,
    signIn: async () => {
      throw new Error("not used");
    },
    cancelSignIn: () => undefined,
    signOut: async () => undefined,
    readCredentials: async () => ({
      accessToken: "token-1",
      refreshToken: "r",
      expiresAt: Date.now() + 3_600_000,
      email: "s@x.example",
      scopes: [],
    }),
    getAccessToken: async () => "token-1",
  };
}

describe("Classroom sync", () => {
  it("saves current classes, grades and announcements next to other LMS data, skipping stale classes", async () => {
    const store = createSqliteSemesterStore({ dataDir: makeTempDir("hayzen-classroom-") });
    try {
      await store.updateSettings({ universityId: "ocdsb" });
      const seen: string[] = [];
      const service = createClassroomService({
        store,
        auth: fakeAuth(),
        fetch: fakeClassroomApi(Date.now(), seen),
      });

      const result = await service.syncNow();
      expect(result.coursesSynced).toBe(1);
      expect(result.connection).toMatchObject({
        provider: "google_classroom",
        state: "connected",
        courseCount: 1,
      });
      // Never asks for rosters or anyone else's submissions.
      expect(seen.some((p) => /students(?!ubmissions)|teachers|userProfiles/.test(p))).toBe(false);

      const sem = await store.getSemester();
      const course = sem.courses.find((c) => c.id === "course_gc_501")!;
      expect(course).toMatchObject({ code: "SBI4U", name: "Biology", universityId: "ocdsb" });
      expect(sem.courses.some((c) => c.id === "course_gc_502")).toBe(false);
      const lab = sem.assessments.find((a) => a.id === "asmt_gc_501_1")!;
      expect(lab).toMatchObject({
        state: "graded",
        score: 80,
        weight: 25,
        url: "https://classroom.google.com/c/x/a/1",
      });
      expect(sem.announcements?.some((a) => a.externalId === "gc:501:ann:9")).toBe(true);

      // Student edits survive a resync (merge rules shared with Brightspace).
      await store.updateAssessment({ id: lab.id, notes: "Ask about the conclusion" });
      await service.syncNow();
      const again = (await store.getSemester()).assessments.find((a) => a.id === lab.id)!;
      expect(again.notes).toBe("Ask about the conclusion");
      expect((await service.status()).email).toBe("s@x.example");
    } finally {
      await store.close();
    }
  }, 30_000);

  it("marks the connection for re-auth when Google rejects the token", async () => {
    const store = createSqliteSemesterStore({ dataDir: makeTempDir("hayzen-classroom-") });
    try {
      const auth: GoogleClassroomAuth = {
        ...fakeAuth(),
        getAccessToken: async () => {
          throw new HayzenRpcError(
            "Unauthorized",
            "Your Google Classroom connection expired. Connect it again.",
          );
        },
      };
      const service = createClassroomService({
        store,
        auth,
        fetch: fakeClassroomApi(Date.now(), []),
      });
      await expect(service.syncNow()).rejects.toMatchObject({ code: "Unauthorized" });
      const conn = (await store.getSemester()).connections.find(
        (c) => c.provider === "google_classroom",
      );
      expect(conn?.state).toBe("needs_reauth");
    } finally {
      await store.close();
    }
  }, 30_000);
});

// ── Against Google's published API schema ────────────────────────────────────

describe("Classroom calls vs. Google's discovery document", () => {
  const doc = JSON.parse(
    readFileSync(
      new URL(
        "../../../../packages/core/src/fixtures/classroom-discovery.subset.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { methods: Record<string, { path: string; parameters: string[]; scopes: string[] }> };

  // Query parameters the sync sends (apps/server/src/classroom/service.ts), per method.
  const CALLS: Record<string, ReadonlyArray<string>> = {
    "courses.list": ["studentId", "courseStates", "pageSize", "pageToken"],
    "courses.courseWork.list": ["courseId", "courseWorkStates", "pageSize", "pageToken"],
    "courses.courseWork.studentSubmissions.list": [
      "courseId",
      "courseWorkId",
      "userId",
      "pageSize",
      "pageToken",
    ],
    "courses.announcements.list": ["courseId", "announcementStates", "orderBy", "pageSize"],
  };

  it.each(Object.entries(CALLS))("%s accepts every parameter Hayzen sends", (method, used) => {
    const m = doc.methods[method]!;
    expect(used.filter((p) => !m.parameters.includes(p))).toEqual([]);
  });

  it.each(Object.keys(CALLS))("%s can be called with Hayzen's read-only scopes", (method) => {
    expect(
      doc.methods[method]!.scopes.some((s) => (CLASSROOM_SCOPES as readonly string[]).includes(s)),
    ).toBe(true);
  });

  it("uses the paths the sync builds", () => {
    expect(doc.methods["courses.list"]!.path).toBe("v1/courses");
    expect(doc.methods["courses.courseWork.list"]!.path).toBe("v1/courses/{courseId}/courseWork");
    expect(doc.methods["courses.courseWork.studentSubmissions.list"]!.path).toBe(
      "v1/courses/{courseId}/courseWork/{courseWorkId}/studentSubmissions",
    );
    expect(doc.methods["courses.announcements.list"]!.path).toBe(
      "v1/courses/{courseId}/announcements",
    );
  });
});
