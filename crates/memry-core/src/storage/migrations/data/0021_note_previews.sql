-- data.db, migration 0021: `note_previews`, the first lines of a note or
-- journal body with their inline marks, for the detailed browse row (#6317).
--
-- Additive only: one new table, no existing table or row touched. A cache of
-- a parse of the body document, written by the search reindex the way
-- `note_body_tags` is; the data version change forces that full reindex,
-- which fills it for every existing note. `runs` is JSON the core alone
-- reads; a row it cannot parse reads as no preview until the next reindex
-- rewrites it.
CREATE TABLE IF NOT EXISTS note_previews (
  note_id TEXT PRIMARY KEY,
  runs    TEXT NOT NULL
);
