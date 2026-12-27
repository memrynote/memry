-- data.db, migration 0061: pre-folded tag indexes, task field-holder index,
-- and missing additive partial indexes (10WH).
--
-- Companion tables and additive partial indexes only (no `ALTER TABLE ... ADD
-- COLUMN`, which lacks `IF NOT EXISTS` and would fail a crash-window re-run).
-- Triggers use pure SQLite SQL (no Rust UDFs), folding ASCII tags immediately
-- via `lower()` (identical to `tags::fold` whenever `length = octet_length`)
-- and recording non-ASCII tags in `tag_folds_owed` for Rust writers and
-- `run_data` to settle with full Unicode `tags::fold`. Device-local, derived,
-- never synced.

-- 1. Unified pre-folded tag index for notes and journal days (both frontmatter
-- `note_tags` [source = 0] and inline `#tags` `note_body_tags` [source = 1]).
-- `note_live` is 1 iff the row belongs to a live non-journal note in `notes`;
-- `sync_kind` is a 2-bit bitmask: 1 = live sync note, 2 = live sync journal,
-- 3 = both live simultaneously (#5730), 0 = none.
CREATE TABLE IF NOT EXISTS note_tag_index (
  tag_folded TEXT NOT NULL,
  note_id    TEXT NOT NULL,
  source     INTEGER NOT NULL,
  tag        TEXT NOT NULL COLLATE NOCASE,
  note_live  INTEGER NOT NULL DEFAULT 0,
  sync_kind  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tag_folded, note_id, source, tag)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_note_tag_index_note
  ON note_tag_index (note_id);

-- 2. Projected pre-folded tags on live tasks (replaces `json_each(t.tags)` scans).
-- `occ` records multiplicity in `tasks.tags` for exact `tasks::list::tag_counts`
-- parity; `sync_live` is 1 iff the task has a live non-null `sync_items` row.
CREATE TABLE IF NOT EXISTS task_tags (
  tag_folded TEXT NOT NULL,
  task_id    TEXT NOT NULL,
  tag        TEXT NOT NULL,
  occ        INTEGER NOT NULL DEFAULT 1,
  sync_live  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tag_folded, task_id, tag)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_task_tags_task
  ON task_tags (task_id);

-- 3. Pre-folded device-local tags on inbox captures.
CREATE TABLE IF NOT EXISTS inbox_item_tags_folded (
  tag_folded TEXT NOT NULL,
  item_id    TEXT NOT NULL,
  tag        TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (tag_folded, item_id, tag)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_inbox_item_tags_folded_item
  ON inbox_item_tags_folded (item_id);

-- Non-ASCII tags awaiting exact Unicode `tags::fold` settlement. No unique key
-- so trigger appends never fail under a writer's conflict clause (see 0026).
CREATE TABLE IF NOT EXISTS tag_folds_owed (
  source   TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  tag      TEXT NOT NULL
);

-- Tags carrying leading/trailing whitespace where `tags::tag_key` (which trims)
-- differs from `tags::fold`. Empty on normal vaults so `EXISTS` is O(1); when
-- non-empty, `tag_key`-based reads (`Search::tag_rows`, `tag_admin::list`) fall
-- back to exact trimmed matching.
CREATE TABLE IF NOT EXISTS tag_padded_rows (
  source   TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  tag      TEXT NOT NULL COLLATE BINARY,
  PRIMARY KEY (source, owner_id, tag)
) WITHOUT ROWID;

-- 4. Projected filled custom-field names and unreadable payloads for tasks
-- (`task_records::field_holders`), eliminating full `sync_items.payload` scans.
CREATE TABLE IF NOT EXISTS task_field_names (
  task_id    TEXT NOT NULL,
  field_name TEXT NOT NULL,
  PRIMARY KEY (task_id, field_name)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS task_unreadable_payloads (
  task_id TEXT PRIMARY KEY
) WITHOUT ROWID;

-- Triggers: note_tags -> note_tag_index (source = 0)
CREATE TRIGGER IF NOT EXISTS note_tag_index_nt_insert AFTER INSERT ON note_tags
BEGIN
  DELETE FROM note_tag_index WHERE note_id = new.note_id AND source = 0 AND tag = new.tag;
  DELETE FROM tag_padded_rows WHERE source = 'note' AND owner_id = new.note_id AND tag = new.tag;
  INSERT INTO note_tag_index (tag_folded, note_id, source, tag, note_live, sync_kind)
  SELECT CASE WHEN length(new.tag) = octet_length(new.tag) THEN lower(new.tag) ELSE new.tag END,
         new.note_id,
         0,
         new.tag,
         CASE WHEN new.note_id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
               AND EXISTS(SELECT 1 FROM notes n WHERE n.id = new.note_id AND n.deleted_at IS NULL)
               AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.id = new.note_id)
              THEN 1 ELSE 0 END,
         COALESCE((SELECT SUM(CASE s.item_type WHEN 'note' THEN 1 WHEN 'journal' THEN 2 ELSE 0 END)
                     FROM sync_items s
                    WHERE s.item_type IN ('note', 'journal') AND s.item_id = new.note_id
                      AND s.deleted_at IS NULL AND s.payload IS NOT NULL), 0)
   WHERE new.deleted_at IS NULL;
  INSERT INTO tag_folds_owed (source, owner_id, tag)
  SELECT 'note', new.note_id, new.tag
   WHERE new.deleted_at IS NULL AND length(new.tag) <> octet_length(new.tag);
  INSERT INTO tag_padded_rows (source, owner_id, tag)
  SELECT 'note', new.note_id, new.tag
   WHERE new.deleted_at IS NULL
     AND trim(new.tag, ' ' || char(9, 10, 11, 12, 13)) <> new.tag;
END;

CREATE TRIGGER IF NOT EXISTS note_tag_index_nt_update AFTER UPDATE ON note_tags
WHEN old.note_id IS NOT new.note_id
  OR old.tag COLLATE BINARY IS NOT new.tag
  OR old.deleted_at IS NOT new.deleted_at
BEGIN
  DELETE FROM note_tag_index WHERE note_id = old.note_id AND source = 0 AND tag = old.tag;
  DELETE FROM note_tag_index WHERE note_id = new.note_id AND source = 0 AND tag = new.tag;
  DELETE FROM tag_padded_rows WHERE source = 'note' AND owner_id = old.note_id AND tag = old.tag;
  DELETE FROM tag_padded_rows WHERE source = 'note' AND owner_id = new.note_id AND tag = new.tag;
  INSERT INTO note_tag_index (tag_folded, note_id, source, tag, note_live, sync_kind)
  SELECT CASE WHEN length(new.tag) = octet_length(new.tag) THEN lower(new.tag) ELSE new.tag END,
         new.note_id,
         0,
         new.tag,
         CASE WHEN new.note_id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
               AND EXISTS(SELECT 1 FROM notes n WHERE n.id = new.note_id AND n.deleted_at IS NULL)
               AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.id = new.note_id)
              THEN 1 ELSE 0 END,
         COALESCE((SELECT SUM(CASE s.item_type WHEN 'note' THEN 1 WHEN 'journal' THEN 2 ELSE 0 END)
                     FROM sync_items s
                    WHERE s.item_type IN ('note', 'journal') AND s.item_id = new.note_id
                      AND s.deleted_at IS NULL AND s.payload IS NOT NULL), 0)
   WHERE new.deleted_at IS NULL;
  INSERT INTO tag_folds_owed (source, owner_id, tag)
  SELECT 'note', new.note_id, new.tag
   WHERE new.deleted_at IS NULL AND length(new.tag) <> octet_length(new.tag);
  INSERT INTO tag_padded_rows (source, owner_id, tag)
  SELECT 'note', new.note_id, new.tag
   WHERE new.deleted_at IS NULL
     AND trim(new.tag, ' ' || char(9, 10, 11, 12, 13)) <> new.tag;
END;

CREATE TRIGGER IF NOT EXISTS note_tag_index_nt_delete AFTER DELETE ON note_tags
BEGIN
  DELETE FROM note_tag_index WHERE note_id = old.note_id AND source = 0 AND tag = old.tag;
  DELETE FROM tag_padded_rows WHERE source = 'note' AND owner_id = old.note_id AND tag = old.tag;
END;

-- Triggers: note_body_tags -> note_tag_index (source = 1)
CREATE TRIGGER IF NOT EXISTS note_tag_index_bt_insert AFTER INSERT ON note_body_tags
BEGIN
  DELETE FROM note_tag_index WHERE note_id = new.note_id AND source = 1 AND tag = new.tag;
  DELETE FROM tag_padded_rows WHERE source = 'body' AND owner_id = new.note_id AND tag = new.tag;
  INSERT INTO note_tag_index (tag_folded, note_id, source, tag, note_live, sync_kind)
  VALUES (
    CASE WHEN length(new.tag) = octet_length(new.tag) THEN lower(new.tag) ELSE new.tag END,
    new.note_id,
    1,
    new.tag,
    CASE WHEN new.note_id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
          AND EXISTS(SELECT 1 FROM notes n WHERE n.id = new.note_id AND n.deleted_at IS NULL)
          AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.id = new.note_id)
         THEN 1 ELSE 0 END,
    COALESCE((SELECT SUM(CASE s.item_type WHEN 'note' THEN 1 WHEN 'journal' THEN 2 ELSE 0 END)
                FROM sync_items s
               WHERE s.item_type IN ('note', 'journal') AND s.item_id = new.note_id
                 AND s.deleted_at IS NULL AND s.payload IS NOT NULL), 0)
  );
  INSERT INTO tag_folds_owed (source, owner_id, tag)
  SELECT 'body', new.note_id, new.tag
   WHERE length(new.tag) <> octet_length(new.tag);
  INSERT INTO tag_padded_rows (source, owner_id, tag)
  SELECT 'body', new.note_id, new.tag
   WHERE trim(new.tag, ' ' || char(9, 10, 11, 12, 13)) <> new.tag;
