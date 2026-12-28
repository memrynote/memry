-- data.db, migration 0060: hot read and sync-outbox indexes (10WH).
--
-- Purely additive, forward-only indexes: no table, column, row or query result
-- changes. An older build opening the file ignores them and SQLite maintains
-- them transparently on its writes. Device-local, never synced.

-- `sync::outbox::claim` / `outbox::pending` (`claimable()`): eliminates the
-- O(N²) correlated `rowid<?` scan over `outbox` when checking whether an
-- earlier CRDT update for the same document is still deferred or parked.
CREATE INDEX IF NOT EXISTS idx_outbox_crdt_held
  ON outbox (item_id, next_attempt_at, id)
  WHERE op = 'crdt-update' AND next_attempt_at IS NOT NULL;

-- `domain::projects::statuses` and bulk status reads (`task_records`,
-- `Tasks::projects`, `Tasks::view`): eliminates per-project full table scans
-- and temp B-tree sorts on `project_statuses`.
CREATE INDEX IF NOT EXISTS idx_project_statuses_project
  ON project_statuses (project_id, position, id)
  WHERE deleted_at IS NULL;

-- `domain::inbox::{has_due_snoozed, due_snoozed, snoozed}` and calendar
-- `inbox_snoozes`: leading `filed_at` beats `inbox_items_filed` without
-- `ANALYZE`, keeping the 60s `Inbox::resurface_due` pass at O(due) instead of
-- scanning every inbox row.
CREATE INDEX IF NOT EXISTS idx_inbox_items_snoozed_due
  ON inbox_items (filed_at, snoozed_until, id)
  WHERE deleted_at IS NULL AND snoozed_until IS NOT NULL;

-- `domain::inbox::unfetched_link_ids` (vault open hook `queue_unfetched_links`)
-- and `fetching_count`: indexes only inbox payloads still pending or
-- processing, so vault open touches O(pending) rows instead of every capture.
CREATE INDEX IF NOT EXISTS idx_sync_items_inbox_pending
  ON sync_items (item_id)
  WHERE item_type = 'inbox'
    AND payload IS NOT NULL
    AND json_valid(payload)
    AND json_extract(payload, '$.processingStatus') IN ('pending', 'processing');

-- `domain::inbox::unfinished_voice_ids` (vault open hook
-- `fail_stalled_transcriptions`): indexes only inbox payloads with a pending
-- or processing transcription instead of loading every active inbox item.
CREATE INDEX IF NOT EXISTS idx_sync_items_inbox_pending_transcription
  ON sync_items (item_id)
  WHERE item_type = 'inbox'
    AND payload IS NOT NULL
    AND json_valid(payload)
    AND json_extract(payload, '$.transcriptionStatus') IN ('pending', 'processing');

-- `domain::calendar_items::projection::tasks` and `domain::tasks::stats`
-- (`today`, `upcoming`, `overdue`): range scan by `due_date` in display order.
CREATE INDEX IF NOT EXISTS idx_tasks_due_date
  ON tasks (due_date, due_time, position, id)
  WHERE deleted_at IS NULL AND archived_at IS NULL AND due_date IS NOT NULL;

-- `domain::calendar_items::task_occurrences`: indexes only open repeating
-- tasks instead of scanning every task row on `Calendar::range`.
CREATE INDEX IF NOT EXISTS idx_tasks_repeating_due
  ON tasks (due_date, id)
  WHERE deleted_at IS NULL
    AND completed_at IS NULL
    AND archived_at IS NULL
    AND repeat_config IS NOT NULL
    AND due_date IS NOT NULL;

-- `domain::reminders::fire::{pending_count, due}` and calendar reminder ranges:
-- covering index for live `pending`/`snoozed` checks without scanning dismissed
-- reminders.
CREATE INDEX IF NOT EXISTS idx_reminders_status_remind_at
  ON reminders (status, remind_at, id, snoozed_until)
  WHERE deleted_at IS NULL;

-- Calendar range queries over snoozed reminders.
CREATE INDEX IF NOT EXISTS idx_reminders_snoozed_until
  ON reminders (snoozed_until, id)
  WHERE deleted_at IS NULL AND snoozed_until IS NOT NULL;

-- `domain::reminders::for_target` (`for_task`, `for_journal`).
CREATE INDEX IF NOT EXISTS idx_reminders_target
  ON reminders (target_type, target_id, remind_at, id)
  WHERE deleted_at IS NULL;
