-- #8686: keep the identity of a retired update for the lifetime of its vault.
-- Rows removed before this migration and legacy NULL hashes cannot be recovered.
CREATE TABLE crdt_update_receipts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vault_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  update_hash TEXT NOT NULL,
  sequence_num INTEGER NOT NULL,
  PRIMARY KEY (user_id, vault_id, note_id, update_hash)
) WITHOUT ROWID;
