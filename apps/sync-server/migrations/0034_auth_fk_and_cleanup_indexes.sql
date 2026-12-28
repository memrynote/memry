-- Auth email lookup, foreign-key cascade, purge, and cron cleanup indexes.
--
-- 1. idx_users_lower_email: expression index on lower(email) so getUserByEmail
--    resolves case-insensitive sign-in and billing lookups in O(log N) instead
--    of scanning the entire users table.
-- 2. idx_sync_items_signer_device: partial index on non-null signer_device_id
--    so DELETE FROM devices (PRAGMA foreign_keys = ON, ON DELETE SET NULL)
--    probes only the deleted device's items instead of full-scanning every
--    user's sync_items rows once per deleted device.
-- 3. idx_google_channels_device and idx_linking_sessions_initiator: child
--    foreign-key indexes for devices(id) ON DELETE CASCADE so DELETE FROM
--    devices performs zero table scans across all 6 child tables.
-- 4. idx_consumed_setup_tokens_user: child foreign-key and account-deletion
--    index on consumed_setup_tokens(user_id) for DELETE FROM
--    consumed_setup_tokens WHERE user_id = ? and DELETE FROM users cascades.
-- 5. idx_pack_replaced_user_vault_by: composite covering index on
--    pack_replaced_objects(user_id, vault_id, replaced_by, removed_at, pack_key)
--    serving DELETE FROM users FK cascades, document-body-purge updates,
--    pack-message-passes pending checks, and ordered pack-purge-rewrite selects
--    without a temp B-tree sort.
-- 6. idx_rate_limits_window_start: expiry index for the 6-hourly
--    cleanupStaleRateLimits cron sweep.
--
-- Backward compatibility:
--   * Purely additive indexes with no table rewrite or column changes.
--   * Existing Workers deployed before this migration (or rolled back after it)
--     continue working unchanged and immediately benefit from the new indexes.
--   * Zero semicolons inside comments (sync-harness splits SQL on semicolons).

CREATE INDEX IF NOT EXISTS idx_users_lower_email
  ON users(lower(email));

CREATE INDEX IF NOT EXISTS idx_sync_items_signer_device
  ON sync_items(signer_device_id)
  WHERE signer_device_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_google_channels_device
  ON google_calendar_channels(device_id);

CREATE INDEX IF NOT EXISTS idx_linking_sessions_initiator
  ON linking_sessions(initiator_device_id);

CREATE INDEX IF NOT EXISTS idx_consumed_setup_tokens_user
  ON consumed_setup_tokens(user_id);

CREATE INDEX IF NOT EXISTS idx_pack_replaced_user_vault_by
  ON pack_replaced_objects(user_id, vault_id, replaced_by, removed_at, pack_key);

CREATE INDEX IF NOT EXISTS idx_rate_limits_window_start
  ON rate_limits(window_start);
