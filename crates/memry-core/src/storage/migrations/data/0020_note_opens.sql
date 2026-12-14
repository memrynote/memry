-- data.db, migration 0020: the notes and journal days this device opened,
-- newest first, for Quick Open's empty list.
--
-- Additive only: one new table, no existing table or row touched. Device-local
-- UI state, not a projection: no record feeds it, nothing syncs it, and
-- signing out deletes it with the rest of `data.db`.
--
-- One row per item, so reopening an item moves it to the top instead of
-- listing it twice. `opened_at` is epoch milliseconds (§A.6).
CREATE TABLE IF NOT EXISTS note_opens (
  item_type TEXT NOT NULL,
  item_id   TEXT NOT NULL,
  title     TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  PRIMARY KEY (item_type, item_id)
);

CREATE INDEX IF NOT EXISTS note_opens_opened ON note_opens (opened_at);
