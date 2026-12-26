-- data.db, migration 0054: the live-record probe of the task reads (#7585,
-- PERF-FIX-7585). Every task read keeps a task whose `sync_items` record is
-- live (`domain::tasks::list::LIVE`), so `tasks:list`'s total, the stats and
-- the dated views probe one `sync_items` row per task. Over 5,000 tasks that
-- probe was most of a 100-row page's cost: the primary key finds the row, then
-- the table row is read for `deleted_at` and `payload`. This partial index
-- holds exactly the live records, so the probe is answered by the index alone.
--
-- An index only: no table, row or query result changes. An older build opening
-- the file ignores it, and SQLite keeps it current on that build's writes.
-- Device-local, never synced.
CREATE INDEX IF NOT EXISTS sync_items_live ON sync_items (item_type, item_id)
  WHERE deleted_at IS NULL AND payload IS NOT NULL;
