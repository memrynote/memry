-- index.db, migration 0014: a task's `fts_tasks` rows are found by id (#3538).
--
-- `fts_tasks.id` is UNINDEXED, so a lookup by it scans every indexed task, and
-- the refresh that runs after each task write (`domain::search::refresh_tasks`)
-- slowed down as the vault grew. This indexes the id column (`c0`) of the FTS5
-- content table. SQLite keeps the index in step with every FTS5 write, and
-- `DROP TABLE fts_tasks` drops it with the table, so `fts_repair` recreates it
-- after a rebuild. Additive: an older build reads the file unchanged, and the
-- index derives from rows the file already holds.
CREATE INDEX IF NOT EXISTS idx_fts_tasks_content_id ON fts_tasks_content (c0);
