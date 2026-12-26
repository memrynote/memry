import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CRYPTO_VERSION } from '@memry/contracts/crypto'
import type { PushItemInput } from '@memry/contracts/sync-api'
import { encodeSignaturePayload } from '../lib/cbor'
import { getItem, listUserVaults, processRecordPushBatch, pullItems } from '../services/sync'
import { createMemoryR2, createSqliteD1, type SqliteD1 } from './d1-sqlite'

/**
 * Query-plan and batching regressions for sync_items lookups (migration 0030)
 * and listUserVaults against real SQLite provisioned by the real migrations.
 *
 * Each test captures the actual SQL emitted by the service and runs
 * EXPLAIN QUERY PLAN against the migrated SQLite schema so a plan regression
 * back to full-vault or cross-user scans fails deterministically without
 * wall-clock timing.
 */

const USER_A = 'user-lookup-a'
const USER_B = 'user-lookup-b'
const DEVICE_A = 'device-lookup-a'
const VAULT_MAIN = 'vault-main'
const VAULT_EMPTY = 'vault-empty'
const VAULT_SMALL = 'vault-small'

interface CapturedQuery {
  sql: string
  bindings: unknown[]
  via: 'all' | 'first' | 'batch'
}

interface SpyDb {
  db: D1Database
  queries: CapturedQuery[]
  batchCalls: number
  reset(): void
}

const wrapSpyDb = (inner: D1Database): SpyDb => {
  const queries: CapturedQuery[] = []
  let batchCalls = 0
  const stmtMeta = new WeakMap<D1PreparedStatement, { sql: string; bindings: unknown[] }>()

  const wrapStmt = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const meta = { sql, bindings: [] as unknown[] }
    stmtMeta.set(stmt, meta)

    const proxy = {
      bind: (...args: unknown[]) => {
        const bound = stmt.bind(...args)
        const boundMeta = { sql, bindings: args }
        stmtMeta.set(bound, boundMeta)
        const boundProxy = wrapBoundStmt(bound, boundMeta)
        stmtMeta.set(boundProxy, boundMeta)
        return boundProxy
      },
      first: async <T = unknown>(column?: string) => {
        queries.push({ sql, bindings: meta.bindings, via: 'first' })
        return column === undefined ? stmt.first<T>() : stmt.first<T>(column)
      },
      all: async <T = Record<string, unknown>>() => {
        queries.push({ sql, bindings: meta.bindings, via: 'all' })
        return stmt.all<T>()
      },
      run: async <T = Record<string, unknown>>() => stmt.run<T>(),
      raw: async <T = unknown[]>(options?: { columnNames?: boolean }) =>
        options ? stmt.raw<T>(options as { columnNames: true }) : stmt.raw<T>()
    } as unknown as D1PreparedStatement

    stmtMeta.set(proxy, meta)
    return proxy
  }

  const wrapBoundStmt = (
    bound: D1PreparedStatement,
    meta: { sql: string; bindings: unknown[] }
  ): D1PreparedStatement => {
    const proxy = {
      bind: (...args: unknown[]) => {
        const next = bound.bind(...args)
        const nextMeta = { sql: meta.sql, bindings: args }
        const nextProxy = wrapBoundStmt(next, nextMeta)
        stmtMeta.set(nextProxy, nextMeta)
        return nextProxy
      },
      first: async <T = unknown>(column?: string) => {
        queries.push({ sql: meta.sql, bindings: meta.bindings, via: 'first' })
        return column === undefined ? bound.first<T>() : bound.first<T>(column)
      },
      all: async <T = Record<string, unknown>>() => {
        queries.push({ sql: meta.sql, bindings: meta.bindings, via: 'all' })
        return bound.all<T>()
      },
      run: async <T = Record<string, unknown>>() => bound.run<T>(),
      raw: async <T = unknown[]>(options?: { columnNames?: boolean }) =>
        options ? bound.raw<T>(options as { columnNames: true }) : bound.raw<T>(),
      __inner: bound
    } as unknown as D1PreparedStatement
    return proxy
  }

  const unwrap = (stmt: D1PreparedStatement): D1PreparedStatement =>
    (stmt as unknown as { __inner?: D1PreparedStatement }).__inner ?? stmt

  const db = {
    prepare: (sql: string) => wrapStmt(inner.prepare(sql), sql),
    batch: async <T = unknown>(statements: D1PreparedStatement[]) => {
      batchCalls += 1
      for (const stmt of statements) {
        const meta = stmtMeta.get(stmt)
        if (meta) {
          queries.push({ sql: meta.sql, bindings: meta.bindings, via: 'batch' })
        }
      }
      return inner.batch<T>(statements.map(unwrap))
    },
    exec: (sql: string) => inner.exec(sql)
  } as unknown as D1Database

  return {
    db,
    queries,
    get batchCalls() {
      return batchCalls
    },
    reset() {
      queries.length = 0
      batchCalls = 0
    }
  }
}

