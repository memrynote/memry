-- data.db, migration 0066: partial and covering indexes for filed voice lookups,
-- CalDAV external-event binding lookups, and live note attachment retention scans.
--
-- Purely additive, forward-only `CREATE INDEX IF NOT EXISTS` statements. No
-- tables, columns, rows, or triggers are modified. An older build opening the
-- file ignores the indexes (SQLite maintains them transparently on writes),
-- and a crash-window re-run (`PRAGMA user_version` behind) is a clean no-op.

-- 1. `domain::inbox::queries::filed_voice`: partial covering index over filed
-- voice captures keyed by `(filed_to, filed_at DESC, id)` with trailing
-- predicate columns so SQLite proves `COVERING INDEX` pre-`ANALYZE` without
-- `INDEXED BY` and serves `ORDER BY filed_at DESC LIMIT 1` with zero table
-- lookups on `inbox_items` and no temp B-tree. Omits `filed_action` so legacy
-- rows with `filed_to IS NOT NULL` and `filed_action IS NULL` stay covered.
CREATE INDEX IF NOT EXISTS idx_inbox_items_filed_voice
  ON inbox_items (filed_to, filed_at DESC, id, deleted_at, type)
  WHERE deleted_at IS NULL AND type = 'voice' AND filed_to IS NOT NULL;

-- 2. `domain::calendar_items::providers::bindings::stored_object` (and
-- `domain::calendar_items::linked_notes::promoted_mirror_ids`): B-tree index
-- on `remote_event_id` for exact + `[href::, href:;)` prefix range seeks.
CREATE INDEX IF NOT EXISTS idx_cal_ext_remote_event_id
  ON calendar_external_events (remote_event_id);

-- 3. `domain::inbox::attachments::referenced_by_live_note` and
-- `sync::attachments::release::still_referenced`: partial covering index over
-- live notes that carry an own attachment or attachment references. Leading
-- with `attachment_references` keeps `attachments::missing_downloads` locked
-- onto `idx_notes_live_attachment_id` (0064) both pre- and post-`ANALYZE`.
CREATE INDEX IF NOT EXISTS idx_notes_live_attachments
  ON notes (attachment_references, attachment_id, deleted_at)
  WHERE deleted_at IS NULL
    AND (attachment_id IS NOT NULL OR attachment_references IS NOT NULL);
