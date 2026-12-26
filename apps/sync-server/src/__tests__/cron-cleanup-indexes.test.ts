import { exportPKCS8, generateKeyPair } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AppError, ErrorCodes } from '../lib/errors'
import { issueTokens, rotateRefreshToken, ROTATION_GRACE_SECONDS } from '../services/auth'
import {
  cleanupDeletedDocumentBodies,
  cleanupExpiredBootstrapSessions,
  cleanupExpiredRefreshTokens,
  cleanupOrphanedBlobChunks,
  REFRESH_TOKEN_CLEANUP_BATCH_SIZE,
  REFRESH_TOKEN_CLEANUP_GRACE_SECONDS,
  REFRESH_TOKEN_CLEANUP_MAX_BATCHES
} from '../services/cleanup'
import { createMemoryR2, createSqliteD1, type SqliteD1 } from './d1-sqlite'

/**
 * Query-plan, safety-invariant, and bounded-batch regressions for migration
 * 0032 and cleanupExpiredRefreshTokens against real SQLite provisioned by the
 * real migration ledger.
 *
 * Every query-plan test captures the actual SQL emitted by the cleanup service
 * and runs EXPLAIN QUERY PLAN so a regression back to a full-table scan or
 * temp B-tree fails deterministically without wall-clock timing.
 */

const USER_ID = 'user-cleanup-idx'
const DEVICE_ID = 'device-cleanup-idx'
const VAULT_ID = 'vault-cleanup-idx'
const START_MS = Date.UTC(2026, 10, 18, 12, 0, 0)

interface CapturedQuery {
  sql: string
  bindings: unknown[]
  via: 'all' | 'first' | 'run' | 'batch'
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
      run: async <T = Record<string, unknown>>() => {
        queries.push({ sql: meta.sql, bindings: meta.bindings, via: 'run' })
        return bound.run<T>()
      },
      raw: async <T = unknown[]>(options?: { columnNames?: boolean }) =>
        options ? bound.raw<T>(options as { columnNames: true }) : bound.raw<T>(),
      __inner: bound
    } as unknown as D1PreparedStatement
    return proxy
  }

  const wrapStmt = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const meta = { sql, bindings: [] as unknown[] }
    const proxy = wrapBoundStmt(stmt, meta)
    stmtMeta.set(proxy, meta)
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

let harness: SqliteD1
let storage: R2Bucket
let spy: SpyDb

const nowSec = (): number => Math.floor(Date.now() / 1000)

const explain = (query: CapturedQuery): string[] =>
  (
    harness.raw.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).all(...query.bindings) as Array<{
      detail: string
    }>
  ).map((row) => row.detail)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START_MS)
  harness = createSqliteD1()
  storage = createMemoryR2()
  spy = wrapSpyDb(harness.db)

  const ts = nowSec()
  harness.raw
    .prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
       VALUES (?, ?, 1, 'otp', 0, 0, ?, ?)`
    )
    .run(USER_ID, 'cleanup@example.com', ts, ts)
  harness.raw
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
       VALUES (?, ?, 'Mac', 'macos', '1.0.0', 'pk', ?, ?)`
    )
    .run(DEVICE_ID, USER_ID, ts, ts)
  harness.raw
    .prepare(
      `INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at)
       VALUES ('sv-1', ?, ?, ?, ?)`
    )
    .run(USER_ID, VAULT_ID, ts, ts)
})

