-- index.db, migration 0017: secondary indexes and trigger-maintained lookup tables
-- for property counts/usage/holding, object search, header-tag matching, and
-- incoming note-property relations (10WH).
--
-- Everything in index.db is derived from data.db and rebuildable. All objects
-- are additive and idempotent (`IF NOT EXISTS`, `DELETE` before backfill) so an
-- interrupted migration or crash-window re-run converges cleanly.

-- 1. Covering secondary index for `note_properties` queries keyed by `name`
-- (`holding`, `usage` count pass, `values_named`, `named`, `unfit`, and
-- vault-wide `property_counts`). Trailing `(note_id, type)` covers `holding`
-- without sorting, keeps `values_named` ordered by `note_id`, and avoids table
-- lookups during `property_counts` covering scans.
CREATE INDEX IF NOT EXISTS idx_np_name_note_type
  ON note_properties (name, note_id, type);

-- 2. Partial covering index for `note_properties::usage` mismatch validation:
-- only `number`, `checkbox`, `date`, and `url` can fail `value_fits_type`, and
-- NULL, empty strings, and canonical `'true'`/`'false'` checkboxes always fit.
CREATE INDEX IF NOT EXISTS idx_np_val_type_check
  ON note_properties (name, type, value)
  WHERE type IN ('number', 'checkbox', 'date', 'url')
    AND value IS NOT NULL
    AND value <> ''
    AND NOT (type = 'checkbox' AND value IN ('true', 'false'));

