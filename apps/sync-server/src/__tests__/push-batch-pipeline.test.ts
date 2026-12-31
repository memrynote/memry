import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryR2, createSqliteD1, type SqliteD1 } from './d1-sqlite'
import { CRYPTO_VERSION } from '@memry/contracts/crypto'
import type { PushItemInput, VectorClock } from '@memry/contracts/sync-api'
import { encodeSignaturePayload } from '../lib/cbor'
import { ErrorCodes } from '../lib/errors'
import {
  getSnapshot,
  getUpdates,
  storeSnapshot,
  storeSnapshotBatch,
  storeUpdates
} from '../services/crdt'
import { storeUpdatesBatch } from '../services/crdt-updates-batch'
import { generateItemBlobKey } from '../services/blob'
import {
  computeContentHash,
  getChanges,
  processRecordPushBatch,
  pullItems,
  serializePayload
} from '../services/sync'

/**
 * The batched push pipeline against the REAL migration ledger. The mocked
 * suite in services/sync.test.ts answers whatever it was taught, so a wrong
 * column list, bind order, or batch shape passes there; this file proves the
 * rewrite writes the same rows — cursors, versions, tombstones, storage
 * accounting — the serial per-item loop wrote, which is the old-client compat
 * guarantee (the wire protocol did not change, so identical rows means
 * identical responses).
 */

const USER_ID = 'user-batch'
const DEVICE_A = 'device-batch-a'
const DEVICE_B = 'device-batch-b'
const DEVICE_REVOKED = 'device-batch-revoked'

let harness: SqliteD1
let storage: R2Bucket
const signingKeys = new Map<string, CryptoKey>()

const now = () => Math.floor(Date.now() / 1000)
const b64 = (length: number, fill: number) => Buffer.alloc(length, fill).toString('base64')

const exportRawPublicKey = async (publicKey: CryptoKey): Promise<string> =>
  Buffer.from(
    await (crypto.subtle.exportKey as (format: string, key: CryptoKey) => Promise<ArrayBuffer>)(
      'raw',
      publicKey
    )
  ).toString('base64')

const seedDevice = async (deviceId: string, revoked = false): Promise<void> => {
  const keyPair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify'
  ])) as CryptoKeyPair
  signingKeys.set(deviceId, keyPair.privateKey)

  harness.raw
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, revoked_at, created_at, updated_at)
       VALUES (?, ?, ?, 'desktop', '1.0.0', ?, ?, ?, ?)`
    )
    .run(
      deviceId,
      USER_ID,
      deviceId,
      await exportRawPublicKey(keyPair.publicKey),
      revoked ? now() : null,
      now(),
      now()
    )
}

const seed = async (storageLimit = 50 * 1024 * 1024 * 1024): Promise<void> => {
  harness.raw
    .prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
       VALUES (?, ?, 1, 'otp', 0, 0, ?, ?)`
    )
    .run(USER_ID, 'batch@example.com', now(), now())

  harness.raw
    .prepare(
      `INSERT INTO sync_entitlements (user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, updated_at)
       VALUES (?, 'plus', 'active', 'paddle', ?, ?, NULL, 30, ?)`
    )
    .run(USER_ID, storageLimit, 100 * 1024 * 1024, now())

  await seedDevice(DEVICE_A)
  await seedDevice(DEVICE_B)
  await seedDevice(DEVICE_REVOKED, true)
}

const buildItem = async (options: {
  id: string
  type?: PushItemInput['type']
  operation?: PushItemInput['operation']
  clock?: VectorClock
  deletedAt?: number
  data?: string
  signerDeviceId?: string
  corruptSignature?: boolean
}): Promise<PushItemInput> => {
  const signerDeviceId = options.signerDeviceId ?? DEVICE_A
  const item = {
    id: options.id,
    type: options.type ?? 'task',
    operation: options.operation ?? 'update',
    encryptedKey: b64(48, 0x11),
    keyNonce: b64(24, 0x22),
    encryptedData: Buffer.from(options.data ?? `payload-${options.id}`).toString('base64'),
    dataNonce: b64(24, 0x44),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.deletedAt !== undefined ? { deletedAt: options.deletedAt } : {})
  }

  // Mirrors verifyItemSignature's payload construction exactly.
  const signaturePayload: Record<string, unknown> = {
    id: item.id,
    type: item.type,
    operation: item.operation,
    cryptoVersion: CRYPTO_VERSION,
    encryptedKey: item.encryptedKey,
    keyNonce: item.keyNonce,
    encryptedData: item.encryptedData,
    dataNonce: item.dataNonce,
    ...(options.clock ? { metadata: { clock: options.clock } } : {})
  }
  if (options.deletedAt !== undefined) {
    signaturePayload.deletedAt = options.deletedAt
  }

  const signature = options.corruptSignature
    ? b64(64, 0x66)
    : Buffer.from(
        await crypto.subtle.sign(
          'Ed25519',
          signingKeys.get(signerDeviceId)!,
          encodeSignaturePayload(signaturePayload, 'SYNC_ITEM') as unknown as ArrayBuffer
        )
      ).toString('base64')

  return { ...item, signature, signerDeviceId }
}

