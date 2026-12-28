-- data.db, migration 0063: dirty-body tracker, orphan-repair covering indexes,
-- calendar note date-property index, and active-inbox covering index (10WH).
--
-- Purely additive, forward-only tables, triggers, and partial indexes. Every
-- object is device-local, derived, and never synced. An older build opening the
-- file ignores the new tables and indexes while SQLite triggers keep them
-- current on its writes. Every DDL/DML statement is idempotent so a
-- crash-window re-run (`PRAGMA user_version = 0`) is a clean no-op.

-- 1. `domain::note_files::behind_bodies`: tracks markdown `note_files` rows
-- whose Yjs log or snapshot moved after their stamp, replacing a full O(N)
-- 6-subquery scan on every desktop vault open with an O(dirty) lookup.
CREATE TABLE IF NOT EXISTS note_body_dirty (
  note_id TEXT PRIMARY KEY
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS note_body_dirty_yjs_updates_insert
AFTER INSERT ON yjs_updates
BEGIN
  INSERT OR IGNORE INTO note_body_dirty (note_id)
  SELECT nf.note_id
    FROM note_files nf
   WHERE nf.note_id IN (
           new.doc_id,
           CASE WHEN substr(new.doc_id, 1, 6) = 'local.' THEN substr(new.doc_id, 7) END
         )
     AND nf.file_type = 'markdown'
     AND nf.content_hash IS NOT NULL
     AND (
       new.created_at > nf.indexed_at
       OR EXISTS (
         SELECT 1 FROM note_file_marks m
          WHERE m.note_id = nf.note_id AND m.indexed_at = nf.indexed_at
            AND ((new.doc_id = nf.note_id AND new.seq >= m.server_seq)
                 OR (new.doc_id = 'local.' || nf.note_id AND new.seq >= m.local_seq))
       )
     );
END;

CREATE TRIGGER IF NOT EXISTS note_body_dirty_yjs_updates_update
AFTER UPDATE OF doc_id, seq, created_at ON yjs_updates
BEGIN
  INSERT OR IGNORE INTO note_body_dirty (note_id)
  SELECT nf.note_id
    FROM note_files nf
   WHERE nf.note_id IN (
           new.doc_id,
           CASE WHEN substr(new.doc_id, 1, 6) = 'local.' THEN substr(new.doc_id, 7) END
         )
     AND nf.file_type = 'markdown'
     AND nf.content_hash IS NOT NULL
     AND (
       new.created_at > nf.indexed_at
       OR EXISTS (
         SELECT 1 FROM note_file_marks m
          WHERE m.note_id = nf.note_id AND m.indexed_at = nf.indexed_at
            AND ((new.doc_id = nf.note_id AND new.seq >= m.server_seq)
                 OR (new.doc_id = 'local.' || nf.note_id AND new.seq >= m.local_seq))
       )
     );
END;

CREATE TRIGGER IF NOT EXISTS note_body_dirty_yjs_snapshots_insert
AFTER INSERT ON yjs_snapshots
BEGIN
  INSERT OR IGNORE INTO note_body_dirty (note_id)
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
     );
END;

CREATE TRIGGER IF NOT EXISTS note_body_dirty_yjs_snapshots_update
AFTER UPDATE OF doc_id, last_seq, compacted_at ON yjs_snapshots
BEGIN
  INSERT OR IGNORE INTO note_body_dirty (note_id)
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
     );
END;

CREATE TRIGGER IF NOT EXISTS note_body_dirty_note_files_insert
AFTER INSERT ON note_files
BEGIN
  DELETE FROM note_body_dirty WHERE note_id = new.note_id;
  INSERT OR IGNORE INTO note_body_dirty (note_id)
  SELECT new.note_id
   WHERE new.file_type = 'markdown'
     AND new.content_hash IS NOT NULL
     AND (
       EXISTS (
         SELECT 1 FROM note_file_marks m
          WHERE m.note_id = new.note_id AND m.indexed_at = new.indexed_at
            AND (EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id = new.note_id AND u.seq >= m.server_seq)
                 OR EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id = 'local.' || new.note_id AND u.seq >= m.local_seq)
                 OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id = new.note_id AND s.last_seq >= m.server_seq)
                 OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id = 'local.' || new.note_id AND s.last_seq >= m.local_seq))
       )
       OR EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id IN (new.note_id, 'local.' || new.note_id) AND u.created_at > new.indexed_at)
       OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id IN (new.note_id, 'local.' || new.note_id) AND s.compacted_at > new.indexed_at)
     );
END;

