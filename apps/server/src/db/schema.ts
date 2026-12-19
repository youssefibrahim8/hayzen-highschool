import type { DatabaseSync } from "node:sqlite";

export const CURRENT_SCHEMA_VERSION = 8;

/**
 * Low-RAM, durable SQLite pragmas inspired by t3code's Sqlite.ts:
 * - WAL mode for concurrent reads/writes
 * - 4 MiB page cache cap + mmap_size=0 so SQLite never bloats Electron RSS
 * - INCREMENTAL auto_vacuum enabled on fresh databases
 */
export function configureSqliteDatabase(db: DatabaseSync): void {
  const existing = db
    .prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table'")
    .get() as { count: number } | undefined;

  if ((existing?.count ?? 0) === 0) {
    db.exec("PRAGMA auto_vacuum = INCREMENTAL;");
  }

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA cache_size = -4000;
    PRAGMA temp_store = MEMORY;
    PRAGMA mmap_size = 0;
  `);
}

export function migrateSqliteDatabase(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined;
  const version = row?.user_version ?? 0;

  if (version > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `A newer Hayzen build updated your data (version ${version}). This build supports version ${CURRENT_SCHEMA_VERSION}. Open the same or a newer build to continue.`,
    );
  }

  const runMigration = (sql: string) => {
    db.exec("BEGIN IMMEDIATE;");
    try {
      db.exec(sql);
      db.exec("COMMIT;");
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Already rolled back
      }
      throw err;
    }
  };

  if (version < 1) {
    runMigration(`

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS courses (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assessments (
        id TEXT PRIMARY KEY,
        course_id TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_assessments_course ON assessments (course_id);

      CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY,
        course_id TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_meetings_course ON meetings (course_id);

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        done INTEGER NOT NULL DEFAULT 0,
        json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sources (
        id TEXT PRIMARY KEY,
        course_id TEXT,
        content_hash TEXT,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sources_course ON sources (course_id);

      CREATE TABLE IF NOT EXISTS changes (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_changes_status ON changes (status, created_at DESC);

      CREATE TABLE IF NOT EXISTS receipts (
        id TEXT PRIMARY KEY,
        change_id TEXT NOT NULL,
        applied_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_receipts_change ON receipts (change_id, applied_at DESC);

      CREATE TABLE IF NOT EXISTS connections (
        provider TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS outbox (
        id TEXT PRIMARY KEY,
        lane_key TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_outbox_lane ON outbox (lane_key, status, created_at);

      CREATE TABLE IF NOT EXISTS chat_threads (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        json TEXT NOT NULL,
        FOREIGN KEY (thread_id) REFERENCES chat_threads(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_chat_messages_thread ON chat_messages (thread_id, created_at);

      PRAGMA user_version = 1;
    `);
  }

  if (version < 2) {
    runMigration(`

      CREATE TABLE IF NOT EXISTS exams (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_exams_date ON exams (date ASC);

      CREATE TABLE IF NOT EXISTS transcript (
        id TEXT PRIMARY KEY,
        term_code TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_transcript_term ON transcript (term_code DESC);

      CREATE TABLE IF NOT EXISTS holds (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );

      PRAGMA user_version = 2;
    `);
  }

  if (version < 3) {
    runMigration(`

      CREATE TABLE IF NOT EXISTS materials (
        id TEXT PRIMARY KEY,
        course_id TEXT,
        sha256 TEXT,
        updated_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_materials_course ON materials (course_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_materials_sha ON materials (sha256);

      CREATE TABLE IF NOT EXISTS material_pages (
        material_id TEXT NOT NULL,
        page_number INTEGER NOT NULL,
        heading TEXT,
        text_content TEXT NOT NULL,
        PRIMARY KEY (material_id, page_number),
        FOREIGN KEY (material_id) REFERENCES materials(id) ON DELETE CASCADE
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS material_chunks_fts USING fts5(
        material_id UNINDEXED,
        course_id UNINDEXED,
        page_number UNINDEXED,
        heading,
        content
      );

      CREATE TABLE IF NOT EXISTS annotations (
        id TEXT PRIMARY KEY,
        material_id TEXT NOT NULL,
        course_id TEXT,
        page_number INTEGER NOT NULL,
        layer TEXT NOT NULL DEFAULT 'student',
        tag TEXT NOT NULL DEFAULT 'key',
        updated_at TEXT NOT NULL,
        json TEXT NOT NULL,
        FOREIGN KEY (material_id) REFERENCES materials(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_annotations_material ON annotations (material_id, page_number);
      CREATE INDEX IF NOT EXISTS idx_annotations_course ON annotations (course_id, tag);

      CREATE TABLE IF NOT EXISTS annotation_ops (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        op_id TEXT NOT NULL UNIQUE,
        material_id TEXT NOT NULL,
        annotation_id TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_annotation_ops_material ON annotation_ops (material_id, seq);

      CREATE TABLE IF NOT EXISTS flashcards (
        id TEXT PRIMARY KEY,
        course_id TEXT,
        material_id TEXT,
        due_at TEXT NOT NULL,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_flashcards_due ON flashcards (due_at ASC);
      CREATE INDEX IF NOT EXISTS idx_flashcards_course ON flashcards (course_id, due_at ASC);

      PRAGMA user_version = 3;
    `);
  }

  if (version < 4) {
    runMigration(`
      ALTER TABLE chat_threads ADD COLUMN pinned_at TEXT;

      PRAGMA user_version = 4;
    `);
  }

  if (version < 5) {
    runMigration(`
      CREATE TABLE IF NOT EXISTS announcements (
        id TEXT PRIMARY KEY,
        course_id TEXT NOT NULL,
        external_id TEXT NOT NULL UNIQUE,
        posted_at TEXT NOT NULL,
        dismissed INTEGER NOT NULL DEFAULT 0,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_announcements_course_posted ON announcements (course_id, posted_at DESC);
      CREATE INDEX IF NOT EXISTS idx_announcements_posted ON announcements (posted_at DESC);

      PRAGMA user_version = 5;
    `);
  }

  if (version < 6) {
    runMigration(`
      CREATE TABLE IF NOT EXISTS note_folders (
        id TEXT PRIMARY KEY,
        course_id TEXT,
        updated_at TEXT NOT NULL,
        json TEXT NOT NULL
      );

      PRAGMA user_version = 6;
    `);
  }

  if (version < 7) {
    runMigration(`
      CREATE INDEX IF NOT EXISTS idx_materials_updated ON materials (updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_changes_created ON changes (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_flashcards_material ON flashcards (material_id, due_at ASC);
      CREATE INDEX IF NOT EXISTS idx_annotations_mat_page_upd ON annotations (material_id, page_number, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_note_folders_updated ON note_folders (updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_announcements_dismissed ON announcements (dismissed);

      DELETE FROM material_chunks_fts;
      INSERT INTO material_chunks_fts (rowid, material_id, course_id, page_number, heading, content)
      SELECT mp.rowid, mp.material_id, COALESCE(m.course_id, ''), CAST(mp.page_number AS TEXT), COALESCE(mp.heading, ''), mp.text_content
      FROM material_pages mp
      LEFT JOIN materials m ON m.id = mp.material_id;

      PRAGMA user_version = 7;
    `);
  }
  if (version < 8) {
    runMigration(`
      CREATE TABLE IF NOT EXISTS archived_terms (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        university_id TEXT NOT NULL,
        archived_at TEXT NOT NULL,
        revision INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS term_archive_rows (
        term_id TEXT NOT NULL REFERENCES archived_terms(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        json TEXT NOT NULL,
        PRIMARY KEY (term_id, kind, entity_id)
      );
      CREATE INDEX IF NOT EXISTS idx_archive_blob
        ON term_archive_rows (json_extract(json, '$.sha256'))
        WHERE kind = 'materials';
      CREATE TABLE IF NOT EXISTS term_archive_pages (
        term_id TEXT NOT NULL REFERENCES archived_terms(id) ON DELETE CASCADE,
        material_id TEXT NOT NULL,
        page_number INTEGER NOT NULL,
        heading TEXT,
        text_content TEXT NOT NULL,
        PRIMARY KEY (term_id, material_id, page_number)
      );

      PRAGMA user_version = 8;
    `);
  }
}
