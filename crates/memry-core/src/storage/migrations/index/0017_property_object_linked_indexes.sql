-- index.db, migration 0017: secondary indexes and derived lookup tables for
-- property counts/usage/holding, object search, header-tag matching, and
-- incoming note-property relations (10WH).
--
-- Everything in index.db is derived from data.db and rebuildable. Only this
-- build writes this schema (older builds rebuild on `user_version > expected`),
-- so `note_property_note_refs` and `note_header_tags` are maintained in Rust
-- batches by `note_properties::{replace, forget}` and `note_stats::{write,
-- forget, prune}` (matching `property_refs` in 0010 and
-- `note_frontmatter_hashes` in 0015), avoiding per-row trigger overhead during
-- vault reindex. All statements are additive and idempotent (`IF NOT EXISTS`,
-- `DELETE` before backfill) so crash-window re-runs converge cleanly.

-- 1. Covering secondary index for `note_properties` queries keyed by `name`
-- (`holding`, `usage` count pass, `values_named`, `named`, `unfit`, and
-- vault-wide `property_counts`). Trailing `(note_id, type)` covers `holding`
-- in `note_id` order without sorting, keeps `values_named` ordered by
-- `note_id`, and avoids table lookups during `property_counts` covering scans.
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

-- 3. Reverse index of note relation URIs inside `note_properties` for
-- `linked_here::incoming_refs` and `relation_changes`. Unlike `property_refs`
-- (0010), this also records scalar `"memry://note/<id>"` values under list
-- types (`relation`, `project`, `multiselect`), matching
-- `tag_objects::note_refs(&indexed_value(text, type))` identically while
-- preserving `ORDER BY prop_rowid` via the WITHOUT ROWID primary key.
CREATE TABLE IF NOT EXISTS note_property_note_refs (
  target_id  TEXT NOT NULL,
  prop_rowid INTEGER NOT NULL,
  source_id  TEXT NOT NULL,
  name       TEXT NOT NULL,
  PRIMARY KEY (target_id, prop_rowid)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_np_note_refs_source_name
  ON note_property_note_refs (source_id, name);

-- Idempotent backfill of `note_property_note_refs` for in-place 0016 -> 0017 upgrades.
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

-- 4. Folded header-tag index over `note_stats` for `Search::search_objects`
-- and `filed_tags::matching_header_note_ids`. Pure-ASCII tags fold in SQL
-- during migration backfill (`lower(trim(...))` matches `tags::tag_key`);
-- non-ASCII tags record their `note_id` in `index_header_tag_folds_owed` for
-- Rust settlement on `index.db` open (`index_db::inspect`). Incremental writes
-- through `note_stats::write` fold directly via `tags::tag_key` in Rust.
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
