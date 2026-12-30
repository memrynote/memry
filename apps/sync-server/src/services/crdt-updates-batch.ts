import { reserveCursors } from './cursor'
import { markPackKindDirty } from './pack-dirty'
import { adjustStorageUsed, checkQuota, reserveStorage } from './quota'
import { isStandalone } from '../standalone/access'
import type { ClientIdentity } from '../lib/client-identity'
import { createLogger } from '../lib/logger'
import { D1_MAX_BIND_PARAMS, NOTE_MAX_SEQUENCE_SQL, refundReservation } from './crdt-shared'

const logger = createLogger('CrdtUpdatesBatch')

/** Maximum distinct documents accepted by `POST /sync/crdt/updates/push-batch`. */
export const CRDT_UPDATE_BATCH_MAX_NOTES = 50
/** Per-document update cap, matching `POST /sync/crdt/updates`. */
export const CRDT_UPDATE_BATCH_MAX_UPDATES_PER_NOTE = 100
/** Aggregate updates cap across one batch request to keep the D1 write batch bounded. */
export const CRDT_UPDATE_BATCH_MAX_TOTAL_UPDATES = 250

export interface UpdateBatchInput {
  noteId: string
  updates: ArrayBuffer[]
}

/**
 * Per-note result of `storeUpdatesBatch`, in request order.
 *
 * `cursor` is the highest `server_cursor` among rows inserted by this call
 * (#2420). Absent on a pure duplicate retry or empty update list so the route
 * never wakes peers for a no-op.
 */
type StoredUpdates = { noteId: string; accepted: true; sequences: number[]; cursor?: number }
export type UpdateBatchOutcome = StoredUpdates | { noteId: string; accepted: false; reason: string }

interface HashedNote {
  index: number
  noteId: string
  updates: ArrayBuffer[]
  ids: string[]
  hashes: string[]
}

const sha256Hex = async (update: ArrayBuffer): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', update)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')

/**
 * Stores incremental CRDT updates for up to 50 distinct documents in a fixed
 * number of D1 round trips while preserving every `storeUpdatesWithCursor`
 * invariant:
 *
 * - Per-note `#2296` hash dedup in one `db.batch()`, chunked under D1's bind ceiling;
 * - Pure-retry short-circuit per note and whole batch (zero storage/cursor/DO work);
 * - Workers reserve and reconcile net new bytes. Standalone charges in the write batch;
 * - Single transactional `db.batch()` combining `reserveCursors`, scalar-MAX
 *   monotonic `sequence_num` assignment (`INSERT OR IGNORE` + `SELECT`), and
 *   `markPackKindDirty(..., 'crdt_update', now)`.
 */
