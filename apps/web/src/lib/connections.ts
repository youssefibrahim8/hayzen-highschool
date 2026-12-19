import type {
  Connection,
  ConnectionProvider,
  ConnectionState,
  UniversityManifestSummary,
} from "@hayzen/contracts";
import { lmsName } from "./schools";

export const CONNECTION_WORD: Readonly<Record<ConnectionState, string>> = {
  disconnected: "Not connected",
  waiting_for_signin: "Waiting for sign-in…",
  connected: "Connected",
  syncing: "Syncing…",
  needs_reauth: "Needs sign-in again",
  error: "Sync problem",
};

export const PROVIDER_LABEL: Readonly<
  Record<ConnectionProvider, { readonly name: string; readonly what: string }>
> = {
  brightspace: { name: "Brightspace", what: "Courses, assessments, grades, announcements" },
  banner_sis: { name: "SIS Portal", what: "Timetable, exams, official grades, holds" },
  uachieve_audit: { name: "Degree Audit", what: "Program requirements and remaining courses" },
  google_classroom: {
    name: "Google Classroom",
    what: "Classes, classwork, returned grades, announcements",
  },
};

/** Platforms behind the school's own sign-in (one SSO session). Google Classroom signs in separately. */
export const PROVIDER_ORDER: readonly ConnectionProvider[] = [
  "brightspace",
  "banner_sis",
  "uachieve_audit",
];

/** Every platform, for status dots and summaries. */
export const ALL_PROVIDERS: readonly ConnectionProvider[] = [...PROVIDER_ORDER, "google_classroom"];

export function connectionOf(
  connections: ReadonlyArray<Connection> | undefined,
  provider: ConnectionProvider,
): Connection | undefined {
  return connections?.find((c) => c.provider === provider);
}

export function brightspaceOf(
  connections: ReadonlyArray<Connection> | undefined,
): Connection | undefined {
  return connectionOf(connections, "brightspace");
}

/** Dot colour class for a connection state. Always shown next to a word. */
export function stateDot(state: ConnectionState | undefined): string {
  switch (state) {
    case "connected":
      return "bg-ok";
    case "syncing":
      return "pulse-dot bg-brand";
    case "waiting_for_signin":
      return "pulse-dot bg-warn";
    case "needs_reauth":
    case "error":
      return "bg-bad";
    default:
      return "border border-fg-subtle";
  }
}

/** Most recent successful sync across every platform. */
export function lastSyncAt(connections: ReadonlyArray<Connection> | undefined): string | undefined {
  let best: string | undefined;
  for (const c of connections ?? []) {
    if (c.lastSuccessAt && (!best || Date.parse(c.lastSuccessAt) > Date.parse(best)))
      best = c.lastSuccessAt;
  }
  return best;
}

/** Overall state: the "worst" actionable state wins so problems are never hidden behind a green dot. */
export function overallState(connections: ReadonlyArray<Connection> | undefined): ConnectionState {
  const states = (connections ?? []).map((c) => c.state);
  for (const s of [
    "syncing",
    "waiting_for_signin",
    "needs_reauth",
    "error",
    "connected",
  ] as const) {
    if (states.includes(s)) return s;
  }
  return "disconnected";
}

export function providerName(
  provider: ConnectionProvider,
  summary: UniversityManifestSummary | undefined,
): string {
  if (provider === "brightspace" && summary?.drivers.includes("moodle_lms")) return "Moodle";
  if (provider === "brightspace" && summary?.drivers.includes("canvas_lms")) return "Canvas";
  // Ontario high school boards run Brightspace as the provincial VLE.
  return provider === "brightspace" ? lmsName(summary) : PROVIDER_LABEL[provider].name;
}
