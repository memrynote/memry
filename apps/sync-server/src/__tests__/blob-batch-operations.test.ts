import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ErrorCodes, errorHandler } from '../lib/errors'
import { holdChunks } from '../services/chunk-holds'
import { SYNC_PLAN_LIMITS, type SyncEntitlement } from '../services/entitlements'
import { CHUNK_CRYPTO_OVERHEAD } from '../services/upload-size'
import type { AppContext } from '../types'
import { createSqliteD1, type SqliteD1 } from './d1-sqlite'

const USER_ID = 'user-batch-1'
const VAULT_ID = 'vault-batch-1'
const DEVICE_ID = 'device-batch-1'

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

let activeEntitlement: SyncEntitlement | undefined = PRO_ENTITLEMENT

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
    if (activeEntitlement) c.set('syncEntitlement', activeEntitlement)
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

const R2_ENV = {
  R2_ACCESS_KEY_ID: 'test-batch-access-key',
  R2_SECRET_ACCESS_KEY: 'test-batch-secret-access-key',
  R2_S3_ENDPOINT: 'https://test-batch.r2.cloudflarestorage.com',
  R2_S3_BUCKET: 'test-batch-bucket'
}

const hashOf = (n: number, prefix = 'a'): string => `${prefix}${n.toString(16).padStart(63, '0')}`

interface IoCounters {
  d1Trips: number
  d1Statements: number
  d1Sqls: string[]
  r2HeadCalls: number
  r2HeadWaves: number
  r2MaxConcurrentHeads: number
  r2Deletes: string[]
}

const createCountingD1 = (inner: D1Database, counters: IoCounters): D1Database => {
  const wrapStmt = (sql: string, stmt: D1PreparedStatement): D1PreparedStatement => {
    const wrapped = {
      bind: (...args: unknown[]) => wrapStmt(sql, stmt.bind(...args)),
      first: async (col?: string) => {
        counters.d1Trips++
        counters.d1Statements++
        counters.d1Sqls.push(sql)
        return col === undefined ? stmt.first() : stmt.first(col)
      },
      all: async () => {
        counters.d1Trips++
        counters.d1Statements++
        counters.d1Sqls.push(sql)
        return stmt.all()
      },
      run: async () => {
        counters.d1Trips++
        counters.d1Statements++
        counters.d1Sqls.push(sql)
        return stmt.run()
      },
      raw: async (opts?: unknown) => {
        counters.d1Trips++
        counters.d1Statements++
        counters.d1Sqls.push(sql)
        return opts ? stmt.raw(opts as { columnNames: true }) : stmt.raw()
      },
      __inner: stmt,
      __sql: sql
    }
    return wrapped as unknown as D1PreparedStatement
  }

  return {
    prepare: (sql: string) => wrapStmt(sql, inner.prepare(sql)),
    batch: async (stmts: D1PreparedStatement[]) => {
      counters.d1Trips++
      counters.d1Statements += stmts.length
      const rawStmts = stmts.map((s) => {
        const entry = s as unknown as { __inner: D1PreparedStatement; __sql: string }
        counters.d1Sqls.push(entry.__sql)
        return entry.__inner
      })
      return inner.batch(rawStmts)
    },
    exec: (sql: string) => inner.exec(sql)
  } as unknown as D1Database
}

const createCountingR2 = (counters: IoCounters) => {
  const objects = new Map<string, ArrayBuffer>()
  let inFlightHeads = 0

  const bucket = {
    head: async (key: string) => {
      counters.r2HeadCalls++
      if (inFlightHeads === 0) counters.r2HeadWaves++
      inFlightHeads++
      if (inFlightHeads > counters.r2MaxConcurrentHeads) {
        counters.r2MaxConcurrentHeads = inFlightHeads
      }
      // Yield a microtask so Promise.all siblings overlap in flight, matching real R2 I/O.
      await Promise.resolve()
      try {
        const buf = objects.get(key)
        return buf ? ({ key, size: buf.byteLength } as R2Object) : null
      } finally {
        inFlightHeads--
      }
    },
    put: async (key: string, value: ArrayBuffer | Uint8Array | string) => {
      const bytes =
        typeof value === 'string'
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value)
      const buf = new ArrayBuffer(bytes.byteLength)
      new Uint8Array(buf).set(bytes)
      objects.set(key, buf)
      return { key, size: buf.byteLength, etag: 'etag-test' } as R2Object
    },
    get: async (key: string) => {
      const buf = objects.get(key)
      if (!buf) return null
      return {
        key,
        size: buf.byteLength,
        arrayBuffer: async () => buf,
        text: async () => new TextDecoder().decode(buf),
        body: new Response(buf).body,
        writeHttpMetadata: () => {}
      } as unknown as R2ObjectBody
    },
    delete: async (key: string | string[]) => {
      for (const k of Array.isArray(key) ? key : [key]) {
        counters.r2Deletes.push(k)
        objects.delete(k)
      }
    }
  } as unknown as R2Bucket

  return { bucket, objects }
}

