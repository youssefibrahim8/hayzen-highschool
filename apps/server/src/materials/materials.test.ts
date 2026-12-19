import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { crc32, deflateRawSync, deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnnotationOp, CourseId, FolderId, MaterialId } from "@hayzen/contracts";
import { CURRENT_SCHEMA_VERSION } from "../db/schema.js";
import { createSqliteSemesterStore } from "../store/sqlite-store.js";
import { cleanupTempDirs, makeTempDir, startTestServer } from "../test-support.js";
import {
  decodeXmlEntities,
  extractDocumentPages,
  resolveBlobPath,
  writeBlob,
} from "./blob-store.js";
import {
  createNotebook,
  deleteFolder,
  deleteNotebook,
  saveFolder,
  updateNotebook,
} from "./notebooks.js";
import type { CourseMaterial, SemesterOrigin } from "@hayzen/contracts";
import type { BrightspaceBridge, SemesterStore } from "../interfaces.js";
import {
  downloadBrightspaceMaterial,
  importLocalMaterial,
  parseBrightspaceContentToc,
  prefetchBrightspacePdfs,
  wipeWithMaterialWritesStopped,
} from "./service.js";

afterEach(() => {
  vi.useRealTimers();
  cleanupTempDirs();
});

const BPLUS = "mat_demo_bplustree" as MaterialId;
const FSM = "mat_demo_fsm" as MaterialId;

