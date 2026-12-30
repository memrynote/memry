import { isStandalone } from '../standalone/access'

/**
 * Idempotent chunk holds (#3022, protocol 14 §14.8).
 *
 * `blob_chunks.ref_count` counts uploads. A client that reuses an image it
 * already stored (a second canvas showing the same picture) cannot raise that
 * count without re-sending the bytes, so a peer's release could free chunks the
 * reuse still needs. A hold closes that gap: it is a row keyed by an opaque
 * holder id the client derives per (canvas, image), so a retry, or a second
 * device holding the same pair, writes the same row instead of a second count.
 *
 * A chunk is live while `ref_count > 0` or a hold names it. Holding a dead
 * chunk is refused (its bytes were refunded and the reaper may already have
 * deleted them), so the client re-uploads instead. The last of (ref, hold) to
 * go refunds the chunk's bytes, exactly once.
 */

/** SQL predicate: some hold names the `blob_chunks` row referred to as `chunk`. */
export const chunkHeldSql = (
  chunk: string
): string => `EXISTS (SELECT 1 FROM attachment_chunk_holds h
  WHERE h.user_id = ${chunk}.user_id AND h.vault_id = ${chunk}.vault_id AND h.chunk_hash = ${chunk}.hash)`

// A private session's provisional references protect its objects from cleanup,
// but are paid for by its reservation and cannot be released or held by a peer.
export function publishedRefsSql(db: D1Database, chunk: 'blob_chunks' | 'c') {
  if (!isStandalone(db)) return `${chunk}.ref_count`
  return `(${chunk}.ref_count - (
    SELECT COUNT(*) FROM upload_sessions s, json_each(s.uploaded_chunks) j
    WHERE s.user_id = ${chunk}.user_id AND s.vault_id = ${chunk}.vault_id
      AND json_extract(j.value, '$.h') = ${chunk}.hash))`
}

// D1 caps a statement at 100 bound parameters.
const BIND_SLICE = 90
// Keep each db.batch bounded to 80 statements (40 [DELETE, UPDATE] pairs on release).
const BATCH_STATEMENT_LIMIT = 80
const RELEASE_PAIR_BATCH = BATCH_STATEMENT_LIMIT / 2

export interface ChunkHold {
  holderId: string
  chunkHashes: string[]
}

/**
 * Holds each holder's chunks. Returns the holders that could not be held
 * because a chunk is gone or dead; the client re-uploads those. A partially
 * held holder stays partially held until it is released, which keeps no dead
 * chunk alive: every insert re-checks liveness in the same statement.
 */
export const holdChunks = async (
  db: D1Database,
  userId: string,
  vaultId: string,
  holds: ChunkHold[],
  now = Math.floor(Date.now() / 1000)
): Promise<string[]> => {
  if (holds.length === 0) return []

  const normalized = holds.map(({ holderId, chunkHashes }) => ({
    holderId,
    hashes: [...new Set(chunkHashes)]
  }))

  const insertStatements: D1PreparedStatement[] = []
  const seenInserts = new Set<string>()
  const countStatements: D1PreparedStatement[] = []
  const countEntryIndexes: number[] = []

  for (let entryIndex = 0; entryIndex < normalized.length; entryIndex++) {
    const { holderId, hashes } = normalized[entryIndex]
    for (const hash of hashes) {
      const pairKey = `${holderId}\u0000${hash}`
      if (seenInserts.has(pairKey)) continue
      seenInserts.add(pairKey)
      insertStatements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO attachment_chunk_holds (user_id, vault_id, holder_id, chunk_hash, created_at)
             SELECT ?, ?, ?, ?, ? WHERE EXISTS (
               SELECT 1 FROM blob_chunks c WHERE c.user_id = ? AND c.vault_id = ? AND c.hash = ?
                 AND (${publishedRefsSql(db, 'c')} > 0 OR ${chunkHeldSql('c')}))`
          )
          .bind(userId, vaultId, holderId, hash, now, userId, vaultId, hash)
      )
    }

    for (let i = 0; i < hashes.length; i += BIND_SLICE) {
      const slice = hashes.slice(i, i + BIND_SLICE)
      countStatements.push(
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM attachment_chunk_holds
             WHERE user_id = ? AND vault_id = ? AND holder_id = ? AND chunk_hash IN (${slice.map(() => '?').join(', ')})`
          )
          .bind(userId, vaultId, holderId, ...slice)
      )
      countEntryIndexes.push(entryIndex)
    }
  }

  const allStatements = [...insertStatements, ...countStatements]
  if (allStatements.length === 0) return []

  const insertCount = insertStatements.length
  const heldCounts = normalized.map(() => 0)
  for (let i = 0; i < allStatements.length; i += BATCH_STATEMENT_LIMIT) {
    const results = await db.batch<{ n?: number }>(
      allStatements.slice(i, i + BATCH_STATEMENT_LIMIT)
    )
    for (let j = 0; j < results.length; j++) {
      const countIndex = i + j - insertCount
      if (countIndex < 0) continue
      heldCounts[countEntryIndexes[countIndex]] += results[j].results?.[0]?.n ?? 0
    }
  }

  const missing: string[] = []
  for (let entryIndex = 0; entryIndex < normalized.length; entryIndex++) {
    if (heldCounts[entryIndex] < normalized[entryIndex].hashes.length) {
      missing.push(normalized[entryIndex].holderId)
    }
  }
  return missing
}

