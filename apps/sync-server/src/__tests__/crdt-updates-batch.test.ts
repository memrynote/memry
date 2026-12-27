import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createMemoryR2, createSqliteD1, type SqliteD1 } from './d1-sqlite'
import { ErrorCodes } from '../lib/errors'
import {
  CRDT_UPDATE_BATCH_MAX_NOTES,
  storeSnapshot,
  storeUpdatesBatch,
  storeUpdatesWithCursor
} from '../services/crdt'

/**
 * The batched CRDT updates writer against the real D1 migration ledger.
 *
 * Verifies parity with `storeUpdatesWithCursor`, `#2296` hash dedup (pure retry,
 * partial retry, intra-note duplicates), monotonic per-note `sequence_num` across
 * snapshots and purge floors, `pack_backfill_dirty` stamping, atomic storage
 * reservation/refund, and full 50-note batches under D1's bind-parameter ceiling.
 */

const USER_ID = 'user-updates-batch'
const VAULT_ID = 'vault-1'
const DEVICE_ID = 'device-updates-batch'

let harness: SqliteD1
let storage: R2Bucket

const now = (): number => Math.floor(Date.now() / 1000)

const bytes = (value: string): ArrayBuffer => {
  const encoded = new TextEncoder().encode(value)
  const copy = new Uint8Array(encoded.byteLength)
  copy.set(encoded)
  return copy.buffer
}

const storageUsed = (): number =>
  (
    harness.raw.prepare('SELECT storage_used FROM users WHERE id = ?').get(USER_ID) as {
      storage_used: number
    }
  ).storage_used

const storedUpdatesFor = (
  noteId: string
): Array<{
  sequence_num: number
  server_cursor: number
  signer_device_id: string
  client_platform: string | null
  client_version: string | null
  update_hash: string
}> =>
  harness.raw
    .prepare(
      `SELECT sequence_num, server_cursor, signer_device_id, client_platform, client_version, update_hash
       FROM crdt_updates
       WHERE user_id = ? AND vault_id = ? AND note_id = ?
       ORDER BY sequence_num ASC`
    )
    .all(USER_ID, VAULT_ID, noteId) as never

const dirtyRow = (): { dirty_seq: number; ready_at: number } | undefined =>
  harness.raw
    .prepare(
      `SELECT dirty_seq, ready_at FROM pack_backfill_dirty
       WHERE user_id = ? AND vault_id = ? AND item_kind = 'crdt_update'`
    )
    .get(USER_ID, VAULT_ID) as never