END;

CREATE TRIGGER IF NOT EXISTS note_tag_index_bt_update AFTER UPDATE ON note_body_tags
WHEN old.note_id IS NOT new.note_id OR old.tag COLLATE BINARY IS NOT new.tag
BEGIN
  DELETE FROM note_tag_index WHERE note_id = old.note_id AND source = 1 AND tag = old.tag;
  DELETE FROM note_tag_index WHERE note_id = new.note_id AND source = 1 AND tag = new.tag;
  DELETE FROM tag_padded_rows WHERE source = 'body' AND owner_id = old.note_id AND tag = old.tag;
  DELETE FROM tag_padded_rows WHERE source = 'body' AND owner_id = new.note_id AND tag = new.tag;
  INSERT INTO note_tag_index (tag_folded, note_id, source, tag, note_live, sync_kind)
  VALUES (
    CASE WHEN length(new.tag) = octet_length(new.tag) THEN lower(new.tag) ELSE new.tag END,
    new.note_id,
    1,
    new.tag,
    CASE WHEN new.note_id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
          AND EXISTS(SELECT 1 FROM notes n WHERE n.id = new.note_id AND n.deleted_at IS NULL)
          AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.id = new.note_id)
         THEN 1 ELSE 0 END,
    COALESCE((SELECT SUM(CASE s.item_type WHEN 'note' THEN 1 WHEN 'journal' THEN 2 ELSE 0 END)
                FROM sync_items s
               WHERE s.item_type IN ('note', 'journal') AND s.item_id = new.note_id
                 AND s.deleted_at IS NULL AND s.payload IS NOT NULL), 0)
  );
  INSERT INTO tag_folds_owed (source, owner_id, tag)
  SELECT 'body', new.note_id, new.tag
   WHERE length(new.tag) <> octet_length(new.tag);
  INSERT INTO tag_padded_rows (source, owner_id, tag)
  SELECT 'body', new.note_id, new.tag
   WHERE trim(new.tag, ' ' || char(9, 10, 11, 12, 13)) <> new.tag;