const push = (items: PushItemInput[], deviceId = DEVICE_A) =>
  processRecordPushBatch(harness.db, storage, USER_ID, deviceId, items)

const itemRows = () =>
  harness.raw
    .prepare(
      'SELECT item_id, item_type, version, server_cursor, size_bytes, blob_key, created_at, deleted_at FROM sync_items WHERE user_id = ? ORDER BY server_cursor ASC'
    )
    .all(USER_ID) as Array<Record<string, unknown>>

const storageUsed = () =>
  (
    harness.raw.prepare('SELECT storage_used FROM users WHERE id = ?').get(USER_ID) as {
      storage_used: number
    }
  ).storage_used

const payloadBytes = (item: PushItemInput): number =>
  new TextEncoder().encode(serializePayload(item)).byteLength

beforeEach(async () => {
  harness = createSqliteD1()
  storage = createMemoryR2()
  signingKeys.clear()
  await seed()
})

afterEach(() => {
  harness.close()
})

describe('cursor allocation', () => {
  it('assigns a contiguous strictly monotonic range across a full 100-item batch, in item order', async () => {
    const items = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        buildItem({ id: `item-${String(i).padStart(3, '0')}`, clock: { [DEVICE_A]: 1 } })
      )
    )

    const result = await push(items)

    expect(result.rejected).toEqual([])
    expect(result.accepted).toHaveLength(100)
    expect(result.outcomes.map((outcome) => outcome.serverCursor)).toEqual(
      Array.from({ length: 100 }, (_, i) => i + 1)
    )
    expect(result.maxCursor).toBe(100)

    // The rows agree with the response, in request order.
    expect(itemRows().map((row) => row.item_id)).toEqual(items.map((item) => item.id))

    // One sequence row advanced exactly once per accepted item.
    const sequence = harness.raw
      .prepare('SELECT current_cursor FROM server_cursor_sequence WHERE user_id = ?')
      .get(USER_ID) as { current_cursor: number }
    expect(sequence.current_cursor).toBe(100)

    // Storage accounting equals the stored payload bytes exactly.
    expect(storageUsed()).toBe(items.reduce((sum, item) => sum + payloadBytes(item), 0))
  })

  it('hands two devices disjoint monotonic ranges', async () => {
    const fromA = await push(
      await Promise.all(
        ['a1', 'a2', 'a3'].map((id) => buildItem({ id, clock: { [DEVICE_A]: 1 } }))
      ),
      DEVICE_A
    )
    const fromB = await push(
      await Promise.all(
        ['b1', 'b2', 'b3'].map((id) =>
          buildItem({ id, clock: { [DEVICE_B]: 1 }, signerDeviceId: DEVICE_B })
        )
      ),
      DEVICE_B
    )

    expect(fromA.outcomes.map((outcome) => outcome.serverCursor)).toEqual([1, 2, 3])
    expect(fromB.outcomes.map((outcome) => outcome.serverCursor)).toEqual([4, 5, 6])
  })

  it('never collides or reuses cursors across simultaneously in-flight pushes', async () => {
    const [aItems, bItems] = await Promise.all([
      Promise.all(
        ['ia1', 'ia2', 'ia3', 'ia4'].map((id) => buildItem({ id, clock: { [DEVICE_A]: 1 } }))
      ),
      Promise.all(
        ['ib1', 'ib2', 'ib3'].map((id) =>
          buildItem({ id, clock: { [DEVICE_B]: 1 }, signerDeviceId: DEVICE_B })
        )
      )
    ])

    // The sqlite shim executes synchronously, so this pins the promise-level
    // contract (per-batch monotonicity, disjoint ranges, sequence advanced
    // exactly once per accepted item); true write-write serialization is D1's
    // row lock on server_cursor_sequence, which the single-statement
    // UPDATE ... RETURNING range allocation depends on.
    const [fromA, fromB] = await Promise.all([push(aItems, DEVICE_A), push(bItems, DEVICE_B)])

    expect(fromA.rejected).toEqual([])
    expect(fromB.rejected).toEqual([])

    for (const result of [fromA, fromB]) {
      const cursors = result.outcomes.map((outcome) => outcome.serverCursor as number)
      expect(cursors).toEqual([...cursors].toSorted((x, y) => x - y))
      expect(result.maxCursor).toBe(Math.max(...cursors))
    }

    const union = [...fromA.outcomes, ...fromB.outcomes].map(
      (outcome) => outcome.serverCursor as number
    )
    expect(new Set(union).size).toBe(7)
    expect(Math.max(...union)).toBe(7)
  })
})