const now = () => Math.floor(Date.now() / 1000)
const b64 = (length: number, fill: number) => Buffer.alloc(length, fill).toString('base64')

let harness: SqliteD1
let storage: R2Bucket
let spy: SpyDb
let signingKey: CryptoKey

const explain = (query: CapturedQuery): string[] =>
  (
    harness.raw.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).all(...query.bindings) as Array<{
      detail: string
    }>
  ).map((row) => row.detail)

const seedBase = async (): Promise<void> => {
  const ts = now()
  for (const [id, email] of [
    [USER_A, 'a@example.com'],
    [USER_B, 'b@example.com']
  ] as const) {
    harness.raw
      .prepare(
        `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
         VALUES (?, ?, 1, 'otp', 0, 0, ?, ?)`
      )
      .run(id, email, ts, ts)
    harness.raw
      .prepare(
        `INSERT INTO sync_entitlements (user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, updated_at)
         VALUES (?, 'plus', 'active', 'paddle', ?, ?, 10, 30, ?)`
      )
      .run(id, 10 * 1024 * 1024 * 1024, 100 * 1024 * 1024, ts)
    harness.raw
      .prepare(`INSERT INTO server_cursor_sequence (user_id, current_cursor) VALUES (?, 500)`)
      .run(id)
  }

  const keyPair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify'
  ])) as CryptoKeyPair
  signingKey = keyPair.privateKey
  const rawPub = Buffer.from(
    await (crypto.subtle.exportKey as (format: string, key: CryptoKey) => Promise<ArrayBuffer>)(
      'raw',
      keyPair.publicKey
    )
  ).toString('base64')

  harness.raw
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
       VALUES (?, ?, 'Desktop', 'macos', '1.0.0', ?, ?, ?)`
    )
    .run(DEVICE_A, USER_A, rawPub, ts, ts)

  for (const [id, userId, vaultId, createdAt] of [
    ['sv-a-main', USER_A, VAULT_MAIN, ts - 300],
    ['sv-a-small', USER_A, VAULT_SMALL, ts - 200],
    ['sv-a-empty', USER_A, VAULT_EMPTY, ts - 100],
    ['sv-b-main', USER_B, VAULT_MAIN, ts - 300]
  ] as const) {
    harness.raw
      .prepare(
        `INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(id, userId, vaultId, createdAt, ts)
  }
}

const seedItem = async (opts: {
  userId: string
  vaultId: string
  itemId: string
  type?: string
  cursor: number
  deletedAt?: number | null
  writeBlob?: boolean
}): Promise<void> => {
  const ts = now()
  const type = opts.type ?? 'task'
  const blobKey = `${opts.userId}/vaults/${opts.vaultId}/items-v3/${type}/${opts.itemId}`
  harness.raw
    .prepare(
      `INSERT INTO sync_items (
         id, user_id, vault_id, item_type, item_id, blob_key, size_bytes,
         content_hash, version, crypto_version, operation, clock, deleted_at,
         signer_device_id, signature, server_cursor, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 128, ?, 1, 1, 'update', '{"device-lookup-a":1}', ?, ?, 'sig', ?, ?, ?)`
    )
    .run(
      `row-${opts.userId}-${opts.vaultId}-${opts.itemId}`,
      opts.userId,
      opts.vaultId,
      type,
      opts.itemId,
      blobKey,
      `hash-${opts.itemId}`,
      opts.deletedAt ?? null,
      DEVICE_A,
      opts.cursor,
      ts,
      ts
    )

  if (opts.writeBlob) {
    const payload = JSON.stringify({
      encryptedKey: b64(48, 1),
      keyNonce: b64(24, 2),
      encryptedData: Buffer.from(`body-${opts.itemId}-${opts.cursor}`).toString('base64'),
      dataNonce: b64(24, 3)
    })
    await storage.put(blobKey, new TextEncoder().encode(payload))
  }
}

