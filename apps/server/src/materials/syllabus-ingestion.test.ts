import { afterEach, expect, it, vi } from "vitest";
import {
  CourseSyllabusSchema,
  type CourseId,
  type CourseMaterial,
  type MaterialId,
} from "@hayzen/contracts";
import type { BrightspaceBridge, SemesterStore } from "../interfaces.js";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";
import { writeBlob } from "./blob-store.js";
import { reindexCachedPdfs } from "./pdf-reindex.js";
import {
  importLocalMaterial,
  prefetchBrightspacePdfs,
  wipeWithMaterialWritesStopped,
} from "./service.js";
import { proposeSyllabusFromMaterial } from "./syllabus-ingestion.js";

afterEach(cleanupTempDirs);

const courseId = "crs_toy_outline" as CourseId;
const date = "2026-12-17T19:00:00.000Z";
const course = {
  id: courseId,
  code: "ENGR 204",
  name: "Transport Systems",
  term: "Fall 2026",
  universityId: "carleton" as const,
  color: "denim" as const,
};
const lines = [
  [
    "Course outline",
    "Instructor: Dr. Example",
    "Office hours: Wednesdays, 14:00 to 15:00",
    "Lecture schedule: Tuesdays at 10:00",
  ],
  [
    "Grading scheme",
    "Midterm Exam: 40%",
    "Final Exam: 60%",
    "Total: 100%",
    "Late policy: Contact the instructor before the deadline.",
  ],
];

