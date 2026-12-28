-- Dirty-vault tracking for pack backfill plus covering indexes for orphan chunk
-- reclamation and active device refresh-token revocation.
--
-- 1. pack_backfill_dirty and pack_backfill_state: track vault+kind scopes with
--    pending pack work so the 6-hourly pack_backfill cron inspects only dirty
--    scopes instead of full-scanning sync_items, crdt_updates, and crdt_snapshots
--    across every account. pack_backfill_state records completion of the one-time
--    post-deploy bootstrap so existing vaults and writes during the
--    migrate-then-deploy window are seeded safely without missing any backlog.
-- 2. idx_blob_chunks_r2_key: covering index on blob_chunks(r2_key) so
--    cleanupOrphanedBlobChunks and batched upload abort verify reclaimed r2_keys
--    in O(K) index seeks instead of full-scanning blob_chunks whenever an orphan
--    is reaped.
-- 3. idx_refresh_tokens_device_active: partial index on active (revoked = 0)
--    refresh tokens per device so DELETE /devices/:id revokes a device without
--    scanning its historical rotated tokens.
--
-- Backward compatibility:
--   * Purely additive tables and indexes with no table rewrite or column changes.
--   * Existing Workers deployed before this migration (or rolled back after it)
--     continue working unchanged and immediately benefit from the new indexes.
--   * Zero semicolons inside comments (sync-harness migration runner splits on semicolons).

CREATE TABLE IF NOT EXISTS pack_backfill_dirty (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vault_id TEXT NOT NULL DEFAULT 'default',
  item_kind TEXT NOT NULL CHECK (item_kind IN ('record', 'crdt_snapshot', 'crdt_update')),
  ready_at INTEGER NOT NULL DEFAULT 0,
  dirty_at INTEGER NOT NULL,
  dirty_seq INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, vault_id, item_kind)
);

CREATE INDEX IF NOT EXISTS idx_pack_backfill_dirty_kind_ready
  ON pack_backfill_dirty(item_kind, ready_at, dirty_at);

CREATE TABLE IF NOT EXISTS pack_backfill_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  bootstrapped_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_blob_chunks_r2_key
  ON blob_chunks(r2_key);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_device_active
  ON refresh_tokens(device_id)
  WHERE revoked = 0;