END;

CREATE TRIGGER IF NOT EXISTS note_tag_index_bt_delete AFTER DELETE ON note_body_tags
BEGIN
  DELETE FROM note_tag_index WHERE note_id = old.note_id AND source = 1 AND tag = old.tag;
  DELETE FROM tag_padded_rows WHERE source = 'body' AND owner_id = old.note_id AND tag = old.tag;
END;

-- Triggers: keep `note_tag_index.note_live` current when notes or journal_entries change.
CREATE TRIGGER IF NOT EXISTS note_tag_index_notes_insert AFTER INSERT ON notes
BEGIN
  UPDATE note_tag_index
     SET note_live = CASE WHEN new.deleted_at IS NULL
                           AND new.id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                           AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.id = new.id)
                          THEN 1 ELSE 0 END
   WHERE note_id = new.id;
END;

CREATE TRIGGER IF NOT EXISTS note_tag_index_notes_update AFTER UPDATE ON notes
WHEN old.id IS NOT new.id OR old.deleted_at IS NOT new.deleted_at
BEGIN
  UPDATE note_tag_index SET note_live = 0 WHERE note_id = old.id AND old.id IS NOT new.id;
  UPDATE note_tag_index
     SET note_live = CASE WHEN new.deleted_at IS NULL
                           AND new.id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                           AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.id = new.id)
                          THEN 1 ELSE 0 END
   WHERE note_id = new.id;
END;

CREATE TRIGGER IF NOT EXISTS note_tag_index_notes_delete AFTER DELETE ON notes
BEGIN
  UPDATE note_tag_index SET note_live = 0 WHERE note_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS note_tag_index_journal_insert AFTER INSERT ON journal_entries
