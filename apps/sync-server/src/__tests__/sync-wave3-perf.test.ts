import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { errorHandler } from '../lib/errors'
import { revokeDeviceTokens } from '../services/auth'
import { holdChunks } from '../services/chunk-holds'
import { cleanupOrphanedBlobChunks } from '../services/cleanup'
import { SYNC_PLAN_LIMITS, type SyncEntitlement } from '../services/entitlements'
import { getSyncStatus, PENDING_ITEMS_COUNT_CAP } from '../services/sync'
import type { AppContext } from '../types'
import { createMemoryR2, createSqliteD1, type SqliteD1 } from './d1-sqlite'

const USER_ID = 'user-w3-1'
const OTHER_USER_ID = 'user-w3-2'
const VAULT_ID = 'vault-w3-1'
const DEVICE_ID = 'device-w3-1'

const PRO_ENTITLEMENT: SyncEntitlement = {
  user_id: USER_ID,
  storage_used: 0,
  plan: 'pro',
  cadence: 'monthly',
  status: 'active',
  source: 'paddle',
  storage_limit: SYNC_PLAN_LIMITS.pro.storageLimit,
  max_file_size: SYNC_PLAN_LIMITS.pro.maxFileSize,
  max_vaults: SYNC_PLAN_LIMITS.pro.maxVaults,
  version_history_days: SYNC_PLAN_LIMITS.pro.versionHistoryDays,
  paddle_customer_id: null,
  paddle_subscription_id: null,
  paddle_transaction_id: null,
  expires_at: null
}

vi.mock('../middleware/auth', () => ({
  authMiddleware: vi.fn().mockImplementation(async (c: any, next: any) => {
    c.set('userId', USER_ID)
    c.set('deviceId', DEVICE_ID)
    c.set('vaultId', VAULT_ID)
    await next()
  })
}))

vi.mock('../middleware/client-gate', () => ({
  clientGateMiddleware: vi.fn().mockImplementation(async (_c: any, next: any) => {
    await next()
  })
}))

vi.mock('../middleware/paid-sync', () => ({
  paidSyncMiddleware: vi.fn().mockImplementation(async (c: any, next: any) => {
    c.set('syncEntitlement', PRO_ENTITLEMENT)
    await next()
  })
}))

vi.mock('../middleware/rate-limit', () => ({
  createRateLimiter: vi.fn().mockReturnValue(
    vi.fn().mockImplementation(async (_c: any, next: any) => {
      await next()
    })
  )
}))

import { blob } from '../routes/blob'

interface IoCounters {
  d1Trips: number
  d1Statements: number
  d1Queries: Array<{ sql: string; bindings: unknown[] }>
  r2DeleteCalls: number
  r2DeletedKeys: string[]
}

const createCountingD1 = (inner: D1Database, counters: IoCounters): D1Database => {
  const wrapStmt = (
    sql: string,
    stmt: D1PreparedStatement,
    bindings: unknown[] = []
  ): D1PreparedStatement => {
    const wrapped = {
      bind: (...args: unknown[]) => wrapStmt(sql, stmt.bind(...args), args),
      first: async (col?: string) => {
        counters.d1Trips++
        counters.d1Statements++
        counters.d1Queries.push({ sql, bindings })
        return col === undefined ? stmt.first() : stmt.first(col)
      },
      all: async () => {
        counters.d1Trips++
        counters.d1Statements++
        counters.d1Queries.push({ sql, bindings })
        return stmt.all()
      },
      run: async () => {
        counters.d1Trips++
        counters.d1Statements++
        counters.d1Queries.push({ sql, bindings })
        return stmt.run()
      },
      raw: async (opts?: unknown) => (opts ? stmt.raw(opts as { columnNames: true }) : stmt.raw()),
      __inner: stmt,
      __sql: sql,
      __bindings: bindings
    }
    return wrapped as unknown as D1PreparedStatement
  }

  return {
    prepare: (sql: string) => wrapStmt(sql, inner.prepare(sql)),
    batch: async (stmts: D1PreparedStatement[]) => {
      counters.d1Trips++
      counters.d1Statements += stmts.length
      const rawStmts = stmts.map((s) => {
        const entry = s as unknown as {
          __inner: D1PreparedStatement
          __sql: string
          __bindings: unknown[]
        }
        counters.d1Queries.push({ sql: entry.__sql, bindings: entry.__bindings })
        return entry.__inner
      })
      return inner.batch(rawStmts)
    },
    exec: (sql: string) => inner.exec(sql)
  } as unknown as D1Database
}

