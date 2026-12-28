import type { CursorReservation } from './cursor'

// Stage 4 checked the clock of one specific tombstone. A delete committed
// during the R2 upload has a different cursor, even if its version ties.
// Leave clockless legacy deletes and types without required clocks alone.
export const recordUpsertSql = (cursors: CursorReservation): string =>
  `INSERT INTO sync_items (
    id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash,
    version, crypto_version, operation, server_cursor, signer_device_id, signature,
    state_vector, clock, created_at, updated_at, deleted_at,
    client_platform, client_version, committed_at_ms, delete_attestation
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${cursors.cursorSql}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (user_id, vault_id, item_type, item_id) DO UPDATE SET
    blob_key = excluded.blob_key,
    size_bytes = excluded.size_bytes,
    content_hash = excluded.content_hash,
    version = excluded.version,
    crypto_version = excluded.crypto_version,
    operation = excluded.operation,
    server_cursor = excluded.server_cursor,
    signer_device_id = excluded.signer_device_id,
    signature = excluded.signature,
    state_vector = excluded.state_vector,
    clock = excluded.clock,
    updated_at = excluded.updated_at,
    deleted_at = excluded.deleted_at,
    -- Attribution tracks the LATEST writer, not the creator: an incident
    -- query asks "what did iOS write", and a desktop rewrite of the same
    -- row is no longer a mobile-originated value.
    client_platform = excluded.client_platform,
    client_version = excluded.client_version,
    committed_at_ms = excluded.committed_at_ms,
    -- #2408: describes this write only. A non-attested write clears it,
    -- so a stale attestation never outlives the delete it signed.
    delete_attestation = excluded.delete_attestation,
    -- An accepted push is a new version with fresh bytes (#2302).
    payload_purged_at = NULL,
    blob_missing_at = NULL
   WHERE excluded.deleted_at IS NOT NULL OR sync_items.deleted_at IS NULL
      OR sync_items.clock IS NULL OR ? = 0 OR sync_items.server_cursor = ?`