BEGIN
  UPDATE note_tag_index SET note_live = 0 WHERE note_id = new.id;
END;

CREATE TRIGGER IF NOT EXISTS note_tag_index_journal_update AFTER UPDATE ON journal_entries
WHEN old.id IS NOT new.id
BEGIN
  UPDATE note_tag_index
     SET note_live = CASE WHEN old.id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                           AND EXISTS(SELECT 1 FROM notes n WHERE n.id = old.id AND n.deleted_at IS NULL)
                           AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.id = old.id)
                          THEN 1 ELSE 0 END
   WHERE note_id = old.id;
  UPDATE note_tag_index SET note_live = 0 WHERE note_id = new.id;
END;

CREATE TRIGGER IF NOT EXISTS note_tag_index_journal_delete AFTER DELETE ON journal_entries
BEGIN
  UPDATE note_tag_index
     SET note_live = CASE WHEN old.id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                           AND EXISTS(SELECT 1 FROM notes n WHERE n.id = old.id AND n.deleted_at IS NULL)
                           AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.id = old.id)
                          THEN 1 ELSE 0 END
   WHERE note_id = old.id;
END;

-- Triggers: keep `note_tag_index.sync_kind` current when note/journal sync_items liveness changes.
CREATE TRIGGER IF NOT EXISTS note_tag_index_sync_insert AFTER INSERT ON sync_items
WHEN new.item_type IN ('note', 'journal')
BEGIN
  UPDATE note_tag_index
     SET sync_kind = COALESCE(
           (SELECT SUM(CASE s.item_type WHEN 'note' THEN 1 WHEN 'journal' THEN 2 ELSE 0 END)
              FROM sync_items s
             WHERE s.item_type IN ('note', 'journal') AND s.item_id = new.item_id
               AND s.deleted_at IS NULL AND s.payload IS NOT NULL), 0)
   WHERE note_id = new.item_id;
END;

CREATE TRIGGER IF NOT EXISTS note_tag_index_sync_update AFTER UPDATE ON sync_items
WHEN (old.item_type IN ('note', 'journal') OR new.item_type IN ('note', 'journal'))
  AND (old.item_type IS NOT new.item_type
       OR old.item_id IS NOT new.item_id
       OR old.deleted_at IS NOT new.deleted_at
       OR (old.payload IS NULL) <> (new.payload IS NULL))
BEGIN
  UPDATE note_tag_index
     SET sync_kind = COALESCE(
           (SELECT SUM(CASE s.item_type WHEN 'note' THEN 1 WHEN 'journal' THEN 2 ELSE 0 END)
              FROM sync_items s
             WHERE s.item_type IN ('note', 'journal') AND s.item_id = old.item_id
               AND s.deleted_at IS NULL AND s.payload IS NOT NULL), 0)
   WHERE note_id = old.item_id AND old.item_id IS NOT new.item_id;
  UPDATE note_tag_index
     SET sync_kind = COALESCE(
           (SELECT SUM(CASE s.item_type WHEN 'note' THEN 1 WHEN 'journal' THEN 2 ELSE 0 END)
              FROM sync_items s
             WHERE s.item_type IN ('note', 'journal') AND s.item_id = new.item_id
               AND s.deleted_at IS NULL AND s.payload IS NOT NULL), 0)
   WHERE note_id = new.item_id;
END;

CREATE TRIGGER IF NOT EXISTS note_tag_index_sync_delete AFTER DELETE ON sync_items
WHEN old.item_type IN ('note', 'journal')
BEGIN
  UPDATE note_tag_index
     SET sync_kind = COALESCE(
           (SELECT SUM(CASE s.item_type WHEN 'note' THEN 1 WHEN 'journal' THEN 2 ELSE 0 END)
              FROM sync_items s
             WHERE s.item_type IN ('note', 'journal') AND s.item_id = old.item_id
               AND s.deleted_at IS NULL AND s.payload IS NOT NULL), 0)
   WHERE note_id = old.item_id;
END;

