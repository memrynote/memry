import { createLogger } from '../lib/logger'
import { deleteBlobs } from './blob'
import { chunkHeldSql } from './chunk-holds'

const logger = createLogger('UploadChunkRelease')
const D1_BIND_BATCH = 90

/**
 * Releases a cancelled or expired upload session's registered chunks in two
 * bounded D1 batches and one bulk R2 delete, replacing the per-hash sequential
 * loop while keeping write volume at 1 write per chunk:
 *
 * 1. Read-only batch: look up `(id, ref_count, r2_key, held)` for every hash
 *    in the session via `(user_id, vault_id, hash)`.
 * 2. One atomic write batch:
 *    - `DELETE FROM blob_chunks WHERE id IN (removable) AND ref_count <= 1 AND
 *      NOT held RETURNING r2_key` removes single-ref unheld rows in one write.
 *    - `UPDATE blob_chunks SET ref_count = ref_count - 1 WHERE id IN (all) AND
 *      ref_count > 0` decrements shared, held, and any concurrently
 *      re-referenced rows that the guarded DELETE skipped (deleted rows are
 *      already absent so they incur zero writes).
 *    - `SELECT r2_key FROM blob_chunks WHERE r2_key IN (candidateKeys)`
 *      (indexed via `idx_blob_chunks_r2_key`) checks whether any other row
 *      still references a reaped key before R2 deletion.
 */
export const collectReleasableSessionChunkKeys = async (
  db: D1Database,
  userId: string,
  vaultId: string,
  hashes: Iterable<string>
): Promise<string[]> => {
  const uniqueHashes = [...new Set(hashes)]
  if (uniqueHashes.length === 0) return []

  const lookupStmts: D1PreparedStatement[] = []
  for (let i = 0; i < uniqueHashes.length; i += D1_BIND_BATCH) {
    const slice = uniqueHashes.slice(i, i + D1_BIND_BATCH)
    const placeholders = slice.map(() => '?').join(', ')
    lookupStmts.push(
      db
        .prepare(
          `SELECT id, ref_count, r2_key, ${chunkHeldSql('blob_chunks')} AS held
           FROM blob_chunks
           WHERE user_id = ? AND vault_id = ? AND hash IN (${placeholders})`
        )
        .bind(userId, vaultId, ...slice)
    )
  }

  const lookupResults = await db.batch<{
    id: string
    ref_count: number
    r2_key: string
    held?: number
  }>(lookupStmts)

  const allIds: string[] = []
  const removableIds: string[] = []
  const candidateKeys = new Set<string>()
  for (const result of lookupResults) {
    for (const row of result.results ?? []) {
      allIds.push(row.id)
      if (row.ref_count <= 1 && !row.held) {
        removableIds.push(row.id)
        candidateKeys.add(row.r2_key)
      }
    }
  }
  if (allIds.length === 0) return []

  const deleteStmts: D1PreparedStatement[] = []
  for (let i = 0; i < removableIds.length; i += D1_BIND_BATCH) {
    const slice = removableIds.slice(i, i + D1_BIND_BATCH)
    const placeholders = slice.map(() => '?').join(', ')
    deleteStmts.push(
      db
        .prepare(
          `DELETE FROM blob_chunks
           WHERE id IN (${placeholders})
             AND ref_count <= 1
             AND NOT ${chunkHeldSql('blob_chunks')}
           RETURNING r2_key`
        )
        .bind(...slice)
    )
  }

  // Runs right after the guarded DELETE in the same atomic batch: rows deleted
  // above are gone (0 writes); shared rows, held rows, and rows concurrently
  // re-referenced between batch 1 and batch 2 are decremented by 1.
  const decrementStmts: D1PreparedStatement[] = []
  for (let i = 0; i < allIds.length; i += D1_BIND_BATCH) {
    const slice = allIds.slice(i, i + D1_BIND_BATCH)
    const placeholders = slice.map(() => '?').join(', ')
    decrementStmts.push(
      db
        .prepare(
          `UPDATE blob_chunks SET ref_count = ref_count - 1
           WHERE id IN (${placeholders}) AND ref_count > 0`
        )
        .bind(...slice)
    )
  }

  const candidateKeyList = [...candidateKeys]
  const recheckStmts: D1PreparedStatement[] = []
  for (let i = 0; i < candidateKeyList.length; i += D1_BIND_BATCH) {
    const slice = candidateKeyList.slice(i, i + D1_BIND_BATCH)
    const placeholders = slice.map(() => '?').join(', ')
    recheckStmts.push(
      db.prepare(`SELECT r2_key FROM blob_chunks WHERE r2_key IN (${placeholders})`).bind(...slice)
    )
  }

  const batchResults = await db.batch<{ r2_key: string }>([
    ...deleteStmts,
    ...decrementStmts,
    ...recheckStmts
  ])
  if (deleteStmts.length === 0) return []

  const deletedResults = batchResults.slice(0, deleteStmts.length)
  const recheckResults = batchResults.slice(deleteStmts.length + decrementStmts.length)

  const reapedKeys = [
    ...new Set(deletedResults.flatMap((result) => (result.results ?? []).map((row) => row.r2_key)))
  ]
  if (reapedKeys.length === 0) return []

  const live = new Set(
    recheckResults.flatMap((result) => (result.results ?? []).map((row) => row.r2_key))
  )
  return reapedKeys.filter((key) => !live.has(key))
}

/**
 * Deletes already-unreferenced chunk objects from R2 (best-effort: rows are
 * already gone, so an R2 outage logs a warning and never strands the session's
 * storage-quota refund).
 */
export const deleteReleasableSessionChunkObjects = async (
  storage: R2Bucket,
  userId: string,
  vaultId: string,
  keys: string[]
): Promise<void> => {
  if (keys.length === 0) return
  try {
    await deleteBlobs(storage, keys, userId)
  } catch (error) {
    logger.warn('Upload session chunk object delete failed', {
      userId,
      vaultId,
      count: keys.length,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}

export const releaseUploadSessionChunks = async (
  db: D1Database,
  storage: R2Bucket,
  userId: string,
  vaultId: string,
  hashes: Iterable<string>
): Promise<void> => {
  const keys = await collectReleasableSessionChunkKeys(db, userId, vaultId, hashes)
  await deleteReleasableSessionChunkObjects(storage, userId, vaultId, keys)
}