// #2282
describe('cursor order equals commit order (#2282)', () => {
  const holdFirstUpsertBatch = (db: D1Database) => {
    const sqlOf = new WeakMap<object, string>()
    let release: () => void = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    let held = false
    let reachedHold: () => void = () => {}
    const holding = new Promise<void>((resolve) => {
      reachedHold = resolve
    })
    const gated = {
      // oxlint-disable-next-line typescript/no-misused-spread -- test wrapper copies the db object and overrides only the methods under test
      ...db,
      prepare: (sql: string) => {
        const statement = db.prepare(sql)
        sqlOf.set(statement, sql)
        return statement
      },
      batch: async (statements: D1PreparedStatement[]) => {
        const commitsItems = statements.some((s) =>
          sqlOf.get(s)?.includes('INSERT INTO sync_items')
        )
        if (commitsItems && !held) {
          held = true
          reachedHold()
          await released
        }
        return db.batch(statements)
      }
    } as D1Database
    return { db: gated, release, holding }
  }

  it('never lets a reader page past a range that commits after a higher one', async () => {
    const gate = holdFirstUpsertBatch(harness.db)
    const xItems = await Promise.all(
      ['x1', 'x2', 'x3'].map((id) => buildItem({ id, clock: { [DEVICE_A]: 1 } }))
    )
    const yItems = [
      await buildItem({ id: 'y1', clock: { [DEVICE_B]: 1 }, signerDeviceId: DEVICE_B })
    ]

    const pushX = processRecordPushBatch(gate.db, storage, USER_ID, DEVICE_A, xItems)
    await gate.holding
    const fromY = await processRecordPushBatch(gate.db, storage, USER_ID, DEVICE_B, yItems)
    expect(fromY.accepted).toEqual(['y1'])

    const firstPage = await getChanges(harness.db, USER_ID, 0)
    expect(firstPage.items.map((item) => item.id)).toEqual(['y1'])

    gate.release()
    const fromX = await pushX
    expect(fromX.accepted).toEqual(['x1', 'x2', 'x3'])

    const secondPage = await getChanges(harness.db, USER_ID, firstPage.nextCursor)
    expect(secondPage.items.map((item) => item.id)).toEqual(['x1', 'x2', 'x3'])

    const cursorById = new Map(itemRows().map((row) => [row.item_id, row.server_cursor]))
    expect(fromX.outcomes.map((outcome) => outcome.serverCursor)).toEqual(
      ['x1', 'x2', 'x3'].map((id) => cursorById.get(id))
    )
    expect(fromX.maxCursor).toBe(cursorById.get('x3'))
    expect(fromY.maxCursor).toBe(cursorById.get('y1'))
  })
})

// #2295: record rows and note-body rows share the one per-user cursor.
describe('one cursor sequence across records and note bodies (#2295)', () => {
  const allCursors = (): number[] =>
    (
      harness.raw
        .prepare(
          `SELECT server_cursor FROM sync_items WHERE user_id = ?
           UNION ALL SELECT server_cursor FROM crdt_updates WHERE user_id = ?
           UNION ALL SELECT server_cursor FROM crdt_snapshots WHERE user_id = ?`
        )
        .all(USER_ID, USER_ID, USER_ID) as Array<{ server_cursor: number | null }>
    ).map((row) => row.server_cursor as number)

  it('hands concurrent record, update and snapshot writes disjoint cursors in commit order', async () => {
    const items = await Promise.all(
      ['r1', 'r2', 'r3'].map((id) => buildItem({ id, clock: { [DEVICE_A]: 1 } }))
    )

    // Each committed batch's new cursors, in the order the batches commit.
    const commits: number[][] = []
    const observed = new Set<number>()
    const recording = {
      // oxlint-disable-next-line typescript/no-misused-spread -- test wrapper copies the db object and overrides only the methods under test
      ...harness.db,
      batch: async (statements: D1PreparedStatement[]) => {
        const results = await harness.db.batch(statements)
        const fresh = allCursors().filter((cursor) => cursor !== null && !observed.has(cursor))
        fresh.forEach((cursor) => observed.add(cursor))
        if (fresh.length > 0) commits.push(fresh.toSorted((a, b) => a - b))
        return results
      }
    } as D1Database

    const [records, sequences, snapshots] = await Promise.all([
      processRecordPushBatch(recording, storage, USER_ID, DEVICE_A, items),
      storeUpdates(recording, USER_ID, 'default', 'note-c', DEVICE_B, [
        new Uint8Array([1]).buffer,
        new Uint8Array([2]).buffer
      ]),
      storeSnapshotBatch(recording, storage, USER_ID, 'default', DEVICE_A, [
        { noteId: 'note-s1', snapshotData: new Uint8Array([3]).buffer },
        { noteId: 'note-s2', snapshotData: new Uint8Array([4]).buffer }
      ])
    ])

    expect(records.accepted).toEqual(['r1', 'r2', 'r3'])
    expect(sequences).toEqual([1, 2])
    expect(snapshots.every((outcome) => outcome.accepted)).toBe(true)

    const union = allCursors()
    expect(union).toHaveLength(7)
    expect(new Set(union).size).toBe(7)
    expect(commits).toHaveLength(3)
    const inCommitOrder = commits.flat()
    expect(inCommitOrder).toEqual([...inCommitOrder].toSorted((a, b) => a - b))
    expect(inCommitOrder).toEqual([1, 2, 3, 4, 5, 6, 7])

    const sequence = harness.raw
      .prepare('SELECT current_cursor FROM server_cursor_sequence WHERE user_id = ?')
      .get(USER_ID) as { current_cursor: number }
    expect(sequence.current_cursor).toBe(Math.max(...union))
  })
})