afterEach(() => {
  harness.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('migration 0032 cron cleanup partial and expiry indexes', () => {
  it('cleanupOrphanedBlobChunks uses partial index idx_blob_chunks_orphans and preserves held/live chunks', async () => {
    const ts = nowSec()
    const insertChunk = (id: string, refCount: number): string => {
      const key = `${USER_ID}/vaults/${VAULT_ID}/chunks/${id}`
      harness.raw
        .prepare(
          `INSERT INTO blob_chunks (id, hash, user_id, vault_id, r2_key, size_bytes, ref_count, created_at)
           VALUES (?, ?, ?, ?, ?, 128, ?, ?)`
        )
        .run(id, `hash-${id}`, USER_ID, VAULT_ID, key, refCount, ts)
      return key
    }

    const liveKey = insertChunk('live', 2)
    const heldKey = insertChunk('held-zero', 0)
    const orphanKey = insertChunk('orphan-zero', 0)
    await storage.put(liveKey, new Uint8Array(8))
    await storage.put(heldKey, new Uint8Array(8))
    await storage.put(orphanKey, new Uint8Array(8))

    harness.raw
      .prepare(
        `INSERT INTO attachment_chunk_holds (user_id, vault_id, holder_id, chunk_hash, created_at)
         VALUES (?, ?, 'holder-1', 'hash-held-zero', ?)`
      )
      .run(USER_ID, VAULT_ID, ts)

    spy.reset()
    const reaped = await cleanupOrphanedBlobChunks(spy.db, storage)

    expect(reaped).toBe(1)
    const remaining = (
      harness.raw.prepare('SELECT id FROM blob_chunks ORDER BY id').all() as Array<{ id: string }>
    ).map((r) => r.id)
    expect(remaining).toEqual(['held-zero', 'live'])
    expect(await storage.head(orphanKey)).toBeNull()
    expect(await storage.head(heldKey)).not.toBeNull()
    expect(await storage.head(liveKey)).not.toBeNull()

    const selectQuery = spy.queries.find((q) => q.sql.includes('SELECT id FROM blob_chunks'))
    expect(selectQuery).toBeDefined()
    const plan = explain(selectQuery!)
    expect(plan.some((line) => line.includes('idx_blob_chunks_orphans'))).toBe(true)
    expect(plan.some((line) => /^SCAN blob_chunks$/.test(line))).toBe(false)
  })

  it('cleanupDeletedDocumentBodies uses partial index idx_sync_items_deleted_docs without temp B-tree', async () => {
    const ts = nowSec()
    const insertItem = (
      id: string,
      type: string,
      itemId: string,
      deletedAt: number | null,
      cursor: number
    ) => {
      harness.raw
        .prepare(
          `INSERT INTO sync_items (
             id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash,
             signature, server_cursor, created_at, updated_at, deleted_at
           ) VALUES (?, ?, ?, ?, ?, 'bk', 64, 'h', 's', ?, ?, ?, ?)`
        )
        .run(id, USER_ID, VAULT_ID, type, itemId, cursor, ts, ts, deletedAt)
    }
    const insertUpdate = (id: string, noteId: string, cursor: number) => {
      harness.raw
        .prepare(
          `INSERT INTO crdt_updates (
             id, user_id, vault_id, note_id, update_data, sequence_num, signer_device_id, created_at, update_hash, server_cursor
           ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
        )
        .run(
          id,
          USER_ID,
          VAULT_ID,
          noteId,
          Buffer.from([1, 2, 3]),
          DEVICE_ID,
          ts,
          `uh-${id}`,
          cursor
        )
    }

    insertItem('si-live', 'note', 'note-live', null, 1)
    insertUpdate('cu-live', 'note-live', 10)
    insertItem('si-del-task', 'task', 'task-dead', ts - 100, 2)
    insertUpdate('cu-task', 'task-dead', 11)
    insertItem('si-del-note', 'note', 'note-dead', ts - 100, 3)
    insertUpdate('cu-del-note', 'note-dead', 12)
    insertItem('si-del-journal', 'journal', 'j2026-01-01', ts - 100, 4)
    insertUpdate('cu-del-journal', 'j2026-01-01', 13)
    // Deleted journal whose item_id also has a live note row must not be purged.
    insertItem('si-revived-del', 'journal', 'doc-revived', ts - 200, 5)
    insertItem('si-revived-live', 'note', 'doc-revived', null, 6)
    insertUpdate('cu-revived', 'doc-revived', 14)

    spy.reset()
    const purged = await cleanupDeletedDocumentBodies(spy.db, storage)

    expect(purged).toBe(2)
    const remainingNotes = (
      harness.raw.prepare('SELECT note_id FROM crdt_updates ORDER BY note_id').all() as Array<{
        note_id: string
      }>
    ).map((r) => r.note_id)
    expect(remainingNotes).toEqual(['doc-revived', 'note-live', 'task-dead'])

    const selectQuery = spy.queries.find((q) => q.sql.includes('FROM sync_items si'))
    expect(selectQuery).toBeDefined()
    const plan = explain(selectQuery!)
    expect(plan.some((line) => line.includes('idx_sync_items_deleted_docs'))).toBe(true)
    expect(plan.some((line) => line.includes('idx_sync_type'))).toBe(false)
    expect(plan.some((line) => line.includes('USE TEMP B-TREE FOR DISTINCT'))).toBe(false)
  })

  it('cleanupExpiredBootstrapSessions seeks idx_bootstrap_sessions_expires', async () => {
    const ts = nowSec()
    harness.raw
      .prepare(
        `INSERT INTO bootstrap_sessions (jti, user_id, device_id, vault_id, expires_at, created_at)
         VALUES ('expired-1', ?, ?, ?, ?, ?), ('active-1', ?, ?, ?, ?, ?)`
      )
      .run(
        USER_ID,
        DEVICE_ID,
        VAULT_ID,
        ts - 10,
        ts - 100,
        USER_ID,
        DEVICE_ID,
        VAULT_ID,
        ts + 600,
        ts
      )

    spy.reset()
    const deleted = await cleanupExpiredBootstrapSessions(spy.db)

    expect(deleted).toBe(1)
    const remaining = harness.raw.prepare('SELECT jti FROM bootstrap_sessions').all()
    expect(remaining).toEqual([{ jti: 'active-1' }])

    const deleteQuery = spy.queries.find((q) => q.sql.includes('DELETE FROM bootstrap_sessions'))
    expect(deleteQuery).toBeDefined()
    expect(explain(deleteQuery!)).toEqual([
      'SEARCH bootstrap_sessions USING INDEX idx_bootstrap_sessions_expires (expires_at<?)'
    ])
  })
})

describe('cleanupExpiredRefreshTokens', () => {
  const insertToken = (opts: {
    id: string
    expiresAt: number
    revoked?: number
    rotatedAt?: number | null
    replacedBy?: string | null
    createdAt?: number
  }): void => {
    harness.raw
      .prepare(
        `INSERT INTO refresh_tokens
           (id, user_id, device_id, token_hash, expires_at, rotated_at, revoked, created_at, replaced_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        opts.id,
        USER_ID,
        DEVICE_ID,
        `hash-${opts.id}`,
        opts.expiresAt,
        opts.rotatedAt ?? null,
        opts.revoked ?? 0,
        opts.createdAt ?? nowSec() - 3600,
        opts.replacedBy ?? null
      )
  }

  const remainingIds = (): string[] =>
    (
      harness.raw.prepare('SELECT id FROM refresh_tokens ORDER BY id').all() as Array<{
        id: string
      }>
    ).map((r) => r.id)

  it('keeps cleanup grace strictly greater than ROTATION_GRACE_SECONDS', () => {
    expect(REFRESH_TOKEN_CLEANUP_GRACE_SECONDS).toBeGreaterThanOrEqual(24 * 60 * 60)
    expect(REFRESH_TOKEN_CLEANUP_GRACE_SECONDS).toBeGreaterThan(ROTATION_GRACE_SECONDS)
  })

  it('uses covering index seeks and deletes only tokens past the 24h expiry or rotation grace', async () => {
    const ts = nowSec()
    const grace = REFRESH_TOKEN_CLEANUP_GRACE_SECONDS

    // Must KEEP:
    insertToken({ id: 'keep-live', expiresAt: ts + 86400 * 6, revoked: 0 })
    insertToken({ id: 'keep-expired-within-grace', expiresAt: ts - grace + 60, revoked: 0 })
    insertToken({
      id: 'keep-rotated-in-lost-response-grace',
      expiresAt: ts + 86400 * 6,
      revoked: 1,
      rotatedAt: ts - 300,
      replacedBy: 'keep-live'
    })
    insertToken({
      id: 'keep-rotated-within-24h',
      expiresAt: ts + 86400 * 6,
      revoked: 1,
      rotatedAt: ts - grace + 60,
      replacedBy: 'keep-live'
    })
    insertToken({
      id: 'keep-revoked-no-rotate-unexpired',
      expiresAt: ts + 3600,
      revoked: 1,
      rotatedAt: null
    })

    // Must DELETE:
    insertToken({ id: 'del-expired-live', expiresAt: ts - grace - 1, revoked: 0 })
    insertToken({
      id: 'del-expired-revoked-no-rotate',
      expiresAt: ts - grace - 10,
      revoked: 1,
      rotatedAt: null
    })
    insertToken({
      id: 'del-rotated-past-grace',
      expiresAt: ts + 86400 * 5,
      revoked: 1,
      rotatedAt: ts - grace - 1,
      replacedBy: 'keep-live'
    })
    insertToken({
      id: 'del-both-expired-and-rotated',
      expiresAt: ts - grace - 100,
      revoked: 1,
      rotatedAt: ts - grace - 500
    })

    spy.reset()
    const deleted = await cleanupExpiredRefreshTokens(spy.db)

    expect(deleted).toBe(4)
    expect(spy.batchCalls).toBe(1)
    expect(remainingIds()).toEqual([
      'keep-expired-within-grace',
      'keep-live',
      'keep-revoked-no-rotate-unexpired',
      'keep-rotated-in-lost-response-grace',
      'keep-rotated-within-24h'
    ])

    const deleteQueries = spy.queries.filter((q) => q.sql.includes('DELETE FROM refresh_tokens'))
    expect(deleteQueries).toHaveLength(2)

    const expiredPlan = explain(deleteQueries[0])
    const rotatedPlan = explain(deleteQueries[1])
    expect(expiredPlan.some((line) => line.includes('idx_refresh_tokens_expires'))).toBe(true)
    expect(expiredPlan.some((line) => /\bSCAN refresh_tokens\b/.test(line))).toBe(false)
    expect(rotatedPlan.some((line) => line.includes('idx_refresh_tokens_revoked_rotated'))).toBe(
      true
    )
    expect(rotatedPlan.some((line) => /\bSCAN refresh_tokens\b/.test(line))).toBe(false)
  })

  it('preserves lost-response retry grace and theft detection after cleanup runs', async () => {
    const { privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true })
    const privatePem = await exportPKCS8(privateKey)

    // 1. Rotate T1 -> T2, run cleanup within ROTATION_GRACE_SECONDS -> lost-response retry still works.
    const { refreshToken: t1 } = await issueTokens(harness.db, USER_ID, DEVICE_ID, privatePem)
    await rotateRefreshToken(harness.db, t1, USER_ID, DEVICE_ID, privatePem)

    vi.setSystemTime(Date.now() + 5 * 60 * 1000)
    expect(await cleanupExpiredRefreshTokens(harness.db)).toBe(0)

    const retried = await rotateRefreshToken(harness.db, t1, USER_ID, DEVICE_ID, privatePem)
    // Advance and consume the retried token -> T3 is now the sole live token.
    vi.setSystemTime(Date.now() + 60 * 1000)
    const current = await rotateRefreshToken(
      harness.db,
      retried.refreshToken,
      USER_ID,
      DEVICE_ID,
      privatePem
    )

    // 2. Advance > 24h (still inside 7d JWT exp): cleanup reaps rotated T1 and successors, keeps current.
    vi.setSystemTime(Date.now() + (REFRESH_TOKEN_CLEANUP_GRACE_SECONDS + 60) * 1000)
    const reaped = await cleanupExpiredRefreshTokens(harness.db)
    expect(reaped).toBe(3)
    expect(remainingIds()).toHaveLength(1)

    // 3. Replaying the deleted stolen token T1 must still trigger theft detection and revoke current!
    let caught: unknown
    try {
      await rotateRefreshToken(harness.db, t1, USER_ID, DEVICE_ID, privatePem)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(AppError)
    expect((caught as AppError).code).toBe(ErrorCodes.AUTH_INVALID_TOKEN)
    expect((caught as AppError).statusCode).toBe(401)

    // The legitimate holder's current token was revoked by theft detection.
    await expect(
      rotateRefreshToken(harness.db, current.refreshToken, USER_ID, DEVICE_ID, privatePem)
    ).rejects.toMatchObject({ code: ErrorCodes.AUTH_INVALID_TOKEN, statusCode: 401 })
  })

  it('bounds deletion per tick under a large backlog and recovers cleanly after a mid-sweep failure', async () => {
    const ts = nowSec()
    const grace = REFRESH_TOKEN_CLEANUP_GRACE_SECONDS
    const cap = REFRESH_TOKEN_CLEANUP_BATCH_SIZE * REFRESH_TOKEN_CLEANUP_MAX_BATCHES
    const totalDead = cap + 250

    // Seed totalDead old rotated rows + 3 live rows.
    harness.raw
      .prepare(
        `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?)
         INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, rotated_at, revoked, created_at)
         SELECT 'dead-'||x, ?, ?, 'h-dead-'||x, ?, ?, 1, ? FROM c`
      )
      .run(totalDead, USER_ID, DEVICE_ID, ts + 86400 * 5, ts - grace - 100, ts - grace - 1000)

    for (let i = 1; i <= 3; i++) {
      insertToken({ id: `live-${i}`, expiresAt: ts + 86400 * 6, revoked: 0 })
    }

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    spy.reset()

    // First tick stops at the per-tick cap.
    const firstTick = await cleanupExpiredRefreshTokens(spy.db)
    expect(firstTick).toBe(cap)
    expect(spy.batchCalls).toBe(REFRESH_TOKEN_CLEANUP_MAX_BATCHES)
    expect(infoSpy.mock.calls.some(([line]) => String(line).includes('"capReached":true'))).toBe(
      true
    )

    // Simulate a failure on batch 1 of a partial drain (add another 600 dead rows so 2 batches are needed).
    harness.raw
      .prepare(
        `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 600)
         INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, rotated_at, revoked, created_at)
         SELECT 'extra-'||x, ?, ?, 'h-extra-'||x, ?, ?, 1, ? FROM c`
      )
      .run(USER_ID, DEVICE_ID, ts + 86400 * 5, ts - grace - 100, ts - grace - 1000)

    let calls = 0
    const flakyDb: D1Database = {
      prepare: spy.db.prepare.bind(spy.db),
      exec: spy.db.exec.bind(spy.db),
      batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
        calls += 1
        if (calls === 2) throw new Error('simulated mid-sweep D1 timeout')
        return spy.db.batch<T>(stmts)
      }
    } as unknown as D1Database

    await expect(cleanupExpiredRefreshTokens(flakyDb)).rejects.toThrow('simulated mid-sweep')

    // Batch 1 (500 rows) stayed committed; next tick cleans the remaining 350 rows cleanly.
    spy.reset()
    const finalTick = await cleanupExpiredRefreshTokens(spy.db)
    expect(finalTick).toBe(350)
    expect(spy.batchCalls).toBe(1)
    expect(remainingIds()).toEqual(['live-1', 'live-2', 'live-3'])

    // Steady-state tick does 1 batch and deletes 0.
    spy.reset()
    expect(await cleanupExpiredRefreshTokens(spy.db)).toBe(0)
    expect(spy.batchCalls).toBe(1)
  })
})
