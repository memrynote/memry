-- Shipped in iOS data migration 0020. Reuse its device-local history in
-- place, including journal days. Tauri's recently_opened is independent.
CREATE TABLE IF NOT EXISTS note_opens (
  item_type TEXT NOT NULL,
  item_id   TEXT NOT NULL,
  title     TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  PRIMARY KEY (item_type, item_id)
);

CREATE INDEX IF NOT EXISTS note_opens_opened ON note_opens (opened_at);
