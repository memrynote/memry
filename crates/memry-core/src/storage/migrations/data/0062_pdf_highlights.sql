-- data.db, migration 0062: canonical `pdf_highlights` projection (#1726, #8040).
--
-- Mirrors the verbatim `sync_items` row of `item_type = 'pdf_highlight'`.
-- `soft_deleted_at` holds the payload's `deletedAt` for single-step undo;
-- `deleted_at` holds the sync tombstone instant (`sync_items.deleted_at`).
-- Additive only: one new table and two indexes, no existing table or row
-- touched, safe for older builds to ignore.
CREATE TABLE IF NOT EXISTS pdf_highlights (
  id                 TEXT PRIMARY KEY,
  kind               TEXT NOT NULL DEFAULT 'text',
  color              TEXT NOT NULL DEFAULT 'yellow',
  source_kind        TEXT NOT NULL DEFAULT 'file_note',
  source_id          TEXT NOT NULL DEFAULT '',
  owner_note_id      TEXT,
  source_hash        TEXT,
  source_filename    TEXT NOT NULL DEFAULT '',
  page               INTEGER NOT NULL DEFAULT 1,
  quote              TEXT,
  prefix             TEXT,
  suffix             TEXT,
  rects              TEXT NOT NULL DEFAULT '[]',
  anchor_state       TEXT NOT NULL DEFAULT 'anchored',
  comment            TEXT,
  comment_updated_at INTEGER,
  soft_deleted_at    INTEGER,
  created_at         INTEGER,
  modified_at        INTEGER,
  clock              TEXT,
  field_clocks       TEXT,
  deleted_at         INTEGER,
  synced_at          INTEGER
);

CREATE INDEX IF NOT EXISTS idx_pdf_highlights_source
  ON pdf_highlights (source_kind, source_id, deleted_at, soft_deleted_at);

CREATE INDEX IF NOT EXISTS idx_pdf_highlights_owner
  ON pdf_highlights (owner_note_id, deleted_at, soft_deleted_at);