const signPushItem = async (id: string, tick: number): Promise<PushItemInput> => {
  const item: PushItemInput = {
    id,
    type: 'task',
    operation: 'create',
    encryptedKey: b64(48, 5),
    keyNonce: b64(24, 6),
    encryptedData: b64(64, 7),
    dataNonce: b64(24, 8),
    signerDeviceId: DEVICE_A,
    signature: '',
    clock: { [DEVICE_A]: tick }
  }
  const encoded = encodeSignaturePayload(
    {
      id: item.id,
      type: item.type,
      operation: item.operation,
      cryptoVersion: CRYPTO_VERSION,
      encryptedKey: item.encryptedKey,
      keyNonce: item.keyNonce,
      encryptedData: item.encryptedData,
      dataNonce: item.dataNonce,
      metadata: { clock: item.clock }
    },
    'SYNC_ITEM'
  )
  const sig = await crypto.subtle.sign('Ed25519', signingKey, encoded)
  item.signature = Buffer.from(sig).toString('base64')
  return item
}

beforeEach(async () => {
  harness = createSqliteD1()
  storage = createMemoryR2()
  spy = wrapSpyDb(harness.db)
  await seedBase()
})

afterEach(() => {
  harness.close()
})

describe('sync_items lookup index and listUserVaults query plans', () => {
  it('processRecordPushBatch Stage 3 seeks idx_sync_items_user_vault_item instead of scanning the vault', async () => {
    for (let i = 1; i <= 10; i++) {
      await seedItem({ userId: USER_A, vaultId: VAULT_MAIN, itemId: `existing-${i}`, cursor: i })
    }
    const pushInput = await signPushItem('new-push-item', 10)
    spy.reset()

    const result = await processRecordPushBatch(
      spy.db,
      storage,
      USER_A,
      DEVICE_A,
      [pushInput],
      VAULT_MAIN
    )

    expect(result.accepted).toEqual(['new-push-item'])
    const stage3Query = spy.queries.find(
      (q) => q.sql.includes('FROM sync_items') && q.sql.includes('item_id IN')
    )
    expect(stage3Query).toBeDefined()
    const plan = explain(stage3Query!)
    expect(plan).toEqual([
      'SEARCH sync_items USING INDEX idx_sync_items_user_vault_item (user_id=? AND vault_id=? AND item_id=?)'
    ])
  })

  it('pullItems batches chunked IN queries in one db.batch, uses idx_sync_items_user_vault_item, and preserves server_cursor order', async () => {
    const TOTAL = 120
    const seededIds: string[] = []
    for (let i = 1; i <= TOTAL; i++) {
      const id = `pull-item-${String(i).padStart(3, '0')}`
      seededIds.push(id)
      await seedItem({
        userId: USER_A,
        vaultId: VAULT_MAIN,
        itemId: id,
        type: i % 2 === 0 ? 'note' : 'task',
        cursor: i * 10,
        writeBlob: true
      })
    }
    // Excluded type and missing IDs must not affect ordering or break batching.
    await seedItem({
      userId: USER_A,
      vaultId: VAULT_MAIN,
      itemId: 'excluded-inbox',
      type: 'inbox',
      cursor: 5,
      writeBlob: true
    })

    // Reverse input order so JS sort is proven necessary for ascending server_cursor output.
    const requestedIds = [...seededIds.toReversed(), 'excluded-inbox', 'missing-item-1']
    spy.reset()

    const result = await pullItems(spy.db, storage, USER_A, requestedIds, VAULT_MAIN, [
      'note',
      'task'
    ])

    expect(result.items.map((item) => item.id)).toEqual(seededIds)
    // 122 IDs with 2 types -> BATCH_SIZE = 91 -> 2 statements executed in ONE db.batch().
    const pullQueries = spy.queries.filter((q) => q.sql.includes('FROM sync_items'))
    expect(pullQueries).toHaveLength(2)
    expect(pullQueries.every((q) => q.via === 'batch')).toBe(true)
    expect(spy.batchCalls).toBe(1)

    for (const q of pullQueries) {
      expect(q.sql).not.toContain('ORDER BY')
      const plan = explain(q)
      expect(plan).toEqual([
        'SEARCH sync_items USING INDEX idx_sync_items_user_vault_item (user_id=? AND vault_id=? AND item_id=?)'
      ])
    }
  })

  it('getItem seeks idx_sync_items_user_vault_item and returns the exact item', async () => {
    await seedItem({
      userId: USER_A,
      vaultId: VAULT_MAIN,
      itemId: 'single-item',
      type: 'note',
      cursor: 42,
      writeBlob: true
    })
    spy.reset()

    const item = await getItem(spy.db, storage, USER_A, 'single-item', VAULT_MAIN)

    expect(item.itemId).toBe('single-item')
    expect(item.type).toBe('note')
    expect(item.serverCursor).toBe(42)
    expect(Buffer.from(item.payload.encryptedData, 'base64').toString()).toBe('body-single-item-42')

    const getQuery = spy.queries.find((q) => q.sql.includes('FROM sync_items'))
    expect(getQuery).toBeDefined()
    expect(explain(getQuery!)).toEqual([
      'SEARCH sync_items USING INDEX idx_sync_items_user_vault_item (user_id=? AND vault_id=? AND item_id=?)'
    ])
  })

  it('listUserVaults scopes sync_items count to the caller via idx_sync_deleted and never scans all users', async () => {
    // USER_A: VAULT_MAIN has 5 live + 2 tombstones; VAULT_SMALL has 2 live; VAULT_EMPTY has 0.
    for (let i = 1; i <= 5; i++) {
      await seedItem({ userId: USER_A, vaultId: VAULT_MAIN, itemId: `a-main-${i}`, cursor: i })
    }
    for (let i = 1; i <= 2; i++) {
      await seedItem({
        userId: USER_A,
        vaultId: VAULT_MAIN,
        itemId: `a-dead-${i}`,
        cursor: 100 + i,
        deletedAt: now()
      })
      await seedItem({
        userId: USER_A,
        vaultId: VAULT_SMALL,
        itemId: `a-small-${i}`,
        cursor: 200 + i
      })
    }
    // USER_B: 50 items in VAULT_MAIN that must never be counted or scanned for USER_A.
    for (let i = 1; i <= 50; i++) {
      await seedItem({ userId: USER_B, vaultId: VAULT_MAIN, itemId: `b-main-${i}`, cursor: i })
    }
    spy.reset()

    const vaults = await listUserVaults(spy.db, USER_A)

    expect(vaults.map((v) => ({ vaultUuid: v.vaultUuid, itemCount: v.itemCount }))).toEqual([
      { vaultUuid: VAULT_MAIN, itemCount: 5 },
      { vaultUuid: VAULT_SMALL, itemCount: 2 },
      { vaultUuid: VAULT_EMPTY, itemCount: 0 }
    ])

    const vaultsQuery = spy.queries.find((q) => q.sql.includes('FROM sync_vaults'))
    expect(vaultsQuery).toBeDefined()
    const plan = explain(vaultsQuery!)
    expect(plan).toContain(
      'SEARCH si USING COVERING INDEX idx_sync_deleted (user_id=? AND vault_id=? AND deleted_at=?)'
    )
    expect(plan.some((line) => /\bSCAN sync_items\b/.test(line))).toBe(false)
    expect(plan.some((line) => /\bMATERIALIZE\b/.test(line))).toBe(false)
  })
})
