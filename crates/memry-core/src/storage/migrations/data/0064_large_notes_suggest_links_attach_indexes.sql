-- data.db, migration 0064: partial and covering indexes for large-note lookup,
-- inbox filing suggestions, project_links item lookups, attachment sync,
-- corrupt_reason counts, and calendar alert event loading (10WH).
--
-- Purely additive, forward-only `CREATE INDEX IF NOT EXISTS` statements. No
-- tables, columns, rows, or triggers are modified. An older build opening the
-- file ignores the indexes (SQLite maintains them transparently on writes),
-- and a crash-window re-run (`PRAGMA user_version` behind) is a clean no-op.
--
-- Partial indexes include their `WHERE`-predicate columns as trailing keys
-- (e.g. `deleted_at`, which is always NULL in the index) so SQLite treats them
-- as true `COVERING INDEX` plans with zero table-page lookups both pre- and
-- post-`ANALYZE`.

-- 1. `sync::hardening::body_state::large_note_candidates`: composite index on
-- `(file_type, local_only, file_size, note_id)` so `large_notes` beats the
-- existing `idx_note_files_local_only` both pre- and post-`ANALYZE` and seeks
-- only `file_size IS NULL` and `file_size >= warn_bytes()`.
CREATE INDEX IF NOT EXISTS idx_note_files_md_size
  ON note_files (file_type, local_only, file_size, note_id);

-- 2. `domain::inbox::suggest_history::{filing_patterns, recent_destinations}`:
-- partial covering indexes eliminating the O(N * G) correlated full-table scan
-- and the full scan + temp B-tree for GROUP BY.
CREATE INDEX IF NOT EXISTS idx_inbox_items_filed_patterns
  ON inbox_items (type, filed_to, filed_action, filed_at DESC, id DESC, deleted_at)
  WHERE deleted_at IS NULL
    AND filed_at IS NOT NULL
    AND filed_to IS NOT NULL
    AND filed_action IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_inbox_items_filed_folder
  ON inbox_items (filed_to, filed_action, filed_at, deleted_at)
  WHERE deleted_at IS NULL
    AND filed_at IS NOT NULL
    AND filed_action = 'folder'
    AND filed_to IS NOT NULL;

-- 3. `project_links` item lookups across `projects::contents::projects_for_item`,
-- `note_tasks::project::note_project_ids`, `calendar_items::reads::linked_projects`,
-- `projects::note_property::linked_projects`, and `tasks::undo_done::is_referenced`.
-- Leading with `item_id` serves both `(item_id, item_type)` and `item_id`-only
-- callers, preserves `ORDER BY created_at, id` without a temp B-tree, and covers
-- `project_id` with zero table lookups.
CREATE INDEX IF NOT EXISTS idx_project_links_item_live
  ON project_links (item_id, item_type, created_at, id, project_id, deleted_at)
  WHERE deleted_at IS NULL;

-- 4. `domain::attachments::missing_downloads`,
-- `sync::attachments::store::download_failures`,
-- `domain::attachment_uploads::{ids_for_note, move_to_note}`,
-- `sync::{first_sync::progress, unopened}` corrupt counts, and
-- `domain::calendar_items::alerts_load::load_native_events`.
CREATE INDEX IF NOT EXISTS idx_attachments_wanted_missing
  ON attachments (attachment_id, local_path, note_refs)
  WHERE local_path IS NULL AND note_refs IS NOT NULL AND note_refs != '[]';

CREATE INDEX IF NOT EXISTS idx_notes_live_attachment_id
  ON notes (attachment_id, deleted_at)
  WHERE deleted_at IS NULL AND attachment_id IS NOT NULL AND attachment_id != '';

CREATE INDEX IF NOT EXISTS idx_attachment_download_failures_att
  ON attachment_download_failures (attachment_id, next_attempt_at);

CREATE INDEX IF NOT EXISTS idx_note_attachment_uploads_note
  ON note_attachment_uploads (note_id, attachment_id);

CREATE INDEX IF NOT EXISTS idx_sync_items_corrupt_reason
  ON sync_items (item_type, corrupt_reason)
  WHERE corrupt_reason IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_calendar_events_reminders_live
  ON calendar_events (start_at)
  WHERE deleted_at IS NULL AND archived_at IS NULL AND reminders IS NOT NULL;