/**
 * Drops every hold of these holders. A replay finds no rows and changes
 * nothing. A chunk left with no hold and no ref refunds its bytes here.
 *
 * Each hold's delete and its refund stay paired in order inside one batch
 * transaction (#3034). Every DELETE resets SQLite's `changes()` before its
 * paired UPDATE runs, so the refund fires only when that delete removed the
 * row (`changes() > 0`) and left the chunk free. Two concurrent releases of a
 * chunk's last holds, two holders of the same chunk released in one batch, or
 * a release racing the last dereference all refund once.
 */
export const releaseHolds = async (
  db: D1Database,
  userId: string,
  vaultId: string,
  holderIds: string[],
  now = Math.floor(Date.now() / 1000)
): Promise<number> => {
  const uniqueHolderIds = [...new Set(holderIds)]
  if (uniqueHolderIds.length === 0) return 0

  const selectStatements: D1PreparedStatement[] = []
  for (let i = 0; i < uniqueHolderIds.length; i += BIND_SLICE) {
    const slice = uniqueHolderIds.slice(i, i + BIND_SLICE)
    selectStatements.push(
      db
        .prepare(
          `SELECT holder_id, chunk_hash FROM attachment_chunk_holds
           WHERE user_id = ? AND vault_id = ? AND holder_id IN (${slice.map(() => '?').join(', ')})`
        )
        .bind(userId, vaultId, ...slice)
    )
  }

  const pairs: Array<{ holder_id: string; chunk_hash: string }> = []
  for (let i = 0; i < selectStatements.length; i += BATCH_STATEMENT_LIMIT) {
    const slice = selectStatements.slice(i, i + BATCH_STATEMENT_LIMIT)
    const results =
      slice.length === 1
        ? [await slice[0].all<{ holder_id: string; chunk_hash: string }>()]
        : await db.batch<{ holder_id: string; chunk_hash: string }>(slice)
    for (const result of results) {
      for (const row of result.results ?? []) {
        pairs.push(row)
      }
    }
  }

  if (pairs.length === 0) return 0

  let released = 0
  for (let i = 0; i < pairs.length; i += RELEASE_PAIR_BATCH) {
    const slice = pairs.slice(i, i + RELEASE_PAIR_BATCH)
    const statements = slice.flatMap(({ holder_id: holderId, chunk_hash: hash }) => [
      db
        .prepare(
          `DELETE FROM attachment_chunk_holds
           WHERE user_id = ? AND vault_id = ? AND holder_id = ? AND chunk_hash = ?`
        )
        .bind(userId, vaultId, holderId, hash),
      db
        .prepare(
          `UPDATE users SET storage_used = MAX(0, storage_used - (
             SELECT c.size_bytes FROM blob_chunks c
             WHERE c.user_id = ? AND c.vault_id = ? AND c.hash = ?)), updated_at = ?
           WHERE id = ? AND changes() > 0 AND EXISTS (
             SELECT 1 FROM blob_chunks c
             WHERE c.user_id = ? AND c.vault_id = ? AND c.hash = ? AND ${publishedRefsSql(db, 'c')} <= 0
               AND NOT ${chunkHeldSql('c')})`
        )
        .bind(userId, vaultId, hash, now, userId, userId, vaultId, hash)
    ])
    const results = await db.batch(statements)
    for (let j = 0; j < results.length; j += 2) {
      released += results[j].meta.changes ?? 0
    }
  }
  return released
}