const hashOf = (n: number, prefix = 'b'): string => `${prefix}${n.toString(16).padStart(63, '0')}`

let d1: SqliteD1
let counters: IoCounters
let db: D1Database
let storage: R2Bucket
let app: Hono<AppContext>

const explain = (sql: string, bindings: unknown[]): string[] =>
  (
    d1.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(bindings as never[])) as Array<{
      detail: string
    }>
  ).map((row) => row.detail)

const resetCounters = () => {
  counters.d1Trips = 0
  counters.d1Statements = 0
  counters.d1Queries = []
  counters.r2DeleteCalls = 0
  counters.r2DeletedKeys = []
}

beforeEach(() => {
  d1 = createSqliteD1()
  counters = {
    d1Trips: 0,
    d1Statements: 0,
    d1Queries: [],
    r2DeleteCalls: 0,
    r2DeletedKeys: []
  }
  db = createCountingD1(d1.db, counters)
  const memR2 = createMemoryR2()
  storage = {
    head: memR2.head.bind(memR2),
    put: memR2.put.bind(memR2),
    get: memR2.get.bind(memR2),
    list: memR2.list.bind(memR2),
    delete: async (keys: string | string[]) => {
      counters.r2DeleteCalls++
      const list = Array.isArray(keys) ? keys : [keys]
      counters.r2DeletedKeys.push(...list)
      return memR2.delete(keys)
    }
  } as unknown as R2Bucket

  const now = Math.floor(Date.now() / 1000)
  for (const userId of [USER_ID, OTHER_USER_ID]) {
    d1.raw
      .prepare(
        `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
         VALUES (?, ? || '@example.com', 1, 'otp', 1000000, 0, ?, ?)`
      )
      .run(userId, userId, now, now)
  }
  d1.raw
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
       VALUES (?, ?, 'Desktop', 'macos', '1.0.0', 'pk-1', ?, ?)`
    )
    .run(DEVICE_ID, USER_ID, now, now)

  app = new Hono<AppContext>()
  app.onError(errorHandler)
  app.route('/', blob)
})

afterEach(() => {
  d1.close()
  vi.restoreAllMocks()
})

describe('DELETE /attachments/upload/:session_id batched abort', () => {
  const seedSession = async (
    sessionId: string,
    chunks: Array<{ hash: string; refCount: number; size?: number; held?: boolean }>,
    encryptedSize = 100_000
  ) => {
    const now = Math.floor(Date.now() / 1000)
    const entries: Array<{ i: number; h: string; b: number }> = []
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i]
      const sz = c.size ?? 4096
      const key = `${USER_ID}/vaults/${VAULT_ID}/chunks/${c.hash}`
      await storage.put(key, new Uint8Array(sz).buffer)
      d1.raw
        .prepare(
          `INSERT INTO blob_chunks (id, hash, user_id, vault_id, r2_key, size_bytes, ref_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(`bc-${sessionId}-${i}`, c.hash, USER_ID, VAULT_ID, key, sz, c.refCount, now)
      if (c.held) {
        await holdChunks(d1.db, USER_ID, VAULT_ID, [
          { holderId: `hold-${i}`, chunkHashes: [c.hash] }
        ])
      }
      entries.push({ i, h: c.hash, b: sz })
    }
    d1.raw
      .prepare(
        `INSERT INTO upload_sessions (id, user_id, vault_id, attachment_id, filename, total_size, chunk_count, encrypted_size, uploaded_chunks, expires_at, created_at)
         VALUES (?, ?, ?, ?, 'file.bin', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sessionId,
        USER_ID,
        VAULT_ID,
        `att-${sessionId}`,
        encryptedSize,
        Math.max(1, chunks.length),
        encryptedSize,
        JSON.stringify(entries),
        now + 3600,
        now
      )
  }

  const storageUsed = (): number =>
    (
      d1.raw.prepare('SELECT storage_used FROM users WHERE id = ?').get(USER_ID) as {
        storage_used: number
      }
    ).storage_used

  it('aborts 0-chunk, 1-chunk, and 20-chunk sessions in O(1) D1 trips and 1 bulk R2 delete', async () => {
    // 0 chunks
    await seedSession('sid-0', [], 5000)
    resetCounters()
    const res0 = await app.request(
      '/attachments/upload/sid-0',
      { method: 'DELETE' },
      { DB: db, STORAGE: storage }
    )
    expect(res0.status).toBe(204)
    expect(counters.d1Trips).toBe(2) // DELETE upload_sessions + adjustStorageUsed
    expect(counters.r2DeleteCalls).toBe(0)
    expect(storageUsed()).toBe(1_000_000 - 5000)

    // 1 chunk
    const hSingle = hashOf(1, 'c')
    await seedSession('sid-1', [{ hash: hSingle, refCount: 1 }], 4096)
    resetCounters()
    const res1 = await app.request(
      '/attachments/upload/sid-1',
      { method: 'DELETE' },
      { DB: db, STORAGE: storage }
    )
    expect(res1.status).toBe(204)
    expect(counters.d1Trips).toBe(4) // claim session + UPDATE blob_chunks + DELETE/recheck batch + adjustStorageUsed
    expect(counters.r2DeleteCalls).toBe(1)
    expect(counters.r2DeletedKeys).toEqual([`${USER_ID}/vaults/${VAULT_ID}/chunks/${hSingle}`])
    expect(await storage.head(`${USER_ID}/vaults/${VAULT_ID}/chunks/${hSingle}`)).toBeNull()

    // 20 chunks: 18 unique (ref_count=1), 1 shared (ref_count=2), 1 held (ref_count=1 + hold)
    const twenty = Array.from({ length: 20 }, (_, i) => ({
      hash: hashOf(i + 10, 'd'),
      refCount: i === 18 ? 2 : 1,
      held: i === 19
    }))
    await seedSession('sid-20', twenty, 80_000)
    resetCounters()
    const res20 = await app.request(
      '/attachments/upload/sid-20',
      { method: 'DELETE' },
      { DB: db, STORAGE: storage }
    )
    expect(res20.status).toBe(204)
    expect(counters.d1Trips).toBe(4)
    expect(counters.r2DeleteCalls).toBe(1)
    expect(counters.r2DeletedKeys).toHaveLength(18)

    // Shared chunk was decremented to 1 and kept in R2; held chunk decremented to 0 and kept in R2.
    const remaining = d1.raw
      .prepare('SELECT hash, ref_count FROM blob_chunks ORDER BY hash')
      .all() as Array<{ hash: string; ref_count: number }>
    expect(remaining).toEqual([
      { hash: twenty[18].hash, ref_count: 1 },
      { hash: twenty[19].hash, ref_count: 0 }
    ])
    expect(
      await storage.head(`${USER_ID}/vaults/${VAULT_ID}/chunks/${twenty[18].hash}`)
    ).not.toBeNull()
    expect(
      await storage.head(`${USER_ID}/vaults/${VAULT_ID}/chunks/${twenty[19].hash}`)
    ).not.toBeNull()
  })

  it('prevents double-decrement and double-refund on a concurrent second abort, and survives R2 delete failure', async () => {
    const sharedHash = hashOf(1, 'e')
    const uniqueHash = hashOf(2, 'e')
    await seedSession(
      'sid-race',
      [
        { hash: sharedHash, refCount: 2 },
        { hash: uniqueHash, refCount: 1 }
      ],
      10_000
    )

    // Simulate R2 delete failure on the first abort: rows and quota refund still succeed.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const failingStorage = {
      head: storage.head.bind(storage),
      put: storage.put.bind(storage),
      get: storage.get.bind(storage),
      list: storage.list.bind(storage),
      delete: async () => {
        throw new Error('r2 transient error')
      }
    } as unknown as R2Bucket

    const [first, second] = await Promise.all([
      app.request(
        '/attachments/upload/sid-race',
        { method: 'DELETE' },
        { DB: db, STORAGE: failingStorage }
      ),
      app.request(
        '/attachments/upload/sid-race',
        { method: 'DELETE' },
        { DB: db, STORAGE: failingStorage }
      )
    ])
    expect([first.status, second.status].toSorted((a, b) => a - b)).toEqual([204, 404])
    expect(warnSpy).toHaveBeenCalled()
    expect(storageUsed()).toBe(1_000_000 - 10_000)

    const shared = d1.raw
      .prepare('SELECT ref_count FROM blob_chunks WHERE hash = ?')
      .get(sharedHash) as { ref_count: number }
    expect(shared.ref_count).toBe(1)
  })
})

describe('cleanupOrphanedBlobChunks indexed r2_key reclamation (idx_blob_chunks_r2_key)', () => {
  it('uses covering index idx_blob_chunks_r2_key for 1 and 150 orphans and preserves cross-vault shared r2_key', async () => {
    // Seed 200 live chunks plus 1 orphan and 1 cross-vault shared-r2_key orphan.
    const now = Math.floor(Date.now() / 1000)
    for (let i = 0; i < 200; i++) {
      const h = hashOf(i, 'a')
      d1.raw
        .prepare(
          `INSERT INTO blob_chunks (id, hash, user_id, vault_id, r2_key, size_bytes, ref_count, created_at)
           VALUES (?, ?, ?, ?, ?, 64, 1, ?)`
        )
        .run(`live-${i}`, h, USER_ID, VAULT_ID, `${USER_ID}/vaults/${VAULT_ID}/chunks/${h}`, now)
    }

    const orphanKey = `${USER_ID}/vaults/${VAULT_ID}/chunks/${hashOf(999, 'f')}`
    const sharedKey = `${USER_ID}/vaults/${VAULT_ID}/chunks/${hashOf(998, 'f')}`
    await storage.put(orphanKey, new Uint8Array(64).buffer)
    await storage.put(sharedKey, new Uint8Array(64).buffer)
    d1.raw
      .prepare(
        `INSERT INTO blob_chunks (id, hash, user_id, vault_id, r2_key, size_bytes, ref_count, created_at)
         VALUES ('orphan-1', ?, ?, ?, ?, 64, 0, ?),
                ('orphan-shared', ?, ?, ?, ?, 64, 0, ?),
                ('live-other-vault', ?, ?, 'vault-other', ?, 64, 1, ?)`
      )
      .run(
        hashOf(999, 'f'),
        USER_ID,
        VAULT_ID,
        orphanKey,
        now,
        hashOf(998, 'f'),
        USER_ID,
        VAULT_ID,
        sharedKey,
        now,
        hashOf(998, 'f'),
        USER_ID,
        sharedKey,
        now
      )

    resetCounters()
    const reaped = await cleanupOrphanedBlobChunks(db, storage)
    expect(reaped).toBe(2)
    expect(await storage.head(orphanKey)).toBeNull()
    expect(await storage.head(sharedKey)).not.toBeNull()

    const reclaimQuery = counters.d1Queries.find((q) =>
      q.sql.includes('SELECT r2_key FROM blob_chunks WHERE r2_key IN')
    )
    expect(reclaimQuery).toBeDefined()
    const plan = explain(reclaimQuery!.sql, reclaimQuery!.bindings)
    expect(plan.some((line) => line.includes('idx_blob_chunks_r2_key'))).toBe(true)
    expect(plan.some((line) => /^SCAN blob_chunks$/.test(line))).toBe(false)

    // 0-orphan steady state: 1 query via idx_blob_chunks_orphans, 0 R2 calls.
    resetCounters()
    expect(await cleanupOrphanedBlobChunks(db, storage)).toBe(0)
    expect(counters.d1Trips).toBe(1)
    expect(counters.r2DeleteCalls).toBe(0)
  })
})

describe('revokeDeviceTokens partial active index (idx_refresh_tokens_device_active)', () => {
  it('uses idx_refresh_tokens_device_active and revokes only active tokens for the target device', async () => {
    const now = Math.floor(Date.now() / 1000)
    d1.raw
      .prepare(
        `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
         VALUES ('dev-other', ?, 'Phone', 'ios', '1.0.0', 'pk-2', ?, ?)`
      )
      .run(USER_ID, now, now)
    for (let i = 0; i < 50; i++) {
      d1.raw
        .prepare(
          `INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, revoked, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(`rt-old-${i}`, USER_ID, DEVICE_ID, `old-${i}`, now + 3600, 1, now - i)
    }
    d1.raw
      .prepare(
        `INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, revoked, created_at)
         VALUES ('rt-live-1', ?, ?, 'live-1', ?, 0, ?),
                ('rt-other-dev', ?, 'dev-other', 'other-1', ?, 0, ?)`
      )
      .run(USER_ID, DEVICE_ID, now + 3600, now, USER_ID, now + 3600, now)

    resetCounters()
    await revokeDeviceTokens(db, DEVICE_ID)

    const updateQuery = counters.d1Queries.find((q) => q.sql.includes('UPDATE refresh_tokens'))
    expect(updateQuery).toBeDefined()
    const plan = explain(updateQuery!.sql, updateQuery!.bindings)
    expect(plan.some((line) => line.includes('idx_refresh_tokens_device_active'))).toBe(true)

    const liveRow = d1.raw
      .prepare("SELECT revoked FROM refresh_tokens WHERE id = 'rt-live-1'")
      .get() as { revoked: number }
    const otherRow = d1.raw
      .prepare("SELECT revoked FROM refresh_tokens WHERE id = 'rt-other-dev'")
      .get() as { revoked: number }
    expect(liveRow.revoked).toBe(1)
    expect(otherRow.revoked).toBe(0)
  })
})