describe('R2 put concurrency bound', () => {
  it('keeps at most 25 puts in flight across a 40-item batch', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const instrumented = {
      // oxlint-disable-next-line typescript/no-misused-spread -- test wrapper copies the db object and overrides only the methods under test
      ...storage,
      put: async (key: string, value: ArrayBuffer) => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 5))
        try {
          return await storage.put(key, value)
        } finally {
          inFlight--
        }
      }
    } as unknown as R2Bucket

    const items = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        buildItem({ id: `conc-${String(i).padStart(2, '0')}`, clock: { [DEVICE_A]: 1 } })
      )
    )
    const result = await processRecordPushBatch(harness.db, instrumented, USER_ID, DEVICE_A, items)

    expect(result.rejected).toEqual([])
    expect(result.accepted).toHaveLength(40)
    expect(maxInFlight).toBeGreaterThan(8)
    expect(maxInFlight).toBeLessThanOrEqual(25)
  })

  function resetBefore(statement: string) {
    const prepare = harness.db.prepare.bind(harness.db)
    let reset = false
    vi.spyOn(harness.db, 'prepare').mockImplementation((sql) => {
      if (!reset && sql.includes(statement)) {
        reset = true
        harness.raw.exec(`
          DELETE FROM devices;
          DELETE FROM sync_vaults;
          UPDATE users SET sync_reset_at = 10, storage_used = 4096;
          INSERT INTO server_cursor_sequence (user_id, current_cursor) SELECT id, 7 FROM users;
        `)
      }
      return prepare(sql)
    })
  }

  it('does not reserve fresh quota for an old record after reset', async () => {
    const item = await buildItem({ id: 'late', clock: { [DEVICE_A]: 1 } })
    resetBefore('SET storage_used = storage_used +')
    const result = await push([item])
    expect(result.accepted).toHaveLength(0)
    expect(storageUsed()).toBe(4096)
  })

  it.each(['update', 'batch', 'snapshot'])('rejects %s at commit after reset', async (kind) => {
    resetBefore('INSERT INTO server_cursor_sequence')
    const bytes = new Uint8Array([1, 2, 3]).buffer
    const write = () => {
      if (kind === 'update')
        return storeUpdates(harness.db, USER_ID, 'default', 'late', DEVICE_A, [bytes])
      if (kind === 'batch')
        return storeUpdatesBatch(harness.db, USER_ID, 'default', DEVICE_A, [
          { noteId: 'late', updates: [bytes] }
        ])
      return storeSnapshot(harness.db, storage, USER_ID, 'default', 'late', DEVICE_A, bytes)
    }
    await expect(write()).rejects.toThrow(Error)
    expect(harness.raw.prepare('SELECT id FROM crdt_updates').all()).toEqual([])
    expect(harness.raw.prepare('SELECT id FROM crdt_snapshots').all()).toEqual([])
    expect(harness.raw.prepare('SELECT current_cursor FROM server_cursor_sequence').get()).toEqual({
      current_cursor: 7
    })
    expect(storageUsed()).toBe(4096)
  })

  function resetDuringWrite() {
    let lateKey = ''
    const delayed = {
      // oxlint-disable-next-line typescript/no-misused-spread -- retain the in-memory bucket and intercept its write
      ...storage,
      put: async (key: string, value: ArrayBuffer) => {
        lateKey = key
        harness.raw.exec(`
          DELETE FROM devices;
          DELETE FROM sync_vaults;
          UPDATE users SET sync_reset_at = 10, storage_used = 4096;
        `)
        return storage.put(key, value)
      }
    } as unknown as R2Bucket
    return { delayed, key: () => lateKey }
  }

  it('removes a record written after reset without refunding the new vault', async () => {
    const { delayed, key } = resetDuringWrite()
    const item = await buildItem({ id: 'late', clock: { [DEVICE_A]: 1 } })
    const result = await processRecordPushBatch(harness.db, delayed, USER_ID, DEVICE_A, [item])
    expect(result.accepted).toHaveLength(0)
    expect(itemRows()).toEqual([])
    expect(key()).not.toBe('')
    expect(await storage.get(key())).toBeNull()
    expect(storageUsed()).toBe(4096)
  })

  it('removes a snapshot written after reset without refunding the new vault', async () => {
    const { delayed, key } = resetDuringWrite()
    const bytes = new Uint8Array([1, 2, 3]).buffer
    await expect(
      storeSnapshot(harness.db, delayed, USER_ID, 'default', 'note_late', DEVICE_A, bytes)
    ).rejects.toMatchObject({ code: ErrorCodes.SYNC_VAULT_NOT_FOUND })
    expect(harness.raw.prepare('SELECT id FROM crdt_snapshots').all()).toEqual([])
    expect(key()).not.toBe('')
    expect(await storage.get(key())).toBeNull()
    expect(storageUsed()).toBe(4096)
  })

  it('isolates partial R2 put failures inside a 25-wide wave and refunds only failed bytes', async () => {
    const failingIds = new Set(['pf-03', 'pf-19', 'pf-28'])
    const instrumented = {
      // oxlint-disable-next-line typescript/no-misused-spread -- test wrapper copies the db object and overrides only the methods under test
      ...storage,
      put: async (key: string, value: ArrayBuffer) => {
        for (const id of failingIds) {
          if (key.includes(`/${id}/`)) {
            throw new Error('permission denied')
          }
        }
        return storage.put(key, value)
      }
    } as unknown as R2Bucket

    const items = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        buildItem({ id: `pf-${String(i).padStart(2, '0')}`, clock: { [DEVICE_A]: 1 } })
      )
    )
    const result = await processRecordPushBatch(harness.db, instrumented, USER_ID, DEVICE_A, items)

    expect(result.accepted).toHaveLength(27)
    expect(result.rejected.map((r) => r.id).toSorted()).toEqual(['pf-03', 'pf-19', 'pf-28'])

    const storedTotal = (
      harness.raw
        .prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM sync_items WHERE user_id = ?')
        .get(USER_ID) as { total: number }
    ).total
    const used = (
      harness.raw.prepare('SELECT storage_used FROM users WHERE id = ?').get(USER_ID) as {
        storage_used: number
      }
    ).storage_used
    expect(used).toBe(storedTotal)
  })
})

