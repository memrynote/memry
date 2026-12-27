import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryR2, createSqliteD1, type SqliteD1 } from './d1-sqlite'
import { createMemoryQueue, runBackfillTick } from './pack-queue-memory'
import { encodeSignaturePayload } from '../lib/cbor'
import { storeUpdatesWithCursor } from '../services/crdt'
import { storeSnapshot } from '../services/crdt-snapshot-write'
import { runBackfillMessage, runPackBackfill } from '../services/pack-backfill'
import { packKindReset } from '../services/pack-replaced-objects'
import { PACK_MIN_FILL_ROWS, PACK_SETTLE_SECONDS } from '../services/pack-sizing'
import { processRecordPushBatch } from '../services/sync'

const START_MS = Date.UTC(2026, 11, 1, 12, 0, 0)

interface QueryCapture {
  db: D1Database
  sqls: string[]
  reset(): void
}

const wrapCaptureDb = (inner: D1Database): QueryCapture => {
  const sqls: string[] = []
  const meta = new WeakMap<D1PreparedStatement, string>()

  const wrap = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const proxy = {
      bind: (...args: unknown[]) => wrap(stmt.bind(...args), sql),
      first: async <T = unknown>(col?: string) => {
        sqls.push(sql)
        return col === undefined ? stmt.first<T>() : stmt.first<T>(col)
      },
      all: async <T = Record<string, unknown>>() => {
        sqls.push(sql)
        return stmt.all<T>()
      },
      run: async <T = Record<string, unknown>>() => {
        sqls.push(sql)
        return stmt.run<T>()
      },
      raw: async <T = unknown[]>(opts?: { columnNames?: boolean }) =>
        opts ? stmt.raw<T>(opts as { columnNames: true }) : stmt.raw<T>(),
      __inner: stmt
    } as unknown as D1PreparedStatement
    meta.set(proxy, sql)
    return proxy
  }

  const db = {
    prepare: (sql: string) => wrap(inner.prepare(sql), sql),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
      for (const s of stmts) {
        const sql = meta.get(s)
        if (sql) sqls.push(sql)
      }
      return inner.batch<T>(
        stmts.map((s) => (s as unknown as { __inner?: D1PreparedStatement }).__inner ?? s)
      )
    },
    exec: (sql: string) => inner.exec(sql)
  } as unknown as D1Database

  return {
    db,
    sqls,
    reset() {
      sqls.length = 0
    }
  }
}

let harness: SqliteD1
let storage: R2Bucket
let capture: QueryCapture
let signingKey: CryptoKey
let publicKeyB64: string

const nowSec = (): number => Math.floor(Date.now() / 1000)

const seedUserAndDevice = (userId: string, deviceId = `${userId}-dev`, vaultId = 'default') => {
  const ts = nowSec()
  harness.raw
    .prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
       VALUES (?, ? || '@example.com', 1, 'otp', 0, 0, ?, ?)
       ON CONFLICT (id) DO NOTHING`
    )
    .run(userId, userId, ts, ts)
  harness.raw
    .prepare(
      `INSERT INTO sync_entitlements (user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, updated_at)
       VALUES (?, 'pro', 'active', 'paddle', ?, ?, 10, 365, ?)
       ON CONFLICT (user_id) DO NOTHING`
    )
    .run(userId, 10 * 1024 * 1024 * 1024, 100 * 1024 * 1024, ts)
  harness.raw
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
       VALUES (?, ?, 'Desktop', 'macos', '1.0.0', ?, ?, ?)
       ON CONFLICT (id) DO NOTHING`
    )
    .run(deviceId, userId, publicKeyB64, ts, ts)
  harness.raw
    .prepare(
      `INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, vault_id) DO NOTHING`
    )
    .run(`${userId}-${vaultId}`, userId, vaultId, ts, ts)
}

const makeSignedPushItem = async (deviceId: string, id: string, tick: number) => {
  const item = {
    id,
    type: 'note' as const,
    operation: 'update' as const,
    encryptedKey: Buffer.alloc(48, 1).toString('base64'),
    keyNonce: Buffer.alloc(24, 2).toString('base64'),
    encryptedData: Buffer.alloc(64, 3).toString('base64'),
    dataNonce: Buffer.alloc(24, 4).toString('base64'),
    signerDeviceId: deviceId,
    clock: { [deviceId]: tick }
  }
  const payload = encodeSignaturePayload(
    {
      id: item.id,
      type: item.type,
      operation: item.operation,
      cryptoVersion: 1,
      encryptedKey: item.encryptedKey,
      keyNonce: item.keyNonce,
      encryptedData: item.encryptedData,
      dataNonce: item.dataNonce,
      metadata: { clock: item.clock }
    },
    'SYNC_ITEM'
  )
  const sig = await crypto.subtle.sign('Ed25519', signingKey, payload)
  return { ...item, signature: Buffer.from(sig).toString('base64') }
}

