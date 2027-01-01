-- Resume bounded scans for direct uploads that finished after a cloud reset.
ALTER TABLE users ADD COLUMN reset_chunk_cursor TEXT;
ALTER TABLE users ADD COLUMN reset_chunk_check_at INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_users_reset_chunk_check ON users(reset_chunk_check_at, id)
  WHERE sync_reset_at IS NOT NULL;
