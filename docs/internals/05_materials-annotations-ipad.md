# 05 · Course Materials, Live Annotations, Side View & iPad Companion

This document specifies the architecture for Hayzen's unified **course materials, real-time dual-screen annotation, T3 Code-style Side View, universal drag-and-drop, and high-efficiency AI tool system**.

All design decisions obey Hayzen's core invariants ([01 · Architecture](01_architecture.md)):

1. **100% free & local-first** — Desktop (`hayzen-data/`) is the canonical store; zero mandatory cloud subscription.
2. **One capability = one service method** — Desktop Web, iPadOS, AI tools, and local MCP share one RPC & persistence layer.
3. **Code computes, AI interprets** — FSRS scheduling, BM25/FTS5 search, coordinate anchoring, and grade/study ROI math run deterministically in `@hayzen/core` and `apps/server`.
4. **Low RAM & fast startup** — Lazy downloads, byte-range PDF streaming, incremental `annotation_ops`, and deferred AI tool schemas.

---

## As built (2026-12-07)

The sections below are the original plan. What shipped differs in these ways:

- **iPad app:** a React web app (`apps/web/src/ipad/`, built to `ipad.html`) served by the desktop at `/ipad/` and installed to the Home Screen, not a native PencilKit app. Pairing is one QR scan; an install ticket hands the pairing from Safari to the Home Screen app (`apps/server/src/sync/pairing.ts`, `companion-app.ts`).
- **PDF rendering:** Hayzen's own pdf.js viewer on both screens (`apps/web/src/pdf/`), no browser PDF chrome. Ink is stored as normalized strokes in `annotations`, not PencilKit blobs.
- **Notebooks:** materials with `sourceKind: "notebook"` and no file; `notebook.pages[]` carries each page's paper (blank, lined, grid, dotted) and the ink lives in annotations like ink on a PDF. Folders are `note_folders` rows (schema v6), optionally tied to a class (`apps/server/src/materials/notebooks.ts`).
- **Desk link:** `desk.update` / `desk.subscribe` replace Follow-Me `/cursors` polling. Each screen announces one or two panes (material, page, reading-line offset); the desktop Side View follows the iPad live and shows its left, right or both sides; the iPad can open what the desktop has open.
- **Lasso → Ask Hayzen:** a lasso becomes a `selection` chat context item with the printed words inside it and a cropped JPEG of page plus ink (`apps/web/src/lib/lasso.ts`). Vision models get the picture for that turn only; it is never stored. Paired devices may call `chat.send` / `chat.cancel` for threads they started.
- **Palm rejection (2026-12-07):** the web app can't use UIKit's, so `apps/web/src/ipad/palm.ts` does it: while the Pencil is down, hovering or lifted under a second ago, touches neither write, scroll nor zoom; when the Pencil lands, anything a just-landed hand scrolled is put back and a finger stroke in progress is dropped; two contacts or a palm-sized contact never write. The first Pencil use turns finger writing off. Thresholds (`PEN_GRACE_MS`, `PALM_LEAD_MS`, `PALM_RADIUS`) are first guesses awaiting tuning on a real iPad.
- **Search (2026-12-17):** FTS5 picks up to 60 candidate pages; BM25 over their heading/paragraph passages (720 chars, never crossing a page) picks the best section, one hit per physical page, and an FTS5 hit whose match lies past the 12,000-character passage budget still surfaces. The AI `material_search` tool and companions use this keyword path only. **Search by meaning** (desktop Courses search, one click per query) embeds the query plus a 48-passage sample from at most 36 pages through loopback Ollama `nomic-embed-text:v1.5` and fuses that with keyword results by reciprocal rank. Nothing is persisted, so coverage is a sample, not the library; full coverage needs index-time embeddings. One request at a time, a 12 s timeout and a 2 MiB response cap; any failure falls back to keyword hits (`apps/server/src/materials/meaning-search.ts`).
- **AI notes on iPad:** per-page, read-only collapsible notes in each pane, separate from the writing surface. See [reviewing margin notes](reviewing-margin-notes.md) for exact quote review and limitations.
- **Not built yet:** lecture audio sync, OCR of handwriting into `ocrText`, deleting or reordering notebook pages.

