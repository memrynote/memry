-- index.db, migration 0016: `fts_notes` and `fts_inbox` rows are found by id (#4661).
--
-- `fts_notes.id` and `fts_inbox.id` are UNINDEXED, so every `WHERE id = ?`
-- scanned the whole FTS virtual table (`refresh_note_fts`, `refresh_note_text`,
-- `semantic::fuse`, `names::alias_hits`, `inbox::upsert`, `inbox::delete`).
-- This indexes the id column (`c0`) of each FTS5 content table, matching 0014
-- for `fts_tasks_content (c0)`. SQLite keeps both indexes in step with every
-- FTS5 write, and `fts_repair` recreates every index on `*_content` after a
-- table rebuild. Additive and idempotent: an older build reads the file
-- unchanged, and the indexes derive from rows the file already holds.
CREATE INDEX IF NOT EXISTS idx_fts_notes_content_id ON fts_notes_content (c0);
CREATE INDEX IF NOT EXISTS idx_fts_inbox_content_id ON fts_inbox_content (c0);