describe('old-client compat matrix', () => {
  it('answers a small mixed batch with the exact pre-rewrite response shape and rows', async () => {
    const first = await push([
      await buildItem({ id: 'task-1', operation: 'create', clock: { [DEVICE_A]: 1 } }),
      await buildItem({ id: 'settings-1', type: 'settings' }),
      await buildItem({ id: 'note-1', type: 'note', clock: { [DEVICE_A]: 1 } })
    ])

    // `outcomes`, `committedItems`, `committedAtMs` and `purgeRetry` are internal: the route
    // builds the push response from the other four, field by field.
    expect(Object.keys(first).toSorted()).toEqual([
      'accepted',
      'committedAtMs',
      'committedItems',
      'maxCursor',
      'outcomes',
      'purgeRetry',
      'rejected',
      'serverTime'
    ])
    expect(first.accepted).toEqual(['task-1', 'settings-1', 'note-1'])
    expect(first.rejected).toEqual([])
    expect(first.maxCursor).toBe(3)
    expect(itemRows().map((row) => row.version)).toEqual([1, 1, 1])

    // Update + tombstone, exactly as a shipped client sends them.
    const createdAtBefore = itemRows()[0].created_at
    const second = await push([
      await buildItem({ id: 'task-1', clock: { [DEVICE_A]: 2 }, data: 'task-1-v2' }),
      await buildItem({
        id: 'note-1',
        type: 'note',
        operation: 'delete',
        clock: { [DEVICE_A]: 2 }
      })
    ])
    expect(second.accepted).toEqual(['task-1', 'note-1'])
    expect(second.maxCursor).toBe(5)

    const rows = itemRows()
    const task = rows.find((row) => row.item_id === 'task-1')
    const note = rows.find((row) => row.item_id === 'note-1')
    expect(task?.version).toBe(2)
    expect(task?.created_at).toBe(createdAtBefore)
    expect(note?.version).toBe(2)
    expect(note?.deleted_at).toEqual(expect.any(Number))

    // The change feed pages exactly as before: tombstones under `deleted`,
    // live items in cursor order.
    const changes = await getChanges(harness.db, USER_ID, 0)
    expect(changes.deleted).toEqual(['note-1'])
    expect(changes.items.map((item) => item.id)).toEqual(['settings-1', 'task-1'])
  })

  // #2300: a socket item is byte-identical to what /sync/pull later serves.
  it('committed items equal the /sync/pull items read back from D1 and R2', async () => {
    const result = await processRecordPushBatch(
      harness.db,
      storage,
      USER_ID,
      DEVICE_A,
      [
        await buildItem({ id: 'task-s', clock: { [DEVICE_A]: 1 } }),
        await buildItem({ id: 'settings-s', type: 'settings' }),
        await buildItem({
          id: 'note-s',
          type: 'note',
          operation: 'delete',
          clock: { [DEVICE_A]: 1 }
        })
      ],
      'default',
      null,
      64 * 1024
    )

    const { items: pulled } = await pullItems(
      harness.db,
      storage,
      USER_ID,
      ['task-s', 'settings-s', 'note-s'],
      'default',
      ['task', 'settings', 'note']
    )
    expect(result.committedItems.map((item) => JSON.stringify(item))).toEqual(
      pulled.map((item) => JSON.stringify(item))
    )
    expect(result.committedItems.find((item) => item.id === 'note-s')?.deletedAt).toEqual(
      expect.any(Number)
    )
  })

  it('rejects a replayed clock alone, without disturbing batch neighbours', async () => {
    await push([await buildItem({ id: 'task-r', clock: { [DEVICE_A]: 2 } })])

    const result = await push([
      await buildItem({ id: 'task-r', clock: { [DEVICE_A]: 1 }, data: 'stale' }),
      await buildItem({ id: 'task-fresh', clock: { [DEVICE_A]: 1 } })
    ])

    expect(result.accepted).toEqual(['task-fresh'])
    expect(result.rejected).toEqual([{ id: 'task-r', reason: 'SYNC_REPLAY_DETECTED' }])
    // The replayed item's row is untouched.
    expect(itemRows().find((row) => row.item_id === 'task-r')?.version).toBe(1)
  })

  it('rejects per item for signature and device failures while neighbours land', async () => {
    const result = await push([
      await buildItem({ id: 'ok-1', clock: { [DEVICE_A]: 1 } }),
      await buildItem({ id: 'bad-sig', clock: { [DEVICE_A]: 1 }, corruptSignature: true }),
      await buildItem({
        id: 'revoked-signer',
        clock: { [DEVICE_REVOKED]: 1 },
        signerDeviceId: DEVICE_REVOKED
      }),
      await buildItem({ id: 'ok-2', clock: { [DEVICE_A]: 1 } })
    ])

    expect(result.accepted).toEqual(['ok-1', 'ok-2'])
    expect(result.rejected).toEqual([
      { id: 'bad-sig', reason: ErrorCodes.SYNC_INVALID_SIGNATURE },
      { id: 'revoked-signer', reason: ErrorCodes.AUTH_DEVICE_REVOKED }
    ])
    // Cursor gaps from the rejected items are invisible: accepted rows are
    // still strictly monotonic and pullable.
    expect(itemRows().map((row) => row.item_id)).toEqual(['ok-1', 'ok-2'])
  })

  it('refuses an item that does not fit per item, writing nothing, instead of throwing', async () => {
    harness.close()
    harness = createSqliteD1()
    signingKeys.clear()
    await seed(10)

    const result = await push([await buildItem({ id: 'too-big', clock: { [DEVICE_A]: 1 } })])

    expect(result.accepted).toEqual([])
    expect(result.rejected).toEqual([{ id: 'too-big', reason: ErrorCodes.STORAGE_QUOTA_EXCEEDED }])
    expect(itemRows()).toEqual([])
    expect(storageUsed()).toBe(0)
  })

  // #2303: the old JSON-length pre-estimate answered the whole batch with a
  // request-level 413, so an account at quota could not push the deletes and
  // shrinking updates that are its way out. Stage 5 is the quota gate.
  it('at quota, refuses only growing items and commits deletes and shrinking updates', async () => {
    const big = await buildItem({ id: 'big', clock: { [DEVICE_A]: 1 }, data: 'x'.repeat(4000) })
    const doomed = await buildItem({
      id: 'doomed',
      clock: { [DEVICE_A]: 1 },
      data: 'y'.repeat(4000)
    })
    await push([big, doomed])
    const used = storageUsed()
    harness.raw
      .prepare('UPDATE sync_entitlements SET storage_limit = ? WHERE user_id = ?')
      .run(used, USER_ID)

    const grow = await buildItem({ id: 'grow', clock: { [DEVICE_A]: 1 }, data: 'new-bytes' })
    const shrink = await buildItem({ id: 'big', clock: { [DEVICE_A]: 2 }, data: 'tiny' })
    const remove = await buildItem({
      id: 'doomed',
      operation: 'delete',
      clock: { [DEVICE_A]: 2 },
      deletedAt: now(),
      data: 'gone'
    })
    const result = await push([grow, shrink, remove])

    expect(result.accepted).toEqual(['big', 'doomed'])
    expect(result.rejected).toEqual([{ id: 'grow', reason: ErrorCodes.STORAGE_QUOTA_EXCEEDED }])
    expect(itemRows().map((row) => row.item_id)).toEqual(['big', 'doomed'])
    expect(storageUsed()).toBe(payloadBytes(shrink) + payloadBytes(remove))
  })

  // #2303: splitIntoWaves stays. Protocol §5.5 acks per id, so rejecting one
  // occurrence of a duplicate id would put the same id in accepted[] and
  // rejected[] and the client could not tell which verdict is whose.
  it('replaces a same-batch duplicate identity serially: version 2, latest bytes, old blob gone', async () => {
    const v1 = await buildItem({ id: 'dup-1', clock: { [DEVICE_A]: 1 }, data: 'dup-v1' })
    const v2 = await buildItem({ id: 'dup-1', clock: { [DEVICE_A]: 2 }, data: 'dup-v2-longer' })

    const result = await push([v1, v2])

    expect(result.accepted).toEqual(['dup-1', 'dup-1'])
    expect(result.outcomes.map((outcome) => outcome.serverCursor)).toEqual([1, 2])

    const rows = itemRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].version).toBe(2)
    expect(rows[0].size_bytes).toBe(payloadBytes(v2))
    // The final row's blob holds exactly the bytes the final signature covers.
    const blob = await storage.get(rows[0].blob_key as string)
    expect(Buffer.from(await blob!.arrayBuffer()).toString()).toBe(serializePayload(v2))
    // The replaced wave-1 blob was cleaned up: v1's content-addressed object
    // is gone while v2's remains.
    const v1Hash = await computeContentHash({
      dataNonce: v1.dataNonce,
      encryptedData: v1.encryptedData,
      encryptedKey: v1.encryptedKey,
      keyNonce: v1.keyNonce
    })
    const v1BlobKey = generateItemBlobKey(USER_ID, 'task', 'dup-1', 'default', v1Hash)
    expect(await storage.get(v1BlobKey)).toBeNull()
    expect(rows[0].blob_key).not.toBe(v1BlobKey)
    // Storage accounting settled on the final payload only.
    expect(storageUsed()).toBe(payloadBytes(v2))
  })

  it('shrinks storage accounting when a smaller payload replaces a larger one', async () => {
    const big = await buildItem({ id: 'shrink-1', clock: { [DEVICE_A]: 1 }, data: 'x'.repeat(500) })
    await push([big])
    expect(storageUsed()).toBe(payloadBytes(big))

    const small = await buildItem({ id: 'shrink-1', clock: { [DEVICE_A]: 2 }, data: 'tiny' })
    await push([small])
    expect(storageUsed()).toBe(payloadBytes(small))
  })
})

