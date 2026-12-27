import { Hono } from 'hono'
import { vi } from 'vitest'

import { errorHandler } from '../lib/errors'
import { blob } from '../routes/blob'
import type { AppContext } from '../types'

/**
 * Shared harness for the blob route suites.
 *
 * The `vi.mock` calls must stay in each test file (they are hoisted and scoped
 * per file), but the D1/R2/session fakes below do not need duplicating — a
 * single `first()` router means a new query in blob.ts is taught to the fakes
 * once instead of drifting between two hand-maintained copies.
 */

export interface MockDbState {
  session?: Record<string, unknown> | null
  /** Row for chunk metadata reads (ref_count / size_bytes / r2_key lookups). */
  chunk?: Record<string, unknown> | null
  /**
   * Per-hash chunk rows for the dereference route, which looks up each hash in
   * a request independently (unlike the other single-row-at-a-time lookups
   * above). Keyed by hash; a missing key means "no such chunk" (route skips it).
   */
  chunksByHash?: Record<string, Record<string, unknown> | null>
  /**
   * Row for the entitlements lookup. Suites that mock ../services/entitlements
   * never reach this; the accounting suite drives the real plan limits and
   * supplies a row here.
   */
  entitlementRow?: () => Record<string, unknown> | null
  statements: Array<{ sql: string; bindings: unknown[] }>
}

const createStatement = (sql: string, state: MockDbState) => {
  const stmt = {
    bindings: [] as unknown[],
    bind: vi.fn((...args: unknown[]) => {
      stmt.bindings = args
      state.statements.push({ sql, bindings: args })
      return stmt
    }),
    first: vi.fn(async () => {
      if (sql.includes('FROM users u')) return state.entitlementRow?.() ?? null
      if (sql.includes('DELETE FROM upload_sessions') && sql.includes('expires_at >= ?')) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
        const now = stmt.bindings[3] as number
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
        if (!state.session || (state.session.expires_at as number) < now) return null
        return state.session
      }
      if (sql.includes('FROM upload_sessions')) return state.session ?? null
      if (sql.includes('UPDATE blob_chunks SET ref_count = ref_count - 1')) {
        const row = Object.values(state.chunksByHash ?? {}).find(
          (chunk) => chunk?.id === stmt.bindings[0]
        )
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
        if (!row || (row.ref_count as number) <= 0) return null
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
        row.ref_count = (row.ref_count as number) - 1
        return { ref_count: row.ref_count }
      }
      if (sql.includes('SELECT id, ref_count, size_bytes FROM blob_chunks')) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
        const hash = stmt.bindings[2] as string | undefined
        return (hash === undefined ? undefined : state.chunksByHash?.[hash]) ?? null
      }
      if (sql.includes('FROM blob_chunks') && sql.includes('hash = ?')) {
        return state.chunk ?? null
      }
      return null
    }),
    // Batched hash lookups and batched dereference decrements (`hash IN (...)`);
    // membership in chunksByHash encodes the user/vault scoping — a foreign
    // vault's or user's hash is simply absent from the map.
    all: vi.fn(async () => {
      if (sql.includes('DELETE FROM blob_chunks') && sql.includes('id IN (')) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
        const ids = new Set(stmt.bindings as string[])
        const rows = state.chunksByHash
          ? Object.values(state.chunksByHash).filter((r): r is Record<string, unknown> => !!r)
          : state.chunk
            ? [state.chunk]
            : []
        const results = rows
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
          .filter((row) => ids.has(row.id as string) && (row.ref_count as number) <= 1)
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
          .map((row) => ({ r2_key: row.r2_key as string }))
        return { success: true, results, meta: { changes: results.length } }
      }
      if (
        sql.includes('UPDATE blob_chunks SET ref_count = ref_count - 1') &&
        sql.includes('id IN (')
      ) {
        return { success: true, results: [], meta: { changes: stmt.bindings.length } }
      }
      if (
        sql.includes('UPDATE blob_chunks SET ref_count = ref_count - 1') &&
        sql.includes('hash IN (')
      ) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
        const hashes = stmt.bindings.slice(2) as string[]
        const results: Array<{ ref_count: number; size_bytes: number; held: number }> = []
        for (const hash of hashes) {
          const row = state.chunksByHash?.[hash]
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
          if (!row || (row.ref_count as number) <= 0) continue
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
          row.ref_count = (row.ref_count as number) - 1
          results.push({
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
            ref_count: row.ref_count as number,
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
            size_bytes: (row.size_bytes as number | undefined) ?? 0,
            held: 0
          })
        }
        return { success: true, results, meta: { changes: results.length } }
      }
      if (sql.includes('FROM blob_chunks') && sql.includes('hash IN (')) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
        const hashes = stmt.bindings.slice(2) as string[]
        const results = state.chunksByHash
          ? hashes
              .map((hash) => state.chunksByHash?.[hash])
              .filter((row): row is Record<string, unknown> => !!row)
          : state.chunk
            ? [state.chunk]
            : []
        return { results }
      }
      return { results: [] }
    }),
    run: vi.fn().mockResolvedValue({ success: true, meta: { changes: 1 } })
  }
  return stmt
}

