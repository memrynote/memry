-- data.db, migration 0067: partial and expression indexes for repeating
-- calendar series, Readwise highlight day ranges, journal On-This-Day
-- lookups, and outbox CRDT document scans.
--
-- Purely additive, forward-only `CREATE INDEX IF NOT EXISTS` statements. No
-- tables, columns, rows, or triggers are modified. An older build opening the
-- file ignores the indexes (SQLite maintains them transparently on writes),
-- and a crash-window re-run (`PRAGMA user_version` behind) is a clean no-op.

-- 1. `domain::calendar_items::projection_events::memry_events`: partial index
-- over live, unarchived repeating calendar series ordered by `start_at`,
-- avoiding full scans of single past events on every calendar range load.
CREATE INDEX IF NOT EXISTS idx_calendar_events_live_series
  ON calendar_events (start_at)
  WHERE deleted_at IS NULL
    AND archived_at IS NULL
    AND recurrence_rule IS NOT NULL
    AND recurrence_rule <> '';

-- 2. `domain::readwise_highlights::between`: partial covering expression index
-- over live Readwise highlights keyed by effective instant
-- `coalesce(highlighted_at, created_at)`, with trailing `(highlight_id,
-- book_id, deleted)` so SQLite proves `COVERING INDEX` with zero table-page
-- lookups both pre- and post-`ANALYZE`.
CREATE INDEX IF NOT EXISTS idx_readwise_highlights_live_at
  ON readwise_highlights (coalesce(highlighted_at, created_at), highlight_id, book_id, deleted)
  WHERE deleted = 0;

-- 3. `domain::journal_ops::reads::same_day_entries` ("On This Day"): partial
-- expression index keyed by `substr(date, 6)` (`MM-DD`) and `date DESC`,
-- eliminating full-table scans of `journal_entries` on Journal open. Omitting
-- `id` keeps `live_entries` (`date >= ?1 AND date <= ?2 ORDER BY date`) locked
-- onto `sqlite_autoindex_journal_entries_2` without a temp B-tree post-ANALYZE.
CREATE INDEX IF NOT EXISTS idx_journal_entries_live_mmdd
  ON journal_entries (substr(date, 6), date DESC)
  WHERE deleted_at IS NULL;

-- 4. `sync::outbox::claim::{crdt_docs, crdt_docs_without_delete}`: partial
-- covering index over queued `crdt-update` rows keyed by `item_id`, so
-- `SELECT DISTINCT item_id` scans only CRDT rows in `item_id` order with zero
-- table lookups and no temp B-tree.
CREATE INDEX IF NOT EXISTS idx_outbox_crdt_item
  ON outbox (item_id)
  WHERE op = 'crdt-update';