CREATE TRIGGER IF NOT EXISTS note_body_dirty_note_files_update
AFTER UPDATE OF note_id, file_type, content_hash, indexed_at ON note_files
BEGIN
  DELETE FROM note_body_dirty WHERE note_id = old.note_id;
  DELETE FROM note_body_dirty WHERE note_id = new.note_id AND new.note_id <> old.note_id;
  INSERT OR IGNORE INTO note_body_dirty (note_id)
  SELECT new.note_id
   WHERE new.file_type = 'markdown'
     AND new.content_hash IS NOT NULL
     AND (
       EXISTS (
         SELECT 1 FROM note_file_marks m
          WHERE m.note_id = new.note_id AND m.indexed_at = new.indexed_at
            AND (EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id = new.note_id AND u.seq >= m.server_seq)
                 OR EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id = 'local.' || new.note_id AND u.seq >= m.local_seq)
                 OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id = new.note_id AND s.last_seq >= m.server_seq)
                 OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id = 'local.' || new.note_id AND s.last_seq >= m.local_seq))
       )
       OR EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id IN (new.note_id, 'local.' || new.note_id) AND u.created_at > new.indexed_at)
       OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id IN (new.note_id, 'local.' || new.note_id) AND s.compacted_at > new.indexed_at)
     );
END;

CREATE TRIGGER IF NOT EXISTS note_body_dirty_note_files_delete
AFTER DELETE ON note_files
BEGIN
  DELETE FROM note_body_dirty WHERE note_id = old.note_id;
END;

CREATE TRIGGER IF NOT EXISTS note_body_dirty_note_file_marks_insert
AFTER INSERT ON note_file_marks
BEGIN
  DELETE FROM note_body_dirty WHERE note_id = new.note_id;
  INSERT OR IGNORE INTO note_body_dirty (note_id)
  SELECT nf.note_id
    FROM note_files nf
   WHERE nf.note_id = new.note_id
     AND nf.file_type = 'markdown'
     AND nf.content_hash IS NOT NULL
     AND (
       (nf.indexed_at = new.indexed_at
         AND (EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id = nf.note_id AND u.seq >= new.server_seq)
              OR EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id = 'local.' || nf.note_id AND u.seq >= new.local_seq)
              OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id = nf.note_id AND s.last_seq >= new.server_seq)
              OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id = 'local.' || nf.note_id AND s.last_seq >= new.local_seq)))
       OR EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id IN (nf.note_id, 'local.' || nf.note_id) AND u.created_at > nf.indexed_at)
       OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id IN (nf.note_id, 'local.' || nf.note_id) AND s.compacted_at > nf.indexed_at)
     );
END;

CREATE TRIGGER IF NOT EXISTS note_body_dirty_note_file_marks_update
AFTER UPDATE OF note_id, indexed_at, server_seq, local_seq ON note_file_marks
BEGIN
  DELETE FROM note_body_dirty WHERE note_id = old.note_id;
  DELETE FROM note_body_dirty WHERE note_id = new.note_id AND new.note_id <> old.note_id;
  INSERT OR IGNORE INTO note_body_dirty (note_id)
  SELECT nf.note_id
    FROM note_files nf
   WHERE nf.note_id = old.note_id
     AND old.note_id <> new.note_id
     AND nf.file_type = 'markdown'
     AND nf.content_hash IS NOT NULL
     AND (
       EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id IN (nf.note_id, 'local.' || nf.note_id) AND u.created_at > nf.indexed_at)
       OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id IN (nf.note_id, 'local.' || nf.note_id) AND s.compacted_at > nf.indexed_at)
     );
  INSERT OR IGNORE INTO note_body_dirty (note_id)
  SELECT nf.note_id
    FROM note_files nf
   WHERE nf.note_id = new.note_id
     AND nf.file_type = 'markdown'
     AND nf.content_hash IS NOT NULL
     AND (
       (nf.indexed_at = new.indexed_at
         AND (EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id = nf.note_id AND u.seq >= new.server_seq)
              OR EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id = 'local.' || nf.note_id AND u.seq >= new.local_seq)
              OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id = nf.note_id AND s.last_seq >= new.server_seq)
              OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id = 'local.' || nf.note_id AND s.last_seq >= new.local_seq)))
       OR EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id IN (nf.note_id, 'local.' || nf.note_id) AND u.created_at > nf.indexed_at)
       OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id IN (nf.note_id, 'local.' || nf.note_id) AND s.compacted_at > nf.indexed_at)
     );
END;

CREATE TRIGGER IF NOT EXISTS note_body_dirty_note_file_marks_delete
AFTER DELETE ON note_file_marks
BEGIN
  DELETE FROM note_body_dirty WHERE note_id = old.note_id;
  INSERT OR IGNORE INTO note_body_dirty (note_id)
  SELECT nf.note_id
    FROM note_files nf
   WHERE nf.note_id = old.note_id
     AND nf.file_type = 'markdown'
     AND nf.content_hash IS NOT NULL
     AND (
       EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id IN (nf.note_id, 'local.' || nf.note_id) AND u.created_at > nf.indexed_at)
       OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id IN (nf.note_id, 'local.' || nf.note_id) AND s.compacted_at > nf.indexed_at)
     );
END;

