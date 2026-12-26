-- index.db, migration 0015: hash of the parsed frontmatter each `note_stats`
-- row was built from (Electron's `note_cache.frontmatter_hash`, #6766).
--
-- A table of its own, rather than a column on `note_stats`, because
-- `ALTER TABLE ... ADD COLUMN` has no `IF NOT EXISTS` (index 0011 and data
-- 0024 explain the re-run). Existing `note_stats` rows have no row here (read
-- as NULL) until the index measures their file again. Derived and per device,
-- never synced. `IF NOT EXISTS`: a re-run keeps the rows.
CREATE TABLE IF NOT EXISTS note_frontmatter_hashes (
  note_id          TEXT PRIMARY KEY,
  frontmatter_hash TEXT
);