beforeEach(() => {
  harness = createSqliteD1()
  storage = createMemoryR2()

  harness.raw
    .prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
       VALUES (?, ?, 1, 'otp', 0, 0, ?, ?)`
    )
    .run(USER_ID, 'updates-batch@example.com', now(), now())

  harness.raw
    .prepare(
      `INSERT INTO sync_entitlements (user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, updated_at)
       VALUES (?, 'plus', 'active', 'paddle', ?, ?, NULL, 30, ?)`
    )
    .run(USER_ID, 50 * 1024 * 1024 * 1024, 100 * 1024 * 1024, now())
})

afterEach(() => {
  harness.close()
})

describe('storeUpdatesBatch', () => {
  it('stores updates for notes and journals in request order and stamps pack_backfill_dirty', async () => {
    const outcomes = await storeUpdatesBatch(
      harness.db,
      USER_ID,
      VAULT_ID,
      DEVICE_ID,
      [
        { noteId: 'j2026-05-01', updates: [bytes('j-u1'), bytes('j-u2')] },
        { noteId: 'note_a', updates: [bytes('a-u1')] },
        { noteId: 'note_empty', updates: [] }
      ],
      { platform: 'desktop', version: '1.2.3' }
    )

    expect(outcomes).toEqual([
      { noteId: 'j2026-05-01', accepted: true, sequences: [1, 2], cursor: 2 },
      { noteId: 'note_a', accepted: true, sequences: [1], cursor: 3 },
      { noteId: 'note_empty', accepted: true, sequences: [] }
    ])

    expect(storedUpdatesFor('j2026-05-01')).toMatchObject([
      {
        sequence_num: 1,
        server_cursor: 1,
        signer_device_id: DEVICE_ID,
        client_platform: 'desktop',
        client_version: '1.2.3'
      },
      {
        sequence_num: 2,
        server_cursor: 2,
        signer_device_id: DEVICE_ID,
        client_platform: 'desktop',
        client_version: '1.2.3'
      }
    ])
    expect(storedUpdatesFor('note_a')).toMatchObject([
      { sequence_num: 1, server_cursor: 3, signer_device_id: DEVICE_ID }
    ])
    expect(storageUsed()).toBe(12)
    expect(dirtyRow()).toEqual({ dirty_seq: 1, ready_at: 0 })
  })

  it('matches storeUpdatesWithCursor row-for-row across snapshots and purge floors', async () => {
    for (const noteId of ['note_single', 'note_batch']) {
      await storeUpdatesWithCursor(harness.db, USER_ID, VAULT_ID, noteId, DEVICE_ID, [
        bytes('init-1'),
        bytes('init-2')
      ])
      await storeSnapshot(harness.db, storage, USER_ID, VAULT_ID, noteId, DEVICE_ID, bytes('snap'))
      harness.raw
        .prepare(
          `INSERT INTO crdt_sequence_floors (user_id, vault_id, note_id, floor, purge_cursor)
           VALUES (?, ?, ?, 10, 1)`
        )
        .run(USER_ID, VAULT_ID, noteId)
    }

    const single = await storeUpdatesWithCursor(
      harness.db,
      USER_ID,
      VAULT_ID,
      'note_single',
      DEVICE_ID,
      [bytes('next-1'), bytes('next-2')]
    )
    const [batched] = await storeUpdatesBatch(harness.db, USER_ID, VAULT_ID, DEVICE_ID, [
      { noteId: 'note_batch', updates: [bytes('next-1'), bytes('next-2')] }
    ])

    expect(single.sequences).toEqual([11, 12])
    expect(batched).toEqual({
      noteId: 'note_batch',
      accepted: true,
      sequences: [11, 12],
      cursor: expect.any(Number)
    })
    const sRows = storedUpdatesFor('note_single')
    const bRows = storedUpdatesFor('note_batch')
    expect(bRows.map((r) => [r.sequence_num, r.update_hash])).toEqual(
      sRows.map((r) => [r.sequence_num, r.update_hash])
    )
  })

  it('deduplicates pure retries (#2296) with zero extra rows, zero storage, and no cursor', async () => {
    const first = await storeUpdatesBatch(harness.db, USER_ID, VAULT_ID, DEVICE_ID, [
      { noteId: 'note_1', updates: [bytes('aaa'), bytes('bbb')] },
      { noteId: 'note_2', updates: [bytes('ccc')] }
    ])
    expect(first).toEqual([
      { noteId: 'note_1', accepted: true, sequences: [1, 2], cursor: 2 },
      { noteId: 'note_2', accepted: true, sequences: [1], cursor: 3 }
    ])
    expect(storageUsed()).toBe(9)
    expect(dirtyRow()?.dirty_seq).toBe(1)

    // Lower storage limit to 0: a pure duplicate retry must still succeed without reserving storage.
    harness.raw
      .prepare('UPDATE sync_entitlements SET storage_limit = 0 WHERE user_id = ?')
      .run(USER_ID)

    const retry = await storeUpdatesBatch(harness.db, USER_ID, VAULT_ID, DEVICE_ID, [
      { noteId: 'note_1', updates: [bytes('aaa'), bytes('bbb')] },
      { noteId: 'note_2', updates: [bytes('ccc')] }
    ])
    expect(retry).toEqual([
      { noteId: 'note_1', accepted: true, sequences: [1, 2] },
      { noteId: 'note_2', accepted: true, sequences: [1] }
    ])
    expect(storedUpdatesFor('note_1')).toHaveLength(2)
    expect(storedUpdatesFor('note_2')).toHaveLength(1)
    expect(storageUsed()).toBe(9)
    // Pure duplicate short-circuited before Phase 3 so dirty_seq did not bump.
    expect(dirtyRow()?.dirty_seq).toBe(1)
  })

  it('handles mixed retry + new notes and intra-note duplicate hashes cleanly', async () => {
    await storeUpdatesBatch(harness.db, USER_ID, VAULT_ID, DEVICE_ID, [
      { noteId: 'note_dup', updates: [bytes('already')] },
      { noteId: 'note_partial', updates: [bytes('old')] }
    ])
    expect(storageUsed()).toBe(10)

    const outcomes = await storeUpdatesBatch(harness.db, USER_ID, VAULT_ID, DEVICE_ID, [
      // Pure retry -> no cursor, no broadcast
      { noteId: 'note_dup', updates: [bytes('already')] },
      // Partial retry + 1 new update + intra-note duplicate of that new update
      { noteId: 'note_partial', updates: [bytes('old'), bytes('new1'), bytes('new1')] },
      // Brand new note
      { noteId: 'note_fresh', updates: [bytes('fresh')] }
    ])

    expect(outcomes[0]).toEqual({ noteId: 'note_dup', accepted: true, sequences: [1] })
    expect(outcomes[1]).toEqual({
      noteId: 'note_partial',
      accepted: true,
      sequences: [1, 2, 2],
      cursor: expect.any(Number)
    })
    expect(outcomes[2]).toEqual({
      noteId: 'note_fresh',
      accepted: true,
      sequences: [1],
      cursor: expect.any(Number)
    })
    expect(storedUpdatesFor('note_partial')).toHaveLength(2)
    expect(storedUpdatesFor('note_fresh')).toHaveLength(1)
    // Only 'new1' (4) + 'fresh' (5) charged.
    expect(storageUsed()).toBe(19)
  })

  it('rejects atomically on storage quota exceeded with zero rows written and zero storage charged', async () => {
    harness.raw
      .prepare('UPDATE sync_entitlements SET storage_limit = 5 WHERE user_id = ?')
      .run(USER_ID)

    await expect(
      storeUpdatesBatch(harness.db, USER_ID, VAULT_ID, DEVICE_ID, [
        { noteId: 'note_q1', updates: [bytes('0123456789')] },
        { noteId: 'note_q2', updates: [bytes('0123456789')] }
      ])
    ).rejects.toMatchObject({ code: ErrorCodes.STORAGE_QUOTA_EXCEEDED })

    expect(storedUpdatesFor('note_q1')).toHaveLength(0)
    expect(storedUpdatesFor('note_q2')).toHaveLength(0)
    expect(storageUsed()).toBe(0)
  })

  it('stores a full 50-note batch (and 100 distinct hashes on one note) under D1 bind limits', async () => {
    const items = Array.from({ length: CRDT_UPDATE_BATCH_MAX_NOTES }, (_, i) => ({
      noteId: i % 5 === 0 ? `j2026-01-${String((i % 28) + 1).padStart(2, '0')}_${i}` : `note_${i}`,
      updates: [bytes(`payload-${i}`)]
    }))

    const outcomes = await storeUpdatesBatch(harness.db, USER_ID, VAULT_ID, DEVICE_ID, items)
    expect(outcomes).toHaveLength(50)
    expect(outcomes.every((o) => o.accepted === true && o.sequences.length === 1)).toBe(true)

    // Also verify > 92 distinct hashes on a single note chunks cleanly in Phase 1.
    const hundred = Array.from({ length: 100 }, (_, i) => bytes(`chunked-${i}`))
    const [res] = await storeUpdatesBatch(harness.db, USER_ID, VAULT_ID, DEVICE_ID, [
      { noteId: 'note_hundred', updates: hundred }
    ])
    expect(res).toEqual({
      noteId: 'note_hundred',
      accepted: true,
      sequences: Array.from({ length: 100 }, (_, i) => i + 1),
      cursor: expect.any(Number)
    })
  })

  it('refunds reserved storage if the D1 commit batch throws', async () => {
    const failingDb = {
      prepare: harness.db.prepare.bind(harness.db),
      batch: async (stmts: D1PreparedStatement[]) => {
        // Let Phase 1 (SELECT) succeed, fail Phase 3 (INSERT batch).
        if (stmts.length > 2) {
          throw new Error('D1_ERROR: simulated write failure')
        }
        return harness.db.batch(stmts)
      }
    } as unknown as D1Database

    await expect(
      storeUpdatesBatch(failingDb, USER_ID, VAULT_ID, DEVICE_ID, [
        { noteId: 'note_f1', updates: [bytes('0123456789')] },
        { noteId: 'note_f2', updates: [bytes('0123456789')] }
      ])
    ).rejects.toThrow('simulated write failure')

    expect(storageUsed()).toBe(0)
    expect(storedUpdatesFor('note_f1')).toHaveLength(0)
    expect(storedUpdatesFor('note_f2')).toHaveLength(0)
  })
})