-- Triggers: tasks -> task_tags (only fires when id, tags, or deleted_at changes)
CREATE TRIGGER IF NOT EXISTS task_tags_insert AFTER INSERT ON tasks
BEGIN
  DELETE FROM task_tags WHERE task_id = new.id;
  DELETE FROM tag_padded_rows WHERE source = 'task' AND owner_id = new.id;
  INSERT INTO task_tags (tag_folded, task_id, tag, occ, sync_live)
  SELECT CASE WHEN length(j.value) = octet_length(j.value) THEN lower(j.value) ELSE j.value END,
         new.id,
         j.value,
         COUNT(*),
         EXISTS(SELECT 1 FROM sync_items s
                 WHERE s.item_type = 'task' AND s.item_id = new.id
                   AND s.deleted_at IS NULL AND s.payload IS NOT NULL)
    FROM json_each(CASE WHEN new.deleted_at IS NULL AND json_valid(new.tags) THEN
                   CASE WHEN json_type(new.tags) = 'array' THEN new.tags END END) AS j
   WHERE j.type = 'text'
   GROUP BY j.value;
  INSERT INTO tag_folds_owed (source, owner_id, tag)
  SELECT DISTINCT 'task', new.id, j.value
    FROM json_each(CASE WHEN new.deleted_at IS NULL AND json_valid(new.tags) THEN
                   CASE WHEN json_type(new.tags) = 'array' THEN new.tags END END) AS j
   WHERE j.type = 'text' AND length(j.value) <> octet_length(j.value);
  INSERT INTO tag_padded_rows (source, owner_id, tag)
  SELECT DISTINCT 'task', new.id, j.value
    FROM json_each(CASE WHEN new.deleted_at IS NULL AND json_valid(new.tags) THEN
                   CASE WHEN json_type(new.tags) = 'array' THEN new.tags END END) AS j
   WHERE j.type = 'text' AND trim(j.value, ' ' || char(9, 10, 11, 12, 13)) <> j.value;
END;

CREATE TRIGGER IF NOT EXISTS task_tags_update AFTER UPDATE ON tasks
WHEN old.id IS NOT new.id
  OR old.tags IS NOT new.tags
  OR old.deleted_at IS NOT new.deleted_at
BEGIN
  DELETE FROM task_tags WHERE task_id = old.id OR task_id = new.id;
  DELETE FROM tag_padded_rows WHERE source = 'task' AND (owner_id = old.id OR owner_id = new.id);
  INSERT INTO task_tags (tag_folded, task_id, tag, occ, sync_live)
  SELECT CASE WHEN length(j.value) = octet_length(j.value) THEN lower(j.value) ELSE j.value END,
         new.id,
         j.value,
         COUNT(*),
         EXISTS(SELECT 1 FROM sync_items s
                 WHERE s.item_type = 'task' AND s.item_id = new.id
                   AND s.deleted_at IS NULL AND s.payload IS NOT NULL)
    FROM json_each(CASE WHEN new.deleted_at IS NULL AND json_valid(new.tags) THEN
                   CASE WHEN json_type(new.tags) = 'array' THEN new.tags END END) AS j
   WHERE j.type = 'text'
   GROUP BY j.value;
  INSERT INTO tag_folds_owed (source, owner_id, tag)
  SELECT DISTINCT 'task', new.id, j.value
    FROM json_each(CASE WHEN new.deleted_at IS NULL AND json_valid(new.tags) THEN
                   CASE WHEN json_type(new.tags) = 'array' THEN new.tags END END) AS j
   WHERE j.type = 'text' AND length(j.value) <> octet_length(j.value);
  INSERT INTO tag_padded_rows (source, owner_id, tag)
  SELECT DISTINCT 'task', new.id, j.value
    FROM json_each(CASE WHEN new.deleted_at IS NULL AND json_valid(new.tags) THEN
                   CASE WHEN json_type(new.tags) = 'array' THEN new.tags END END) AS j
   WHERE j.type = 'text' AND trim(j.value, ' ' || char(9, 10, 11, 12, 13)) <> j.value;
END;

CREATE TRIGGER IF NOT EXISTS task_tags_delete AFTER DELETE ON tasks
BEGIN
  DELETE FROM task_tags WHERE task_id = old.id;
  DELETE FROM tag_padded_rows WHERE source = 'task' AND owner_id = old.id;
END;

-- Triggers: keep `task_tags.sync_live` current when task sync_items liveness changes.
CREATE TRIGGER IF NOT EXISTS task_tags_sync_insert AFTER INSERT ON sync_items
WHEN new.item_type = 'task'
BEGIN
  UPDATE task_tags
     SET sync_live = CASE WHEN new.deleted_at IS NULL AND new.payload IS NOT NULL THEN 1 ELSE 0 END
   WHERE task_id = new.item_id;
END;

CREATE TRIGGER IF NOT EXISTS task_tags_sync_update AFTER UPDATE ON sync_items
WHEN (old.item_type = 'task' OR new.item_type = 'task')
  AND (old.item_type IS NOT new.item_type
       OR old.item_id IS NOT new.item_id
       OR old.deleted_at IS NOT new.deleted_at
       OR (old.payload IS NULL) <> (new.payload IS NULL))