describe('CRDT storeUpdates batching', () => {
  const updateBytes = (value: string): ArrayBuffer => {
    const encoded = new TextEncoder().encode(value)
    const copy = new Uint8Array(encoded.byteLength)
    copy.set(encoded)
    return copy.buffer
  }

  it('assigns gapless increasing sequence numbers within one batched call', async () => {
    const sequences = await storeUpdates(
      harness.db,
      USER_ID,
      'default',
      'note_1',
      DEVICE_A,
      ['u1', 'u2', 'u3', 'u4', 'u5'].map(updateBytes)
    )

    expect(sequences).toEqual([1, 2, 3, 4, 5])
    expect(storageUsed()).toBe(10)

    const pulled = await getUpdates(harness.db, USER_ID, 'default', 'note_1', 0, 10)
    expect(pulled.updates.map((update) => update.sequence_num)).toEqual([1, 2, 3, 4, 5])
  })

  it('keeps sequencing continuous across snapshots and a second device', async () => {
    await storeUpdates(harness.db, USER_ID, 'default', 'note_2', DEVICE_A, [
      updateBytes('a1'),
      updateBytes('a2')
    ])
    await storeSnapshot(
      harness.db,
      storage,
      USER_ID,
      'default',
      'note_2',
      DEVICE_A,
      updateBytes('snapshot')
    )

    const later = await storeUpdates(harness.db, USER_ID, 'default', 'note_2', DEVICE_B, [
      updateBytes('b1'),
      updateBytes('b2')
    ])
    expect(later).toEqual([3, 4])

    const snapshot = await getSnapshot(harness.db, storage, USER_ID, 'default', 'note_2')
    expect(snapshot?.sequenceNum).toBe(2)
  })

  it('handles a maximum-size 100-update push in one call', async () => {
    const sequences = await storeUpdates(
      harness.db,
      USER_ID,
      'default',
      'note_3',
      DEVICE_A,
      Array.from({ length: 100 }, (_, i) => updateBytes(`u${i}`))
    )

    expect(sequences).toEqual(Array.from({ length: 100 }, (_, i) => i + 1))
  })
})

