-- index.db, migration 0004: the text read out of files, and the background jobs
-- that read it (`domain/file_text.rs`).
--
-- Same names and columns as Electron's index database: `extracted_text` and
-- `file_text_jobs` of `drizzle-index/0023_extracted_text.sql`, with the
-- `ocr_languages` column of `0024_file_text_ocr_languages.sql`. Electron's
-- foreign keys to `note_cache` are left out because this index has no
-- `note_cache`; callers prune rows of deleted notes and inbox items through
-- `file_text::prune_orphans` and `file_text::delete_notes`.
--
-- The only creator of these tables. feat/tauri-v2 builds before #6112 created
-- them as their own migration 10, with this schema, after their 4..9;
-- `index_db` repairs a file such a build left at 4..9 (it lacks only these):
-- it runs this migration and moves the counter up by one.
--
-- The rows are per device and derived, never synced. Every statement is
-- `IF NOT EXISTS`: an index that already holds these tables keeps them and their
-- rows.

-- One row per part of a file: a PDF page (1-based), or the one part of an image
-- or an HTML file. `note_id` is `<note/journal id>` for notes and journal days,
-- or `inbox:<inbox_item_id>` for inbox captures (`FileTextOwner`). `source` is
-- '' for a filed note's own file, else the attachment's filename.
CREATE TABLE IF NOT EXISTS extracted_text (
  note_id TEXT NOT NULL,
  source  TEXT NOT NULL DEFAULT '',
  part    INTEGER NOT NULL,
  method  TEXT NOT NULL,
  text    TEXT NOT NULL,
  PRIMARY KEY (note_id, source, part)
);

-- One row per file: the bytes its parts came from (`signature`) and how far the
-- reading got.
CREATE TABLE IF NOT EXISTS file_text_jobs (
  note_id       TEXT NOT NULL,
  source        TEXT NOT NULL DEFAULT '',
  signature     TEXT NOT NULL,
  status        TEXT NOT NULL,
  page_count    INTEGER,
  error         TEXT,
  app_version   TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  ocr_languages TEXT,
  PRIMARY KEY (note_id, source)
);

-- Pending and retry scans read by status, oldest first.
CREATE INDEX IF NOT EXISTS idx_file_text_jobs_status ON file_text_jobs (status, updated_at);