BEGIN
  UPDATE task_tags
     SET sync_live = 0
   WHERE task_id = old.item_id AND (old.item_id IS NOT new.item_id OR new.item_type <> 'task');
  UPDATE task_tags
     SET sync_live = CASE WHEN new.item_type = 'task' AND new.deleted_at IS NULL AND new.payload IS NOT NULL
                          THEN 1 ELSE 0 END
   WHERE task_id = new.item_id;
END;

CREATE TRIGGER IF NOT EXISTS task_tags_sync_delete AFTER DELETE ON sync_items
WHEN old.item_type = 'task'
BEGIN
  UPDATE task_tags SET sync_live = 0 WHERE task_id = old.item_id;
END;

-- Triggers: inbox_item_tags -> inbox_item_tags_folded
CREATE TRIGGER IF NOT EXISTS inbox_item_tags_folded_insert AFTER INSERT ON inbox_item_tags
BEGIN
  DELETE FROM inbox_item_tags_folded WHERE item_id = new.item_id AND tag = new.tag;
  DELETE FROM tag_padded_rows WHERE source = 'inbox' AND owner_id = new.item_id AND tag = new.tag;
  INSERT INTO inbox_item_tags_folded (tag_folded, item_id, tag)
  VALUES (
    CASE WHEN length(new.tag) = octet_length(new.tag) THEN lower(new.tag) ELSE new.tag END,
    new.item_id,
    new.tag
  );
  INSERT INTO tag_folds_owed (source, owner_id, tag)
  SELECT 'inbox', new.item_id, new.tag
   WHERE length(new.tag) <> octet_length(new.tag);
  INSERT INTO tag_padded_rows (source, owner_id, tag)
  SELECT 'inbox', new.item_id, new.tag
   WHERE trim(new.tag, ' ' || char(9, 10, 11, 12, 13)) <> new.tag;
END;

CREATE TRIGGER IF NOT EXISTS inbox_item_tags_folded_update AFTER UPDATE ON inbox_item_tags
WHEN old.item_id IS NOT new.item_id OR old.tag COLLATE BINARY IS NOT new.tag
BEGIN
  DELETE FROM inbox_item_tags_folded WHERE item_id = old.item_id AND tag = old.tag;
  DELETE FROM inbox_item_tags_folded WHERE item_id = new.item_id AND tag = new.tag;
  DELETE FROM tag_padded_rows WHERE source = 'inbox' AND owner_id = old.item_id AND tag = old.tag;
  DELETE FROM tag_padded_rows WHERE source = 'inbox' AND owner_id = new.item_id AND tag = new.tag;
  INSERT INTO inbox_item_tags_folded (tag_folded, item_id, tag)
  VALUES (
    CASE WHEN length(new.tag) = octet_length(new.tag) THEN lower(new.tag) ELSE new.tag END,
    new.item_id,
    new.tag
  );
  INSERT INTO tag_folds_owed (source, owner_id, tag)
  SELECT 'inbox', new.item_id, new.tag
   WHERE length(new.tag) <> octet_length(new.tag);
  INSERT INTO tag_padded_rows (source, owner_id, tag)
  SELECT 'inbox', new.item_id, new.tag
   WHERE trim(new.tag, ' ' || char(9, 10, 11, 12, 13)) <> new.tag;
END;

CREATE TRIGGER IF NOT EXISTS inbox_item_tags_folded_delete AFTER DELETE ON inbox_item_tags
BEGIN
  DELETE FROM inbox_item_tags_folded WHERE item_id = old.item_id AND tag = old.tag;
  DELETE FROM tag_padded_rows WHERE source = 'inbox' AND owner_id = old.item_id AND tag = old.tag;
END;

-- Triggers: sync_items (task) -> task_field_names & task_unreadable_payloads.
-- Nested CASE guards every json_type/json_extract call against malformed JSON.
CREATE TRIGGER IF NOT EXISTS task_fields_sync_insert AFTER INSERT ON sync_items
WHEN new.item_type = 'task'
BEGIN
  DELETE FROM task_field_names WHERE task_id = new.item_id;
  DELETE FROM task_unreadable_payloads WHERE task_id = new.item_id;
  INSERT INTO task_unreadable_payloads (task_id)
  SELECT new.item_id
   WHERE new.deleted_at IS NULL
     AND new.payload IS NOT NULL
     AND CASE WHEN json_valid(new.payload) THEN json_type(new.payload) <> 'object' ELSE 1 END;
  INSERT INTO task_field_names (task_id, field_name)
  SELECT DISTINCT new.item_id, j.key
    FROM json_each(
           CASE WHEN new.deleted_at IS NULL AND new.payload IS NOT NULL AND json_valid(new.payload) THEN
             CASE WHEN json_type(new.payload) = 'object' THEN
               CASE WHEN json_type(new.payload, '$.fields') = 'object'
                    THEN json_extract(new.payload, '$.fields') END
             END
           END
         ) AS j
   WHERE CASE WHEN j.type = 'object'
              THEN COALESCE(json_type(j.value, '$.v'), 'null') <> 'null'
              ELSE 0 END;
