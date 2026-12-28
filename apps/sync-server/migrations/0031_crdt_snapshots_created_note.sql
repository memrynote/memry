-- Composite index for keyset-paginated snapshot pack selection on crdt_snapshots.
--
-- snapshotSelectionQuery and snapshotRemainderQuery order by (created_at, note_id)
-- with a row-value predicate against the composite watermark. The existing
-- idx_crdt_snapshots_created(user_id, vault_id, created_at) lacks note_id, so
-- SQLite cannot seek past (created_at, note_id) or avoid a temp B-tree sort.
--
-- Backward compatibility:
--   * Purely additive index with no table rewrite or column changes.
--   * Existing Workers deployed before this migration (or rolled back after it)
--     continue working unchanged.
CREATE INDEX IF NOT EXISTS idx_crdt_snapshots_created_note
  ON crdt_snapshots(user_id, vault_id, created_at, note_id);