function syllabusPdf(pages: readonly (readonly string[])[]): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}] /MediaBox [0 0 612 792] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (let i = 0; i < pages.length; i++) {
    const commands = pages[i]!.map(
      (line, j) => `${j ? "T* " : ""}(${line.replace(/[()\\]/g, "\\$&")}) Tj`,
    ).join("\n");
    const stream = `BT /F 12 Tf 16 TL 48 740 Td\n${commands}\nET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`,
    );
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  let raw = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f "];
  objects.forEach((body, i) => {
    offsets.push(`${String(Buffer.byteLength(raw)).padStart(10, "0")} 00000 n `);
    raw += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(raw);
  return Buffer.from(
    `${raw}xref\n0 ${offsets.length}\n${offsets.join("\n")}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
  );
}

const pdf = syllabusPdf(lines);
const changes = async (store: SemesterStore) =>
  (await store.getSemester()).changes.filter((c) => c.field === "syllabus");

async function seed(store: SemesterStore, term = course.term) {
  await store.clearDemo();
  await store.applyBrightspaceSync({
    universityId: "carleton",
    courses: [{ ...course, term }],
    assessments: [],
    sources: [],
    proposedChanges: [],
    syncedAt: date,
  });
}

async function seedGrades(store: SemesterStore) {
  return Promise.all([
    store.createAssessment({ courseId, title: "Midterm Exam", kind: "Exam", weight: null }),
    store.createAssessment({ courseId, title: "Final Exam", kind: "Exam", weight: null }),
  ]);
}

it("proposes one exact-page, assessment-linked review on local PDF import, applies only on approval, and supports undo", async () => {
  const dataDir = makeTempDir();
  const store = createSqliteSemesterStore({ dataDir });
  try {
    await seed(store);
    const [midterm, final] = await seedGrades(store);
    const data = {
      fileName: "week-zero.pdf",
      mimeType: "application/pdf",
      courseId,
      content: pdf.toString("base64"),
    };
    const material = await importLocalMaterial(dataDir, store, data);
    expect(material).toMatchObject({ pageCount: 2, pdfTextVersion: 1 });
    const [change] = await changes(store);
    expect(change).toMatchObject({
      status: "pending",
      field: "syllabus",
      proposedBy: "reconciler",
      oldValue: null,
    });
    const draft = CourseSyllabusSchema.parse(change!.newValue);
    expect(draft).toMatchObject({
      materialId: material.id,
      contentHash: material.sha256,
      sourceTerm: course.term,
      plan: {
        components: [
          { name: "Midterm Exam", weight: 40, items: [{ assessmentId: midterm.id }] },
          { name: "Final Exam", weight: 60, items: [{ assessmentId: final.id }] },
        ],
      },
    });
    expect(draft.facts).toContainEqual({
      topic: "Contact",
      page: 1,
      detail: "Instructor: Dr. Example",
    });
    expect(draft.facts).toContainEqual({
      topic: "Grade weight",
      page: 2,
      detail: "Final Exam: 60%",
    });
    const extracted = await store.readMaterialPages(material.id, 1, 2);
    for (const f of draft.facts)
      expect(extracted.find((p) => p.pageNumber === f.page)?.textContent).toContain(f.detail);
    expect((await store.getSemester()).courses[0]?.syllabus).toBeUndefined();
    expect((await store.getSemester()).assessments.every((a) => a.weight === null)).toBe(true);

    // Concurrent duplicate import/proposal stays idempotent; another document never dismisses pending review.
    await Promise.all([
      importLocalMaterial(dataDir, store, data),
      proposeSyllabusFromMaterial(store, material, extracted),
    ]);
    expect(await changes(store)).toHaveLength(1);
    await importLocalMaterial(dataDir, store, {
      courseId,
      fileName: "revised-course-outline.txt",
      mimeType: "text/plain",
      content: Buffer.from("Course outline\nInstructor: A different reviewer").toString("base64"),
    });
    expect(await changes(store)).toMatchObject([{ id: change!.id, status: "pending" }]);

    // Approval applies syllabus without editing raw assessments; incomplete revision cannot drop approved plan.
    await store.approveChange(change!.id);
    expect((await store.getSemester()).courses[0]?.syllabus).toEqual(draft);
    expect((await store.getSemester()).assessments.every((a) => a.weight === null)).toBe(true);
    await importLocalMaterial(dataDir, store, {
      courseId,
      fileName: "conditional-course-outline.txt",
      mimeType: "text/plain",
      content: Buffer.from(
        "Course outline\nLate policy: Submit a request.\nThe lowest quiz is dropped.",
      ).toString("base64"),
    });
    expect(await changes(store)).toHaveLength(1);
    expect((await store.getSemester()).courses[0]?.syllabus).toEqual(draft);

    // Transactional undo restores prior state and prevents re-proposing the undone revision.
    await store.undoChange(change!.id);
    expect((await store.getSemester()).courses[0]?.syllabus).toBeUndefined();
    await importLocalMaterial(dataDir, store, data);
    expect(await changes(store)).toHaveLength(1);
  } finally {
    await store.close();
  }
}, 15_000);

it("prioritizes outlines on Brightspace prefetch, never revives dismissed revisions, and stops cleanly on wipe", async () => {
  const dataDir = makeTempDir();
  const store = createSqliteSemesterStore({ dataDir });
  const pending: CourseMaterial = {
    id: "mat_bs_12_41" as MaterialId,
    courseId,
    sourceKind: "brightspace_content",
    fileName: "course-outline.txt",
    title: "Course outline",
    mimeType: "text/plain",
    modulePath: "Getting started",
    pageCount: 0,
    byteSize: 0,
    remoteOrgUnitId: "12",
    remoteTopicId: "41",
    downloadState: "metadata",
    createdAt: date,
    updatedAt: date,
  };
  const fetchBinary = vi.fn(async () => ({
    status: 200,
    bytes: Buffer.from(lines.flat().join("\n")),
    contentType: "text/plain",
    redirectedToSso: false,
  }));
  const bridge = { fetchBinary } as unknown as BrightspaceBridge;
  try {
    await seed(store);
    await seedGrades(store);
    await store.applyBrightspaceSync({
      universityId: "carleton",
      courses: [course],
      assessments: [],
      sources: [],
      materials: [pending],
      proposedChanges: [],
      syncedAt: date,
    });
    expect(await changes(store)).toHaveLength(0);
    expect(await prefetchBrightspacePdfs(dataDir, store, bridge, "carleton")).toBe(1);
    expect(fetchBinary).toHaveBeenCalledTimes(1);
    const [change] = await changes(store);
    expect(change).toMatchObject({
      status: "pending",
      newValue: { materialId: pending.id, plan: { components: [{ weight: 40 }, { weight: 60 }] } },
    });
    await store.dismissChange(change!.id);
    expect(await prefetchBrightspacePdfs(dataDir, store, bridge, "carleton")).toBe(0);
    expect(fetchBinary).toHaveBeenCalledTimes(1);
    expect(await changes(store)).toMatchObject([{ id: change!.id, status: "dismissed" }]);

    // Wipe gate refuses cached-outline scanning while a wipe is in progress.
    let finishWipe!: () => void;
    const wipeP = wipeWithMaterialWritesStopped(
      store,
      () =>
        new Promise<void>((r) => {
          finishWipe = r;
        }),
    );
    expect(await prefetchBrightspacePdfs(dataDir, store, bridge, "carleton")).toBe(0);
    finishWipe();
    await wipeP;
  } finally {
    await store.close();
  }
});

it("handles term archive rollover, stale page citations, facts-only approval after later sync, and legacy PDF reindex", async () => {
  const dataDir = makeTempDir();
  const store = createSqliteSemesterStore({ dataDir });
  try {
    await seed(store);
    const data = {
      fileName: "course-outline.pdf",
      mimeType: "application/pdf",
      courseId,
      content: pdf.toString("base64"),
    };
    // Imported before assessments exist -> facts-only draft.
    await importLocalMaterial(dataDir, store, data);
    const [fallChange] = await changes(store);
    expect(fallChange?.status).toBe("pending");
    expect((fallChange!.newValue as { plan?: unknown }).plan).toBeUndefined();

    // Syncing matching assessments later must not deadlock approval of the verified facts-only draft.
    await seedGrades(store);
    await store.approveChange(fallChange!.id);
    expect((await store.getSemester()).courses[0]?.syllabus?.facts.length).toBeGreaterThan(0);

    // Term rollover (PR #32) archives Fall 2026 cleanly; the same PDF bytes start fresh in Winter 2027.
    await store.applyBrightspaceSync({
      universityId: "carleton",
      courses: [{ ...course, term: "Winter 2027" }],
      assessments: [],
      sources: [],
      proposedChanges: [],
      syncedAt: "2027-01-10T12:00:00.000Z",
    });
    expect(await store.listArchivedTerms()).toHaveLength(1);
    expect(await changes(store)).toHaveLength(0);
    const winterMat = await importLocalMaterial(dataDir, store, data);
    const [winterChange] = await changes(store);
    expect(winterChange).toMatchObject({
      status: "pending",
      newValue: { sourceTerm: "Winter 2027" },
    });

    // Stale page quotes reject on approval.
    const pages = await store.readMaterialPages(winterMat.id, 1, 2);
    await store.upsertMaterial(
      winterMat,
      pages.map((p) => ({
        ...p,
        textContent: p.textContent.replace("Dr. Example", "The instructor"),
      })),
    );
    await expect(store.approveChange(winterChange!.id)).rejects.toThrow(/citations/);
    expect((await store.getSemester()).courses[0]?.syllabus).toBeUndefined();

    // Legacy PDF (missing pdfTextVersion) gets proposed once reindexCachedPdfs upgrades it (PR #31).
    const course2 = {
      ...course,
      id: "crs_legacy" as CourseId,
      code: "COMP 200",
      term: "Winter 2027",
    };
    await store.applyBrightspaceSync({
      universityId: "carleton",
      courses: [{ ...course, term: "Winter 2027" }, course2],
      assessments: [],
      sources: [],
      proposedChanges: [],
      syncedAt: "2027-01-11T12:00:00.000Z",
    });
    const legacyPdf = syllabusPdf([
      ["Course outline", "Instructor: Dr. Reindexed"],
      ["Late policy: Email within 24 hours."],
    ]);
    const { sha256, byteSize } = await writeBlob(dataDir, legacyPdf);
    await store.upsertMaterial(
      {
        id: "mat_legacy_pdf" as MaterialId,
        courseId: course2.id,
        sourceKind: "local_import",
        modulePath: "Imported",
        title: "Course Outline",
        fileName: "course-outline.pdf",
        mimeType: "application/pdf",
        sha256,
        byteSize,
        pageCount: 1,
        downloadState: "indexed",
        createdAt: date,
        updatedAt: date,
      },
      [{ pageNumber: 1, textContent: "stale" }],
    );
    expect((await changes(store)).filter((c) => c.entityId === course2.id)).toHaveLength(0);
    await reindexCachedPdfs(dataDir, store, "real", new AbortController().signal);
    const [reindexedChange] = (await changes(store)).filter((c) => c.entityId === course2.id);
    expect(reindexedChange).toMatchObject({
      status: "pending",
      newValue: { materialId: "mat_legacy_pdf", sourceTerm: "Winter 2027" },
    });

    // In-place term string change (same season order, no archive rollover) still rejects stale approval.
    await store.applyBrightspaceSync({
      universityId: "carleton",
      courses: [
        { ...course, term: "Winter 2027" },
        { ...course2, term: "2027 Winter" },
      ],
      assessments: [],
      sources: [],
      proposedChanges: [],
      syncedAt: "2027-01-12T12:00:00.000Z",
    });
    await expect(store.approveChange(reindexedChange!.id)).rejects.toThrow(/current term/);
  } finally {
    await store.close();
  }
}, 15_000);
