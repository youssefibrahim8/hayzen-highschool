import { setTimeout } from "node:timers/promises";
import {
  HayzenRpcError,
  type Announcement,
  type Assessment,
  type Source,
  type SyncProgressEvent,
  type UniversityId,
} from "@hayzen/contracts";
import { getLocalParts, MAX_ANNOUNCEMENTS_PER_COURSE, type CanvasDriverConfig } from "@hayzen/core";
import {
  canvasAnnouncementsPath,
  canvasAssignmentsPath,
  canvasCoursesPath,
  canvasNextPath,
  parseCanvasAnnouncements,
  parseCanvasAssignments,
  parseCanvasCourses,
  type CanvasCourse,
} from "@hayzen/core/canvas";
import type { BrightspaceBridge, ProposeChangeInput, SemesterStore } from "../interfaces.js";

const MAX_PAGES = 12;
const MAX_REQUESTS = 150;
const MAX_COURSES = 50;
const MAX_INLINE_RETRY_MS = 3000;
const DEFAULT_RETRY_MS = 1000;

function retryDelay(retryAfter: string | undefined): number {
  if (!retryAfter) return DEFAULT_RETRY_MS;
  if (/^\d+$/.test(retryAfter)) return Number(retryAfter) * 1000;
  const ts = Date.parse(retryAfter);
  return Number.isFinite(ts) ? Math.max(0, ts - Date.now()) : DEFAULT_RETRY_MS;
}

function isRateLimited(status: number, remaining: string | undefined): boolean {
  if (status === 429) return true;
  if (status !== 403 || !remaining?.trim()) return false;
  const parsed = Number(remaining);
  return Number.isFinite(parsed) && parsed <= 0;
}

const dueKey = (due: Assessment["due"]): string => due?.instant ?? due?.date ?? "";
function dueDisplay(due: Assessment["due"]): string {
  if (!due) return "No due date";
  if (!due.instant || due.dateOnly) return due.date ?? "No due date";
  const local = getLocalParts(new Date(due.instant), due.tz);
  return `${local.date} ${local.time}`;
}