// #2280: the join key and the commit time of the end-to-end sync trace, read
// back through the change feed against the real migration ledger.
describe('change feed trace fields', () => {
  it('returns each live ref with its server cursor and the ms commit time of its push', async () => {
    const before = Date.now()
    const result = await push([
      await buildItem({ id: 'task-t1', clock: { [DEVICE_A]: 1 } }),
      await buildItem({ id: 'task-t2', clock: { [DEVICE_A]: 1 } })
    ])
    const after = Date.now()

    const changes = await getChanges(harness.db, USER_ID, 0)

    expect(changes.items.map((item) => item.serverCursor)).toEqual(
      result.outcomes.map((outcome) => outcome.serverCursor)
    )
    for (const item of changes.items) {
      expect(item.committedAtMs).toBeGreaterThanOrEqual(before)
      expect(item.committedAtMs).toBeLessThanOrEqual(after)
    }
  })

  it('rewrites the commit time when the row is written again', async () => {
    await push([await buildItem({ id: 'task-t3', clock: { [DEVICE_A]: 1 } })])
    harness.raw
      .prepare('UPDATE sync_items SET committed_at_ms = 1 WHERE item_id = ?')
      .run('task-t3')

    await push([await buildItem({ id: 'task-t3', clock: { [DEVICE_A]: 2 }, data: 'v2' })])

    const [ref] = (await getChanges(harness.db, USER_ID, 0)).items
    expect(ref.committedAtMs).toBeGreaterThan(1)
  })

  it('omits committedAtMs for a row written before the column existed', async () => {
    await push([await buildItem({ id: 'task-legacy', clock: { [DEVICE_A]: 1 } })])
    harness.raw.prepare('UPDATE sync_items SET committed_at_ms = NULL').run()

    const [ref] = (await getChanges(harness.db, USER_ID, 0)).items

    expect(ref).not.toHaveProperty('committedAtMs')
    expect(ref.serverCursor).toBe(1)
  })
})

