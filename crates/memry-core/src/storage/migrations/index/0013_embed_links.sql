-- index.db, migration 0013: a desktop note's image embeds are links (#6105;
-- `domain::search::embed_links`). No schema change: `note_links` holds them.
--
-- An index migrated in place keeps its watermark, and an incremental pass
-- reindexes only the notes changed since it, so the embeds of every other
-- note would stay out of `note_links`. Dropping the notes watermark makes the
-- next reindex a full one. A fresh file has no watermark to drop.
DELETE FROM index_meta WHERE key = 'watermark.fts_notes';