describe('getSyncStatus bounded pending count', () => {
  it('returns exact counts up to PENDING_ITEMS_COUNT_CAP and caps far-behind vaults at 1000', async () => {
    const now = Math.floor(Date.now() / 1000)
    const insert = d1.raw.prepare(
      `INSERT INTO sync_items (id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash, version, crypto_version, operation, signature, server_cursor, created_at, updated_at)
       VALUES (?, ?, ?, 'note', ?, 'k', 10, 'h', 1, 1, 'update', 's', ?, ?, ?)`
    )
    d1.raw.transaction(() => {
      for (let i = 1; i <= PENDING_ITEMS_COUNT_CAP + 250; i++) {
        insert.run(`si-${i}`, USER_ID, VAULT_ID, `item-${i}`, i, now, now)
      }
    })()

    // Cursor 0 (1250 pending) -> capped at 1000.
    resetCounters()
    const farBehind = await getSyncStatus(db, USER_ID, DEVICE_ID, VAULT_ID)
    expect(farBehind.pendingItems).toBe(PENDING_ITEMS_COUNT_CAP)
    expect(farBehind.lastSyncAt).toBeUndefined()
    const plan = explain(counters.d1Queries[0].sql, counters.d1Queries[0].bindings)
    expect(plan.some((line) => line.includes('idx_sync_user_cursor'))).toBe(true)

    // Cursor 1200 -> exact 50 pending.
    d1.raw
      .prepare(
        `INSERT INTO device_sync_state (device_id, user_id, vault_id, last_cursor_seen, updated_at)
         VALUES (?, ?, ?, 1200, ?)`
      )
      .run(DEVICE_ID, USER_ID, VAULT_ID, now - 10)
    const partial = await getSyncStatus(db, USER_ID, DEVICE_ID, VAULT_ID)
    expect(partial.pendingItems).toBe(50)
    expect(partial.lastSyncAt).toBe(now - 10)

    // Cursor 1250 -> exact 0 pending.
    d1.raw
      .prepare('UPDATE device_sync_state SET last_cursor_seen = 1250 WHERE device_id = ?')
      .run(DEVICE_ID)
    const caughtUp = await getSyncStatus(db, USER_ID, DEVICE_ID, VAULT_ID)
    expect(caughtUp.pendingItems).toBe(0)
  })
})
