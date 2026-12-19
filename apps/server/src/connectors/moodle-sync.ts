import { HayzenRpcError, type Assessment, type Source, type UniversityId } from "@hayzen/contracts";
import type { MoodleDriverConfig } from "@hayzen/core";
import {
  moodleCoursesCall,
  moodleEventsCall,
  moodleResponseData,
  parseMoodleCourses,
  parseMoodleEvents,
} from "@hayzen/core/moodle";
import type { BrightspaceBridge, ProposeChangeInput, SemesterStore } from "../interfaces.js";

export async function syncMoodleLms(
  config: MoodleDriverConfig,
  universityId: UniversityId,
  bridge: BrightspaceBridge,
  store: SemesterStore,
  signal?: AbortSignal,
) {
  const context = { ...config, universityId };
  const observedAt = new Date().toISOString();
  const check = () => {
    if (signal?.aborted) throw new HayzenRpcError("Unavailable", "Moodle sync cancelled.");
  };
  async function request(call: string) {
    check();
    const res = await bridge.fetchJson(universityId, call, signal);
    check();
    const result = moodleResponseData(res.data);
    if (res.redirectedToSso || res.status === 401 || ("signedOut" in result && result.signedOut))
      throw new HayzenRpcError(
        "Unauthorized",
        "Your Moodle session expired. Please sign in again.",
      );
    if (res.status !== 200 || !res.isJson || !("data" in result))
      throw new HayzenRpcError(
        "Unavailable",
        "Moodle did not return coursework. Previous data was kept.",
      );
    return result.data;
  }
  const courses = new Map(
    parseMoodleCourses(await request(moodleCoursesCall), context).map(({ moodleId, course }) => [
      moodleId,
      course,
    ]),
  );
  const rows = new Map<Assessment["id"], { assessment: Assessment; source: Source }>();
  const seen = new Set<number>();
  const from = Math.floor(Date.parse(observedAt) / 1000) - 30 * 86400;
  let cursor: number | null = 0;
  while (courses.size && cursor !== null) {
    if (seen.has(cursor) || seen.size >= 20)
      throw new HayzenRpcError(
        "Unavailable",
        "Moodle returned too many or repeated pages. Previous data was kept.",
      );
    seen.add(cursor);
    const page = parseMoodleEvents(
      await request(moodleEventsCall(from, cursor)),
      courses,
      context,
      observedAt,
    );
    for (const row of page.rows) if (!rows.has(row.assessment.id)) rows.set(row.assessment.id, row);
    cursor = page.next;
  }
  const prev = await store.getSemester();
  const old = new Map(prev.origin === "real" ? prev.assessments.map((a) => [a.id, a]) : []);
  const proposedChanges: ProposeChangeInput[] = [];
  const assessments: Assessment[] = [];
  const sources: Source[] = [];
  for (const { assessment, source } of rows.values()) {
    sources.push(source);
    const prior = old.get(assessment.id);
    if (prior && prior.due?.instant !== assessment.due?.instant) {
      proposedChanges.push({
        courseId: prior.courseId,
        entityType: "assessment",
        entityId: prior.id,
        entityTitle: prior.title,
        field: "due",
        oldValue: prior.due ?? null,
        newValue: assessment.due ?? null,
        oldDisplay: prior.due?.instant ?? "No due date",
        newDisplay: assessment.due?.instant ?? "No due date",
        reason: "Moodle published a new due date.",
        proposedBy: "moodle_sync",
        sourceIds: [source.id],
      });
      assessments.push(prior);
    } else assessments.push(assessment);
  }
  check();
  return store.applyBrightspaceSync({
    universityId,
    lmsDriver: "moodle_lms",
    courses: [...courses.values()],
    assessments,
    announcements: [],
    sources,
    proposedChanges,
    syncedAt: observedAt,
  });
}