/** Collect the complete bounded snapshot before entering SQLite. A failed required page is never saved. */
export async function syncCanvasLms(params: {
  readonly config: CanvasDriverConfig;
  readonly universityId: UniversityId;
  readonly bridge: BrightspaceBridge;
  readonly store: SemesterStore;
  readonly signal?: AbortSignal | undefined;
  readonly emit: (event: SyncProgressEvent) => void;
}) {
  const { config, universityId, bridge, store, signal, emit } = params;
  const observedAt = new Date().toISOString();
  const context = { ...config, universityId };
  let requests = 0;
  const checkCancelled = () => {
    if (signal?.aborted) throw new HayzenRpcError("Unavailable", "Canvas sync cancelled.");
  };
  const progress = (
    phase: "fetching" | "reconciling",
    message: string,
    done: number,
    total: number,
  ) => emit({ platform: "brightspace", phase, message, done, total });

  const request = async (path: string, optional: boolean) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      checkCancelled();
      if (++requests > MAX_REQUESTS) {
        throw new HayzenRpcError(
          "Unavailable",
          "Canvas sync hit its request limit. Previous data was kept.",
        );
      }
      const res = await bridge.fetchJson(universityId, path, signal);
      checkCancelled();
      if (res.redirectedToSso || res.status === 401) {
        throw new HayzenRpcError(
          "Unauthorized",
          "Your Canvas session expired. Please sign in again.",
        );
      }
      if (isRateLimited(res.status, res.rateLimitRemaining)) {
        const delay = retryDelay(res.retryAfter);
        if (attempt === 0 && delay <= MAX_INLINE_RETRY_MS) {
          await setTimeout(delay, undefined, { signal }).catch(checkCancelled);
          continue;
        }
        throw new HayzenRpcError(
          "Unavailable",
          "Canvas is rate-limiting sync. Try again later; previous data was kept.",
        );
      }
      if (optional && (res.status === 403 || res.status === 404)) return null;
      if (res.status !== 200 || !res.isJson) {
        throw new HayzenRpcError(
          "Unavailable",
          `Canvas did not return the expected data (HTTP ${res.status}). Previous data was kept.`,
        );
      }
      return res;
    }
    throw new HayzenRpcError("Unavailable", "Canvas did not finish the request.");
  };

  const collect = async <T>(first: string, parse: (data: unknown) => T[], optional = false) => {
    const rows: T[] = [];
    let path: string | null = first;
    const seen = new Set<string>();
    while (path !== null) {
      if (seen.has(path) || seen.size >= MAX_PAGES) {
        throw new HayzenRpcError(
          "Unavailable",
          "Canvas returned too many or repeated pages. Previous data was kept.",
        );
      }
      seen.add(path);
      const page = await request(path, optional);
      if (!page) return [];
      try {
        rows.push(...parse(page.data));
        path = canvasNextPath(page.link ?? null, path, config.origin);
      } catch {
        // Parser and URL diagnostics may contain private academic text. Never forward them.
        throw new HayzenRpcError(
          "Unavailable",
          "Canvas returned malformed or out-of-scope data. Previous data was kept.",
        );
      }
    }
    return rows;
  };

  progress("fetching", "Reading your active Canvas courses…", 0, 1);
  const courseList = await collect(canvasCoursesPath, (data) => parseCanvasCourses(data, context));
  const courses = new Map<string, CanvasCourse>(courseList.map((item) => [item.canvasId, item]));
  if (courses.size > MAX_COURSES) {
    throw new HayzenRpcError(
      "Unavailable",
      "Canvas returned too many active courses to sync safely. Previous data was kept.",
    );
  }
  const prev = await store.getSemester();
  const previousAssessments =
    prev.origin === "real"
      ? new Map(prev.assessments.map((assessment) => [assessment.id, assessment]))
      : new Map<Assessment["id"], Assessment>();
  const assessments = new Map<Assessment["id"], Assessment>();
  const announcements = new Map<Announcement["id"], Announcement>();
  const sources = new Map<Source["id"], Source>();
  const proposedChanges: ProposeChangeInput[] = [];
  let done = 0;

  for (const canvasCourse of courses.values()) {
    progress("fetching", `Reading ${canvasCourse.course.code} from Canvas…`, done++, courses.size);
    const assignmentRows = await collect(canvasAssignmentsPath(canvasCourse.canvasId), (data) =>
      parseCanvasAssignments(data, canvasCourse, context, observedAt),
    );
    for (const { assessment, source } of assignmentRows) {
      if (assessments.has(assessment.id)) continue;
      sources.set(source.id, source);
      const old = previousAssessments.get(assessment.id);
      if (old && dueKey(old.due) !== dueKey(assessment.due)) {
        proposedChanges.push({
          courseId: old.courseId,
          entityType: "assessment",
          entityId: old.id,
          entityTitle: old.title,
          field: "due",
          oldValue: old.due ?? null,
          newValue: assessment.due ?? null,
          oldDisplay: dueDisplay(old.due),
          newDisplay: dueDisplay(assessment.due),
          reason: assessment.due
            ? "Canvas published a new due date."
            : "Canvas removed this due date.",
          proposedBy: "canvas_sync",
          sourceIds: [source.id],
        });
        const { due: _freshDue, ...unchanged } = assessment;
        assessments.set(assessment.id, { ...unchanged, ...(old.due ? { due: old.due } : {}) });
      } else {
        assessments.set(assessment.id, assessment);
      }
    }

    const announcementRows = await collect(
      canvasAnnouncementsPath(canvasCourse.canvasId),
      (data) => parseCanvasAnnouncements(data, canvasCourse, context, observedAt),
      true,
    );
    const courseAnns = new Map<
      Announcement["id"],
      { announcement: Announcement; source: Source }
    >();
    for (const item of announcementRows) {
      if (!courseAnns.has(item.announcement.id)) courseAnns.set(item.announcement.id, item);
    }
    const recentAnns = [...courseAnns.values()]
      .sort((a, b) => Date.parse(b.announcement.postedAt) - Date.parse(a.announcement.postedAt))
      .slice(0, MAX_ANNOUNCEMENTS_PER_COURSE);
    for (const { announcement, source } of recentAnns) {
      announcements.set(announcement.id, announcement);
      sources.set(source.id, source);
    }
  }

  checkCancelled();
  progress("reconciling", "Saving your Canvas courses on this device…", done, done);
  return store.applyBrightspaceSync({
    universityId,
    lmsDriver: "canvas_lms",
    courses: [...courses.values()].map((result) => result.course),
    assessments: [...assessments.values()],
    announcements: [...announcements.values()],
    sources: [...sources.values()],
    proposedChanges,
    syncedAt: observedAt,
  });
}
