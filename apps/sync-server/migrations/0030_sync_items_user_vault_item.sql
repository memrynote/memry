-- Composite index for item_id lookups on sync_items scoped by (user_id, vault_id).
--
-- processPushWave Stage 3, pullItems, and getItem look up sync_items rows by
-- (user_id, vault_id, item_id) without leading with item_type. Without this
-- index SQLite falls back to idx_sync_deleted or idx_sync_user_cursor and
-- scans every row in the vault.
--
-- Backward compatibility:
--   * Purely additive index with no table rewrite or column changes.
--   * Existing Workers deployed before this migration (or rolled back after it)
--     continue working unchanged and immediately benefit from the index.
CREATE INDEX IF NOT EXISTS idx_sync_items_user_vault_item
  ON sync_items(user_id, vault_id, item_id);