describe('batch Ed25519 verification key caching and security invariants', () => {
  it('imports each unique signer CryptoKey once per push request across a 20-item single-signer batch and duplicate-id waves', async () => {
    const importSpy = vi.spyOn(crypto.subtle, 'importKey')
    try {
      const items = await Promise.all([
        ...Array.from({ length: 19 }, (_, i) =>
          buildItem({ id: `single-${i}`, clock: { [DEVICE_A]: 1 } })
        ),
        // Second occurrence of single-0 forces a 2nd wave within the same push request
        buildItem({ id: 'single-0', clock: { [DEVICE_A]: 2 }, data: 'single-0-v2' })
      ])

      const result = await push(items)
      expect(result.rejected).toEqual([])
      expect(result.accepted).toHaveLength(20)
      expect(importSpy).toHaveBeenCalledTimes(1)
    } finally {
      importSpy.mockRestore()
    }
  })

  it('verifies mixed signers independently without cross-contaminating cached keys', async () => {
    const importSpy = vi.spyOn(crypto.subtle, 'importKey')
    try {
      // Build an item claiming DEVICE_A as signer, but signed with DEVICE_B's private key
      const spoofed = await buildItem({
        id: 'spoofed',
        clock: { [DEVICE_A]: 1 },
        signerDeviceId: DEVICE_B
      })
      const forgedAsA: PushItemInput = { ...spoofed, signerDeviceId: DEVICE_A }

      const items = [
        await buildItem({ id: 'a-1', clock: { [DEVICE_A]: 1 }, signerDeviceId: DEVICE_A }),
        await buildItem({ id: 'b-1', clock: { [DEVICE_B]: 1 }, signerDeviceId: DEVICE_B }),
        forgedAsA,
        await buildItem({ id: 'a-2', clock: { [DEVICE_A]: 1 }, signerDeviceId: DEVICE_A }),
        await buildItem({ id: 'b-2', clock: { [DEVICE_B]: 1 }, signerDeviceId: DEVICE_B })
      ]

      const result = await push(items)
      expect(result.accepted).toEqual(['a-1', 'b-1', 'a-2', 'b-2'])
      expect(result.rejected).toEqual([
        { id: 'spoofed', reason: ErrorCodes.SYNC_INVALID_SIGNATURE }
      ])
      expect(importSpy).toHaveBeenCalledTimes(2)
    } finally {
      importSpy.mockRestore()
    }
  })

  it('isolates an invalid-length stored public key and unknown signer from valid signers in the same batch', async () => {
    const badKeyDevice = 'device-bad-key'
    harness.raw
      .prepare(
        `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, revoked_at, created_at, updated_at)
         VALUES (?, ?, ?, 'desktop', '1.0.0', ?, NULL, ?, ?)`
      )
      .run(badKeyDevice, USER_ID, badKeyDevice, b64(16, 0x33), now(), now())

    const badKeyItem1: PushItemInput = {
      ...(await buildItem({ id: 'bad-key-1', clock: { [badKeyDevice]: 1 } })),
      signerDeviceId: badKeyDevice
    }
    const badKeyItem2: PushItemInput = {
      ...(await buildItem({ id: 'bad-key-2', clock: { [badKeyDevice]: 1 } })),
      signerDeviceId: badKeyDevice
    }
    const unknownSignerItem: PushItemInput = {
      ...(await buildItem({ id: 'unknown-1', clock: { ghost: 1 } })),
      signerDeviceId: 'device-does-not-exist'
    }

    const result = await push([
      await buildItem({ id: 'valid-1', clock: { [DEVICE_A]: 1 } }),
      badKeyItem1,
      badKeyItem2,
      unknownSignerItem,
      await buildItem({ id: 'valid-2', clock: { [DEVICE_A]: 1 } })
    ])

    expect(result.accepted).toEqual(['valid-1', 'valid-2'])
    expect(result.rejected).toEqual([
      { id: 'bad-key-1', reason: ErrorCodes.VALIDATION_ERROR },
      { id: 'bad-key-2', reason: ErrorCodes.VALIDATION_ERROR },
      { id: 'unknown-1', reason: ErrorCodes.AUTH_DEVICE_NOT_FOUND }
    ])
  })

  it('never caches signer keys across requests: revoking or rotating a device key takes effect on the very next push', async () => {
    // Request 1 succeeds and populates request-local key cache for DEVICE_A
    const first = await push([await buildItem({ id: 'before-revoke', clock: { [DEVICE_A]: 1 } })])
    expect(first.accepted).toEqual(['before-revoke'])

    // Rotate DEVICE_A's stored public key in D1; next push signed with the old key must fail immediately
    const rotated = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
      'sign',
      'verify'
    ])) as CryptoKeyPair
    harness.raw
      .prepare('UPDATE devices SET auth_public_key = ? WHERE id = ?')
      .run(await exportRawPublicKey(rotated.publicKey), DEVICE_A)

    const afterRotate = await push([
      await buildItem({ id: 'stale-key-item', clock: { [DEVICE_A]: 1 } })
    ])
    expect(afterRotate.accepted).toEqual([])
    expect(afterRotate.rejected).toEqual([
      { id: 'stale-key-item', reason: ErrorCodes.SYNC_INVALID_SIGNATURE }
    ])

    // Revoke DEVICE_B after a successful push; next push must fail immediately with AUTH_DEVICE_REVOKED
    const bFirst = await push(
      [
        await buildItem({
          id: 'b-before-revoke',
          clock: { [DEVICE_B]: 1 },
          signerDeviceId: DEVICE_B
        })
      ],
      DEVICE_B
    )
    expect(bFirst.accepted).toEqual(['b-before-revoke'])

    harness.raw.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(now(), DEVICE_B)

    const bAfterRevoke = await push(
      [
        await buildItem({
          id: 'b-after-revoke',
          clock: { [DEVICE_B]: 1 },
          signerDeviceId: DEVICE_B
        })
      ],
      DEVICE_B
    )
    expect(bAfterRevoke.accepted).toEqual([])
    expect(bAfterRevoke.rejected).toEqual([
      { id: 'b-after-revoke', reason: ErrorCodes.AUTH_DEVICE_REVOKED }
    ])
  })
})
