import { describe, it, expect, vi } from 'vitest'

import { createSqliteD1 } from '../__tests__/d1-sqlite'
import { getStorageBreakdown } from './storage'

interface MockStatement {
  bind: ReturnType<typeof vi.fn>
  first: ReturnType<typeof vi.fn>
  all: ReturnType<typeof vi.fn>
}

function createMockStatement(overrides?: Partial<MockStatement>): MockStatement {
  const stmt: MockStatement = {
    bind: vi.fn(),
    first: vi.fn().mockResolvedValue(null),
    all: vi.fn().mockResolvedValue({ results: [] }),
    ...overrides
  }
  stmt.bind.mockReturnValue(stmt)
  return stmt
}

function createSqlMatchingDb(stmtMap: Record<string, MockStatement>) {
  return {
    prepare: vi.fn((sql: string) => {
      for (const [pattern, stmt] of Object.entries(stmtMap)) {
        if (sql.includes(pattern)) return stmt
      }
      return createMockStatement()
    })
  }
}

function defaultStmts(overrides?: {
  user?: MockStatement
  categories?: MockStatement
  crdt?: MockStatement
}) {
  const user =
    overrides?.user ??
    createMockStatement({
      first: vi.fn().mockResolvedValue({
        storage_used: 5000,
        storage_limit: 100_000,
        plan: 'plus',
        status: 'active',
        expires_at: null
      })
    })

  const categories =
    overrides?.categories ??
    createMockStatement({
      all: vi.fn().mockResolvedValue({ results: [] })
    })

  const crdt =
    overrides?.crdt ??
    createMockStatement({
      first: vi.fn().mockResolvedValue({ total_bytes: 0 })
    })

  return createSqlMatchingDb({
    'FROM users': user,
    'FROM sync_items': categories,
    'FROM crdt_snapshots': crdt
  })
}

describe('getStorageBreakdown', () => {
  // #3537: attachments are not a sync_items record type, so no client writes an
  // item_type 'attachment' row. Their bytes live in blob_chunks, charged while a
  // chunk is live: ref_count > 0, or held at ref_count 0 (chunk-holds.ts).
  it('maps records to categories and counts live attachment chunks, over real SQLite', async () => {
    // #given
    const d1 = createSqliteD1()
    const insertUser = d1.raw.prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
       VALUES (?, ?, 1, 'otp', 5000, 0, 1, 1)`
    )
    insertUser.run('user-1', 'storage@example.com')
    insertUser.run('user-2', 'other@example.com')
    d1.raw
      .prepare(
        `INSERT INTO sync_entitlements (user_id, plan, status, storage_limit, updated_at)
         VALUES ('user-1', 'plus', 'active', 100000, 1)`
      )
      .run()
    const insertItem = d1.raw.prepare(
      `INSERT INTO sync_items (
         id, user_id, vault_id, item_type, item_id, blob_key, size_bytes,
         content_hash, version, crypto_version, operation, signature,
         server_cursor, deleted_at, created_at, updated_at
       ) VALUES (?, 'user-1', 'vault-1', ?, ?, ?, ?, ?, 1, 1, 'update', 'sig', ?, ?, 1, 1)`
    )
    const items: Array<[string, number, number | null]> = [
      ['note', 1000, null],
      ['journal', 500, null],
      ['task', 300, null],
      ['project', 200, null],
      ['note', 9000, 1]
    ]
    items.forEach(([type, size, deletedAt], i) =>
      insertItem.run(
        `row-${i}`,
        type,
        `item-${i}`,
        `blob-${i}`,
        size,
        `hash-${i}`,
        i + 1,
        deletedAt
      )
    )
    const insertChunk = d1.raw.prepare(
      `INSERT INTO blob_chunks (id, hash, user_id, vault_id, r2_key, size_bytes, ref_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
    )
    const chunks: Array<[string, string, string, number, number]> = [
      ['live', 'user-1', 'vault-1', 2000, 1],
      ['shared', 'user-1', 'vault-2', 700, 3],
      ['dead', 'user-1', 'vault-1', 900, 0],
      ['held', 'user-1', 'vault-1', 400, 0],
      ['foreign', 'user-2', 'vault-1', 10_000, 1]
    ]
    for (const [hash, userId, vaultId, size, refCount] of chunks) {
      insertChunk.run(`id-${hash}`, hash, userId, vaultId, `key-${hash}`, size, refCount)
    }
    d1.raw
      .prepare(
        `INSERT INTO attachment_chunk_holds (user_id, vault_id, holder_id, chunk_hash, created_at)
         VALUES ('user-1', 'vault-1', 'holder', 'held', 1)`
      )
      .run()

    // #when
    const result = await getStorageBreakdown(d1.db, 'user-1')
    d1.close()

    // #then
    expect(result).toEqual({
      used: 5000,
      limit: 100_000,
      breakdown: { notes: 1500, attachments: 3100, crdt: 0, other: 500 }
    })
  })

  it('should return all zeros when user has no items', async () => {
    // #given
    const db = defaultStmts()

    // #when
    const result = await getStorageBreakdown(db as unknown as D1Database, 'user-1')

    // #then
    expect(result.used).toBe(5000)
    expect(result.limit).toBe(100_000)
    expect(result.breakdown).toEqual({ notes: 0, attachments: 0, crdt: 0, other: 0 })
  })

  it('should throw 404 when user not found', async () => {
    // #given
    const db = defaultStmts({
      user: createMockStatement()
    })

    // #when / #then
    let e: unknown
    try {
      await getStorageBreakdown(db as unknown as D1Database, 'ghost')
      expect.fail('should have thrown')
    } catch (thrown) {
      e = thrown
    }
    expect((e as { statusCode: number }).statusCode).toBe(404)
    expect((e as { code: string }).code).toBe('NOT_FOUND')
  })

  it('should include crdt snapshots and updates in crdt category', async () => {
    // #given
    const crdt = createMockStatement({
      first: vi.fn().mockResolvedValue({ total_bytes: 4200 })
    })
    const db = defaultStmts({
      crdt
    })

    // #when
    const result = await getStorageBreakdown(db as unknown as D1Database, 'user-1')

    // #then
    expect(result.breakdown.crdt).toBe(4200)
    const crdtSql = db.prepare.mock.calls.find(
      (c: string[]) => typeof c[0] === 'string' && c[0].includes('crdt_snapshots')
    )?.[0]
    expect(crdtSql).toContain('crdt_updates')
  })

  it('should exclude deleted items via SQL WHERE clause', async () => {
    // #given
    const db = defaultStmts()

    // #when
    await getStorageBreakdown(db as unknown as D1Database, 'user-1')

    // #then
    const syncItemsCall = db.prepare.mock.calls.find(
      (c: string[]) => typeof c[0] === 'string' && c[0].includes('sync_items')
    )
    expect(syncItemsCall).toBeDefined()
    expect(syncItemsCall![0]).toContain('deleted_at IS NULL')
  })
})
