-- A snapshot UPSERT's DO UPDATE forces ABORT on the trigger's INSERT OR IGNORE.
-- Handle an already dirty note at its key without suppressing other failures.
DROP TRIGGER IF EXISTS note_body_dirty_yjs_snapshots_update;

CREATE TRIGGER IF NOT EXISTS note_body_dirty_yjs_snapshots_update
AFTER UPDATE OF doc_id, last_seq, compacted_at ON yjs_snapshots
BEGIN
  INSERT INTO note_body_dirty (note_id)
  SELECT nf.note_id
    FROM note_files nf
   WHERE nf.note_id IN (
           new.doc_id,
           CASE WHEN substr(new.doc_id, 1, 6) = 'local.' THEN substr(new.doc_id, 7) END
         )
     AND nf.file_type = 'markdown'
     AND nf.content_hash IS NOT NULL
     AND (
       new.compacted_at > nf.indexed_at
       OR EXISTS (
         SELECT 1 FROM note_file_marks m
          WHERE m.note_id = nf.note_id AND m.indexed_at = nf.indexed_at
            AND ((new.doc_id = nf.note_id AND new.last_seq >= m.server_seq)
                 OR (new.doc_id = 'local.' || nf.note_id AND new.last_seq >= m.local_seq))
       )
     )
  ON CONFLICT(note_id) DO NOTHING;
END;