END;

CREATE TRIGGER IF NOT EXISTS task_fields_sync_update AFTER UPDATE ON sync_items
WHEN (old.item_type = 'task' OR new.item_type = 'task')
  AND (old.item_type IS NOT new.item_type
       OR old.item_id IS NOT new.item_id
       OR old.payload IS NOT new.payload
       OR old.deleted_at IS NOT new.deleted_at)
BEGIN
  DELETE FROM task_field_names WHERE task_id = old.item_id OR task_id = new.item_id;
  DELETE FROM task_unreadable_payloads WHERE task_id = old.item_id OR task_id = new.item_id;
  INSERT INTO task_unreadable_payloads (task_id)
  SELECT new.item_id
   WHERE new.item_type = 'task'
     AND new.deleted_at IS NULL
     AND new.payload IS NOT NULL
     AND CASE WHEN json_valid(new.payload) THEN json_type(new.payload) <> 'object' ELSE 1 END;
  INSERT INTO task_field_names (task_id, field_name)
  SELECT DISTINCT new.item_id, j.key
    FROM json_each(
           CASE WHEN new.item_type = 'task' AND new.deleted_at IS NULL AND new.payload IS NOT NULL AND json_valid(new.payload) THEN
             CASE WHEN json_type(new.payload) = 'object' THEN
               CASE WHEN json_type(new.payload, '$.fields') = 'object'
                    THEN json_extract(new.payload, '$.fields') END
             END
           END
         ) AS j
   WHERE CASE WHEN j.type = 'object'
              THEN COALESCE(json_type(j.value, '$.v'), 'null') <> 'null'
              ELSE 0 END;
END;

CREATE TRIGGER IF NOT EXISTS task_fields_sync_delete AFTER DELETE ON sync_items
WHEN old.item_type = 'task'
BEGIN
  DELETE FROM task_field_names WHERE task_id = old.item_id;
  DELETE FROM task_unreadable_payloads WHERE task_id = old.item_id;
END;

-- Idempotent backfill from existing rows.
DELETE FROM note_tag_index;
INSERT INTO note_tag_index (tag_folded, note_id, source, tag, note_live, sync_kind)
SELECT CASE WHEN length(nt.tag) = octet_length(nt.tag) THEN lower(nt.tag) ELSE nt.tag END,
       nt.note_id,
       0,
       nt.tag,
       CASE WHEN nt.note_id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
             AND EXISTS(SELECT 1 FROM notes n WHERE n.id = nt.note_id AND n.deleted_at IS NULL)
             AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.id = nt.note_id)
            THEN 1 ELSE 0 END,
       COALESCE((SELECT SUM(CASE s.item_type WHEN 'note' THEN 1 WHEN 'journal' THEN 2 ELSE 0 END)
                   FROM sync_items s
                  WHERE s.item_type IN ('note', 'journal') AND s.item_id = nt.note_id
                    AND s.deleted_at IS NULL AND s.payload IS NOT NULL), 0)
  FROM note_tags nt
 WHERE nt.deleted_at IS NULL;

INSERT INTO note_tag_index (tag_folded, note_id, source, tag, note_live, sync_kind)
SELECT CASE WHEN length(bt.tag) = octet_length(bt.tag) THEN lower(bt.tag) ELSE bt.tag END,
       bt.note_id,
       1,
       bt.tag,
       CASE WHEN bt.note_id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
             AND EXISTS(SELECT 1 FROM notes n WHERE n.id = bt.note_id AND n.deleted_at IS NULL)
             AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.id = bt.note_id)
            THEN 1 ELSE 0 END,
       COALESCE((SELECT SUM(CASE s.item_type WHEN 'note' THEN 1 WHEN 'journal' THEN 2 ELSE 0 END)
                   FROM sync_items s
                  WHERE s.item_type IN ('note', 'journal') AND s.item_id = bt.note_id
                    AND s.deleted_at IS NULL AND s.payload IS NOT NULL), 0)
  FROM note_body_tags bt;