describe('blob batched D1, parallel R2 head, and entitlement reuse regressions', () => {
  let d1: SqliteD1
  let counters: IoCounters
  let storage: ReturnType<typeof createCountingR2>
  let app: Hono<AppContext>
  let env: Record<string, unknown>

  const resetCounters = (): void => {
    counters.d1Trips = 0
    counters.d1Statements = 0
    counters.d1Sqls.length = 0
    counters.r2HeadCalls = 0
    counters.r2HeadWaves = 0
    counters.r2MaxConcurrentHeads = 0
    counters.r2Deletes.length = 0
  }

  const seedUser = (storageUsed = 1_000_000): void => {
    d1.raw
      .prepare(
        `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
         VALUES (?, 'batch@example.com', 1, 'otp', ?, ?, 1, 1)`
      )
      .run(USER_ID, storageUsed, SYNC_PLAN_LIMITS.pro.storageLimit)
    d1.raw
      .prepare(
        `INSERT INTO sync_entitlements (user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, updated_at)
         VALUES (?, 'pro', 'active', 'paddle', ?, ?, 10, 365, 1)`
      )
      .run(USER_ID, SYNC_PLAN_LIMITS.pro.storageLimit, SYNC_PLAN_LIMITS.pro.maxFileSize)
  }

  const seedSession = (
    sessionId: string,
    chunkCount: number,
    chunkSize: number,
    hashes: string[]
  ): void => {
    const totalSize = chunkCount * (chunkSize - CHUNK_CRYPTO_OVERHEAD)
    const encryptedSize = chunkCount * chunkSize
    const now = Math.floor(Date.now() / 1000)
    d1.raw
      .prepare(
        `INSERT INTO upload_sessions (id, user_id, vault_id, attachment_id, filename, total_size, chunk_count, encrypted_size, uploaded_chunks, presigned_chunks, expires_at, created_at)
         VALUES (?, ?, ?, ?, 'file.bin', ?, ?, ?, '[]', ?, ?, ?)`
      )
      .run(
        sessionId,
        USER_ID,
        VAULT_ID,
        `att-${sessionId}`,
        totalSize,
        chunkCount,
        encryptedSize,
        JSON.stringify(hashes),
        now + 3600,
        now
      )
  }

  const insertChunk = (hash: string, sizeBytes: number, refCount: number): void => {
    d1.raw
      .prepare(
        `INSERT INTO blob_chunks (id, hash, user_id, vault_id, r2_key, size_bytes, ref_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .run(
        `chunk-${hash}`,
        hash,
        USER_ID,
        VAULT_ID,
        `${USER_ID}/vaults/${VAULT_ID}/chunks/${hash}`,
        sizeBytes,
        refCount
      )
  }

  const storageUsed = (): number =>
    (
      d1.raw.prepare('SELECT storage_used FROM users WHERE id = ?').get(USER_ID) as {
        storage_used: number
      }
    ).storage_used

  beforeEach(() => {
    activeEntitlement = PRO_ENTITLEMENT
    d1 = createSqliteD1()
    seedUser()
    counters = {
      d1Trips: 0,
      d1Statements: 0,
      d1Sqls: [],
      r2HeadCalls: 0,
      r2HeadWaves: 0,
      r2MaxConcurrentHeads: 0,
      r2Deletes: []
    }
    storage = createCountingR2(counters)
    app = new Hono<AppContext>()
    app.onError(errorHandler)
    app.route('', blob)
    env = {
      DB: createCountingD1(d1.db, counters),
      STORAGE: storage.bucket,
      ENVIRONMENT: 'production',
      ...R2_ENV
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
    d1.close()
  })

  describe('reconcileDirectChunks (POST /attachments/upload/:sid/complete)', () => {
    it('runs bounded parallel R2 heads and a single D1 batch for 30 direct chunks', async () => {
      const chunkCount = 30
      const chunkSize = 1024
      const hashes = Array.from({ length: chunkCount }, (_, i) => hashOf(i, 'c'))
      for (const h of hashes) {
        await storage.bucket.put(
          `${USER_ID}/vaults/${VAULT_ID}/chunks/${h}`,
          new Uint8Array(chunkSize)
        )
      }
      seedSession('sess-30', chunkCount, chunkSize, hashes)
      resetCounters()

      const res = await app.request(
        '/attachments/upload/sess-30/complete',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            encryptedManifest: 'enc-manifest',
            directChunks: hashes.map((h, i) => ({ i, h, b: chunkSize }))
          })
        },
        env
      )

      expect(res.status).toBe(200)
      // 30 chunks at concurrency 25 -> 2 chunk head waves + 1 manifest head = 3 waves (vs 31 sequential).
      expect(counters.r2HeadCalls).toBe(31)
      expect(counters.r2HeadWaves).toBe(3)
      expect(counters.r2MaxConcurrentHeads).toBe(25)
      // 1 getUploadSession + 1 batch(30 upserts + 1 json_insert) + 1 reserveStorage
      // + 1 reclaimUnusedPresignedChunks + 1 DELETE upload_sessions = 5 D1 trips (vs 65+ sequential).
      expect(counters.d1Trips).toBe(5)
      // Entitlement came from middleware context: zero redundant users/sync_entitlements reads.
      expect(counters.d1Sqls.filter((s) => s.includes('FROM users u'))).toHaveLength(0)

      const count = (
        d1.raw.prepare('SELECT COUNT(*) AS n FROM blob_chunks WHERE user_id = ?').get(USER_ID) as {
          n: number
        }
      ).n
      expect(count).toBe(chunkCount)
      const sessionLeft = d1.raw
        .prepare('SELECT id FROM upload_sessions WHERE id = ?')
        .get('sess-30')
      expect(sessionLeft).toBeUndefined()
    })

    it('slices json_insert safely under D1 100-bind limit for 100 direct chunks', async () => {
      const chunkCount = 100
      const chunkSize = 512
      const hashes = Array.from({ length: chunkCount }, (_, i) => hashOf(i, 'd'))
      for (const h of hashes) {
        await storage.bucket.put(
          `${USER_ID}/vaults/${VAULT_ID}/chunks/${h}`,
          new Uint8Array(chunkSize)
        )
      }
      seedSession('sess-100', chunkCount, chunkSize, hashes)
      resetCounters()

      const res = await app.request(
        '/attachments/upload/sess-100/complete',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            encryptedManifest: 'enc-manifest',
            directChunks: hashes.map((h, i) => ({ i, h, b: chunkSize }))
          })
        },
        env
      )

      expect(res.status).toBe(200)
      // 100 chunks at concurrency 25 -> 4 chunk head waves + 1 manifest head = 5 waves (vs 101 sequential).
      expect(counters.r2HeadWaves).toBe(5)
      // Reconcile stays 1 batch trip; total D1 trips stay constant O(1) (6 trips including 2-slice reclaim).
      expect(counters.d1Trips).toBeLessThanOrEqual(6)
      // Every json_insert call stays under SQLite's SQLITE_MAX_FUNCTION_ARG (100/127) ceiling.
      const jsonInserts = counters.d1Sqls.filter((s) => s.includes('json_insert'))
      expect(jsonInserts).toHaveLength(3)
      for (const sql of jsonInserts) {
        const pairCount = (sql.match(/'\$\[#\]'/g) ?? []).length
        expect(1 + pairCount * 2).toBeLessThanOrEqual(100)
      }

      const count = (
        d1.raw.prepare('SELECT COUNT(*) AS n FROM blob_chunks WHERE user_id = ?').get(USER_ID) as {
          n: number
        }
      ).n
      expect(count).toBe(chunkCount)
    })

    it('writes zero blob_chunks when any direct chunk is missing from R2', async () => {
      const chunkCount = 20
      const chunkSize = 512
      const hashes = Array.from({ length: chunkCount }, (_, i) => hashOf(i, 'e'))
      for (let i = 0; i < chunkCount; i++) {
        if (i === 13) continue
        await storage.bucket.put(
          `${USER_ID}/vaults/${VAULT_ID}/chunks/${hashes[i]}`,
          new Uint8Array(chunkSize)
        )
      }
      seedSession('sess-miss', chunkCount, chunkSize, hashes)
      resetCounters()

      const res = await app.request(
        '/attachments/upload/sess-miss/complete',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            encryptedManifest: 'enc-manifest',
            directChunks: hashes.map((h, i) => ({ i, h, b: chunkSize }))
          })
        },
        env
      )

      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({ error: { code: ErrorCodes.UPLOAD_INCOMPLETE } })
      expect(counters.r2HeadWaves).toBe(1)
      const count = (
        d1.raw.prepare('SELECT COUNT(*) AS n FROM blob_chunks WHERE user_id = ?').get(USER_ID) as {
          n: number
        }
      ).n
      expect(count).toBe(0)
      // Session remains intact so client can upload the missing chunk and retry.
      expect(
        d1.raw.prepare('SELECT id FROM upload_sessions WHERE id = ?').get('sess-miss')
      ).toBeDefined()
    })

    it('reclaims an oversized direct chunk and writes zero blob_chunks', async () => {
      const chunkCount = 4
      const chunkSize = 512
      const hashes = Array.from({ length: chunkCount }, (_, i) => hashOf(i, 'f'))
      for (let i = 0; i < chunkCount; i++) {
        const size = i === 2 ? chunkCount * chunkSize + 100 : chunkSize
        await storage.bucket.put(
          `${USER_ID}/vaults/${VAULT_ID}/chunks/${hashes[i]}`,
          new Uint8Array(size)
        )
      }
      seedSession('sess-over', chunkCount, chunkSize, hashes)
      resetCounters()

      const res = await app.request(
        '/attachments/upload/sess-over/complete',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            encryptedManifest: 'enc-manifest',
            directChunks: hashes.map((h, i) => ({
              i,
              h,
              b: i === 2 ? chunkCount * chunkSize + 100 : chunkSize
            }))
          })
        },
        env
      )

      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({ error: { code: ErrorCodes.UPLOAD_INCOMPLETE } })
      expect(counters.r2Deletes).toEqual([`${USER_ID}/vaults/${VAULT_ID}/chunks/${hashes[2]}`])
      const count = (
        d1.raw.prepare('SELECT COUNT(*) AS n FROM blob_chunks WHERE user_id = ?').get(USER_ID) as {
          n: number
        }
      ).n
      expect(count).toBe(0)
    })
  })

  describe('POST /attachments/dereference', () => {
    it('batches 120 hashes into 1 D1 batch + 1 summed storage refund while preserving holds and zero-floor', async () => {
      // 40 chunks ref_count=1 (freed & refunded), 40 ref_count=2 (decremented only),
      // 20 ref_count=0 (floor at 0, untouched), 10 held ref_count=1 (decremented, NOT refunded),
      // 10 unknown hashes + 15 duplicates in request.
      const ref1 = Array.from({ length: 40 }, (_, i) => hashOf(i, '1'))
      const ref2 = Array.from({ length: 40 }, (_, i) => hashOf(i, '2'))
      const ref0 = Array.from({ length: 20 }, (_, i) => hashOf(i, '3'))
      const held = Array.from({ length: 10 }, (_, i) => hashOf(i, '4'))
      const unknown = Array.from({ length: 10 }, (_, i) => hashOf(i, '5'))

      for (const h of ref1) insertChunk(h, 1000, 1)
      for (const h of ref2) insertChunk(h, 2000, 2)
      for (const h of ref0) insertChunk(h, 3000, 0)
      for (const h of held) insertChunk(h, 4000, 1)
      await holdChunks(d1.db, USER_ID, VAULT_ID, [{ holderId: hashOf(1, '9'), chunkHashes: held }])

      const payload = [...ref1, ...ref2, ...ref0, ...held, ...unknown, ...ref1.slice(0, 15)]
      resetCounters()

      const res = await app.request(
        '/attachments/dereference',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chunkHashes: payload })
        },
        env
      )

      expect(res.status).toBe(200)
      // 40 (ref1) + 40 (ref2) + 10 (held) = 90 decremented; ref0 & unknown skipped; duplicates deduped.
      expect(await res.json()).toEqual({ dereferenced: 90 })
      // 1 db.batch() of 2 UPDATE...RETURNING statements (120 unique hashes sliced at 90) + 1 adjustStorageUsed = 2 D1 trips!
      expect(counters.d1Trips).toBe(2)
      expect(counters.d1Statements).toBe(3)
      // Only the 40 unheld ref1 chunks (40 * 1000 = 40,000) are refunded.
      expect(storageUsed()).toBe(1_000_000 - 40_000)

      // Replay the exact same request: ref2 drops 1 -> 0 and refunds 40 * 2000 = 80,000; others untouched.
      resetCounters()
      const replay = await app.request(
        '/attachments/dereference',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chunkHashes: payload })
        },
        env
      )
      expect(replay.status).toBe(200)
      expect(await replay.json()).toEqual({ dereferenced: 40 })
      expect(counters.d1Trips).toBe(2)
      expect(storageUsed()).toBe(1_000_000 - 40_000 - 80_000)
    })
  })

  describe('POST /attachments/presign-batch', () => {
    it('batches 200 hash lookups into 1 D1 trip and hoists SigV4 kSigning derivation', async () => {
      const owned = Array.from({ length: 190 }, (_, i) => hashOf(i, '6'))
      const missing = Array.from({ length: 10 }, (_, i) => hashOf(i, '7'))
      for (const h of owned) insertChunk(h, 512, 1)

      const importKeySpy = vi.spyOn(crypto.subtle, 'importKey')
      // Use a fresh secret so the signing-key cache starts cold for this assertion.
      const batchEnv = {
        ...env,
        R2_SECRET_ACCESS_KEY: `cold-secret-${crypto.randomUUID()}`
      }
      resetCounters()

      const res = await app.request(
        '/attachments/presign-batch',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chunkHashes: [...owned, ...missing, ...owned.slice(0, 10)] })
        },
        batchEnv
      )

      expect(res.status).toBe(200)
      const body = (await res.json()) as { urls: Record<string, string>; expiresAt: number }
      expect(Object.keys(body.urls)).toHaveLength(190)
      for (const h of missing) expect(body.urls[h]).toBeUndefined()
      // 200 unique hashes -> 3 sliced SELECTs executed in ONE db.batch() trip (vs 3 sequential trips).
      expect(counters.d1Trips).toBe(1)
      expect(counters.d1Statements).toBe(3)
      // kSigning derived ONCE (4 chain HMAC imports + 1 final kSigning import = 5), not 5 * 190 = 950!
      expect(importKeySpy).toHaveBeenCalledTimes(5)
    })
  })

  describe('entitlement reuse on upload/initiate', () => {
    it('checks max_file_size from middleware syncEntitlement with zero extra entitlement queries', async () => {
      resetCounters()
      const res = await app.request(
        '/attachments/upload/initiate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            attachmentId: 'att-init-1',
            filename: 'photo.png',
            totalSize: 1024,
            chunkCount: 1
          })
        },
        env
      )
      expect(res.status).toBe(201)
      // Only reserveStorage + INSERT upload_sessions — zero FROM users u entitlement queries.
      expect(counters.d1Trips).toBe(2)
      expect(counters.d1Sqls.filter((s) => s.includes('FROM users u'))).toHaveLength(0)

      // Still enforces max_file_size from the cached entitlement.
      activeEntitlement = { ...PRO_ENTITLEMENT, plan: 'plus', max_file_size: 5 * 1024 * 1024 }
      resetCounters()
      const tooBig = await app.request(
        '/attachments/upload/initiate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            attachmentId: 'att-init-2',
            filename: 'huge.bin',
            totalSize: 5 * 1024 * 1024 + 1,
            chunkCount: 1
          })
        },
        env
      )
      expect(tooBig.status).toBe(413)
      expect(counters.d1Trips).toBe(0)
    })
  })
})