## 1. The Dual-Screen Desk Experience (iPad + Desktop Together)

When a student sits at their desk studying or working on an assignment, **each screen does what its form factor is physically best at**:

```
┌───────────────────────────────────────────────┐   ┌─────────────────────────────────┐
│               HAYZEN DESKTOP                  │   │           HAYZEN iPAD           │
│                                               │   │                                 │
│  [Sidebar]  [Ask Hayzen AI]  [Side View Tabs] │   │   Full-bleed PDF / Blank Canvas │
│   Courses    Chat & Voice     [L04.pdf ●Live] │   │   120Hz Apple PencilKit ink     │
│   Materials  Attached chips:  [Assn3.pdf]     │◄─►│   Floating compact pen bar      │
│   Threads    [📄 L04 p.14]    [Formula.md]    │WS │   Semantic highlighter colors   │
│              [✏️ Lasso crop]  [Flashcards]    │<50│   Time-synced lecture audio     │
│                                               │ms │   "Ask Desktop AI" lasso action │
│   Drop OS files or internal cards anywhere ──►│   │   Toggleable translucent AI     │
│                                               │   │   margin notes (never blocks    │
│                                               │   │   your canvas)                  │
└───────────────────────────────────────────────┘   └─────────────────────────────────┘
```

### Current lecture-audio slice

The desktop Side View can record one compressed, microphone-only clip per active document.
The consent reminder appears before the OS asks for microphone access. Recording stops when
the document is hidden or the app loses focus. A student's new desktop notes and highlights
store elapsed timestamps with the local clip; the annotation's own ID is not changed. The
paired companion, archived terms UI, ordinary exports and AI do not expose clips. iPad capture
and per-stroke timestamps, local transcription, and transcript search remain planned.

### What belongs on the iPad (distraction-free creation & reading)

