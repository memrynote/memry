-- Partial and expiry indexes for 6-hourly cron cleanup sweeps.
--
-- 1. idx_blob_chunks_orphans: covering partial index for cleanupOrphanedBlobChunks
--    so steady-state ticks with 0 orphaned chunks read 0 table rows instead of
--    scanning all of blob_chunks.
-- 2. idx_sync_items_deleted_docs: covering partial index matching the exact
--    WHERE predicate and ORDER BY of cleanupDeletedDocumentBodies, avoiding a
--    full-database scan of sync_items and a temp B-tree for DISTINCT.
-- 3. idx_refresh_tokens_expires and idx_refresh_tokens_revoked_rotated: covering
--    indexes for bounded cleanupExpiredRefreshTokens sweeps without touching
--    live tokens on insert for the partial rotated index.
-- 4. idx_bootstrap_sessions_expires: expiry index for cleanupExpiredBootstrapSessions
--    replacing a full table scan of bootstrap_sessions.
--
-- Backward compatibility:
--   * Purely additive indexes with no table rewrite or column changes.
--   * Existing Workers deployed before this migration (or rolled back after it)
--     continue working unchanged and immediately benefit from the indexes.
CREATE INDEX IF NOT EXISTS idx_blob_chunks_orphans
  ON blob_chunks(id, user_id, vault_id, hash)
  WHERE ref_count <= 0;

CREATE INDEX IF NOT EXISTS idx_sync_items_deleted_docs
  ON sync_items(user_id, vault_id, item_id)
  WHERE item_type IN ('note', 'journal') AND deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires
  ON refresh_tokens(expires_at, id);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_revoked_rotated
  ON refresh_tokens(rotated_at, id)
  WHERE revoked = 1 AND rotated_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bootstrap_sessions_expires
  ON bootstrap_sessions(expires_at);
