-- data.db, migration 0056: `item_icon_colors`, icon badge background colors
-- for `note`, `folder_config`, `canvas`, and `canvas_folder` items.
--
-- Companion projection table keyed by `(item_type, item_id)` instead of
-- `ALTER TABLE ... ADD COLUMN` so the migration is idempotent across the
-- commit/PRAGMA crash window. Backfills any `iconColor` string already
-- preserved verbatim in `sync_items.payload` by an older build.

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
   AND json_extract(payload, '$.deletedAt') IS NULL
   AND json_type(payload, '$.iconColor') = 'text'
   AND length(json_extract(payload, '$.iconColor')) > 0
   AND (
     (item_type = 'note'
       AND json_type(payload, '$.emoji') = 'text'
       AND length(json_extract(payload, '$.emoji')) > 0)
     OR (item_type IN ('folder_config', 'canvas', 'canvas_folder')
       AND json_type(payload, '$.icon') = 'text'
       AND length(json_extract(payload, '$.icon')) > 0)
   );
