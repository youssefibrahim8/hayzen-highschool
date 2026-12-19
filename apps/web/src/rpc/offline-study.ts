import { HayzenRpcError, NOTEBOOK_MIME_TYPE } from "@hayzen/contracts/protocol";
import type {
  AnnotationColor,
  AnnotationId,
  AnnotationOp,
  AnnotationTag,
  Course,
  CourseId,
  CourseMaterial,
  Flashcard,
  FlashcardId,
  FolderId,
  FsrsRating,
  MaterialAnnotation,
  MaterialId,
  MaterialPage,
  MaterialSearchHit,
  NoteFolder,
  NotebookPageEditInput,
  NotebookPageId,
  RpcInput,
  RpcParsedInput,
} from "@hayzen/contracts";
import {
  editNotebookPages,
  notebookPageRelocator,
  pageIdentityAt,
  scheduleFlashcardReview,
  segmentTextDocument,
} from "@hayzen/core";

/**
 * In-memory course materials, annotations and FSRS flashcards for the Offline preview.
 * Mirrors the server's demo seed (`apps/server/src/db/materials-ops.ts`) closely enough that every
 * Side View surface can be explored without a Hayzen server. Nothing here is persisted.
 */

const LECTURE_MD = [
  "# Lecture 4: B+ Trees & Query Indexing",
  "",
  "## 1. Why B+ Trees for Disk Storage",
  "A B+ tree of order d keeps every internal and leaf node between d and 2d keys (except the root). Because all record pointers live in linked leaf pages, range scans follow leaf sibling pointers in O(log_B N + K/B) I/Os.",
  "",
  "## 2. Insertion & Leaf Split Rule",
  "When inserting key k into a full leaf node (2d keys): allocate a new right leaf, keep the first d keys on the left, move the remaining d+1 keys to the right, and COPY UP the smallest key of the right leaf into the parent.",
  "",
  "## 3. Internal Node Split vs Leaf Split",
  "Unlike leaf splits (copy up), splitting an internal node PUSHES UP the middle key so it does not remain in either child. Confusing copy-up vs push-up is the #1 midterm mistake.",
  "",
  "## 4. Bulk Loading & Cost Model",
  "Sorting entries first and filling leaves to 67% occupancy avoids repeated random splits. For a 100,000-tuple relation with fanout 100, tree height is only 3 levels.",
].join("\n");

const FORMULA_MD = [
  "# Midterm Formula & Finite State Machine Sheet",
  "",
  "## Moore vs Mealy Machines",
  "- Moore machine: outputs depend ONLY on the current state Q(t). Glitch-free, typically needs 1 extra state.",
  "- Mealy machine: outputs depend on BOTH current state Q(t) and current inputs X(t). Faster response (same clock cycle).",
  "",
  "## Setup & Hold Time Constraints",
  "T_clk >= T_cq + T_comb_max + T_setup",
  "T_hold <= T_cq_min + T_comb_min",
  "Violating hold time CANNOT be fixed by slowing down the clock frequency!",
].join("\n");

const TAG_COLOR: Readonly<Record<AnnotationTag, AnnotationColor>> = {
  key: "yellow",
  confused: "red",
  exam: "blue",
  formula: "green",
  note: "purple",
};

function bytesOfBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(bytes: Uint8Array): Promise<string | undefined> {
  try {
    if (!globalThis.crypto?.subtle) return undefined;
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

export class OfflineStudyData {
  private materials = new Map<string, CourseMaterial>();
  private pages = new Map<string, MaterialPage[]>();
  private annotations = new Map<string, MaterialAnnotation>();
  private cards = new Map<string, Flashcard>();
  private folders = new Map<string, NoteFolder>();
  private readonly blobUrls = new Map<string, string>();
  private readonly listeners = new Set<{
    readonly materialId?: string;
    readonly onEvent: (op: AnnotationOp) => void;
  }>();
  private opSeq = 0;
  private idSeq = 0;

  constructor(courses: ReadonlyArray<Course>) {
    this.seed(courses);
  }

  private nextId(prefix: string): string {
    this.idSeq += 1;
    return `${prefix}_preview_${Date.now().toString(36)}${this.idSeq}`;
  }

  private revokeAllBlobUrls(): void {
    if (typeof URL.revokeObjectURL === "function") {
      for (const url of this.blobUrls.values()) URL.revokeObjectURL(url);
    }
    this.blobUrls.clear();
  }

  /** Re-seeds the demo study data (used by `demo.load`). */
  seed(courses: ReadonlyArray<Course>): void {
    this.revokeAllBlobUrls();
    this.materials.clear();
    this.pages.clear();
    this.annotations.clear();
    this.cards.clear();
    this.folders.clear();
    const comp = courses[0];
    const sysc = courses[1] ?? comp;
    if (!comp || !sysc) return;
    const now = new Date().toISOString();
    const docs = [
      {
        id: "mat_demo_bplustree",
        course: comp,
        modulePath: "Week 4 / Lecture Notes",
        title: "Lecture 4: B+ Trees & Query Indexing",
        fileName: "L04_BPlus_Trees.md",
        text: LECTURE_MD,
      },
      {
        id: "mat_demo_fsm",
        course: sysc,
        modulePath: "Midterm Prep / Summary Sheets",
        title: "Midterm Formula & FSM Sheet",
        fileName: "Midterm_FSM_Timing.md",
        text: FORMULA_MD,
      },
    ];
    for (const d of docs) {
      const pages = segmentTextDocument(d.text).map<MaterialPage>((p) => ({
        materialId: d.id as MaterialId,
        pageNumber: p.pageNumber,
        textContent: p.textContent,
        ...(p.heading ? { heading: p.heading } : {}),
      }));
      this.pages.set(d.id, pages);
      this.materials.set(d.id, {
        id: d.id as MaterialId,
        courseId: d.course.id,
        sourceKind: "lecture_note",
        modulePath: d.modulePath,
        title: d.title,
        fileName: d.fileName,
        mimeType: "text/markdown",
        byteSize: new TextEncoder().encode(d.text).byteLength,
        pageCount: pages.length,
        downloadState: "indexed",
        createdAt: now,
        updatedAt: now,
      });
    }
    // A Brightspace file the student hasn't downloaded yet: shows the honest "metadata only" state.
    this.materials.set("mat_demo_hash_slides", {
      id: "mat_demo_hash_slides" as MaterialId,
      courseId: comp.id,
      sourceKind: "brightspace_content",
      modulePath: "Week 5 / Lecture Slides",
      title: "Lecture 5: Hash Indexes (slides)",
      fileName: "L05_Hash_Indexes.pdf",
      mimeType: "application/pdf",
      byteSize: 2_418_112,
      pageCount: 38,
      downloadState: "metadata",
      createdAt: now,
      updatedAt: now,
    });

    const ann = (
      a: Omit<MaterialAnnotation, "createdAt" | "updatedAt" | "rects" | "strokes"> &
        Partial<Pick<MaterialAnnotation, "rects" | "strokes">>,
    ) => {
      const full: MaterialAnnotation = {
        rects: [],
        strokes: [],
        createdAt: now,
        updatedAt: now,
        ...a,
      };
      this.annotations.set(full.id, full);
    };
    ann({
      id: "ann_demo_1" as AnnotationId,
      materialId: "mat_demo_bplustree" as MaterialId,
      courseId: comp.id,
      pageNumber: this.pageOf("mat_demo_bplustree", "PUSHES UP the middle key"),
      kind: "highlight",
      layer: "student",
      color: "red",
      tag: "confused",
      quote: "splitting an internal node PUSHES UP the middle key",
      comment:
        "Wait — when deleting from an internal node, does borrowing rotate through the parent too?",
    });
    ann({
      id: "ann_demo_key_1" as AnnotationId,
      materialId: "mat_demo_bplustree" as MaterialId,
      courseId: comp.id,
      pageNumber: this.pageOf("mat_demo_bplustree", "COPY UP the smallest key"),
      kind: "highlight",
      layer: "student",
      color: "yellow",
      tag: "key",
      quote: "COPY UP the smallest key of the right leaf into the parent",
    });
    ann({
      id: "ann_demo_ai_1" as AnnotationId,
      materialId: "mat_demo_bplustree" as MaterialId,
      courseId: comp.id,
      pageNumber: this.pageOf("mat_demo_bplustree", "O(log_B N + K/B)"),
      kind: "ai_note",
      layer: "ai",
      color: "purple",
      tag: "exam",
      quote: "O(log_B N + K/B) I/Os",
      comment:
        "Past COMP 3005 midterms asked for this exact range-scan cost. Be ready to derive it from tree height plus leaf pages touched.",
    });
    ann({
      id: "ann_demo_ink_1" as AnnotationId,
      materialId: "mat_demo_bplustree" as MaterialId,
      courseId: comp.id,
      pageNumber: 1,
      kind: "ink",
      layer: "student",
      color: "red",
      tag: "key",
      comment: "Pencil underline from iPad",
      strokes: [
        {
          color: "#ef4444",
          width: 0.004,
          points: [
            [0.06, 0.62],
            [0.2, 0.628],
            [0.34, 0.622],
            [0.48, 0.632],
            [0.62, 0.626],
          ],
        },
        {
          color: "#3b82f6",
          width: 0.003,
          points: [
            [0.9, 0.2],
            [0.94, 0.17],
            [0.97, 0.21],
            [0.94, 0.25],
            [0.9, 0.22],
          ],
        },
      ],
    });
    ann({
      id: "ann_demo_2" as AnnotationId,
      materialId: "mat_demo_fsm" as MaterialId,
      courseId: sysc.id,
      pageNumber: this.pageOf("mat_demo_fsm", "Violating hold time"),
      kind: "highlight",
      layer: "student",
      color: "blue",
      tag: "exam",
      quote: "Violating hold time CANNOT be fixed by slowing down the clock frequency!",
      comment: "Prof emphasized this twice in lecture — almost certainly on the midterm.",
    });
    ann({
      id: "ann_demo_formula_1" as AnnotationId,
      materialId: "mat_demo_fsm" as MaterialId,
      courseId: sysc.id,
      pageNumber: this.pageOf("mat_demo_fsm", "T_clk >= T_cq"),
      kind: "highlight",
      layer: "student",
      color: "green",
      tag: "formula",
      quote: "T_clk >= T_cq + T_comb_max + T_setup",
    });

    const card = (
      c: Omit<
        Flashcard,
        "state" | "stability" | "difficulty" | "reps" | "lapses" | "createdAt" | "dueAt"
      > & { dueAt?: string },
    ) => {
      const full: Flashcard = {
        state: "new",
        stability: 0,
        difficulty: 5,
        reps: 0,
        lapses: 0,
        createdAt: now,
        dueAt: now,
        ...c,
      };
      this.cards.set(full.id, full);
    };
    card({
      id: "fc_demo_1" as FlashcardId,
      courseId: comp.id,
      materialId: "mat_demo_bplustree" as MaterialId,
      pageNumber: this.pageOf("mat_demo_bplustree", "PUSHES UP"),
      annotationId: "ann_demo_1" as AnnotationId,
      front:
        "In a B+ tree, what is the key difference between a leaf node split and an internal node split?",
      back: "Leaf split COPIES UP the smallest key of the new right leaf (key stays in leaf). Internal node split PUSHES UP the middle key (key moves out of both children).",
      tags: [comp.code, "indexing"],
    });
    card({
      id: "fc_demo_2" as FlashcardId,
      courseId: sysc.id,
      materialId: "mat_demo_fsm" as MaterialId,
      pageNumber: this.pageOf("mat_demo_fsm", "Violating hold time"),
      annotationId: "ann_demo_2" as AnnotationId,
      front: "Can you fix a flip-flop hold-time violation by reducing the clock frequency?",
      back: "No. Hold time (T_hold <= T_cq_min + T_comb_min) does not depend on clock period T_clk. You must add combinational delay or fix clock skew.",
      tags: [sysc.code, "timing"],
    });
    card({
      id: "fc_demo_3" as FlashcardId,
      courseId: comp.id,
      materialId: "mat_demo_bplustree" as MaterialId,
      pageNumber: this.pageOf("mat_demo_bplustree", "O(log_B N + K/B)"),
      front: "What is the I/O cost of a range scan of K records in a B+ tree of height log_B(N)?",
      back: "O(log_B N + K/B) — descend once to the starting leaf, then follow sequential leaf sibling pointers.",
      tags: [comp.code, "complexity"],
    });
  }

  /** Removes everything (used by `demo.clear`). */
  clear(): void {
    this.seed([]);
  }

  private pageOf(materialId: string, needle: string): number {
    return this.pages.get(materialId)?.find((p) => p.textContent.includes(needle))?.pageNumber ?? 1;
  }

  private requireMaterial(id: unknown): CourseMaterial {
    const m = this.materials.get(String(id));
    if (!m) throw new HayzenRpcError("NotFound", "Material not found.");
    return m;
  }

  fileUrl(sha256: string): string | null {
    return this.blobUrls.get(sha256) ?? null;
  }

  private emit(op: AnnotationOp): void {
    for (const l of this.listeners) {
      if (l.materialId && l.materialId !== op.materialId) continue;
      queueMicrotask(() => l.onEvent(op));
    }
  }

  subscribe(
    input: { readonly materialId?: string | undefined } | undefined,
    onEvent: (op: AnnotationOp) => void,
  ): () => void {
    const entry = { ...(input?.materialId ? { materialId: input.materialId } : {}), onEvent };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  }

  private op(
    annotationId: AnnotationId,
    materialId: MaterialId,
    opType: "upsert" | "delete",
    annotation?: MaterialAnnotation,
  ): AnnotationOp {
    this.opSeq += 1;
    return {
      seq: this.opSeq,
      opId: this.nextId("op"),
      deviceId: "offline-preview",
      materialId,
      annotationId,
      opType,
      ...(annotation ? { annotation } : {}),
      createdAt: new Date().toISOString(),
    };
  }

  /** `{ handled: false }` for methods it doesn't own, so the transport falls through to its own switch. */
  async handle(
    method: string,
    p: Record<string, unknown>,
  ): Promise<{ readonly handled: true; readonly value: unknown } | { readonly handled: false }> {
    const done = (value: unknown) => ({ handled: true as const, value });
    switch (method) {
      case "materials.list": {
        const list = [...this.materials.values()]
          .filter((m) => !p.courseId || m.courseId === p.courseId)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title));
        return done(list);
      }
      case "materials.get":
        return done(this.requireMaterial(p.id));
      case "materials.download": {
        const m = this.requireMaterial(p.id);
        if (m.sha256 || m.downloadState === "cached" || m.downloadState === "indexed")
          return done(m);
        throw new HayzenRpcError(
          "Unavailable",
          "Downloading from Brightspace needs the Hayzen desktop app. This is an offline preview.",
        );
      }
      case "materials.import":
        return done(await this.importMaterial(p as RpcInput<"materials.import">));
      case "materials.readPages": {
        this.requireMaterial(p.materialId);
        const start = Math.max(1, Number(p.startPage ?? 1));
        const end = typeof p.endPage === "number" ? Math.max(start, p.endPage) : start + 4;
        return done(
          (this.pages.get(String(p.materialId)) ?? []).filter(
            (x) => x.pageNumber >= start && x.pageNumber <= end,
          ),
        );
      }
      case "materials.search": {
        const q = String(p.query ?? "")
          .trim()
          .toLowerCase();
        const limit = typeof p.limit === "number" ? p.limit : 10;
        const hits: MaterialSearchHit[] = [];
        if (q) {
          for (const [materialId, pages] of this.pages) {
            const mat = this.materials.get(materialId);
            if (
              !mat ||
              (p.courseId && mat.courseId !== p.courseId) ||
              (p.materialId && materialId !== p.materialId)
            )
              continue;
            for (const page of pages) {
              const idx = page.textContent.toLowerCase().indexOf(q);
              if (idx < 0) continue;
              const from = Math.max(0, idx - 60);
              hits.push({
                materialId: mat.id,
                title: mat.title,
                pageNumber: page.pageNumber,
                snippet: `${from > 0 ? "…" : ""}${page.textContent.slice(from, idx + q.length + 80)}…`,
                score: 1,
                ...(mat.courseId ? { courseId: mat.courseId } : {}),
                ...(page.heading ? { heading: page.heading } : {}),
              });
            }
          }
        }
        return done(hits.slice(0, limit));
      }
      case "materials.delete": {
        const id = String(p.id);
        const existing = this.materials.get(id);
        const existed = this.materials.delete(id);
        this.pages.delete(id);
        for (const a of this.annotations.values())
          if (a.materialId === id) this.annotations.delete(a.id);
        if (existed && existing?.sha256) {
          const stillUsed = [...this.materials.values()].some((m) => m.sha256 === existing.sha256);
          if (!stillUsed) {
            const url = this.blobUrls.get(existing.sha256);
            if (url && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
            this.blobUrls.delete(existing.sha256);
          }
        }
        return done({ deleted: existed });
      }

      case "notebooks.create": {
        const input = p as RpcParsedInput<"notebooks.create">;
        const folder = input.folderId ? this.folders.get(input.folderId) : undefined;
        const courseId = input.courseId ?? folder?.courseId;
        const now = new Date().toISOString();
        const notebook: CourseMaterial = {
          id: this.nextId("nb") as MaterialId,
          ...(courseId ? { courseId } : {}),
          ...(folder ? { folderId: folder.id } : {}),
          sourceKind: "notebook",
          modulePath: "",
          title: input.title,
          fileName: input.title,
          mimeType: NOTEBOOK_MIME_TYPE,
          byteSize: 0,
          pageCount: 1,
          downloadState: "cached",
          notebook: {
            pages: [{ id: this.nextId("pg") as NotebookPageId, paper: input.paper ?? "lined" }],
          },
          createdAt: now,
          updatedAt: now,
        };
        this.materials.set(notebook.id, notebook);
        return done(notebook);
      }
      case "notebooks.update": {
        const input = p as RpcParsedInput<"notebooks.update">;
        const current = this.requireMaterial(input.id);
        if (!current.notebook) throw new HayzenRpcError("NotFound", "Notebook not found.");
        const { courseId: _c, folderId: _f, ...rest } = current;
        const courseId =
          input.courseId === undefined ? current.courseId : (input.courseId ?? undefined);
        const folderId =
          input.folderId === undefined ? current.folderId : (input.folderId ?? undefined);
        const pages = (input.pages ?? current.notebook.pages).map((pg, i) => ({
          ...pg,
          id: pg.id ?? current.notebook!.pages[i]?.id ?? (this.nextId("pg") as NotebookPageId),
        }));
        const next: CourseMaterial = {
          ...rest,
          ...(courseId ? { courseId } : {}),
          ...(folderId ? { folderId } : {}),
          title: input.title ?? current.title,
          fileName: input.title ?? current.fileName,
          pageCount: pages.length,
          notebook: { ...current.notebook, pages },
          updatedAt: new Date().toISOString(),
        };
        this.materials.set(next.id, next);
        return done(next);
      }
      case "notebooks.pages.edit": {
        const input = p as NotebookPageEditInput;
        const current = this.requireMaterial(input.id);
        if (!current.notebook || current.sourceKind !== "notebook")
          throw new HayzenRpcError("NotFound", "Notebook not found.");
        const layout = editNotebookPages(
          current.notebook,
          input.expectedRevision,
          input.edit,
          () => this.nextId("pg") as NotebookPageId,
        );
        if ((layout.pageRevision ?? 0) === (current.notebook.pageRevision ?? 0))
          return done(current);
        const next: CourseMaterial = {
          ...current,
          notebook: layout,
          pageCount: layout.pages.length,
          updatedAt: new Date().toISOString(),
        };
        this.materials.set(next.id, next);
        const relocate = notebookPageRelocator(current, layout);
        for (const ann of this.annotations.values()) {
          if (ann.materialId !== next.id) continue;
          const { pageHidden: _h, ...base } = ann;
          const updated: MaterialAnnotation = { ...base, ...relocate(ann.pageNumber, ann.pageId) };
          this.annotations.set(updated.id, updated);
          this.emit(
            this.op(
              updated.id,
              updated.materialId,
              updated.pageHidden ? "delete" : "upsert",
              updated.pageHidden ? undefined : updated,
            ),
          );
        }
        for (const card of this.cards.values()) {
          if (card.materialId !== next.id || card.pageNumber === undefined) continue;
          const { pageHidden: _h, ...base } = card;
          this.cards.set(card.id, { ...base, ...relocate(card.pageNumber, card.pageId) });
        }
        return done(next);
      }
      case "notebooks.pages.snapshot": {
        const current = this.requireMaterial(p.id);
        if (!current.notebook || current.sourceKind !== "notebook")
          throw new HayzenRpcError("NotFound", "Notebook not found.");
        if ((current.notebook.pageRevision ?? 0) !== Number(p.expectedRevision))
          throw new HayzenRpcError(
            "Conflict",
            "The notebook layout changed. Refresh before exporting.",
          );
        const annotations = [...this.annotations.values()].filter(
          (a) => a.materialId === current.id && !a.pageHidden,
        );
        return done({ material: current, annotations });
      }
      case "notebooks.delete": {
        if (this.materials.get(String(p.id))?.sourceKind !== "notebook")
          throw new HayzenRpcError("NotFound", "Notebook not found.");
        return this.handle("materials.delete", p);
      }
      case "folders.list":
        return done([...this.folders.values()]);
      case "folders.save": {
        const input = p as RpcParsedInput<"folders.save">;
        const existing = input.id ? this.folders.get(input.id) : undefined;
        if (input.id && !existing) throw new HayzenRpcError("NotFound", "Folder not found.");
        const now = new Date().toISOString();
        const folder: NoteFolder = {
          id: existing?.id ?? (this.nextId("fld") as FolderId),
          name: input.name,
          ...(input.courseId ? { courseId: input.courseId } : {}),
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        this.folders.set(folder.id, folder);
        for (const m of this.materials.values()) {
          if (m.folderId !== folder.id) continue;
          const { courseId: _c, ...rest } = m;
          this.materials.set(m.id, {
            ...rest,
            ...(folder.courseId ? { courseId: folder.courseId } : {}),
          });
        }
        return done(folder);
      }
      case "folders.delete": {
        for (const m of this.materials.values()) {
          if (m.folderId !== p.id) continue;
          const { folderId: _f, ...rest } = m;
          this.materials.set(m.id, rest);
        }
        return done({ deleted: this.folders.delete(String(p.id)) });
      }

      case "annotations.list": {
        const list = [...this.annotations.values()]
          .filter(
            (a) =>
              !a.pageHidden &&
              (!p.materialId || a.materialId === p.materialId) &&
              (!p.courseId || a.courseId === p.courseId) &&
              (!p.tag || a.tag === p.tag) &&
              (!p.layer || a.layer === p.layer),
          )
          .sort((a, b) => a.pageNumber - b.pageNumber || a.createdAt.localeCompare(b.createdAt));
        return done(list);
      }
      case "annotations.upsert": {
        const input = p as RpcInput<"annotations.upsert">;
        const mat = this.requireMaterial(input.materialId);
        const now = new Date().toISOString();
        const prev = input.id ? this.annotations.get(input.id) : undefined;
        const tag = input.tag ?? prev?.tag ?? "key";
        const pageId =
          input.pageId ?? (mat.notebook ? pageIdentityAt(mat, input.pageNumber) : undefined);
        const next: MaterialAnnotation = {
          ...prev,
          id: (input.id ?? this.nextId("ann")) as AnnotationId,
          materialId: mat.id,
          pageNumber: input.pageNumber,
          ...(pageId ? { pageId } : {}),
          kind: input.kind,
          layer: input.layer ?? prev?.layer ?? "student",
          color: input.color ?? prev?.color ?? TAG_COLOR[tag],
          tag,
          rects: input.rects ?? prev?.rects ?? [],
          strokes: input.strokes ?? prev?.strokes ?? [],
          createdAt: prev?.createdAt ?? now,
          updatedAt: now,
          ...((input.courseId ?? mat.courseId)
            ? { courseId: (input.courseId ?? mat.courseId) as CourseId }
            : {}),
          ...(input.quote !== undefined ? { quote: input.quote } : {}),
          ...(input.comment !== undefined ? { comment: input.comment } : {}),
          ...(input.ocrText !== undefined ? { ocrText: input.ocrText } : {}),
          ...(input.audioOffsetMs !== undefined ? { audioOffsetMs: input.audioOffsetMs } : {}),
          ...(input.linkedAssessmentId !== undefined
            ? { linkedAssessmentId: input.linkedAssessmentId }
            : {}),
        } as MaterialAnnotation;
        this.annotations.set(next.id, next);
        const op = this.op(next.id, next.materialId, "upsert", next);
        this.emit(op);
        return done({ annotation: next, op });
      }
      case "annotations.delete": {
        const existing = this.annotations.get(String(p.id));
        if (!existing) return done({ deleted: false });
        this.annotations.delete(existing.id);
        const op = this.op(existing.id, existing.materialId, "delete");
        this.emit(op);
        return done({ deleted: true, op });
      }

      case "flashcards.list": {
        const now = Date.now();
        const list = [...this.cards.values()]
          .filter(
            (c) =>
              !c.pageHidden &&
              (!p.courseId || c.courseId === p.courseId) &&
              (!p.materialId || c.materialId === p.materialId) &&
              (!p.dueOnly || Date.parse(c.dueAt) <= now),
          )
          .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
        return done(list);
      }
      case "flashcards.create": {
        const input = p as RpcInput<"flashcards.create">;
        const now = new Date().toISOString();
        const created = input.cards.map<Flashcard>((c) => {
          const mat = c.materialId ? this.materials.get(c.materialId) : undefined;
          const pageId =
            mat?.notebook && c.pageNumber ? pageIdentityAt(mat, c.pageNumber) : undefined;
          const card: Flashcard = {
            id: this.nextId("fc") as FlashcardId,
            front: c.front,
            back: c.back,
            tags: c.tags ?? [],
            state: "new",
            dueAt: now,
            stability: 0,
            difficulty: 5,
            reps: 0,
            lapses: 0,
            createdAt: now,
            ...(c.courseId ? { courseId: c.courseId } : {}),
            ...(c.materialId ? { materialId: c.materialId } : {}),
            ...(c.pageNumber ? { pageNumber: c.pageNumber } : {}),
            ...(pageId ? { pageId } : {}),
            ...(c.annotationId ? { annotationId: c.annotationId } : {}),
          } as Flashcard;
          this.cards.set(card.id, card);
          return card;
        });
        return done(created);
      }
      case "flashcards.review": {
        const card = this.cards.get(String(p.id));
        if (!card) throw new HayzenRpcError("NotFound", "Flashcard not found.");
        const res = scheduleFlashcardReview(card, p.rating as FsrsRating);
        const next: Flashcard = {
          ...card,
          state: res.state,
          stability: res.stability,
          difficulty: res.difficulty,
          reps: res.reps,
          lapses: res.lapses,
          dueAt: res.dueAt,
          lastReviewedAt: res.lastReviewedAt,
        };
        this.cards.set(next.id, next);
        return done(next);
      }
      case "flashcards.delete":
        return done({ deleted: this.cards.delete(String(p.id)) });
      default:
        return { handled: false };
    }
  }

  private async importMaterial(input: RpcInput<"materials.import">): Promise<CourseMaterial> {
    const now = new Date().toISOString();
    const id = this.nextId("mat") as MaterialId;
    const isBase64 = input.isBase64 ?? true;
    let bytes: Uint8Array;
    try {
      bytes = isBase64 ? bytesOfBase64(input.content) : new TextEncoder().encode(input.content);
    } catch {
      throw new HayzenRpcError("Invalid", "Malformed base64 file content.");
    }
    const sha256 = await sha256Hex(bytes);
    const isText = !isBase64 || input.mimeType.startsWith("text/");
    let pageCount = 0;
    if (isText) {
      const text = isBase64 ? new TextDecoder().decode(bytes) : input.content;
      const pages = segmentTextDocument(text).map<MaterialPage>((pg) => ({
        materialId: id,
        pageNumber: pg.pageNumber,
        textContent: pg.textContent,
        ...(pg.heading ? { heading: pg.heading } : {}),
      }));
      this.pages.set(id, pages);
      pageCount = pages.length;
    } else if (input.mimeType.startsWith("image/")) {
      pageCount = 1;
    }
    if (sha256 && !this.blobUrls.has(sha256) && typeof URL.createObjectURL === "function") {
      this.blobUrls.set(
        sha256,
        URL.createObjectURL(new Blob([bytes as BlobPart], { type: input.mimeType })),
      );
    }
    const material: CourseMaterial = {
      id,
      sourceKind: "local_import",
      modulePath: input.modulePath ?? "Imported",
      title: input.title ?? input.fileName.replace(/\.[^.]+$/, ""),
      fileName: input.fileName,
      mimeType: input.mimeType,
      byteSize: bytes.byteLength,
      pageCount,
      downloadState: isText ? "indexed" : "cached",
      createdAt: now,
      updatedAt: now,
      ...(input.courseId ? { courseId: input.courseId } : {}),
      ...(sha256 ? { sha256 } : {}),
    } as CourseMaterial;
    this.materials.set(id, material);
    return material;
  }
}
