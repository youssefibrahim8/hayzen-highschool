import { afterEach, expect, it } from "vitest";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir } from "../test-support.js";
import { extractDocumentPages } from "./blob-store.js";
import { pageTreeFixture } from "./pdf-fixture.test-support.js";
import { reindexCachedPdfs } from "./pdf-reindex.js";
import { importLocalMaterial } from "./service.js";

afterEach(cleanupTempDirs);

const cmapPdf = Buffer.from(
  `%PDF-1.7
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 612 792] >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >> endobj
4 0 obj << /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [5 0 R] >> endobj
5 0 obj << /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 >> endobj
6 0 obj << /Length 42 >>
stream
BT /F1 12 Tf 40 720 Td <4E2D6587> Tj ET
endstream
endobj
trailer << /Root 1 0 R >>
%%EOF
`,
  "ascii",
);

const encryptedPdf = Buffer.from(
  `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R >> endobj
4 0 obj << /Filter /Standard /V 1 /R 2 /O (01234567890123456789012345678901) /U (01234567890123456789012345678901) /P -44 >> endobj
trailer << /Root 1 0 R /Encrypt 4 0 R /ID [<01> <01>] >>
%%EOF
`,
  "ascii",
);

it("uses page-tree order, preserves blank pages without fake headings, and decodes ToUnicode inside a Form", async () => {
  const result = await extractDocumentPages(pageTreeFixture(), "application/pdf", "lecture.pdf");
  expect(result.pageCount).toBe(3);
  expect(result.pages.map((p) => p.pageNumber)).toEqual([1, 2, 3]);
  expect(result.pages[0]!.textContent).toMatch(/Linear algebra\s+Exam structure/);
  expect(result.pages[1]).toEqual({ pageNumber: 2, textContent: "" });
  expect(result.pages[2]!.textContent).toBe("Ωπλ");
  expect(JSON.stringify(result)).not.toContain("ghost");
});

it("loads bundled CMaps offline from disk across platforms", async () => {
  const result = await extractDocumentPages(cmapPdf, "application/pdf", "cjk.pdf");
  expect(result.pageCount).toBe(1);
  expect(result.pages[0]?.textContent).toBe("中文");
});

it("leaves unreadable, encrypted, empty, and oversized PDFs unindexed without inventing pages", async () => {
  const empty = { pageCount: 0, pages: [] };
  expect(
    await extractDocumentPages(Buffer.from("not a PDF"), "application/pdf", "bad.pdf"),
  ).toEqual(empty);
  expect(await extractDocumentPages(encryptedPdf, "application/pdf", "locked.pdf")).toEqual(empty);
  expect(await extractDocumentPages(Buffer.alloc(0), "application/pdf", "empty.pdf")).toEqual(
    empty,
  );
  expect(
    await extractDocumentPages(Buffer.alloc(20 * 1024 * 1024 + 1), "application/pdf", "big.pdf"),
  ).toEqual(empty);
});

it("honors cancellation without detaching the source bytes", async () => {
  const bytes = pageTreeFixture();
  const controller = new AbortController();
  controller.abort();
  const result = await extractDocumentPages(
    bytes,
    "application/pdf",
    "lecture.pdf",
    controller.signal,
  );
  expect(result).toEqual({ pageCount: 0, pages: [] });
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
});

it("rebuilds only stale derived pages and FTS in place, preserving blob, metadata and annotation ops", async () => {
  const dir = makeTempDir();
  const store = createSqliteSemesterStore({ dataDir: dir });
  try {
    await store.clearDemo();
    const material = await importLocalMaterial(dir, store, {
      fileName: "lecture.pdf",
      mimeType: "application/pdf",
      content: pageTreeFixture().toString("base64"),
    });
    const { pdfTextVersion, ...old } = material;
    expect(pdfTextVersion).toBe(1);
    await store.upsertMaterial({ ...old, title: "Renamed lecture", pageCount: 1 }, [
      { pageNumber: 1, textContent: "ghostterm" },
    ]);
    const { annotation } = await store.upsertAnnotation({
      materialId: material.id,
      pageNumber: 1,
      kind: "note",
      comment: "My margin note",
    });
    const previousOps = await store.listAnnotationOps(0);
    let notifications = 0;
    const unsub = store.subscribe(() => {
      notifications += 1;
    });
    try {
      await reindexCachedPdfs(dir, store, "real", new AbortController().signal);
    } finally {
      unsub();
    }
    expect(notifications).toBe(1);
    expect(await store.getMaterial(material.id)).toMatchObject({
      pdfTextVersion: 1,
      title: "Renamed lecture",
      pageCount: 3,
      sha256: material.sha256,
    });
    expect(await store.searchMaterials({ query: "ghostterm" })).toHaveLength(0);
    expect(await store.searchMaterials({ query: "Page 2" })).toHaveLength(0);
    expect((await store.searchMaterials({ query: "Ωπλ" }))[0]).toMatchObject({
      materialId: material.id,
      pageNumber: 3,
    });
    expect((await store.listAnnotations({ materialId: material.id }))[0]?.id).toBe(annotation.id);
    expect(await store.listAnnotationOps(0)).toEqual(previousOps);
    const rev = (await store.getSemester()).revision;
    await reindexCachedPdfs(dir, store, "real", new AbortController().signal);
    expect((await store.getSemester()).revision).toBe(rev);
    const bogus = [{ pageNumber: 1, textContent: "bogus" }];
    expect(await store.replacePdfIndex("demo", material.id, material.sha256!, 2, bogus)).toBe(
      false,
    );
    expect(await store.replacePdfIndex("real", material.id, "f".repeat(64), 2, bogus)).toBe(false);
    await store.deleteMaterial(material.id);
    expect(await store.replacePdfIndex("real", material.id, material.sha256!, 2, bogus)).toBe(
      false,
    );
    expect(await store.getMaterial(material.id)).toBeNull();
  } finally {
    await store.close();
  }
}, 15_000);

it("caches and deduplicates an unreadable import without exposing invented page citations", async () => {
  const dataDir = makeTempDir();
  const store = createSqliteSemesterStore({ dataDir });
  const input = {
    fileName: "broken.pdf",
    mimeType: "application/pdf",
    content: Buffer.from("not a PDF").toString("base64"),
  };
  try {
    await store.clearDemo();
    const material = await importLocalMaterial(dataDir, store, input);
    expect(material).toMatchObject({ downloadState: "cached", pageCount: 0 });
    expect(material.sha256).toHaveLength(64);
    expect((await importLocalMaterial(dataDir, store, input)).id).toBe(material.id);
    expect(await store.searchMaterials({ query: "PDF" })).toEqual([]);
  } finally {
    await store.close();
  }
});