-- One-time idempotent backfill for pre-0063 vaults.
INSERT OR IGNORE INTO note_body_dirty (note_id)
SELECT nf.note_id
  FROM note_files nf
 WHERE nf.file_type = 'markdown'
   AND nf.content_hash IS NOT NULL
   AND (
     EXISTS (
       SELECT 1 FROM note_file_marks m
        WHERE m.note_id = nf.note_id AND m.indexed_at = nf.indexed_at
          AND (EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id = nf.note_id AND u.seq >= m.server_seq)
               OR EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id = 'local.' || nf.note_id AND u.seq >= m.local_seq)
               OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id = nf.note_id AND s.last_seq >= m.server_seq)
               OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id = 'local.' || nf.note_id AND s.last_seq >= m.local_seq))
     )
     OR EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id IN (nf.note_id, 'local.' || nf.note_id) AND u.created_at > nf.indexed_at)
     OR EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id IN (nf.note_id, 'local.' || nf.note_id) AND s.compacted_at > nf.indexed_at)
   );

-- 2. `sync::hardening::orphans::links`: partial covering parent-id indexes so
-- orphan checks inspect only distinct live parents instead of scanning and
-- JSON-parsing every child payload in `sync_items` on every sync pull.
-- (`agent_messages` already has covering `agent_messages_conversation` from
-- migration 0031, which also covers rows whose JSON `deletedAt` set
-- `agent_messages.deleted_at` while `sync_items.deleted_at` remained NULL.)
CREATE INDEX IF NOT EXISTS idx_tasks_live_project
  ON tasks (project_id, id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_cal_ext_live_source
  ON calendar_external_events (source_id, id)
  WHERE deleted_at IS NULL;

-- 3. `domain::calendar_items::projection_notes`: trigger-maintained date
-- properties index and partial covering index for `show_notes_by_created`.
CREATE INDEX IF NOT EXISTS idx_notes_live_md_created
  ON notes (created_at, id, title)
  WHERE deleted_at IS NULL AND file_type = 'markdown';

CREATE TABLE IF NOT EXISTS note_date_properties (
  name    TEXT NOT NULL,
  value   TEXT NOT NULL,
  note_id TEXT NOT NULL,
  PRIMARY KEY (name, value, note_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_note_date_props_note
  ON note_date_properties (note_id);

CREATE TRIGGER IF NOT EXISTS note_date_properties_notes_insert
AFTER INSERT ON notes
BEGIN
  DELETE FROM note_date_properties WHERE note_id = new.id;
  INSERT OR IGNORE INTO note_date_properties (name, value, note_id)
  SELECT j.key, j.value, new.id
    FROM json_each(
           CASE
             WHEN new.deleted_at IS NULL
              AND new.properties IS NOT NULL
              AND new.properties <> ''
              AND new.properties <> '{}'
              AND json_valid(new.properties)
             THEN CASE WHEN json_type(new.properties) = 'object' THEN new.properties END
           END
         ) AS j
   WHERE j.type = 'text'
     AND j.value GLOB '[0-9][0-9][0-9][0-9]-*';
END;

CREATE TRIGGER IF NOT EXISTS note_date_properties_notes_update
AFTER UPDATE ON notes
WHEN old.id IS NOT new.id
  OR old.deleted_at IS NOT new.deleted_at
  OR old.properties IS NOT new.properties
BEGIN
  DELETE FROM note_date_properties WHERE note_id = old.id;
  DELETE FROM note_date_properties WHERE note_id = new.id AND new.id <> old.id;
  INSERT OR IGNORE INTO note_date_properties (name, value, note_id)
  SELECT j.key, j.value, new.id
    FROM json_each(
           CASE
             WHEN new.deleted_at IS NULL
              AND new.properties IS NOT NULL
              AND new.properties <> ''
              AND new.properties <> '{}'
              AND json_valid(new.properties)
             THEN CASE WHEN json_type(new.properties) = 'object' THEN new.properties END
           END
         ) AS j
   WHERE j.type = 'text'
     AND j.value GLOB '[0-9][0-9][0-9][0-9]-*';
END;

CREATE TRIGGER IF NOT EXISTS note_date_properties_notes_delete
AFTER DELETE ON notes
BEGIN
  DELETE FROM note_date_properties WHERE note_id = old.id;
END;

-- One-time idempotent backfill for pre-0063 vaults.
INSERT OR IGNORE INTO note_date_properties (name, value, note_id)
SELECT j.key, j.value, n.id
  FROM notes n,
       json_each(
         CASE
           WHEN n.properties IS NOT NULL
            AND n.properties <> ''
            AND n.properties <> '{}'
            AND json_valid(n.properties)
           THEN CASE WHEN json_type(n.properties) = 'object' THEN n.properties END
         END
       ) AS j
 WHERE n.deleted_at IS NULL
   AND n.properties IS NOT NULL
   AND n.properties <> ''
   AND n.properties <> '{}'
   AND j.type = 'text'
   AND j.value GLOB '[0-9][0-9][0-9][0-9]-*';

-- 4. `domain::inbox::{reviewable_count, type_counts}`: partial covering index
-- over active inbox items by `(type, id)`.
CREATE INDEX IF NOT EXISTS idx_inbox_items_active_type
  ON inbox_items (type, id)
  WHERE deleted_at IS NULL
    AND filed_at IS NULL
    AND snoozed_until IS NULL
    AND archived_at IS NULL;
