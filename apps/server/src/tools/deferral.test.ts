import { afterEach, it, expect } from "vitest";
import { type ChangeId } from "@hayzen/contracts";
import { addCalendarDays, buildSemesterIcs } from "@hayzen/core";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";
import { HAYZEN_TOOLS } from "../tools/registry.js";

afterEach(() => cleanupTempDirs());
it("requires approval for a tentative deferral, retains it on routine sync, and undoes it", async () => {
  const store = createSqliteSemesterStore({ dataDir: makeTempDir() });
  const call = (name: string, args: object = {}) =>
    HAYZEN_TOOLS.find((t) => t.name === "tool_call")!.execute({ name, arguments: args }, store);
  try {
    const { exams } = await store.getSemester();
    const payload = {
      universityId: "carleton",
      exams,
      meetings: [],
      transcript: [],
      holds: [],
      sources: [],
      syncedAt: new Date().toISOString(),
    };
    await store.applySisSync(payload);
    const exam = exams[0]!;
    const date = addCalendarDays(exam.date, 15);
    const get = async () => (await store.getSemester()).exams.find((e) => e.id === exam.id);
    expect((await call("university_guide")).data).toMatchObject({
      url: "https://carleton.ca/registrar/deferral/",
    });
    const args = { examId: exam.id, date, status: "submitted" };
    expect(
      (await call("propose_exam_deferral", { ...args, startTime: "11:00" })).proposedChangeId,
    ).toBeUndefined();
    const id = (await call("propose_exam_deferral", args)).proposedChangeId as ChangeId;
    expect(id).toBeTruthy();
    expect(await get()).toEqual(exam);
    expect((await call("propose_exam_deferral", args)).proposedChangeId).toBeUndefined();
    await store.approveChange(id);
    expect(await get()).toMatchObject({ date, deferral: { timeTba: true, status: "submitted" } });
    expect((await get())?.location).toBeUndefined();
    const ics = buildSemesterIcs(await store.getSemester(), { now: new Date() });
    expect(ics).toContain("STATUS:TENTATIVE");
    expect(ics).toContain("DTSTART;VALUE=DATE:" + date.replaceAll("-", ""));
    await store.applySisSync(payload);
    expect((await get())?.date).toBe(date);
    await store.undoChange(id);
    expect(await get()).toEqual(exam);
    const second = await call("propose_exam_deferral", {
      ...args,
      status: "confirmed",
      startTime: "09:00",
      endTime: "11:00",
    });
    const changed = { ...exam, startTime: "10:00" };
    await store.applySisSync({ ...payload, exams: [changed] });
    await expect(store.approveChange(second.proposedChangeId as ChangeId)).rejects.toThrow(
      /schedule changed/,
    );
    expect(await get()).toEqual(changed);
  } finally {
    await store.close();
  }
});
