ALTER TABLE users ADD COLUMN sync_reset_at INTEGER;

-- A reset belongs to the account, not to a particular device or vault.
CREATE TABLE encrypted_data_resets (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL UNIQUE,
  scheduled_at INTEGER NOT NULL,
  delete_at INTEGER NOT NULL,
  started_at INTEGER,
  retry_at INTEGER,
  completed_at INTEGER,
  CHECK (delete_at > scheduled_at),
  CHECK (started_at IS NULL OR started_at >= delete_at),
  CHECK (completed_at IS NULL OR (started_at IS NOT NULL AND completed_at >= started_at))
);

CREATE INDEX idx_encrypted_data_resets_due ON encrypted_data_resets(delete_at)
  WHERE completed_at IS NULL;

-- Never accept a sign-in code as authority to delete data.
CREATE TABLE encrypted_data_reset_challenges (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  challenge_id TEXT NOT NULL UNIQUE,
  digest TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
