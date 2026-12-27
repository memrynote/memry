-- index.db, migration 0018: covering anchor index on `block_link_refs` for
-- `portal_reads::linking_notes` and timestamp index on `note_fold_chunks`
-- for `fold_chunks::prune_older_than`.
--
-- Purely additive and idempotent (`IF NOT EXISTS`). Both tables already hold
-- their derived rows, so `index_meta` watermarks stay untouched and upgrades
-- trigger no reindex.

-- 1. Covering index for `portal_reads::linking_notes`:
--    SELECT source_note_id, target FROM block_link_refs
--     WHERE anchor = ?1 AND source_note_id <> ?2
-- Leading `anchor` seeks directly to matching anchors instead of scanning
-- `block_link_refs` or skip-scanning `idx_block_link_refs_target`, while
-- trailing `(source_note_id, target)` satisfies both filter and projection
-- without table lookups.
CREATE INDEX IF NOT EXISTS idx_block_link_refs_anchor
  ON block_link_refs (anchor, source_note_id, target);

-- 2. Range index for `fold_chunks::prune_older_than`:
--    DELETE FROM note_fold_chunks WHERE created_at < ?1
-- Avoids full-table scans over cached JSON payloads on vault open
-- (`FoldService::start`).
CREATE INDEX IF NOT EXISTS idx_note_fold_chunks_created_at
  ON note_fold_chunks (created_at);
