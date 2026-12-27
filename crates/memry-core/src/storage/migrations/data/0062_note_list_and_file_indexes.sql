-- data.db, migration 0062: note-list ordering, deleted-note, and file-type
-- lookup indexes (10WH).
--
-- Purely additive, forward-only indexes: no table, column, row or query result
-- changes. An older build opening the file ignores them and SQLite maintains
-- them transparently on its writes. Device-local, never synced.

-- `domain::note_list::list` default sort (`ORDER BY n.modified_at DESC, n.id`):
-- eliminates full-table scan + temp B-tree sort over live notes.
CREATE INDEX IF NOT EXISTS idx_notes_live_modified
  ON notes (modified_at DESC, id)
  WHERE deleted_at IS NULL;

-- `domain::note_files::by_filename_lower` (`WHERE file_type = ?1 ORDER BY path`):
-- covering index restricting embed lookups to rows of the requested file type
-- in path order without scanning markdown rows or sorting.
CREATE INDEX IF NOT EXISTS idx_note_files_type_path
  ON note_files (file_type, path);

-- `domain::note_files::rows_of_deleted_notes`: partial indexes over tombstoned
-- notes and journal entries so the common 0-deleted vault scans 0 rows instead
-- of scanning all `note_files` with 3 correlated subqueries per row.
CREATE INDEX IF NOT EXISTS idx_notes_deleted
  ON notes (id)
  WHERE deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_journal_entries_deleted
  ON journal_entries (id)
  WHERE deleted_at IS NOT NULL;