-- 3. Trigger-maintained reverse index of note relation URIs inside
-- `note_properties` for `linked_here::incoming_refs` and `relation_changes`.
-- Unlike `property_refs` (0010), this also records scalar `"memry://note/<id>"`
-- values under list types (`relation`, `project`, `multiselect`), matching
-- `tag_objects::note_refs(&indexed_value(text, type))` identically while
-- preserving `ORDER BY prop_rowid` via the WITHOUT ROWID primary key.
CREATE TABLE IF NOT EXISTS note_property_note_refs (
  target_id  TEXT NOT NULL,
  prop_rowid INTEGER NOT NULL,
  source_id  TEXT NOT NULL,
  name       TEXT NOT NULL,
  PRIMARY KEY (target_id, prop_rowid)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_np_note_refs_rowid
  ON note_property_note_refs (prop_rowid);

CREATE INDEX IF NOT EXISTS idx_np_note_refs_source_name
  ON note_property_note_refs (source_id, name);

CREATE TRIGGER IF NOT EXISTS note_property_note_refs_insert
AFTER INSERT ON note_properties
BEGIN
  -- Clear any prior entry for `(note_id, name)` so `INSERT OR REPLACE` stays
  -- clean when `recursive_triggers` is off.
  DELETE FROM note_property_note_refs
   WHERE source_id = new.note_id AND name = new.name;

  -- Array form: every element must be a valid `memry://<kind>/<id>` URI.
  INSERT OR IGNORE INTO note_property_note_refs (target_id, prop_rowid, source_id, name)
  SELECT substr(e.value, 14), new.rowid, new.note_id, new.name
    FROM json_each(
           CASE WHEN new.type IN ('relation', 'project', 'multiselect')
                 AND new.value IS NOT NULL
                 AND json_valid(new.value)
                THEN CASE WHEN json_type(new.value) = 'array' THEN new.value END
           END
         ) e
   WHERE e.type = 'text'
     AND instr(e.value, char(0)) = 0
     AND substr(e.value, 1, 13) = 'memry://note/'
     AND length(e.value) > 13
     AND substr(e.value, 14) NOT GLOB '*[^A-Za-z0-9_-]*'
     AND NOT EXISTS (
       SELECT 1
         FROM json_each(new.value) d
        WHERE NOT COALESCE(
                d.type = 'text'
                  AND instr(d.value, char(0)) = 0
                  AND substr(d.value, 1, 8) = 'memry://'
                  AND instr(substr(d.value, 9), '/') > 0
                  AND substr(substr(d.value, 9), 1, instr(substr(d.value, 9), '/') - 1)
                        IN ('note', 'task', 'event', 'external-event', 'canvas', 'journal')
                  AND substr(substr(d.value, 9), instr(substr(d.value, 9), '/') + 1) <> ''
                  AND substr(substr(d.value, 9), instr(substr(d.value, 9), '/') + 1)
                        NOT GLOB '*[^A-Za-z0-9_-]*'
                  AND (
                    substr(substr(d.value, 9), 1, instr(substr(d.value, 9), '/') - 1) <> 'journal'
                    OR substr(substr(d.value, 9), instr(substr(d.value, 9), '/') + 1)
                         GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                  ),
                0
              )
     );

  -- Scalar form: `indexed_value` wraps a non-array scalar into a one-item list.
  INSERT OR IGNORE INTO note_property_note_refs (target_id, prop_rowid, source_id, name)
  SELECT substr(new.value, 14), new.rowid, new.note_id, new.name
   WHERE new.type IN ('relation', 'project', 'multiselect')
     AND new.value IS NOT NULL
     AND instr(new.value, char(0)) = 0
     AND substr(new.value, 1, 13) = 'memry://note/'
     AND length(new.value) > 13
     AND substr(new.value, 14) NOT GLOB '*[^A-Za-z0-9_-]*';
END;

CREATE TRIGGER IF NOT EXISTS note_property_note_refs_update
AFTER UPDATE ON note_properties
WHEN old.rowid <> new.rowid
  OR old.note_id IS NOT new.note_id
  OR old.name IS NOT new.name
  OR old.value IS NOT new.value
  OR old.type IS NOT new.type
BEGIN
  DELETE FROM note_property_note_refs
   WHERE prop_rowid = old.rowid
      OR (source_id = new.note_id AND name = new.name);

  INSERT OR IGNORE INTO note_property_note_refs (target_id, prop_rowid, source_id, name)
  SELECT substr(e.value, 14), new.rowid, new.note_id, new.name
    FROM json_each(
           CASE WHEN new.type IN ('relation', 'project', 'multiselect')
                 AND new.value IS NOT NULL
                 AND json_valid(new.value)
                THEN CASE WHEN json_type(new.value) = 'array' THEN new.value END
           END
         ) e
   WHERE e.type = 'text'
     AND instr(e.value, char(0)) = 0
     AND substr(e.value, 1, 13) = 'memry://note/'
     AND length(e.value) > 13
     AND substr(e.value, 14) NOT GLOB '*[^A-Za-z0-9_-]*'
     AND NOT EXISTS (
       SELECT 1
         FROM json_each(new.value) d
        WHERE NOT COALESCE(
                d.type = 'text'
                  AND instr(d.value, char(0)) = 0
                  AND substr(d.value, 1, 8) = 'memry://'
                  AND instr(substr(d.value, 9), '/') > 0
                  AND substr(substr(d.value, 9), 1, instr(substr(d.value, 9), '/') - 1)
                        IN ('note', 'task', 'event', 'external-event', 'canvas', 'journal')
                  AND substr(substr(d.value, 9), instr(substr(d.value, 9), '/') + 1) <> ''
                  AND substr(substr(d.value, 9), instr(substr(d.value, 9), '/') + 1)
                        NOT GLOB '*[^A-Za-z0-9_-]*'
                  AND (
                    substr(substr(d.value, 9), 1, instr(substr(d.value, 9), '/') - 1) <> 'journal'
                    OR substr(substr(d.value, 9), instr(substr(d.value, 9), '/') + 1)
                         GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                  ),
                0
              )
     );

  INSERT OR IGNORE INTO note_property_note_refs (target_id, prop_rowid, source_id, name)
  SELECT substr(new.value, 14), new.rowid, new.note_id, new.name
   WHERE new.type IN ('relation', 'project', 'multiselect')
     AND new.value IS NOT NULL
     AND instr(new.value, char(0)) = 0
     AND substr(new.value, 1, 13) = 'memry://note/'
     AND length(new.value) > 13
     AND substr(new.value, 14) NOT GLOB '*[^A-Za-z0-9_-]*';
END;

CREATE TRIGGER IF NOT EXISTS note_property_note_refs_delete
AFTER DELETE ON note_properties
BEGIN
  DELETE FROM note_property_note_refs WHERE prop_rowid = old.rowid;
END;

-- Idempotent backfill of `note_property_note_refs`.
DELETE FROM note_property_note_refs;
WITH elements AS (
  SELECT p.rowid AS prop_rowid, p.note_id, p.name,
         e.type AS kind_of, e.value AS text, substr(e.value, 9) AS rest
    FROM note_properties p,
         json_each(
           CASE WHEN p.type IN ('relation', 'project', 'multiselect')
                 AND p.value IS NOT NULL
                 AND json_valid(p.value)
                THEN CASE WHEN json_type(p.value) = 'array' THEN p.value END
           END
         ) e
),
parsed AS (
  SELECT prop_rowid, note_id, name,
         CASE WHEN kind_of = 'text' AND instr(text, char(0)) = 0
               AND substr(text, 1, 8) = 'memry://' AND instr(rest, '/') > 0
              THEN substr(rest, 1, instr(rest, '/') - 1) END AS kind,
         substr(rest, instr(rest, '/') + 1) AS id
    FROM elements
),
checked AS (
  SELECT prop_rowid, note_id, name, kind, id,
         COALESCE(
           kind IN ('note', 'task', 'event', 'external-event', 'canvas', 'journal')
             AND id <> '' AND id NOT GLOB '*[^A-Za-z0-9_-]*'
             AND (kind <> 'journal' OR id GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
           0
         ) AS ok
    FROM parsed
)
INSERT OR IGNORE INTO note_property_note_refs (target_id, prop_rowid, source_id, name)
SELECT c.id, c.prop_rowid, c.note_id, c.name
  FROM checked c
 WHERE c.ok AND c.kind = 'note'
   AND NOT EXISTS (
     SELECT 1 FROM checked d WHERE d.prop_rowid = c.prop_rowid AND NOT d.ok
   );

INSERT OR IGNORE INTO note_property_note_refs (target_id, prop_rowid, source_id, name)
SELECT substr(p.value, 14), p.rowid, p.note_id, p.name
  FROM note_properties p
 WHERE p.type IN ('relation', 'project', 'multiselect')
   AND p.value IS NOT NULL
   AND instr(p.value, char(0)) = 0
   AND substr(p.value, 1, 13) = 'memry://note/'
   AND length(p.value) > 13
   AND substr(p.value, 14) NOT GLOB '*[^A-Za-z0-9_-]*';

-- 4. Trigger-maintained folded header-tag index over `note_stats` for
-- `Search::search_objects` and `filed_tags::matching_header_note_ids`.
-- Pure-ASCII tags fold immediately in SQL (`lower(trim(...))` matches
-- `tags::tag_key` identically); non-ASCII tags record their `note_id` in
-- `index_header_tag_folds_owed` for Rust settlement on open and in
-- `note_stats::write`.
CREATE TABLE IF NOT EXISTS note_header_tags (
  tag_folded TEXT NOT NULL,
  note_id    TEXT NOT NULL,
  pos        INTEGER NOT NULL,
  undated    INTEGER NOT NULL,
  PRIMARY KEY (tag_folded, note_id, pos)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_note_header_tags_note
  ON note_header_tags (note_id);

CREATE TABLE IF NOT EXISTS index_header_tag_folds_owed (
  note_id TEXT PRIMARY KEY
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS note_header_tags_insert
AFTER INSERT ON note_stats
BEGIN
  DELETE FROM note_header_tags WHERE note_id = new.note_id;
  DELETE FROM index_header_tag_folds_owed WHERE note_id = new.note_id;

  INSERT OR IGNORE INTO note_header_tags (tag_folded, note_id, pos, undated)
  SELECT CASE WHEN length(j.value) = octet_length(j.value)
              THEN lower(trim(j.value, ' ' || char(9, 10, 11, 12, 13)))
              ELSE j.value END,
         new.note_id,
         CAST(j.key AS INTEGER),
         CASE WHEN new.date IS NULL THEN 1 ELSE 0 END
    FROM json_each(
           CASE WHEN new.header_tags <> '[]' AND json_valid(new.header_tags)
                THEN CASE WHEN json_type(new.header_tags) = 'array' THEN new.header_tags END
           END
         ) j
   WHERE j.type = 'text';

  INSERT OR IGNORE INTO index_header_tag_folds_owed (note_id)
  SELECT new.note_id
    FROM json_each(
           CASE WHEN new.header_tags <> '[]' AND json_valid(new.header_tags)
                THEN CASE WHEN json_type(new.header_tags) = 'array' THEN new.header_tags END
           END
         ) j
   WHERE j.type = 'text' AND length(j.value) <> octet_length(j.value)
   LIMIT 1;
END;

CREATE TRIGGER IF NOT EXISTS note_header_tags_update
AFTER UPDATE ON note_stats
WHEN old.note_id IS NOT new.note_id
  OR old.header_tags IS NOT new.header_tags
  OR (old.date IS NULL) <> (new.date IS NULL)
BEGIN
  DELETE FROM note_header_tags WHERE note_id = old.note_id OR note_id = new.note_id;
  DELETE FROM index_header_tag_folds_owed WHERE note_id = old.note_id OR note_id = new.note_id;

  INSERT OR IGNORE INTO note_header_tags (tag_folded, note_id, pos, undated)
  SELECT CASE WHEN length(j.value) = octet_length(j.value)
              THEN lower(trim(j.value, ' ' || char(9, 10, 11, 12, 13)))
              ELSE j.value END,
         new.note_id,
         CAST(j.key AS INTEGER),
         CASE WHEN new.date IS NULL THEN 1 ELSE 0 END
    FROM json_each(
           CASE WHEN new.header_tags <> '[]' AND json_valid(new.header_tags)
                THEN CASE WHEN json_type(new.header_tags) = 'array' THEN new.header_tags END
           END
         ) j
   WHERE j.type = 'text';

  INSERT OR IGNORE INTO index_header_tag_folds_owed (note_id)
  SELECT new.note_id
    FROM json_each(
           CASE WHEN new.header_tags <> '[]' AND json_valid(new.header_tags)
                THEN CASE WHEN json_type(new.header_tags) = 'array' THEN new.header_tags END
           END
         ) j
   WHERE j.type = 'text' AND length(j.value) <> octet_length(j.value)
   LIMIT 1;
END;

CREATE TRIGGER IF NOT EXISTS note_header_tags_delete
AFTER DELETE ON note_stats
BEGIN
  DELETE FROM note_header_tags WHERE note_id = old.note_id;
  DELETE FROM index_header_tag_folds_owed WHERE note_id = old.note_id;
END;

-- Idempotent backfill of `note_header_tags` and `index_header_tag_folds_owed`.
DELETE FROM note_header_tags;
INSERT OR IGNORE INTO note_header_tags (tag_folded, note_id, pos, undated)
SELECT CASE WHEN length(j.value) = octet_length(j.value)
            THEN lower(trim(j.value, ' ' || char(9, 10, 11, 12, 13)))
            ELSE j.value END,
       s.note_id,
       CAST(j.key AS INTEGER),
       CASE WHEN s.date IS NULL THEN 1 ELSE 0 END
  FROM note_stats s,
       json_each(
         CASE WHEN s.header_tags <> '[]' AND json_valid(s.header_tags)
              THEN CASE WHEN json_type(s.header_tags) = 'array' THEN s.header_tags END
         END
       ) j
 WHERE j.type = 'text';

DELETE FROM index_header_tag_folds_owed;
INSERT OR IGNORE INTO index_header_tag_folds_owed (note_id)
SELECT DISTINCT s.note_id
  FROM note_stats s,
       json_each(
         CASE WHEN s.header_tags <> '[]' AND json_valid(s.header_tags)
              THEN CASE WHEN json_type(s.header_tags) = 'array' THEN s.header_tags END
         END
       ) j
 WHERE j.type = 'text' AND length(j.value) <> octet_length(j.value);
