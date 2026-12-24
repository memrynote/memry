-- data.db, migration 0053: the source rows of a provider whose sources never leave the device
-- (`sourceScope: 'device'`: macOS Calendar, `apple-eventkit`).
--
-- Desktop keeps the "This Mac" account row and one row per calendar in `calendar_sources` and never
-- enqueues them (`eventkit-mirror.ts:33-39`, `DEVICE_LOCAL_CALENDAR_PROVIDERS`). Here
-- `calendar_sources` is a projection of `sync_items`, rebuilt by replaying them, so a row that never
-- syncs cannot live there. This table holds those rows instead: the `calendar_sources` columns
-- without `clock`, `synced_at` and `deleted_at`. Their events go to `calendar_local_events`, and the
-- calendar readers join both source tables (`domain::calendar_items::device_sources`).
--
-- Device-local and never synced: never in `sync_items` or the outbox. Additive: no existing table
-- or row touched, no backfill. An older build never reads the table. Re-runnable (§A.0 crash
-- window).
CREATE TABLE IF NOT EXISTS calendar_device_sources (
  id               TEXT PRIMARY KEY,
  provider         TEXT NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'calendar',
  account_id       TEXT,
  remote_id        TEXT NOT NULL,
  title            TEXT NOT NULL DEFAULT 'Untitled calendar',
  timezone         TEXT,
  color            TEXT,
  is_primary       INTEGER NOT NULL DEFAULT 0,
  is_selected      INTEGER NOT NULL DEFAULT 0,
  is_memry_managed INTEGER NOT NULL DEFAULT 0,
  sync_cursor      TEXT,
  sync_status      TEXT NOT NULL DEFAULT 'idle',
  last_synced_at   TEXT,
  last_error       TEXT,
  metadata         TEXT,
  archived_at      TEXT,
  created_at       INTEGER,
  modified_at      INTEGER
);

CREATE INDEX IF NOT EXISTS calendar_device_sources_provider
  ON calendar_device_sources (provider, kind);
CREATE INDEX IF NOT EXISTS calendar_device_sources_remote
  ON calendar_device_sources (remote_id);
