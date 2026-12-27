-- data.db, migration 0065: partial and covering indexes for search alias reads,
-- inbox content duplicate detection, and tag category counts.
--
-- Purely additive, forward-only `CREATE INDEX IF NOT EXISTS` statements. No
-- tables, columns, rows, or triggers are modified. An older build opening the
-- file ignores the indexes (SQLite maintains them transparently on writes),
-- and a crash-window re-run (`PRAGMA user_version` behind) is a clean no-op.

-- 1. `domain::search::names::stored_aliases`: partial covering indexes so note
-- and journal alias lookups read only aliased rows instead of scanning `notes`
-- or `journal_entries` on every search keystroke. Trailing `deleted_at` keeps
-- `idx_notes_live_aliases` a true `COVERING INDEX` pre-`ANALYZE` so it beats
-- `idx_notes_live_modified` and `idx_notes_live_title` without `INDEXED BY`.
CREATE INDEX IF NOT EXISTS idx_notes_live_aliases
  ON notes (id, aliases, deleted_at)
  WHERE deleted_at IS NULL AND aliases IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_journal_aliases_nonnull
  ON journal_aliases (journal_id, aliases)
  WHERE aliases IS NOT NULL;

-- 2. `domain::inbox::queries::duplicate_by_content` (and `reminder_items`):
-- partial index over unfiled, unarchived, live captures keyed by
-- `(type, created_at, id)` so duplicate checks seek only live unfiled notes in
-- exact `(created_at, id)` order with no full index scan and no temp B-tree.
CREATE INDEX IF NOT EXISTS idx_inbox_items_unfiled_type_created
  ON inbox_items (type, created_at, id)
  WHERE deleted_at IS NULL AND filed_at IS NULL AND archived_at IS NULL;

-- 3. `domain::tag_categories::{list, delete}`: partial covering index over live
-- categorized tag definitions so `list`'s correlated `COUNT(*)` subquery runs
-- as a covering index seek instead of scanning `tag_definitions` per category.
CREATE INDEX IF NOT EXISTS idx_tag_definitions_live_category
  ON tag_definitions (category_id, deleted_at)
  WHERE deleted_at IS NULL AND category_id IS NOT NULL;