export const storeUpdatesBatch = async (
  db: D1Database,
  userId: string,
  vaultId: string,
  signerDeviceId: string,
  items: UpdateBatchInput[],
  client: ClientIdentity | null = null
): Promise<StoredUpdates[]> => {
  if (items.length === 0) return []

  const outcomes = Array.from<StoredUpdates | undefined>({ length: items.length })
  const nonEmpty: HashedNote[] = []

  await Promise.all(
    items.map(async (item, index) => {
      if (item.updates.length === 0) {
        outcomes[index] = { noteId: item.noteId, accepted: true, sequences: [] }
        return
      }
      const ids = item.updates.map(() => crypto.randomUUID())
      const hashes = await Promise.all(item.updates.map(sha256Hex))
      nonEmpty.push({ index, noteId: item.noteId, updates: item.updates, ids, hashes })
    })
  )

  // Preserve request order deterministically for cursor assignment and batch layout.
  nonEmpty.sort((a, b) => a.index - b.index)

  if (nonEmpty.length === 0) {
    return items.map(
      (item, index) => outcomes[index] ?? { noteId: item.noteId, accepted: true, sequences: [] }
    )
  }

  // Phase 1: hash dedup lookup across all non-empty notes in ONE db.batch().
  // Chunk per note at `D1_MAX_BIND_PARAMS - 3` (userId, vaultId, noteId ride ahead).
  const hashChunkSize = D1_MAX_BIND_PARAMS - 3
  const lookups: D1PreparedStatement[] = []
  for (const note of nonEmpty) {
    const distinctHashes = [...new Set(note.hashes)]
    for (let i = 0; i < distinctHashes.length; i += hashChunkSize) {
      const chunk = distinctHashes.slice(i, i + hashChunkSize)
      for (const table of ['crdt_updates', 'crdt_update_receipts']) {
        lookups.push(
          db
            .prepare(
              `SELECT note_id, update_hash, sequence_num FROM ${table}
             WHERE user_id = ? AND vault_id = ? AND note_id = ? AND update_hash IN (${chunk.map(() => '?').join(', ')})`
            )
            .bind(userId, vaultId, note.noteId, ...chunk)
        )
      }
    }
  }

  const knownByNote = new Map<string, Map<string, number>>()
  for (const result of await db.batch<{
    note_id: string
    update_hash: string
    sequence_num: number
  }>(lookups)) {
    for (const row of result.results ?? []) {
      let noteKnown = knownByNote.get(row.note_id)
      if (!noteKnown) {
        noteKnown = new Map<string, number>()
        knownByNote.set(row.note_id, noteKnown)
      }
      noteKnown.set(row.update_hash, row.sequence_num)
    }
  }

  // Partition into pure duplicate retries (already stored) vs notes needing writes.
  const toWrite: HashedNote[] = []
  let reservedBytes = 0
  let totalUpdatesToWrite = 0

  for (const note of nonEmpty) {
    const known = knownByNote.get(note.noteId)
    const cachedSequences: number[] = []
    let allKnown = known !== undefined
    if (known) {
      for (const hash of note.hashes) {
        const seq = known.get(hash)
        if (seq === undefined) {
          allKnown = false
          break
        }
        cachedSequences.push(seq)
      }
    }
    if (allKnown) {
      outcomes[note.index] = {
        noteId: note.noteId,
        accepted: true,
        sequences: cachedSequences
      }
      continue
    }

    const seenHashes = new Set(known?.keys())
    note.updates.forEach((update, position) => {
      if (seenHashes.has(note.hashes[position])) return
      seenHashes.add(note.hashes[position])
      reservedBytes += update.byteLength
    })
    totalUpdatesToWrite += note.updates.length
    toWrite.push(note)
  }

  if (toWrite.length === 0) {
    return items.map(
      (item, index) => outcomes[index] ?? { noteId: item.noteId, accepted: true, sequences: [] }
    )
  }

  // The standalone sync queue holds the owner's budget through commit. A separate
  // reservation would survive a crash even if SQLite rolls the updates back.
  const standalone = isStandalone(db)
  if (reservedBytes > 0) {
    if (standalone) await checkQuota(db, userId, reservedBytes)
    else await reserveStorage(db, userId, reservedBytes)
  }

  // Phase 3: single transactional db.batch() with cursor reservation, scalar-MAX
  // INSERT OR IGNORE + SELECT per update, and one pack dirty stamp.
  // A prune or purge can retire a live hash after lookup, even in a mixed push.
  // Recheck inside the write transaction and answer either source (#8686).
  const now = Math.floor(Date.now() / 1000)
  const cursors = reserveCursors(db, userId, totalUpdatesToWrite)
  const statements: D1PreparedStatement[] = []
  const noteOffsets: Array<{ note: HashedNote; startPos: number; startStmt: number }> = []

  let globalPos = 0
  for (const note of toWrite) {
    noteOffsets.push({ note, startPos: globalPos, startStmt: statements.length })
    for (let position = 0; position < note.updates.length; position++) {
      const key = [userId, vaultId, note.noteId, note.hashes[position]]
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO crdt_updates (id, user_id, vault_id, note_id, update_data, sequence_num, signer_device_id, created_at, client_platform, client_version, update_hash, server_cursor)
             SELECT ?, ?, ?, ?, ?, ${NOTE_MAX_SEQUENCE_SQL} + 1, ?, ?, ?, ?, ?, ${cursors.cursorSql}
             WHERE NOT EXISTS (SELECT 1 FROM crdt_update_receipts
               WHERE user_id = ? AND vault_id = ? AND note_id = ? AND update_hash = ?)`
          )
          .bind(
            note.ids[position],
            userId,
            vaultId,
            note.noteId,
            note.updates[position],
            userId,
            vaultId,
            note.noteId,
            userId,
            vaultId,
            note.noteId,
            userId,
            vaultId,
            note.noteId,
            signerDeviceId,
            now,
            client?.platform ?? null,
            client?.version ?? null,
            note.hashes[position],
            ...cursors.cursorBinds(globalPos),
            ...key
          ),
        db
          .prepare(
            `SELECT id, sequence_num FROM crdt_updates
             WHERE user_id = ? AND vault_id = ? AND note_id = ? AND update_hash = ?
             UNION ALL
             SELECT NULL, sequence_num FROM crdt_update_receipts
             WHERE user_id = ? AND vault_id = ? AND note_id = ? AND update_hash = ?`
          )
          .bind(...key, ...key)
      )
      globalPos++
    }
  }

  const batch = cursors.batch([
    ...statements,
    markPackKindDirty(db, { userId, vaultId }, 'crdt_update', now)
  ])
  if (standalone) {
    batch.push(
      db
        .prepare(
          `UPDATE users SET storage_used = storage_used + (
             SELECT COALESCE(SUM(length(update_data)), 0) FROM crdt_updates
             WHERE user_id = ? AND vault_id = ? AND server_cursor >= ${cursors.cursorSql}
           ), updated_at = ? WHERE id = ?`
        )
        .bind(userId, vaultId, ...cursors.cursorBinds(0), now, userId)
    )
  }

  let results: D1Result[]
  try {
    results = await db.batch(batch)
  } catch (error) {
    if (standalone) throw error
    await refundReservation(db, userId, reservedBytes, {
      operation: 'storeUpdatesBatch',
      vaultId,
      noteCount: toWrite.length
    })
    throw error
  }

  const writeResults = results.slice(2, 2 + statements.length)
  let storedBytes = 0

  for (const { note, startPos, startStmt } of noteOffsets) {
    let noteCursor: number | undefined
    const sequences = note.updates.map((update, position) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- D1 rows are untyped; the shape is fixed by the SELECT in this function
      const [stored] = writeResults[startStmt + position * 2 + 1].results as Array<{
        id: string | null
        sequence_num: number
      }>
      if (stored.id === note.ids[position]) {
        storedBytes += update.byteLength
        noteCursor = cursors.cursorAt(results, startPos + position)
      }
      return stored.sequence_num
    })
    outcomes[note.index] =
      noteCursor === undefined
        ? { noteId: note.noteId, accepted: true, sequences }
        : { noteId: note.noteId, accepted: true, sequences, cursor: noteCursor }
  }

  // Only Workers have a reservation to reconcile after a concurrent push or prune.
  if (!standalone && storedBytes < reservedBytes) {
    await refundReservation(db, userId, reservedBytes - storedBytes, {
      operation: 'storeUpdatesBatch',
      vaultId,
      noteCount: toWrite.length
    })
  } else if (!standalone && storedBytes > reservedBytes) {
    try {
      await adjustStorageUsed(db, userId, storedBytes - reservedBytes)
    } catch (chargeError) {
      logger.error('storage charge failed', {
        operation: 'storeUpdatesBatch',
        vaultId,
        noteCount: toWrite.length,
        chargeBytes: storedBytes - reservedBytes,
        error: chargeError instanceof Error ? chargeError.message : String(chargeError)
      })
    }
  }

  return items.map(
    (item, index) => outcomes[index] ?? { noteId: item.noteId, accepted: true, sequences: [] }
  )
}
