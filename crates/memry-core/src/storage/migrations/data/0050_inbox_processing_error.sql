-- data.db, migration 0050: a capture's item view says why its job failed (Electron
-- `toInboxItem` reads `processingError` from the row, inbox/domain.ts:93).
--
-- Additive only, as 0016: `inbox_view` holds no data, so it is dropped and
-- recreated with one more column, `processing_error`, read from the verbatim
-- payload like the other keys the projection does not model. An older build
-- reads the view by column name and never meets the new column.
--
-- The view is created without the `IF NOT EXISTS` guard, which is safe because the
-- drop runs first. With the guard, `legacy_numbering::holds_migration` would find
-- the view a file at 49 already has, take that file for one of generation E, and
-- move its counter to 50 without running this migration.
DROP VIEW IF EXISTS inbox_view;

CREATE VIEW inbox_view AS
SELECT i.*,
       json_extract(s.payload, '$.viewedAt')            AS viewed_at_raw,
       json_extract(s.payload, '$.processingStatus')    AS processing_status,
       json_extract(s.payload, '$.transcription')       AS transcription,
       json_extract(s.payload, '$.transcriptionStatus') AS transcription_status,
       json_extract(s.payload, '$.attachmentPath')      AS attachment_path,
       json_extract(s.payload, '$.thumbnailPath')       AS thumbnail_path,
       json_extract(s.payload, '$.attachmentId')        AS attachment_id,
       json_extract(s.payload, '$.processingError')     AS processing_error
  FROM inbox_items i
  JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
 WHERE json_valid(s.payload);
