-- data.db, migration 0022: `item_icon_colors`, background color badges for
-- notes, folders, canvases, and canvas folders (protocol §13.4, #7841).
--
-- Additive side table rather than `ALTER TABLE ... ADD COLUMN` so a crash
-- between commit and `PRAGMA user_version` recovers cleanly on re-run (§A.0).
-- Backfills from stored verbatim payloads that older builds preserved (FR-033).
CREATE TABLE IF NOT EXISTS item_icon_colors (
  item_type  TEXT NOT NULL,
  item_id    TEXT NOT NULL,
  icon_color TEXT NOT NULL,
  PRIMARY KEY (item_type, item_id)
);

INSERT OR IGNORE INTO item_icon_colors (item_type, item_id, icon_color)
SELECT item_type, item_id, json_extract(payload, '$.iconColor')
  FROM sync_items
 WHERE item_type IN ('note', 'folder_config', 'canvas', 'canvas_folder')
   AND deleted_at IS NULL
   AND json_valid(payload)
   AND json_type(payload, '$.iconColor') = 'text'
   AND json_extract(payload, '$.iconColor') <> '';