/** Minimal valid-enough 2-page PDF whose content streams are FlateDecode-compressed. */
function buildSyntheticPdf(pageTexts: ReadonlyArray<string>): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  const kids = pageTexts.map((_, i) => `${3 + i * 2} 0 R`).join(" ");
  parts.push(Buffer.from("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n", "latin1"));
  parts.push(
    Buffer.from(
      `2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pageTexts.length} >>\nendobj\n`,
      "latin1",
    ),
  );
  pageTexts.forEach((text, i) => {
    const pageObj = 3 + i * 2;
    const contentObj = pageObj + 1;
    const compressed = deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td (${text}) Tj ET`, "latin1"));
    parts.push(
      Buffer.from(
        `${pageObj} 0 obj\n<< /Type /Page /Parent 2 0 R /Contents ${contentObj} 0 R >>\nendobj\n`,
        "latin1",
      ),
    );
    parts.push(
      Buffer.from(
        `${contentObj} 0 obj\n<< /Length ${compressed.byteLength} /Filter /FlateDecode >>\nstream\n`,
        "latin1",
      ),
    );
    parts.push(compressed);
    parts.push(Buffer.from("\nendstream\nendobj\n", "latin1"));
  });
  parts.push(Buffer.from("trailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1"));
  return Buffer.concat(parts);
}

/** Builds a real ZIP archive in memory (STORE or raw DEFLATE per entry) with valid CRCs and central directory. */
function buildZip(
  files: ReadonlyArray<{ name: string; data: string | Buffer; store?: boolean }>,
): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const raw = typeof file.data === "string" ? Buffer.from(file.data, "utf8") : file.data;
    const method = file.store ? 0 : 8;
    const body = method === 0 ? raw : deflateRawSync(raw);
    const name = Buffer.from(file.name, "utf8");
    const crc = crc32(raw) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

/** Byte offset of an entry's central-directory header (for tampering tests). */
function centralHeaderOffset(zip: Buffer, name: string): number {
  let p = zip.readUInt32LE(zip.length - 22 + 16);
  while (p < zip.length - 22) {
    const nameLen = zip.readUInt16LE(p + 28);
    if (zip.toString("utf8", p + 46, p + 46 + nameLen) === name) return p;
    p += 46 + nameLen + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  throw new Error(`no central entry ${name}`);
}

const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const NS_P =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** A slide/notes shape: each inner array is one `<a:p>` paragraph made of `<a:r><a:t>` runs ("\n" = `<a:br/>`). */
function pptShape(paragraphs: ReadonlyArray<ReadonlyArray<string>>, placeholder?: string): string {
  const ph = placeholder ? `<p:nvPr><p:ph type="${placeholder}"/></p:nvPr>` : "<p:nvPr/>";
  const body = paragraphs
    .map((runs) => {
      const inner = runs
        .map((t) => (t === "\n" ? "<a:br/>" : `<a:r><a:rPr lang="en-CA"/><a:t>${t}</a:t></a:r>`))
        .join("");
      return `<a:p><a:pPr lvl="0"/>${inner}</a:p>`;
    })
    .join("");
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="S"/><p:cNvSpPr/>${ph}</p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${body}</p:txBody></p:sp>`;
}

function pptPart(root: "p:sld" | "p:notes", shapes: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><${root} ${NS_P}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></${root}>`;
}

function rels(list: ReadonlyArray<{ id: string; type: string; target: string }>): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${REL_NS}">${list
    .map((r) => `<Relationship Id="${r.id}" Type="${REL_TYPE}/${r.type}" Target="${r.target}"/>`)
    .join("")}</Relationships>`;
}

/**
 * Three-slide deck whose slide files are numbered out of presentation order (PowerPoint keeps part names
 * when slides are reordered), with entity-escaped text, a `<a:br/>`, speaker notes, and one STORE entry.
 */
function buildSyntheticPptx(): Buffer {
  const slide1 = pptPart(
    "p:sld",
    pptShape([["Dijkstra &amp; Prim"], ["Greedy ", "edge relaxation: d[v] &lt; d[u] + w"]]),
  );
  const slide2 = pptPart(
    "p:sld",
    pptShape([["Heap invariants"]]) +
      pptShape([
        ["Parent &#8804; child &#x2014; &quot;min-heap&quot;"],
        ["Sift-up", "\n", "sift-down"],
      ]),
  );
  const slide10 = pptPart(
    "p:sld",
    pptShape([["Amortized analysis"], ["Fibonacci heap decrease-key is O(1) amortized"]]),
  );
  const notes1 = pptPart(
    "p:notes",
    pptShape([[""]], "sldImg") +
      pptShape([["Remind class: Prim&apos;s cut property proof on midterm"]], "body") +
      pptShape([["1"]], "sldNum"),
  );
  const notes10 = pptPart("p:notes", pptShape([["   "]], "body") + pptShape([["3"]], "sldNum"));
  return buildZip([
    {
      name: "[Content_Types].xml",
      data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      store: true,
    },
    {
      name: "ppt/presentation.xml",
      data: `<?xml version="1.0"?><p:presentation ${NS_P}><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/><p:sldId id="258" r:id="rId4"/></p:sldIdLst></p:presentation>`,
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: rels([
        { id: "rId2", type: "slide", target: "slides/slide1.xml" },
        { id: "rId3", type: "slide", target: "slides/slide10.xml" },
        { id: "rId4", type: "slide", target: "slides/slide2.xml" },
      ]),
    },
    { name: "ppt/slides/slide2.xml", data: slide2 },
    { name: "ppt/slides/slide1.xml", data: slide1 },
    { name: "ppt/slides/slide10.xml", data: slide10, store: true },
    {
      name: "ppt/slides/_rels/slide1.xml.rels",
      data: rels([{ id: "rId1", type: "notesSlide", target: "../notesSlides/notesSlide7.xml" }]),
    },
    {
      name: "ppt/slides/_rels/slide10.xml.rels",
      data: rels([{ id: "rId1", type: "notesSlide", target: "../notesSlides/notesSlide1.xml" }]),
    },
    {
      name: "ppt/slides/_rels/slide2.xml.rels",
      data: rels([{ id: "rId1", type: "slideLayout", target: "../slideLayouts/slideLayout1.xml" }]),
    },
    { name: "ppt/notesSlides/notesSlide7.xml", data: notes1 },
    { name: "ppt/notesSlides/notesSlide1.xml", data: notes10 },
    {
      name: "ppt/notesSlides/notesSlide2.xml",
      data: pptPart("p:notes", pptShape([["Orphaned notes part"]], "body")),
    },
  ]);
}

function wordParagraph(text: string, style?: string): string {
  const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function buildSyntheticDocx(bodyXml: string): Buffer {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}<w:sectPr/></w:body></w:document>`;
  return buildZip([
    {
      name: "[Content_Types].xml",
      data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    },
    {
      name: "_rels/.rels",
      data: rels([{ id: "rId1", type: "officeDocument", target: "word/document.xml" }]),
    },
    { name: "word/document.xml", data: document },
  ]);
}

describe("SQLite v3 materials schema & demo study data", () => {
  it("migrates every database to the current schema version with FTS5 + annotation op tables", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    await store.getSemester();
    await store.close();

    expect(CURRENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(3);
    for (const file of ["config.db", "demo.db"]) {
      const db = new DatabaseSync(join(dir, file));
      try {
        const { user_version } = db.prepare("PRAGMA user_version").get() as {
          user_version: number;
        };
        expect(user_version).toBe(CURRENT_SCHEMA_VERSION);
        const names = (
          db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table')").all() as Array<{
            name: string;
          }>
        ).map((r) => r.name);
        for (const table of [
          "materials",
          "material_pages",
          "material_chunks_fts",
          "annotations",
          "annotation_ops",
          "flashcards",
          "note_folders",
        ]) {
          expect(names).toContain(table);
        }
        const fts = db
          .prepare("SELECT sql FROM sqlite_master WHERE name = 'material_chunks_fts'")
          .get() as { sql: string };
        expect(fts.sql.toLowerCase()).toContain("fts5");
      } finally {
        db.close();
      }
    }
    // Real student data file is never created by a demo-only session.
    expect(existsSync(join(dir, "hayzen.db"))).toBe(false);
  });

  it("seeds demo materials, annotations, and flashcards exactly once", async () => {
    const dir = makeTempDir();
    let store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const materials = await store.listMaterials();
      expect(materials.map((m) => m.id).sort()).toEqual([BPLUS, FSM]);
      expect(materials.every((m) => m.downloadState === "indexed" && m.pageCount >= 1)).toBe(true);
      expect((await store.listAnnotations()).map((a) => a.tag).sort()).toEqual([
        "confused",
        "exam",
      ]);
      expect(await store.listFlashcards({ dueOnly: false })).toHaveLength(3);
    } finally {
      await store.close();
    }

    // Reopening does not duplicate seed rows.
    store = createSqliteSemesterStore({ dataDir: dir });
    try {
      expect(await store.listMaterials()).toHaveLength(2);
      expect(await store.listFlashcards({ dueOnly: false })).toHaveLength(3);
    } finally {
      await store.close();
    }
  });
});

describe("importLocalMaterial", () => {
  it("imports Markdown into pages + content-addressed blob storage and dedupes by SHA-256", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const courseId = (await store.getSemester()).courses[0]!.id;
      const md =
        "# Graph Algorithms\n\n## Dijkstra\nRelax every outgoing edge using a binary heap priority queue.\n\n## Bellman-Ford\nHandles negative edge weights in O(VE).";
      const first = await importLocalMaterial(dir, store, {
        courseId,
        fileName: "graphs.md",
        mimeType: "application/octet-stream",
        content: md,
        isBase64: false,
      });
      expect(first.mimeType).toBe("text/markdown");
      expect(first.sourceKind).toBe("local_import");
      expect(first.title).toBe("graphs");
      expect(first.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(first.byteSize).toBe(Buffer.byteLength(md));
      const blobPath = resolveBlobPath(dir, first.sha256!);
      expect(blobPath).not.toBeNull();
      expect(readFileSync(blobPath!, "utf8")).toBe(md);

      const pages = await store.readMaterialPages(first.id, 1, 10);
      expect(pages.map((p) => p.textContent).join("\n")).toContain("binary heap");

      const again = await importLocalMaterial(dir, store, {
        courseId,
        fileName: "graphs-copy.md",
        mimeType: "text/markdown",
        content: Buffer.from(md).toString("base64"),
      });
      expect(again.id).toBe(first.id);
      expect(
        (await store.listMaterials(courseId)).filter((m) => m.sha256 === first.sha256),
      ).toHaveLength(1);

      await expect(
        importLocalMaterial(dir, store, {
          fileName: "empty.md",
          mimeType: "text/markdown",
          content: "",
          isBase64: false,
        }),
      ).rejects.toMatchObject({ code: "Invalid" });
    } finally {
      await store.close();
    }
  });

  it("extracts per-page text from a synthetic FlateDecode PDF and indexes it for search", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const pdf = buildSyntheticPdf([
        "Kruskal minimum spanning forest",
        "Tarjan strongly connected components",
      ]);
      const mat = await importLocalMaterial(dir, store, {
        fileName: "graphs-week7.pdf",
        mimeType: "application/pdf",
        content: pdf.toString("base64"),
      });
      expect(mat.mimeType).toBe("application/pdf");
      expect(mat.pageCount).toBe(2);
      const pages = await store.readMaterialPages(mat.id, 1, 2);
      expect(pages).toHaveLength(2);
      expect(pages[0]!.textContent).toContain("Kruskal minimum spanning forest");
      expect(pages[1]!.textContent).toContain("Tarjan strongly connected components");

      const hits = await store.searchMaterials({ query: "Tarjan" });
      expect(hits[0]).toMatchObject({ materialId: mat.id, pageNumber: 2 });
    } finally {
      await store.close();
    }
  });
});

describe("OOXML (.pptx / .docx) extraction", () => {
  it("imports a multi-slide .pptx into one page per slide in presentation order, with notes, and indexes it for BM25", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const mat = await importLocalMaterial(dir, store, {
        fileName: "COMP2402 L07 Heaps.pptx",
        mimeType: "application/octet-stream",
        content: buildSyntheticPptx().toString("base64"),
      });
      expect(mat.mimeType).toBe(PPTX_MIME);
      expect(mat.pageCount).toBe(3);

      const pages = await store.readMaterialPages(mat.id, 1, 3);
      expect(pages.map((p) => p.pageNumber)).toEqual([1, 2, 3]);
      expect(pages.map((p) => p.heading)).toEqual([
        "Dijkstra & Prim",
        "Amortized analysis",
        "Heap invariants",
      ]);
      expect(pages[0]!.textContent).toBe(
        "Dijkstra & Prim\nGreedy edge relaxation: d[v] < d[u] + w\n\nNotes:\nRemind class: Prim's cut property proof on midterm",
      );
      // Whitespace-only notes and the slide-number placeholder are dropped.
      expect(pages[1]!.textContent).toBe(
        "Amortized analysis\nFibonacci heap decrease-key is O(1) amortized",
      );
      // slide2.xml has relationships but no notesSlide link, so it never borrows the orphaned notesSlide2.xml.
      expect(pages[2]!.textContent).toBe(
        'Heap invariants\nParent \u2264 child \u2014 "min-heap"\nSift-up\nsift-down',
      );

      const fib = await store.searchMaterials({ query: "Fibonacci decrease-key" });
      expect(fib[0]).toMatchObject({ materialId: mat.id, pageNumber: 2 });
      const notesHit = await store.searchMaterials({ query: "cut property", materialId: mat.id });
      expect(notesHit[0]).toMatchObject({ materialId: mat.id, pageNumber: 1 });
      const heap = await store.searchMaterials({ query: "invariants", materialId: mat.id });
      expect(heap[0]).toMatchObject({ pageNumber: 3 });
    } finally {
      await store.close();
    }
  });

  it("falls back to numeric slide order and same-numbered notes when presentation.xml and .rels are absent", async () => {
    const shape = (t: string) => pptPart("p:sld", pptShape([[t]]));
    const zip = buildZip([
      { name: "ppt/slides/slide11.xml", data: shape("Eleven") },
      { name: "ppt/slides/slide2.xml", data: shape("Two") },
      { name: "ppt/slides/slide1.xml", data: shape("") },
      {
        name: "ppt/notesSlides/notesSlide2.xml",
        data: pptPart("p:notes", pptShape([["Say two"]], "body")),
      },
      { name: "ppt/media/image1.png", data: Buffer.alloc(64, 1), store: true },
    ]);
    const { pageCount, pages } = await extractDocumentPages(
      zip,
      "application/octet-stream",
      "deck.PPTX",
    );
    expect(pageCount).toBe(3);
    expect(pages).toEqual([
      { pageNumber: 1, heading: "Slide 1", textContent: "" },
      { pageNumber: 2, heading: "Two", textContent: "Two\n\nNotes:\nSay two" },
      { pageNumber: 3, heading: "Eleven", textContent: "Eleven" },
    ]);
  });

  it("imports a .docx by paragraphs, honours page breaks, and makes it searchable", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const body =
        wordParagraph("Finite State Machines", "Title") +
        `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>A Moore machine&apos;s outputs depend only on state.</w:t></w:r></w:p>` +
        `<w:p><w:r><w:t>Setup time</w:t></w:r><w:r><w:tab/><w:t>t</w:t></w:r><w:r><w:br/><w:t>hold &gt; 0 ns</w:t></w:r></w:p>` +
        `<w:p><w:r><w:br w:type="page"/></w:r></w:p>` +
        wordParagraph("Karnaugh Maps", "Heading1") +
        wordParagraph("Group adjacent 1s in powers of two &amp; read off prime implicants.") +
        `<w:p><w:del><w:r><w:delText>deleted tracked text</w:delText></w:r></w:del><w:r><w:t/></w:r></w:p>`;
      const mat = await importLocalMaterial(dir, store, {
        fileName: "sysc2310-notes.docx",
        mimeType: DOCX_MIME,
        content: buildSyntheticDocx(body).toString("base64"),
      });
      expect(mat.mimeType).toBe(DOCX_MIME);
      expect(mat.pageCount).toBe(2);
      const pages = await store.readMaterialPages(mat.id, 1, 2);
      expect(pages[0]!.heading).toBe("Finite State Machines");
      expect(pages[0]!.textContent).toBe(
        "# Finite State Machines\nA Moore machine's outputs depend only on state.\nSetup time\tt\nhold > 0 ns",
      );
      expect(pages[1]!.heading).toBe("Karnaugh Maps");
      expect(pages[1]!.textContent).toBe(
        "# Karnaugh Maps\nGroup adjacent 1s in powers of two & read off prime implicants.",
      );
      expect(pages.map((p) => p.textContent).join("\n")).not.toContain("deleted tracked text");

      const hits = await store.searchMaterials({ query: "prime implicants" });
      expect(hits[0]).toMatchObject({ materialId: mat.id, pageNumber: 2 });
      expect(
        (await store.searchMaterials({ query: "Moore", materialId: mat.id }))[0],
      ).toMatchObject({ pageNumber: 1 });
    } finally {
      await store.close();
    }
  });

  it("segments a long unbroken .docx with segmentTextDocument", async () => {
    const paragraphs = Array.from({ length: 60 }, (_, i) =>
      wordParagraph(`Paragraph ${i + 1}: ${"lorem ipsum ".repeat(10)}`),
    ).join("");
    const { pageCount, pages } = await extractDocumentPages(
      buildSyntheticDocx(paragraphs),
      DOCX_MIME,
      "long.docx",
    );
    expect(pageCount).toBeGreaterThan(1);
    expect(pages.every((p, i) => p.pageNumber === i + 1 && p.textContent.length <= 3600)).toBe(
      true,
    );
    expect(pages.at(-1)!.textContent).toContain("Paragraph 60:");
  });

  it("refuses zip bombs, lying headers, corrupt CRCs, and non-ZIP bytes without throwing", async () => {
    const empty = (bytes: Buffer, name = "x.docx") => extractDocumentPages(bytes, DOCX_MIME, name);
    const emptyResult = {
      pageCount: 1,
      pages: [{ pageNumber: 1, heading: "x.docx", textContent: "" }],
    };

    // 64 MiB of zeros deflates to ~64 KiB but exceeds the per-entry inflate cap.
    const bomb = buildZip([
      { name: "word/document.xml", data: Buffer.alloc(64 * 1024 * 1024, 0x20) },
    ]);
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(await empty(bomb)).toEqual(emptyResult);

    // A header that understates the inflated size is caught by maxOutputLength, not trusted.
    const doc = buildSyntheticDocx(wordParagraph("Hello world") + wordParagraph("x".repeat(5000)));
    const lying = Buffer.from(doc);
    lying.writeUInt32LE(100, centralHeaderOffset(lying, "word/document.xml") + 24);
    expect(await empty(lying)).toEqual(emptyResult);

    const corrupt = Buffer.from(doc);
    corrupt.writeUInt32LE(0xdeadbeef, centralHeaderOffset(corrupt, "word/document.xml") + 16);
    expect(await empty(corrupt)).toEqual(emptyResult);

    expect(await empty(Buffer.from("PK\u0003\u0004 definitely not a zip"))).toEqual(emptyResult);
    expect(await empty(Buffer.alloc(0))).toEqual(emptyResult);
    expect(await empty(doc.subarray(0, doc.length - 5))).toEqual(emptyResult);
    expect((await extractDocumentPages(doc, DOCX_MIME, "x.docx")).pages[0]!.textContent).toContain(
      "Hello world",
    );
  });

  it("decodes named and numeric XML entities exactly once", () => {
    expect(
      decodeXmlEntities(
        "a &amp;lt; b &lt; c &gt; &quot;d&quot; &apos;e&apos; &#65;&#x42;&#X43; &#xD800; &bogus;",
      ),
    ).toBe("a &lt; b < c > \"d\" 'e' ABC  &bogus;");
  });
});

describe("notebooks & folders", () => {
  it("creates notebooks in a folder's class, grows pages, and keeps notebooks when their folder goes", async () => {
    const store = createSqliteSemesterStore({ dataDir: makeTempDir() });
    try {
      const course = "course_comp" as CourseId;
      const folder = await saveFolder(store, { name: "Midterm prep", courseId: course });
      const nb = await createNotebook(store, {
        title: "Week 5",
        folderId: folder.id,
        paper: "grid",
      });
      expect(nb).toMatchObject({
        sourceKind: "notebook",
        courseId: course,
        folderId: folder.id,
        pageCount: 1,
      });
      expect(nb.notebook?.pages).toEqual([{ paper: "grid", id: expect.stringMatching(/^pg_/) }]);

      const grown = await updateNotebook(store, {
        id: nb.id,
        pages: [{ paper: "grid" }, { paper: "lined" }],
      });
      expect(grown.pageCount).toBe(2);
      expect(grown.notebook?.pages[0]?.id).toBe(nb.notebook?.pages[0]?.id);
      expect(grown.notebook?.pages[1]?.id).toMatch(/^pg_/);
      await expect(
        updateNotebook(store, { id: nb.id, pages: [{ paper: "blank" }] }),
      ).rejects.toMatchObject({ code: "Invalid" });

      const unfiled = await updateNotebook(store, {
        id: nb.id,
        folderId: null,
        courseId: null,
        title: "Week 5 notes",
      });
      expect(unfiled.folderId).toBeUndefined();
      expect(unfiled.courseId).toBeUndefined();
      expect(unfiled.title).toBe("Week 5 notes");

      // Moving a folder to another class carries its notebooks along.
      await updateNotebook(store, { id: nb.id, folderId: folder.id });
      const other = "course_sysc" as CourseId;
      await saveFolder(store, { id: folder.id, name: "Midterm prep", courseId: other });
      expect((await store.getMaterial(nb.id))?.courseId).toBe(other);

      expect(await deleteFolder(store, folder.id)).toBe(true);
      expect(await store.listFolders()).toEqual([]);
      const kept = await store.getMaterial(nb.id);
      expect(kept?.folderId).toBeUndefined();
      expect(kept?.courseId).toBe(other);

      await expect(
        createNotebook(store, { title: "x", folderId: "fld_missing" as FolderId, paper: "blank" }),
      ).rejects.toMatchObject({ code: "NotFound" });
      await expect(deleteNotebook(store, BPLUS)).rejects.toMatchObject({ code: "NotFound" });
      expect(await deleteNotebook(store, nb.id)).toBe(true);
      expect(await store.getMaterial(nb.id)).toBeNull();
    } finally {
      await store.close();
    }
  });
});

describe("FTS5 BM25 searchMaterials", () => {
  it("ranks relevant passages first and honours course/material filters", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const semester = await store.getSemester();
      const [comp, sysc] = semester.courses;

      const hits = await store.searchMaterials({ query: "internal node split push up" });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]!.materialId).toBe(BPLUS);
      expect(hits[0]!.snippet).toMatch(/\[/);
      expect(typeof hits[0]!.score).toBe("number");

      const holdTime = await store.searchMaterials({ query: "hold time" });
      expect(holdTime[0]!.materialId).toBe(FSM);

      expect(await store.searchMaterials({ query: "hold time", courseId: comp!.id })).toEqual([]);
      expect(
        (await store.searchMaterials({ query: "hold time", courseId: sysc!.id }))[0]!.materialId,
      ).toBe(FSM);
      expect(await store.searchMaterials({ query: "hold", materialId: BPLUS })).toEqual([]);
      expect(await store.searchMaterials({ query: "a ? !" })).toEqual([]);
      expect((await store.searchMaterials({ query: "tree", limit: 1 })).length).toBeLessThanOrEqual(
        1,
      );
    } finally {
      await store.close();
    }
  });
});

describe("annotations & monotonic annotation_ops", () => {
  it("assigns increasing seqs, supports sinceSeq catch-up, and pushes ops live to subscribers", async () => {
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    const live: AnnotationOp[] = [];
    const unsubscribe = store.subscribeAnnotations((op) => live.push(op));
    try {
      const baseline = await store.listAnnotationOps(0);
      const baseSeq = baseline.at(-1)?.seq ?? 0;

      const a = await store.upsertAnnotation({
        materialId: BPLUS,
        pageNumber: 1,
        kind: "highlight",
        color: "yellow",
        tag: "key",
        quote: "copy up",
        deviceId: "ipad-1",
      });
      const b = await store.upsertAnnotation({
        materialId: FSM,
        pageNumber: 1,
        kind: "note",
        comment: "Mealy is faster",
      });
      const edited = await store.upsertAnnotation({
        id: a.annotation.id,
        materialId: BPLUS,
        pageNumber: 1,
        kind: "highlight",
        tag: "exam",
        quote: "copy up",
        deviceId: "ipad-1",
      });
      const removed = await store.deleteAnnotation(b.annotation.id, "ipad-1");

      expect(edited.annotation.id).toBe(a.annotation.id);
      expect(edited.annotation.tag).toBe("exam");
      expect(removed.deleted).toBe(true);
      expect(removed.op?.opType).toBe("delete");

      const seqs = [a.op.seq, b.op.seq, edited.op.seq, removed.op!.seq];
      expect(seqs[0]).toBeGreaterThan(baseSeq);
      for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBeGreaterThan(seqs[i - 1]!);
      expect(a.op.deviceId).toBe("ipad-1");
      expect(b.op.deviceId).toBe("desktop");

      // Live push arrives in commit order.
      expect(live.map((op) => op.seq)).toEqual(seqs);

      // Catch-up after the first op returns only later ops; material filter applies.
      expect((await store.listAnnotationOps(a.op.seq)).map((op) => op.seq)).toEqual(seqs.slice(1));
      expect((await store.listAnnotationOps(baseSeq, BPLUS)).map((op) => op.opId)).toEqual([
        a.op.opId,
        edited.op.opId,
      ]);

      expect(
        (await store.listAnnotations({ materialId: FSM })).some((x) => x.id === b.annotation.id),
      ).toBe(false);
      expect(await store.deleteAnnotation(b.annotation.id)).toMatchObject({ deleted: false });

      unsubscribe();
      await store.upsertAnnotation({
        materialId: FSM,
        pageNumber: 1,
        kind: "note",
        comment: "after unsubscribe",
      });
      expect(live).toHaveLength(4);
    } finally {
      unsubscribe();
      await store.close();
    }
  });
});

describe("flashcards & FSRS", () => {
  it("creates cards and schedules reviews deterministically for a fixed clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-01T15:00:00.000Z"));
    const dir = makeTempDir();
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const courseId = (await store.getSemester()).courses[0]!.id as CourseId;
      const created = await store.createFlashcards([
        {
          courseId,
          materialId: BPLUS,
          pageNumber: 1,
          front: "  Leaf split?  ",
          back: "Copy up",
          tags: ["btree"],
        },
        {
          courseId,
          materialId: BPLUS,
          pageNumber: 1,
          front: "Leaf split?",
          back: "Copy up",
          tags: ["btree"],
        },
        { courseId, front: "Internal split?", back: "Push up" },
      ]);
      expect(created).toHaveLength(3);
      expect(created[0]!.front).toBe("Leaf split?");
      expect(
        created.every(
          (c) => c.state === "new" && c.reps === 0 && c.dueAt === "2026-10-01T15:00:00.000Z",
        ),
      ).toBe(true);

      const goodA = await store.reviewFlashcard(created[0]!.id, 3);
      const goodB = await store.reviewFlashcard(created[1]!.id, 3);
      const strip = (c: typeof goodA) => ({
        state: c.state,
        stability: c.stability,
        difficulty: c.difficulty,
        dueAt: c.dueAt,
        reps: c.reps,
        lapses: c.lapses,
        lastReviewedAt: c.lastReviewedAt,
      });
      expect(strip(goodA)).toEqual(strip(goodB));
      expect(goodA.reps).toBe(1);
      expect(goodA.state).not.toBe("new");
      expect(goodA.lastReviewedAt).toBe("2026-10-01T15:00:00.000Z");
      expect(Date.parse(goodA.dueAt)).toBeGreaterThan(Date.parse("2026-10-01T15:00:00.000Z"));

      const again = await store.reviewFlashcard(created[2]!.id, 1);
      expect(Date.parse(again.dueAt)).toBeLessThan(Date.parse(goodA.dueAt));

      // Reviewed cards leave the due queue; the never-reviewed demo cards remain due.
      const due = await store.listFlashcards({ dueOnly: true });
      expect(due.some((c) => c.id === goodA.id)).toBe(false);
      expect(due.filter((c) => c.id.startsWith("fc_demo_"))).toHaveLength(3);
      expect(
        await store.listFlashcards({ courseId, materialId: BPLUS, dueOnly: false }),
      ).toHaveLength(4);

      await expect(store.reviewFlashcard("fc_missing" as never, 3)).rejects.toMatchObject({
        code: "NotFound",
      });
      expect(await store.deleteFlashcard(created[2]!.id)).toBe(true);
      expect(await store.deleteFlashcard(created[2]!.id)).toBe(false);
    } finally {
      await store.close();
    }
  });
});

describe("parseBrightspaceContentToc", () => {
  it("walks nested modules, skips hidden items, non-files, video/zip binaries, and duplicates", () => {
    const toc = {
      Modules: [
        {
          Title: "Week 1",
          Topics: [
            {
              TopicId: 11,
              Title: "Course Outline",
              Url: "/content/enforced/1-COMP/Outline%20F26.pdf",
              TopicType: 1,
              LastModifiedDate: "2026-09-02T10:00:00Z",
            },
            {
              TopicId: 12,
              Title: "Hidden draft",
              Url: "/content/enforced/1-COMP/draft.pdf",
              TopicType: 1,
              IsHidden: true,
            },
            {
              TopicId: 13,
              Title: "Lecture recording",
              Url: "/content/enforced/1-COMP/lec1.mp4",
              TopicType: 1,
            },
            {
              TopicId: 14,
              Title: "External link",
              Url: "https://example.edu/page",
              TopicType: 3,
              TypeIdentifier: "Link",
            },
            {
              TopicId: 15,
              Title: "Starter code",
              Url: "/content/enforced/1-COMP/starter.zip",
              TypeIdentifier: "File",
            },
          ],
          Modules: [
            {
              Title: "Slides",
              Topics: [
                {
                  TopicId: 21,
                  Title: "  Lecture 1 Slides ",
                  Url: "/content/enforced/1-COMP/L01.pptx?ou=1",
                  TypeIdentifier: "File",
                },
                {
                  TopicId: 11,
                  Title: "Outline (duplicate link)",
                  Url: "/content/enforced/1-COMP/Outline%20F26.pdf",
                  TopicType: 1,
                },
              ],
            },
          ],
        },
        {
          Title: "Instructor only",
          IsHidden: true,
          Topics: [{ TopicId: 31, Title: "Answer key", Url: "/x/key.pdf", TopicType: 1 }],
        },
        { Title: "Bad topics", Topics: [{ Title: "no id", Url: "/x/a.pdf", TopicType: 1 }] },
      ],
    };

    const observedAt = "2026-09-10T00:00:00.000Z";
    const mats = parseBrightspaceContentToc(toc, "crs_comp" as CourseId, "123456", observedAt);
    expect(mats.map((m) => m.id)).toEqual(["mat_bs_123456_11", "mat_bs_123456_21"]);

    const live = parseBrightspaceContentToc(
      toc,
      "crs_comp" as CourseId,
      "123456",
      observedAt,
      "https://courses.example.edu",
    );
    expect(
      live.filter((m) => m.mimeType === "application/vnd.hayzen.link").map((m) => m.remoteUrl),
    ).toEqual([
      "https://courses.example.edu/d2l/le/content/123456/viewContent/13/View",
      "https://courses.example.edu/d2l/le/content/123456/viewContent/14/View",
    ]);
    const [outline, slides] = mats;
    expect(outline).toMatchObject({
      courseId: "crs_comp",
      sourceKind: "brightspace_content",
      modulePath: "Week 1",
      title: "Course Outline",
      fileName: "Outline F26.pdf",
      mimeType: "application/pdf",
      downloadState: "metadata",
      remoteOrgUnitId: "123456",
      remoteTopicId: "11",
      createdAt: observedAt,
      updatedAt: "2026-09-02T10:00:00Z",
    });
    expect(slides).toMatchObject({
      modulePath: "Week 1 / Slides",
      title: "Lecture 1 Slides",
      fileName: "L01.pptx",
      mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      updatedAt: observedAt,
    });

    expect(parseBrightspaceContentToc(null, "crs" as CourseId, "1", observedAt)).toEqual([]);
    expect(
      parseBrightspaceContentToc({ Modules: "nope" }, "crs" as CourseId, "1", observedAt),
    ).toEqual([]);
  });
});

describe("GET /files/:sha256 byte-range streaming", () => {
  it("serves 200 full, 206 partial, 416 unsatisfiable, and 401 without a valid token", async () => {
    const server = await startTestServer();
    try {
      const body = "0123456789abcdefghijklmnopqrstuvwxyz";
      const mat = await importLocalMaterial(server.dir, server.store, {
        fileName: "range.txt",
        mimeType: "text/plain",
        content: body,
        isBase64: false,
      });
      const url = `${server.rpc.httpUrl}/files/${mat.sha256}`;
      const auth = { authorization: `Bearer ${server.rpc.token}` };

      const full = await fetch(url, { headers: auth });
      expect(full.status).toBe(200);
      expect(full.headers.get("accept-ranges")).toBe("bytes");
      expect(full.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(await full.text()).toBe(body);

      const partial = await fetch(url, { headers: { ...auth, range: "bytes=10-15" } });
      expect(partial.status).toBe(206);
      expect(partial.headers.get("content-range")).toBe(`bytes 10-15/${body.length}`);
      expect(await partial.text()).toBe("abcdef");

      const openEnded = await fetch(`${url}?token=${server.rpc.token}`, {
        headers: { range: "bytes=30-" },
      });
      expect(openEnded.status).toBe(206);
      expect(await openEnded.text()).toBe("uvwxyz");

      const unsatisfiable = await fetch(url, { headers: { ...auth, range: "bytes=999-1000" } });
      expect(unsatisfiable.status).toBe(416);
      expect(unsatisfiable.headers.get("content-range")).toBe(`bytes */${body.length}`);
      await unsatisfiable.arrayBuffer();

      const head = await fetch(url, { method: "HEAD", headers: auth });
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).toBe(String(body.length));

      for (const headers of [{}, { authorization: "Bearer wrong-token" }]) {
        const denied = await fetch(url, { headers });
        expect(denied.status).toBe(401);
        await denied.arrayBuffer();
      }

      const notFound = await fetch(`${server.rpc.httpUrl}/files/${"0".repeat(64)}`, {
        headers: auth,
      });
      expect(notFound.status).toBe(404);
      const traversal = await fetch(`${server.rpc.httpUrl}/files/..%2Fconfig.db`, {
        headers: auth,
      });
      expect(traversal.status).toBe(404);
    } finally {
      await server.close();
    }
  });
});

describe("prefetchBrightspacePdfs", () => {
  const remote = (id: string, over: Partial<CourseMaterial> = {}): CourseMaterial => ({
    id: id as MaterialId,
    courseId: "crs_comp" as CourseId,
    sourceKind: "brightspace_content",
    modulePath: "Week 1",
    title: id,
    fileName: `${id}.pdf`,
    mimeType: "application/pdf",
    byteSize: 0,
    pageCount: 0,
    downloadState: "metadata",
    remoteOrgUnitId: "123",
    remoteTopicId: String(id.length),
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...over,
  });

  const fakeStore = (materials: CourseMaterial[], origin: SemesterOrigin = "real") => {
    const byId = new Map(materials.map((m) => [m.id, m]));
    return {
      getOrigin: async () => origin,
      listMaterials: async () => [...byId.values()],
      getMaterial: async (id: MaterialId) => byId.get(id) ?? null,
      upsertMaterial: async (m: CourseMaterial) => {
        byId.set(m.id, m);
        return m;
      },
    } as unknown as SemesterStore & { listMaterials: () => Promise<CourseMaterial[]> };
  };

  const bridgeReturning = (res: { status: number; redirectedToSso: boolean; bytes?: Buffer }) => {
    const fetchBinary = vi.fn(async () => ({
      status: res.status,
      bytes: res.bytes ?? Buffer.alloc(0),
      contentType: "application/pdf",
      redirectedToSso: res.redirectedToSso,
    }));
    return { bridge: { fetchBinary } as unknown as BrightspaceBridge, fetchBinary };
  };

  it("prefetches HTML outlines and extracts readable grading rows", async () => {
    const store = fakeStore([
      remote("outline", { fileName: "outline.htm", mimeType: "text/html" }),
    ]);
    const bytes = Buffer.from(
      "<head><title>Hidden</title></head><script>bad()</script><h2>Grades</h2><tr><td>Final</td><td>60&#37;</td></tr>",
    );
    const { bridge } = bridgeReturning({ status: 200, redirectedToSso: false, bytes });
    expect(await prefetchBrightspacePdfs(makeTempDir(), store, bridge, "carleton")).toBe(1);
    const { pages } = await extractDocumentPages(bytes, "text/html", "outline.htm");
    expect(pages[0]?.heading).toBe("Grades");
    expect(pages[0]?.textContent).toContain("Final | 60%");
    expect(pages[0]?.textContent).not.toMatch(/Hidden|bad|<td>/);
  });

  it("downloads only listed-but-unfetched Brightspace PDFs", async () => {
    const store = fakeStore([
      remote("mat_a"),
      remote("mat_bb"),
      remote("mat_failed", { downloadState: "error" }),
      remote("mat_slides", { fileName: "w1.pptx", mimeType: "application/vnd.ms-powerpoint" }),
      remote("mat_local", { sourceKind: "local_import" }),
    ]);
    const { bridge, fetchBinary } = bridgeReturning({
      status: 200,
      redirectedToSso: false,
      bytes: buildSyntheticPdf(["hello"]),
    });

    expect(await prefetchBrightspacePdfs(makeTempDir(), store, bridge, "carleton")).toBe(2);
    expect(fetchBinary).toHaveBeenCalledTimes(2);
    const states = Object.fromEntries(
      (await store.listMaterials()).map((m) => [m.id, m.downloadState]),
    );
    expect(states).toMatchObject({
      mat_a: "indexed",
      mat_bb: "indexed",
      mat_failed: "error",
      mat_slides: "metadata",
    });
  });

  it("stops at the first expired session instead of hammering Brightspace", async () => {
    const store = fakeStore(
      ["mat_a", "mat_bb", "mat_ccc", "mat_dddd", "mat_eeeee", "mat_ffffff"].map((id) => remote(id)),
    );
    const { bridge, fetchBinary } = bridgeReturning({ status: 302, redirectedToSso: true });

    expect(await prefetchBrightspacePdfs(makeTempDir(), store, bridge, "carleton")).toBe(0);
    expect(fetchBinary.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("never touches demo materials", async () => {
    const { bridge, fetchBinary } = bridgeReturning({ status: 200, redirectedToSso: false });
    expect(
      await prefetchBrightspacePdfs(
        makeTempDir(),
        fakeStore([remote("mat_a")], "demo"),
        bridge,
        "carleton",
      ),
    ).toBe(0);
    expect(fetchBinary).not.toHaveBeenCalled();
  });

  it("coalesces a manual download racing prefetchBrightspacePdfs for the same file", async () => {
    const dir = makeTempDir();
    const store = fakeStore([remote("mat_a")]);
    let releaseFetch!: () => void;
    let fetchStarted!: () => void;
    const startedP = new Promise<void>((r) => {
      fetchStarted = r;
    });
    const gate = new Promise<void>((r) => {
      releaseFetch = r;
    });
    const pdfBytes = buildSyntheticPdf(["shared download"]);
    const fetchBinary = vi.fn(async () => {
      fetchStarted();
      await gate;
      return {
        status: 200,
        bytes: pdfBytes,
        contentType: "application/pdf",
        redirectedToSso: false,
      };
    });
    const bridge = { fetchBinary } as unknown as BrightspaceBridge;

    const prefetchP = prefetchBrightspacePdfs(dir, store, bridge, "carleton");
    await startedP;
    const manualP = downloadBrightspaceMaterial(
      dir,
      store,
      bridge,
      "carleton",
      "mat_a" as MaterialId,
    );
    releaseFetch();

    const [prefetchedCount, manualRes] = await Promise.all([prefetchP, manualP]);
    expect(fetchBinary).toHaveBeenCalledTimes(1);
    expect(prefetchedCount).toBe(1);
    expect(manualRes.downloadState).toBe("indexed");
  });

  it("does not write a real PDF into demo.db if demo mode loads mid-download", async () => {
    const dir = makeTempDir();
    let origin: SemesterOrigin = "real";
    const byId = new Map<MaterialId, CourseMaterial>([["mat_a" as MaterialId, remote("mat_a")]]);
    const upsertMaterial = vi.fn(async (m: CourseMaterial) => {
      byId.set(m.id, m);
      return m;
    });
    const store = {
      getOrigin: async () => origin,
      listMaterials: async () => [...byId.values()],
      getMaterial: async (id: MaterialId) => byId.get(id) ?? null,
      upsertMaterial,
    } as unknown as SemesterStore;

    let releaseFetch!: () => void;
    let fetchStarted!: () => void;
    const startedP = new Promise<void>((r) => {
      fetchStarted = r;
    });
    const gate = new Promise<void>((r) => {
      releaseFetch = r;
    });
    const pdfBytes = buildSyntheticPdf(["student private lecture"]);
    const fetchBinary = vi.fn(async () => {
      fetchStarted();
      await gate;
      return {
        status: 200,
        bytes: pdfBytes,
        contentType: "application/pdf",
        redirectedToSso: false,
      };
    });
    const bridge = { fetchBinary } as unknown as BrightspaceBridge;

    const prefetchP = prefetchBrightspacePdfs(dir, store, bridge, "carleton");
    await startedP;
    origin = "demo";
    releaseFetch();

    expect(await prefetchP).toBe(0);
    expect(upsertMaterial).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "blobs"))).toBe(false);
  });

  it("does not resurrect a material deleted or wiped mid-download", async () => {
    const dir = makeTempDir();
    const byId = new Map<MaterialId, CourseMaterial>([["mat_a" as MaterialId, remote("mat_a")]]);
    const upsertMaterial = vi.fn(async (m: CourseMaterial) => {
      byId.set(m.id, m);
      return m;
    });
    const store = {
      getOrigin: async () => "real" as SemesterOrigin,
      listMaterials: async () => [...byId.values()],
      getMaterial: async (id: MaterialId) => byId.get(id) ?? null,
      upsertMaterial,
    } as unknown as SemesterStore;

    let releaseFetch!: () => void;
    let fetchStarted!: () => void;
    const startedP = new Promise<void>((r) => {
      fetchStarted = r;
    });
    const gate = new Promise<void>((r) => {
      releaseFetch = r;
    });
    const pdfBytes = buildSyntheticPdf(["wiped lecture"]);
    const fetchBinary = vi.fn(async () => {
      fetchStarted();
      await gate;
      return {
        status: 200,
        bytes: pdfBytes,
        contentType: "application/pdf",
        redirectedToSso: false,
      };
    });
    const bridge = { fetchBinary } as unknown as BrightspaceBridge;

    const prefetchP = prefetchBrightspacePdfs(dir, store, bridge, "carleton");
    await startedP;
    byId.clear();
    releaseFetch();

    expect(await prefetchP).toBe(0);
    expect(upsertMaterial).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "blobs"))).toBe(false);
  });

  describe("wipe racing a material write", () => {
    interface WipeHooks {
      readonly onGetMaterial?: (startWipe: () => void) => void;
      readonly onShaLookup?: (startWipe: () => void) => void;
    }
    const wipingStore = (dir: string, materials: CourseMaterial[], hooks: WipeHooks = {}) => {
      const byId = new Map(materials.map((m) => [m.id, m]));
      const wipe = async () => {
        byId.clear();
        rmSync(join(dir, "blobs"), { recursive: true, force: true });
      };
      let wipeP: Promise<void> | undefined;
      const store = {
        getOrigin: async () => "real" as SemesterOrigin,
        listMaterials: async () => [...byId.values()],
        getMaterial: async (id: MaterialId) => {
          const row = byId.get(id) ?? null;
          hooks.onGetMaterial?.(startWipe);
          return row;
        },
        getMaterialBySha256: async () => {
          hooks.onShaLookup?.(startWipe);
          return null;
        },
        upsertMaterial: async (m: CourseMaterial) => {
          byId.set(m.id, m);
          return m;
        },
      } as unknown as SemesterStore;
      function startWipe() {
        wipeP = wipeWithMaterialWritesStopped(store, wipe);
      }
      return { store, byId, wiped: () => wipeP };
    };

    it("does not write a download back when the wipe lands after its last row check", async () => {
      const dir = makeTempDir();
      let reads = 0;
      const { store, byId, wiped } = wipingStore(dir, [remote("mat_a")], {
        onGetMaterial: (startWipe) => {
          if (++reads === 3) startWipe();
        },
      });
      const bytes = buildSyntheticPdf(["wiped lecture"]);
      const bridge = {
        fetchBinary: vi.fn(async () => ({
          status: 200,
          bytes,
          contentType: "application/pdf",
          redirectedToSso: false,
        })),
      } as unknown as BrightspaceBridge;

      await downloadBrightspaceMaterial(
        dir,
        store,
        bridge,
        "carleton",
        "mat_a" as MaterialId,
      ).catch(() => undefined);
      await wiped();

      expect(reads).toBe(3);
      expect(byId.size).toBe(0);
      expect(existsSync(join(dir, "blobs"))).toBe(false);
    });

    it("does not write an import back when the wipe lands mid-import", async () => {
      const dir = makeTempDir();
      const { store, byId, wiped } = wipingStore(dir, [], {
        onShaLookup: (startWipe) => startWipe(),
      });

      await importLocalMaterial(dir, store, {
        fileName: "notes.md",
        mimeType: "text/markdown",
        content: "# Week 1",
        isBase64: false,
      }).catch(() => undefined);
      await wiped();

      expect(byId.size).toBe(0);
      expect(existsSync(join(dir, "blobs"))).toBe(false);
    });

    it("refuses new downloads and imports until the wipe finishes", async () => {
      const dir = makeTempDir();
      const { store } = wipingStore(dir, [remote("mat_a")]);
      let finishWipe!: () => void;
      const wipeP = wipeWithMaterialWritesStopped(
        store,
        () =>
          new Promise<void>((r) => {
            finishWipe = r;
          }),
      );
      const fetchBinary = vi.fn();
      const bridge = { fetchBinary } as unknown as BrightspaceBridge;

      await expect(
        downloadBrightspaceMaterial(dir, store, bridge, "carleton", "mat_a" as MaterialId),
      ).rejects.toThrow(/being wiped/);
      await expect(
        importLocalMaterial(dir, store, {
          fileName: "notes.md",
          mimeType: "text/markdown",
          content: "# Week 1",
          isBase64: false,
        }),
      ).rejects.toThrow(/being wiped/);
      expect(fetchBinary).not.toHaveBeenCalled();

      finishWipe();
      await wipeP;
      expect(
        (
          await importLocalMaterial(dir, store, {
            fileName: "notes.md",
            mimeType: "text/markdown",
            content: "# Week 1",
            isBase64: false,
          })
        ).downloadState,
      ).toBe("indexed");
    });
  });

  it("stops on abort without marking the row error, while keeping a joined manual download alive", async () => {
    const dir = makeTempDir();
    const store = fakeStore([remote("mat_a"), remote("mat_bb"), remote("mat_ccc")]);
    const pdfBytes = buildSyntheticPdf(["still needed"]);

    // Case 1: aborted prefetch with no manual caller must leave the row in metadata state (not HTTP 0 error).
    let abortOnFetch!: AbortController;
    const bridge1 = {
      fetchBinary: vi.fn(async (_uni: string, _path: string, signal?: AbortSignal) => {
        abortOnFetch.abort();
        if (signal?.aborted) {
          // Matches Electron bridge.fetchBinary returning status 0 on AbortError.
          return {
            status: 0,
            bytes: Buffer.alloc(0),
            contentType: "application/octet-stream",
            redirectedToSso: false,
          };
        }
        return {
          status: 200,
          bytes: pdfBytes,
          contentType: "application/pdf",
          redirectedToSso: false,
        };
      }),
    } as unknown as BrightspaceBridge;
    abortOnFetch = new AbortController();
    await prefetchBrightspacePdfs(dir, store, bridge1, "carleton", abortOnFetch.signal);
    const afterAbort = Object.fromEntries(
      (await store.listMaterials()).map((m) => [m.id, m.downloadState]),
    );
    expect(afterAbort.mat_a).toBe("metadata");
    expect(afterAbort.mat_ccc).toBe("metadata");

    // Case 2: manual caller joined before prefetch aborted -> manual download still succeeds.
    const store2 = fakeStore([remote("mat_a")]);
    let fetchStarted!: () => void;
    let releaseFetch!: () => void;
    const startedP = new Promise<void>((r) => {
      fetchStarted = r;
    });
    const gate = new Promise<void>((r) => {
      releaseFetch = r;
    });
    const bridge2 = {
      fetchBinary: vi.fn(async (_uni: string, _path: string, signal?: AbortSignal) => {
        fetchStarted();
        await gate;
        if (signal?.aborted) {
          return {
            status: 0,
            bytes: Buffer.alloc(0),
            contentType: "application/octet-stream",
            redirectedToSso: false,
          };
        }
        return {
          status: 200,
          bytes: pdfBytes,
          contentType: "application/pdf",
          redirectedToSso: false,
        };
      }),
    } as unknown as BrightspaceBridge;

    const ac = new AbortController();
    const prefetchP = prefetchBrightspacePdfs(dir, store2, bridge2, "carleton", ac.signal);
    await startedP;
    const manualP = downloadBrightspaceMaterial(
      dir,
      store2,
      bridge2,
      "carleton",
      "mat_a" as MaterialId,
    );
    ac.abort();
    releaseFetch();

    await prefetchP;
    const manualRes = await manualP;
    expect(manualRes.downloadState).toBe("indexed");
    expect(bridge2.fetchBinary).toHaveBeenCalledTimes(1);
  });

  it("emits at most one semester revision notification for an entire prefetch run", async () => {
    const dir = makeTempDir("hayzen-prefetch-notify-");
    const store = createSqliteSemesterStore({ dataDir: dir });
    try {
      const pdfs = ["mat_1", "mat_2", "mat_3", "mat_4", "mat_5"].map((id, i) =>
        remote(id, { remoteTopicId: String(100 + i) }),
      );
      await store.applyBrightspaceSync({
        universityId: "carleton",
        courses: [],
        assessments: [],
        sources: [],
        materials: pdfs,
        proposedChanges: [],
        syncedAt: "2026-12-01T00:00:00.000Z",
      });
      // Drain the sync notification before subscribing.
      await new Promise((r) => setTimeout(r, 20));

      const revisions: number[] = [];
      const unsub = store.subscribe((evt) => revisions.push(evt.revision));
      const { bridge } = bridgeReturning({
        status: 200,
        redirectedToSso: false,
        bytes: buildSyntheticPdf(["lecture text"]),
      });

      expect(await prefetchBrightspacePdfs(dir, store, bridge, "carleton")).toBe(5);
      // Let async notify() resolve.
      await new Promise((r) => setTimeout(r, 20));
      unsub();

      expect(revisions).toHaveLength(1);
    } finally {
      await store.close();
    }
  });

  it("yields to the event loop while decompressing PDF streams and writing blobs", async () => {
    const dir = makeTempDir("hayzen-async-pdf-");
    const pdfBytes = buildSyntheticPdf(
      Array.from({ length: 40 }, (_, i) => `Lecture page ${i + 1} content text`),
    );
    const store = fakeStore([remote("mat_big")]);
    let done = false;
    let eventLoopTurnsDuringWork = 0;

    const pump = () => {
      if (done) return;
      eventLoopTurnsDuringWork += 1;
      setImmediate(pump);
    };

    const bridge = {
      fetchBinary: vi.fn(async () => {
        // Start counting event-loop turns from the moment download bytes arrive until upsert finishes.
        setImmediate(pump);
        return {
          status: 200,
          bytes: pdfBytes,
          contentType: "application/pdf",
          redirectedToSso: false,
        };
      }),
    } as unknown as BrightspaceBridge;

    const mat = await downloadBrightspaceMaterial(
      dir,
      store,
      bridge,
      "carleton",
      "mat_big" as MaterialId,
    );
    done = true;

    expect(mat.downloadState).toBe("indexed");
    expect(mat.pageCount).toBe(40);
    expect(eventLoopTurnsDuringWork).toBeGreaterThanOrEqual(2);
  });

  it("handles concurrent writeBlob calls for identical content-addressed blobs cleanly", async () => {
    const dir = makeTempDir("hayzen-concurrent-blob-");
    const payload = Buffer.from("identical-pdf-content-for-two-topics", "utf8");
    const results = await Promise.all(Array.from({ length: 10 }, () => writeBlob(dir, payload)));
    const first = results[0]!;
    expect(
      results.every((r) => r.sha256 === first.sha256 && r.byteSize === payload.byteLength),
    ).toBe(true);
    expect(readFileSync(first.path).equals(payload)).toBe(true);
  });
});
