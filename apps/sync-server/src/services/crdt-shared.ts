import { adjustStorageUsed } from './quota'
import { createLogger } from '../lib/logger'

const logger = createLogger('CrdtService')

/**
 * Refunds a storage reservation for bytes a write did not store: a failed
 * write, or an update ignored as a duplicate.
 *
 * The refund is itself a D1 write, so during a D1 outage it fails too. It must
 * never replace the error that actually caused the write to fail: that turns a
 * typed, handled error into an unhandled one and hides the real cause.
 */
export const refundReservation = async (
  db: D1Database,
  userId: string,
  reservedBytes: number,
  context: { operation: string; vaultId: string; noteId?: string; noteCount?: number }
): Promise<void> => {
  if (reservedBytes <= 0) return
  try {
    await adjustStorageUsed(db, userId, -reservedBytes)
  } catch (refundError) {
    // The reservation stays charged to the user until reconciliation.
    logger.error('storage refund failed', {
      ...context,
      reservedBytes,
      error: refundError instanceof Error ? refundError.message : String(refundError)
    })
  }
}

// #8686: archive and delete exactly the same rows in the caller's transaction.
// Pre-0012 updates have no digest and cannot identify an exact retry.
export const retireUpdates = (db: D1Database, scope: string, binds: (string | number)[]) => [
  db
    .prepare(
      `INSERT INTO crdt_update_receipts (user_id, vault_id, note_id, update_hash, sequence_num)
     SELECT user_id, vault_id, note_id, update_hash, sequence_num ${scope}
       AND update_hash IS NOT NULL
     ON CONFLICT (user_id, vault_id, note_id, update_hash) DO NOTHING`
    )
    .bind(...binds),
  db.prepare(`DELETE ${scope}`).bind(...binds)
]

export interface SnapshotRevisionRow {
  id: string
  created_at: number
  size_bytes: number
  revision: string
}

/**
 * Rows written before `revision` existed carry '' (the column default; the
 * migration deliberately does not backfill). They coalesce at READ time to a
 * token derived from the row itself: `id` is never rewritten by the upsert, so
 * it discriminates a deleted-and-recreated row, while `created_at` and
 * `size_bytes` move whenever the blob is replaced.
 *
 * Both read paths -- `getSnapshot` and the batch metadata read -- must produce
 * the SAME string for the same row, or a client comparing the token it merged
 * from the GET against the token the batch advertises would never match, and
 * would re-download every legacy snapshot forever.
 */
export const coalesceRevision = (row: SnapshotRevisionRow): string =>
  row.revision !== '' ? row.revision : `legacy:${row.id}:${row.created_at}:${row.size_bytes}`

/**
 * D1 rejects any single query carrying more than 100 bound parameters, and the
 * rejection is a 500 on the whole request, not a partial result. Mirrors the
 * constant in `services/sync.ts`; the margin under 100 is deliberate.
 */
export const D1_MAX_BIND_PARAMS = 95

/**
 * Highest sequence number ever assigned to a note across live updates, its
 * snapshot watermark, and any post-purge floor (#2986). Expressed as three
 * scalar `MAX()` subqueries rather than `UNION ALL` so SQLite executes a
 * single B-tree leaf seek per table instead of scanning every stored update
 * for the note.
 *
 * Binds: `(userId, vaultId, noteId)` three times.
 */
export const NOTE_MAX_SEQUENCE_SQL = `MAX(
  COALESCE((SELECT MAX(sequence_num) FROM crdt_updates WHERE user_id = ? AND vault_id = ? AND note_id = ?), 0),
  COALESCE((SELECT MAX(sequence_num) FROM crdt_snapshots WHERE user_id = ? AND vault_id = ? AND note_id = ?), 0),
  COALESCE((SELECT MAX(floor) FROM crdt_sequence_floors WHERE user_id = ? AND vault_id = ? AND note_id = ?), 0)
)`