export const createDb = (state: MockDbState) =>
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- partial mock cast to the binding type; the real binding cannot be built in a unit test; test double or fixture typed by hand; the real type cannot be constructed here
  ({
    prepare: vi.fn((sql: string) => createStatement(sql, state)),
    batch: vi.fn(async (stmts: Array<{ all: () => Promise<unknown> }>) => {
      const results = []
      for (const stmt of stmts) {
        results.push(await stmt.all())
      }
      return results
    })
  }) as unknown as D1Database

export const createR2Object = (overrides: Record<string, unknown> = {}) => ({
  size: 5,
  body: new ReadableStream(),
  range: { offset: 1, length: 3 },
  writeHttpMetadata: vi.fn(),
  text: vi.fn().mockResolvedValue(JSON.stringify({ chunks: ['a'] })),
  ...overrides
})

const storageObject = createR2Object()

export const createStorage = () =>
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- partial mock cast to the binding type; the real binding cannot be built in a unit test; test double or fixture typed by hand; the real type cannot be constructed here
  ({
    get: vi.fn().mockResolvedValue(storageObject),
    head: vi.fn().mockResolvedValue({ size: 5 }),
    put: vi.fn(),
    delete: vi.fn()
  }) as unknown as R2Bucket

export const createEnv = (state: MockDbState) => ({
  DB: createDb(state),
  STORAGE: createStorage(),
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
  USER_SYNC_STATE: {} as DurableObjectNamespace,
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test double or fixture typed by hand; the real type cannot be constructed here
  LINKING_SESSION: {} as DurableObjectNamespace,
  ENVIRONMENT: 'development',
  JWT_PUBLIC_KEY: 'pk',
  JWT_PRIVATE_KEY: 'sk',
  RESEND_API_KEY: 'resend',
  GOOGLE_CLIENT_ID: 'google-client',
  // `test-` prefixed so the staged-secret scanner reads it as a placeholder: it
  // exempts *.test.ts, and this harness is not one.
  GOOGLE_CLIENT_SECRET: 'test-google-secret',
  GOOGLE_REDIRECT_URI: 'http://localhost/callback',
  RECOVERY_DUMMY_SECRET: 'dummy'
})

export const createApp = () => {
  const app = new Hono<AppContext>()
  app.onError(errorHandler)
  app.route('', blob)
  return app
}

/**
 * A fresh single-chunk session row as the server would have written it: 1024
 * plaintext bytes, nothing uploaded yet, `encrypted_size` unset (the derive
 * path taken by clients installed before that column existed).
 */
export const createSession = (overrides: Record<string, unknown> = {}) => ({
  id: 'session-1',
  user_id: 'user-1',
  vault_id: 'vault-1',
  attachment_id: 'att-1',
  filename: 'file.bin',
  total_size: 1024,
  chunk_count: 1,
  encrypted_size: null,
  uploaded_chunks: '[]',
  expires_at: Math.floor(Date.now() / 1000) + 100,
  created_at: 1,
  ...overrides
})

export const findBinding = (state: MockDbState, sqlFragment: string) =>
  state.statements.find((s) => s.sql.includes(sqlFragment))