DELETE FROM task_tags;
INSERT INTO task_tags (tag_folded, task_id, tag, occ, sync_live)
SELECT CASE WHEN length(j.value) = octet_length(j.value) THEN lower(j.value) ELSE j.value END,
       t.id,
       j.value,
       COUNT(*),
       EXISTS(SELECT 1 FROM sync_items s
               WHERE s.item_type = 'task' AND s.item_id = t.id
                 AND s.deleted_at IS NULL AND s.payload IS NOT NULL)
  FROM tasks AS t,
       json_each(CASE WHEN json_valid(t.tags) THEN
                 CASE WHEN json_type(t.tags) = 'array' THEN t.tags END END) AS j
 WHERE t.deleted_at IS NULL AND j.type = 'text'
 GROUP BY t.id, j.value;

DELETE FROM inbox_item_tags_folded;
INSERT INTO inbox_item_tags_folded (tag_folded, item_id, tag)
SELECT CASE WHEN length(tag) = octet_length(tag) THEN lower(tag) ELSE tag END,
       item_id,
       tag
  FROM inbox_item_tags;

DELETE FROM tag_folds_owed;
INSERT INTO tag_folds_owed (source, owner_id, tag)
SELECT 'note', note_id, tag FROM note_tags
 WHERE deleted_at IS NULL AND length(tag) <> octet_length(tag)
UNION ALL
SELECT 'body', note_id, tag FROM note_body_tags
 WHERE length(tag) <> octet_length(tag)
UNION ALL
SELECT DISTINCT 'task', t.id, j.value
  FROM tasks AS t,
       json_each(CASE WHEN json_valid(t.tags) THEN
                 CASE WHEN json_type(t.tags) = 'array' THEN t.tags END END) AS j
 WHERE t.deleted_at IS NULL AND j.type = 'text' AND length(j.value) <> octet_length(j.value)
UNION ALL
SELECT 'inbox', item_id, tag FROM inbox_item_tags
 WHERE length(tag) <> octet_length(tag);

DELETE FROM tag_padded_rows;
INSERT INTO tag_padded_rows (source, owner_id, tag)
SELECT 'note', note_id, tag FROM note_tags
 WHERE deleted_at IS NULL AND trim(tag, ' ' || char(9, 10, 11, 12, 13)) <> tag
UNION ALL
SELECT 'body', note_id, tag FROM note_body_tags
 WHERE trim(tag, ' ' || char(9, 10, 11, 12, 13)) <> tag
UNION ALL
SELECT DISTINCT 'task', t.id, j.value
  FROM tasks AS t,
       json_each(CASE WHEN json_valid(t.tags) THEN
                 CASE WHEN json_type(t.tags) = 'array' THEN t.tags END END) AS j
 WHERE t.deleted_at IS NULL AND j.type = 'text'
   AND trim(j.value, ' ' || char(9, 10, 11, 12, 13)) <> j.value
UNION ALL
SELECT 'inbox', item_id, tag FROM inbox_item_tags
 WHERE trim(tag, ' ' || char(9, 10, 11, 12, 13)) <> tag;

DELETE FROM task_unreadable_payloads;
INSERT INTO task_unreadable_payloads (task_id)
SELECT item_id
  FROM sync_items
 WHERE item_type = 'task'
   AND deleted_at IS NULL
   AND payload IS NOT NULL
   AND CASE WHEN json_valid(payload) THEN json_type(payload) <> 'object' ELSE 1 END;

DELETE FROM task_field_names;
INSERT INTO task_field_names (task_id, field_name)
SELECT DISTINCT s.item_id, j.key
  FROM sync_items AS s,
       json_each(
         CASE WHEN s.deleted_at IS NULL AND s.payload IS NOT NULL AND json_valid(s.payload) THEN
           CASE WHEN json_type(s.payload) = 'object' THEN
             CASE WHEN json_type(s.payload, '$.fields') = 'object'
                  THEN json_extract(s.payload, '$.fields') END
           END
         END
       ) AS j
 WHERE s.item_type = 'task'
   AND CASE WHEN j.type = 'object'
            THEN COALESCE(json_type(j.value, '$.v'), 'null') <> 'null'
            ELSE 0 END;

-- 5. Bonus additive partial indexes (reminders target index already shipped in 0060).
CREATE INDEX IF NOT EXISTS idx_inbox_items_source_url
  ON inbox_items (source_url, created_at, id)
  WHERE deleted_at IS NULL AND filed_at IS NULL AND archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_canvases_owner_note
  ON canvases (owner_note_id, id)
  WHERE deleted_at IS NULL AND owner_note_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bookmarks_item
  ON bookmarks (item_type, item_id, id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_calendar_events_parent
  ON calendar_events (parent_event_id, original_start_time)
  WHERE deleted_at IS NULL AND original_start_time IS NOT NULL;
