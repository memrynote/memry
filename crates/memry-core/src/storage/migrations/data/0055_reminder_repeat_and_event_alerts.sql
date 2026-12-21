-- data.db, migration 0055: reminder repeat notification timestamps and calendar
-- event alert tracking.
--
-- Device-local only: never synced, never in the outbox.
-- `reminder_fire_repeats` is a companion table rather than a column added via
-- `ALTER TABLE reminder_fires ADD COLUMN` because SQLite has no `ADD COLUMN IF
-- NOT EXISTS` and every data.db migration must be idempotent across crash-window
-- re-runs (`numbering_tests::a_file_under_this_numbering_is_never_renumbered`).
-- A fire row with no row here falls back to `reminder_fires.fired_at_ms`.
CREATE TABLE IF NOT EXISTS reminder_fire_repeats (
  reminder_id         TEXT NOT NULL,
  fired_for_ms        INTEGER NOT NULL,
  last_notified_at_ms INTEGER NOT NULL,
  PRIMARY KEY (reminder_id, fired_for_ms)
);

CREATE TABLE IF NOT EXISTS calendar_event_alerts (
  alert_key           TEXT PRIMARY KEY,
  event_id            TEXT NOT NULL,
  source_type         TEXT NOT NULL,
  first_fired_at_ms   INTEGER NOT NULL,
  last_notified_at_ms INTEGER NOT NULL,
  snoozed_until_ms    INTEGER,
  dismissed_at_ms     INTEGER
);

CREATE INDEX IF NOT EXISTS idx_calendar_event_alerts_event
  ON calendar_event_alerts (event_id);