const dirtyRows = () =>
  harness.raw
    .prepare(
      'SELECT user_id, vault_id, item_kind, ready_at, dirty_seq FROM pack_backfill_dirty ORDER BY user_id, vault_id, item_kind'
    )
    .all() as Array<{
    user_id: string
    vault_id: string
    item_kind: string
    ready_at: number
    dirty_seq: number
  }>

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START_MS)
  harness = createSqliteD1()
  storage = createMemoryR2()
  capture = wrapCaptureDb(harness.db)

  const keyPair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify'
  ])) as CryptoKeyPair
  signingKey = keyPair.privateKey
  publicKeyB64 = Buffer.from(
    await (crypto.subtle.exportKey as (format: string, key: CryptoKey) => Promise<ArrayBuffer>)(
      'raw',
      keyPair.publicKey
    )
  ).toString('base64')
})

afterEach(() => {
  harness.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('pack_backfill dirty-vault tracking (migration 0033)', () => {
  it('bootstraps pre-migration vaults once, drains them, and runs steady-state ticks with zero global table scans', async () => {
    seedUserAndDevice('u-pre-1')
    seedUserAndDevice('u-pre-2')

    // Pre-existing snapshot rows written before migration 0033 (no dirty rows yet).
    const oldTs = nowSec() - PACK_SETTLE_SECONDS - 60
    for (const userId of ['u-pre-1', 'u-pre-2']) {
      const blobKey = `${userId}/vaults/default/crdt/note-1/snapshot`
      await storage.put(blobKey, new Uint8Array(64).fill(7).buffer)
      harness.raw
        .prepare(
          `INSERT INTO crdt_snapshots (id, user_id, vault_id, note_id, blob_key, sequence_num, size_bytes, signer_device_id, created_at, revision)
           VALUES (?, ?, 'default', 'note-1', ?, 1, 64, 'dev', ?, 'rev-1')`
        )
        .run(`snap-${userId}`, userId, blobKey, oldTs)
    }
    expect(dirtyRows()).toHaveLength(0)

    // Tick 1: one-time bootstrap finds both pre-migration vaults and packs them.
    const firstTick = await runBackfillTick(harness.db, storage)
    expect(firstTick.enqueued).toBe(2)
    expect(dirtyRows()).toHaveLength(0)

    // Tick 2 (steady state): 0 dirty rows, 0 enqueued, and ZERO queries against
    // sync_items, crdt_updates, or crdt_snapshots.
    capture.reset()
    const queue = createMemoryQueue()
    const steady = await runPackBackfill(capture.db, storage, queue)
    expect(steady).toEqual({ enqueued: 0 })
    expect(
      capture.sqls.filter((sql) => /\b(sync_items|crdt_updates|crdt_snapshots)\b/.test(sql))
    ).toHaveLength(0)
  })

  it('stamps dirty scopes on record, snapshot, and update writes, defers unsettled tails, and wakes on settle or fill', async () => {
    seedUserAndDevice('u-live')
    // Complete bootstrap on an empty DB so only write hooks can populate dirty rows.
    await runBackfillTick(harness.db, storage)
    expect(dirtyRows()).toHaveLength(0)

    // 1. Fresh writes below PACK_MIN_FILL_ROWS stamp all three kinds dirty.
    const item = await makeSignedPushItem('u-live-dev', '550e8400-e29b-41d4-a716-446655440001', 1)
    const pushRes = await processRecordPushBatch(
      harness.db,
      storage,
      'u-live',
      'u-live-dev',
      [item],
      'default'
    )
    expect(pushRes.accepted).toEqual([item.id])
    await storeSnapshot(
      harness.db,
      storage,
      'u-live',
      'default',
      'note-1',
      'u-live-dev',
      new Uint8Array(64).fill(9).buffer
    )
    await storeUpdatesWithCursor(harness.db, 'u-live', 'default', 'note-1', 'u-live-dev', [
      new Uint8Array([1, 2, 3]).buffer
    ])

    expect(dirtyRows().map((r) => r.item_kind)).toEqual(['crdt_snapshot', 'crdt_update', 'record'])

    // 2. Tick while fresh (<24h, <256 rows): enqueues 0 and defers ready_at to +24h.
    const t0 = nowSec()
    expect((await runBackfillTick(harness.db, storage)).enqueued).toBe(0)
    expect(dirtyRows().every((r) => r.ready_at >= t0 + PACK_SETTLE_SECONDS)).toBe(true)

    // 3. Intermediate tick before 24h: skips deferred rows without reading source tables.
    vi.setSystemTime(START_MS + 6 * 60 * 60 * 1000)
    capture.reset()
    expect(await runPackBackfill(capture.db, storage, createMemoryQueue())).toEqual({ enqueued: 0 })
    expect(
      capture.sqls.filter((sql) => /\b(sync_items|crdt_updates|crdt_snapshots)\b/.test(sql))
    ).toHaveLength(0)

    // 4. Pushing >= PACK_MIN_FILL_ROWS updates resets ready_at = 0 immediately.
    const updates = Array.from(
      { length: PACK_MIN_FILL_ROWS },
      (_, i) => new Uint8Array([i % 256, Math.floor(i / 256), 7]).buffer
    )
    for (let i = 0; i < updates.length; i += 64) {
      await storeUpdatesWithCursor(
        harness.db,
        'u-live',
        'default',
        `note-fill-${i}`,
        'u-live-dev',
        updates.slice(i, i + 64)
      )
    }
    const updDirty = dirtyRows().find((r) => r.item_kind === 'crdt_update')
    expect(updDirty?.ready_at).toBe(0)
    expect((await runBackfillTick(harness.db, storage)).enqueued).toBe(1)

    // 5. After PACK_SETTLE_SECONDS elapses, deferred record & snapshot become ready and drain cleanly.
    vi.setSystemTime(START_MS + (PACK_SETTLE_SECONDS + 10) * 1000)
    expect((await runBackfillTick(harness.db, storage)).enqueued).toBe(2)
    expect(dirtyRows()).toHaveLength(0)
  })

  it('preserves a concurrent write via dirty_seq CAS when a write lands during a backfill message', async () => {
    seedUserAndDevice('u-race')
    await runBackfillTick(harness.db, storage)

    await storeSnapshot(
      harness.db,
      storage,
      'u-race',
      'default',
      'note-1',
      'u-race-dev',
      new Uint8Array(64).fill(5).buffer
    )
    vi.setSystemTime(START_MS + (PACK_SETTLE_SECONDS + 10) * 1000)

    // Inject a concurrent snapshot write right before compactOneRange finishes its
    // second call (not_ready), bumping dirty_seq while runBackfillMessage holds
    // the older dirty_seq.
    let injected = false
    const origPrepare = harness.db.prepare.bind(harness.db)
    const racingDb = {
      batch: harness.db.batch.bind(harness.db),
      exec: harness.db.exec.bind(harness.db),
      prepare: (sql: string) => {
        if (!injected && sql.includes('DELETE FROM pack_backfill_dirty')) {
          injected = true
          harness.raw
            .prepare(
              `UPDATE pack_backfill_dirty SET ready_at = 0, dirty_seq = dirty_seq + 1
               WHERE user_id = 'u-race' AND vault_id = 'default' AND item_kind = 'crdt_snapshot'`
            )
            .run()
        }
        return origPrepare(sql)
      }
    } as unknown as D1Database

    const result = await runBackfillMessage(
      racingDb,
      storage,
      createMemoryQueue(),
      { userId: 'u-race', vaultId: 'default' },
      { kind: 'crdt_snapshot', hop: 0 }
    )
    expect(result.drained).toBe(true)
    expect(injected).toBe(true)
    // Because dirty_seq moved concurrently, the dirty row MUST remain for the next tick.
    expect(dirtyRows()).toHaveLength(1)
    expect(dirtyRows()[0]).toMatchObject({
      user_id: 'u-race',
      item_kind: 'crdt_snapshot',
      ready_at: 0
    })
  })

  it('re-marks a kind dirty when packKindReset drops listed packs', async () => {
    seedUserAndDevice('u-reset')
    await runBackfillTick(harness.db, storage)
    expect(dirtyRows()).toHaveLength(0)

    await harness.db.batch(
      packKindReset(harness.db, { userId: 'u-reset', vaultId: 'default' }, 'record', {
        sql: '1',
        bind: []
      })
    )
    expect(dirtyRows()).toHaveLength(1)
    expect(dirtyRows()[0]).toMatchObject({
      user_id: 'u-reset',
      vault_id: 'default',
      item_kind: 'record',
      ready_at: 0
    })
  })
})
