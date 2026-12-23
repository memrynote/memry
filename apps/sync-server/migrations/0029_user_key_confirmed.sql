-- Timestamp (unix epoch seconds) when the user explicitly confirmed their E2EE
-- recovery key via POST /auth/setup with confirmed = true.
--
-- Also adds a user_id-leading index on device_sync_state (whose PK starts with
-- device_id) so hasAnySyncedCloudData and confirmed setup stay indexed.
--
-- Backward compatibility:
--   * Nullable column and additive index, no backfill. Existing rows keep NULL.
--   * A legacy user with kdf_salt IS NOT NULL and key_confirmed_at IS NULL is
--     treated as configured when any synced cloud row exists for that user, and
--     unconfigured when none exist so paid activation can atomically replace
--     an unused legacy free key.
--   * A Worker deployed before this migration (or rolled back after it) never
--     reads or writes key_confirmed_at.
ALTER TABLE users ADD COLUMN key_confirmed_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_device_sync_state_user ON device_sync_state(user_id);
