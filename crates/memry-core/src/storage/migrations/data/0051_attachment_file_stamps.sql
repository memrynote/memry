-- data.db, migration 0051: what a recorded attachment file looked like on disk
-- when its `attachment_files` row was written (#6222). `stamp` is the file's
-- inode (unix) or creation time (Windows), size and modification time in
-- nanoseconds, the identity Electron reads in `fileIdentity`
-- (`note-attachment-metadata.ts:112-120`). A file whose stamp differs changed
-- since the record, even when its modification time went back (Finder's
-- drag-replace, `cp -p`, a restore from backup), as chokidar reports any change
-- of the modification time. Read and written only through
-- `sync::attachments::store::files`.
--
-- A table of its own rather than a column on `attachment_files`, because
-- `ALTER TABLE ... ADD COLUMN` has no `IF NOT EXISTS` (see 0005), and
-- `attachment_files` keeps Electron's shape for the import. Device-local,
-- never synced. Additive: no existing table or row touched, no backfill. A row
-- with no stamp (an earlier build's, or Electron's) is decided by content: its
-- file goes up once, equal bytes reuse the recorded attachment and stamp the
-- row, other bytes go up as a new one. An older build that rewrites or moves a
-- record leaves its stamp behind; the file then reads as changed, and the
-- re-drive's upload of unchanged bytes reuses the recorded attachment.
CREATE TABLE IF NOT EXISTS attachment_file_stamps (
  note_id TEXT NOT NULL,
  path    TEXT NOT NULL,
  stamp   TEXT NOT NULL,
  PRIMARY KEY (note_id, path)
);
