-- Shipped in iOS data migration 0021. Keep the cache and its serialized
-- runs unchanged. The preview feature owns the first backfill.
CREATE TABLE IF NOT EXISTS note_previews (
  note_id TEXT PRIMARY KEY,
  runs    TEXT NOT NULL
);