- **Full-bleed 120Hz Apple Pencil canvas:** Zero sidebar chrome while writing—just a floating collapsible Apple Pencil toolbar (pen, semantic highlighters, eraser, lasso, voice record).
- **Semantic Highlighters:** Colors carry meaning (`yellow` = key idea, `red` = confused / ask AI, `blue` = exam-likely, `green` = formula/definition).
- **"Send to Desktop AI" Lasso Action:** Circle an equation, diagram, or paragraph with Apple Pencil → tap **Ask Hayzen** → immediately drops a cropped high-DPI PNG + page anchor + OCR text right into your Desktop chat composer (or answers in a slim slide-over drawer if you're away from your desk).
- **Subtle Non-Destructive AI Layer:** When Desktop AI leaves a step-by-step hint, formula check, or margin explanation, a subtle pill appears in the iPad margin; tap to expand or hide cleanly.
- **Time-Synced Lecture Audio:** Tap record in class; every Apple Pencil stroke and highlight stamps `audioOffsetMs` so tapping a messy line replays the exact 10 seconds of audio.

### What belongs on the Desktop (synthesis, multi-doc reference, AI orchestration)

- **T3 Code-Style Resizable Right Panel (Side View):** A multi-tabbed split pane right beside Ask Hayzen (modeled on `RightPanelTabs` + `PreviewPanelShell`):
  - Open **multiple PDFs, notes, rubrics, flashcards, grade simulator, or Evidence sources** as sortable tabs.
  - **`● Live on iPad` + Follow-Me toggle:** Watch your Apple Pencil strokes and highlights appear in real time on the open Side View PDF. Turning a page on iPad turns the page on Desktop when Follow-Me is active.
  - **1-click "Attach to AI" on any tab, page, highlight, or cropped selection.**
- **Universal Drag-and-Drop (anywhere on Desktop):**
  - **From OS (Explorer / Finder):** Drop a PDF, PPTX, image, syllabus, or `.md` file anywhere on the window:
    - Drop onto the **AI Composer** → imports into the course vault (or scratch) AND attaches a typed context chip immediately.
    - Drop onto a **Course / Materials list** → ingests, deduplicates via SHA-256, and indexes into FTS5.
    - Drop onto the **Side View** → opens immediately in a new tab.
  - **Internal drag-and-drop:** Drag a course pill, assignment, exam, material file, specific PDF page thumbnail, or annotation card into the AI Composer → inserts a structured context chip (`[📄 L04_Trees.pdf · p.14]`, `[📝 Assignment 3]`, `[✏️ Highlight: "Red-Black rotation"]`) so the model receives exact IDs instead of guessing.

---

## 2. Ingestion, Storage & Serving

### Brightspace Content Sync (Two-Stage Lazy Pipeline)

1. **Stage A — TOC Metadata (every Brightspace sync):**
   - Fetch `/d2l/api/le/{le}/{orgUnitId}/content/toc` (already within `ALLOWED_D2L_PATH`).
   - Upsert `materials` rows with `modulePath`, `title`, `mimeType`, `remoteTopicId`, `remoteModifiedAt`, `downloadState = 'metadata'`.
2. **Stage B — On-Demand & Smart Prefetch Download:**
   - Download binary content via `/d2l/api/le/{le}/{orgUnitId}/content/topics/{topicId}/file?stream=1` inside the authenticated Electron session.
   - Prefetch (2026-12-07): after every successful `university.syncAll` / `brightspace.syncNow`, `prefetchBrightspacePdfs` downloads the PDFs still in `metadata` state (20 MiB cap each, 2 at a time) while the session is live, so they open later without signing in. It skips `error` rows, demo data, and other file types, and stops at the first expired session. Everything else downloads on first open (Desktop, iPad, or AI tool).
   - Store immutably under `hayzen-data/blobs/<sha256[0..2]>/<sha256>.<ext>`.
   - Re-uploading an identical file is a zero-byte no-op; updated files create a new revision while preserving and re-anchoring existing annotations by quote/page similarity.

### Storage Layout & HTTP Byte-Range Server

```
hayzen-data/
├── hayzen.db                 # SQLite (WAL, worker_threads, 4 MiB cache cap)
├── blobs/<ab>/<sha256>.pdf   # Immutable content-addressed files
├── ink/<materialId>/pN.bin   # Compact PencilKit binary drawing payloads
└── previews/<sha256>/pN.webp # On-demand rendered thumbnails & ink-composited crops
```

- Serve blobs over authenticated HTTP byte-range endpoints (`GET /files/:sha256`, `Accept-Ranges: bytes`) so both Desktop PDF.js and iPad `PDFKit` page-stream 100+ MB textbooks with minimal RAM.

### SQLite Schema v3 Additions

- `materials`: `id`, `course_id`, `source_kind` (`brightspace_content | local_import | lecture_note | audio`), `module_path`, `title`, `mime_type`, `sha256`, `byte_size`, `page_count`, `download_state`, `remote_topic_id`, `remote_modified_at`, `created_at`, `updated_at`.
- `material_pages`: `material_id`, `page_number`, `width_pt`, `height_pt`, `text_content`, `word_boxes_json`, `indexed_at`.
- `material_chunks_fts` (SQLite `FTS5` virtual table): `material_id`, `course_id`, `page_number`, `heading`, `content` (ranked with BM25; optional local embedding blob column for hybrid search).
- `annotation_ops` (append-only sync log): `seq` (monotonic server integer), `op_id` (ULID/UUID), `device_id`, `material_id`, `page_number`, `annotation_id`, `op_type` (`upsert_highlight | upsert_note | upsert_ink | delete | upsert_ai_note`), `payload_json`, `ocr_text`, `audio_offset_ms`, `created_at`.
- `annotations_current` (materialized view rebuilt/updated transactionally on each op): fast queries by `material_id`, `course_id`, `tag`, `layer` (`student | ai`), plus `annotations_fts` over `quote + comment + ocr_text`.
- `flashcards` & `study_artifacts`: FSRS state (`due`, `stability`, `difficulty`, `reps`, `lapses`, `state`), source anchor (`material_id`, `page_number`, `annotation_id`), and generated cheat sheets / practice quizzes.
- `paired_devices` & `pairing_grants`: QR pairing grants (short-lived single-use), long-lived device tokens/public keys, last synced `seq`, active viewing cursor (`materialId`, `pageNumber`, `updatedAt`).

---

## 3. Live Sync & iPadOS App Blueprint

Modeled directly on T3 Code's mobile architecture (`apps/mobile` + `PairingGrantStore`):

1. **Expo React Native Dev Client (`apps/mobile`):**
   - Shares `@hayzen/contracts`, `@hayzen/core`, and Hayzen's true-black dark / crisp light design tokens.
   - Local `expo-sqlite` mirror + `expo-file-system` blob cache so iPad works **100% offline** in lecture halls and catches up via `sync.ops(sinceSeq)` on reconnect.
2. **Thin Native Swift Expo Modules (`apps/mobile/modules/`):**
   - `hayzen-pdf-canvas`: Native UIKit `PDFView` + `PKCanvasView` overlay for 120Hz Apple Pencil Pro latency, hover preview, Scribble, and palm rejection. Emits both binary `PKDrawing` data (for lossless Apple Pencil fidelity) and normalized PDF-coordinate vector strokes (`[[x, y, pressure], ...]`) so Windows/macOS Desktop renders the exact ink live.
   - `hayzen-ink-ocr`: Runs on-device Apple `Vision` (`VNRecognizeTextRequest`) 1.5 seconds after a stroke pause, attaching `ocr_text` + bounding box to the annotation op—zero cloud OCR cost, instant AI searchability.
   - `hayzen-voice`: Time-synced lecture recording + on-device speech dictation.
3. **Zero-Cost Sync Transport Ladder:**
   - **Pairing:** Desktop generates a QR code (short-lived pairing grant). iPad scans → stores device key in iOS Keychain (`expo-secure-store`).
   - **LAN / mDNS (Priority 1):** Direct WebSocket over local Wi-Fi (`< 10 ms` live ink mirroring at your desk).
   - **Tailscale / WireGuard (Priority 2):** Automatic encrypted off-campus sync with zero server hosting cost.
   - **Optional E2EE Relay (Priority 3):** Open-source, self-hostable zero-knowledge relay for students who want off-campus sync without Tailscale.

---

## 4. High-Efficiency AI Tool Engine (T3 Code Pattern)

To give the AI **45+ student tools** while keeping per-turn schema overhead under ~1,000 tokens (vital for local Ollama, Flash, and fast turn latency), Hayzen adopts two proven T3 Code mechanisms:

### A. Eager Core + Deferred Tool Exposure (`tool_search` + `tool_call`)

- **Eager core tools (7 tools always declared upfront):**
  `get_today`, `search_workspace`, `get_active_context`, `get_course_overview`, `propose_change`, `tool_search`, `tool_call`.
- **Deferred catalog (~40+ specialized tools across 8 domains):**
  1. **Materials & Deep Reading:** `material_list`, `material_outline`, `material_search`, `material_read_pages`, `material_render_region` (multimodal PNG crop with student ink composited!), `material_compare_versions`, `material_cross_reference`.
  2. **Annotations & iPad Context:** `annotations_list`, `annotations_search`, `annotation_add_ai_note`, `annotation_highlight_passage`, `ink_inspect_region`.
  3. **Active Study & FSRS Spaced Repetition:** `flashcard_create_batch`, `flashcard_due_list`, `flashcard_review_record`, `quiz_generate_from_materials`, `quiz_grade_attempt`, `weakness_map_get`.
  4. **Exam & Assignment Coach:** `assignment_breakdown`, `exam_prep_blueprint`, `formula_sheet_compile`, `hint_socratic_step`, `rubric_self_check`.
  5. **Lecture Audio & Synthesis:** `lecture_transcript_search`, `lecture_clip_transcribe`, `lecture_summarize_notes`, `concepts_extract_glossary`.
  6. **Schedule, Focus & Timeblocking:** `find_free_study_slots`, `study_plan_generate`, `study_block_propose`, `exam_conflict_check`, `workload_heatmap`.
  7. **Grades, CGPA & Strategy:** `get_course_grades`, `simulate_grades`, `optimize_study_roi`, `get_cgpa_summary`, `simulate_cgpa`, `drop_lowest_impact`.
  8. **Degree, Admin & Export:** `get_degree_audit`, `prereq_chain_check`, `elective_gap_analyze`, `email_draft_to_prof`, `export_study_pack`.
- **`tool_search` budget cap:** Returns at most 10 ranked tools and caps serialized schema bytes at `8,000` bytes so responses never truncate across providers.

### B. Advertised JSON Schema Compaction

Before exposing tool schemas to any LLM provider or MCP client:

- Strip `additionalProperties: true`, `MAX_SAFE_INTEGER`/`MIN_SAFE_INTEGER` bounds, and redundant nullable `anyOf` wrappers on optional fields.
- Flatten tagged unions into a single object with a string `enum` discriminator.
- Enforce string-only enums (Gemini compatibility) and 1-sentence tool/parameter descriptions.

### C. Progressive Disclosure & Clickable Citations

- Citations extend cleanly from `[S:sourceId]` to `[M:materialId:p14]` and `[A:annotationId]`, all server-verified against tool results from that turn. Clicking `[M:materialId:p14]` opens the exact material at page 14 directly inside the Desktop Side View (or iPad canvas).

---

## 5. Phased Implementation Plan

| Phase       | Scope                                        | Key Deliverables                                                                                                                                                                                                                                                                                                                 |
| :---------- | :------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phase 1** | Desktop Materials, Side View & Drag-and-Drop | SQLite v3 (`materials`, `material_pages`, `material_chunks_fts`, `annotation_ops`), Brightspace Content TOC + lazy blob fetch, HTTP byte-range file server, T3 Code-style resizable multi-tab **Side View**, built-in PDF viewer + highlight/note/SVG-ink overlay, universal OS & internal drag-and-drop into AI Composer chips. |
| **Phase 2** | Deferred Tool Engine & Student Study Suite   | `tool_search` + `tool_call` + JSON schema compactor in `apps/server/src/tools/`, progressive material reading + ink-composited PNG region rendering, FSRS flashcard engine in `@hayzen/core`, study ROI optimizer, cheat sheet / quiz tools.                                                                                     |
| **Phase 3** | Device Pairing & Live Sync Protocol          | QR pairing grants, paired device auth, incremental `annotation_ops` WebSocket sync (`sinceSeq`), active viewing cursor ("Follow iPad"), LAN mDNS advertisement.                                                                                                                                                                  |
| **Phase 4** | Native iPad / iOS Companion (`apps/mobile`)  | Expo Dev Client modeled on `t3code-study/apps/mobile`, `expo-sqlite` offline store, Swift `hayzen-pdf-canvas` (`PDFView` + `PKCanvasView`), on-device Apple Vision `hayzen-ink-ocr`, time-synced lecture audio, split-view Ask Hayzen drawer.                                                                                    |

## Page-accurate PDF indexing

PDF import, Brightspace download, and the legacy-index upgrade use the same pinned Mozilla PDF.js parser as the viewer. A short-lived Node worker walks the document's page tree, reads its text streams (including ToUnicode maps and Forms), and preserves blank pages. Pages are physical page numbers, not printed folios. Image-only pages have no searchable text; this is not OCR. Password-protected, unreadable, or over-budget files can still be cached but never get fabricated searchable pages.

Only one parser runs at once, with at most six active/queued requests, a 20 MiB document cap, 20-second execution timeout, 128 MiB V8 old-generation limit, and caps on pages and extracted text. The V8 setting is not a bound on process RSS. The worker loads data and bundled CMaps/fonts locally, never a document URL. Packaged Electron ships the worker and PDF assets outside the ASAR. Parsing and assets are not loaded at startup.

A delayed pass through the real workspace upgrades old successfully cached PDFs one at a time from their immutable, hash-verified blobs. An origin/id/hash/version compare-and-swap replaces pages and FTS together without changing the original blob or annotation IDs. If a blob cannot be read, its previous index is left untouched for retry on a subsequent launch. No remote data, grades, or historical citations are rewritten.
