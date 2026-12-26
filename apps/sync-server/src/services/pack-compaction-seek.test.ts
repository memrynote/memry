import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryR2, createSqliteD1, type SqliteD1 } from '../__tests__/d1-sqlite'
import { compactOneRange, compactVault } from './pack-compaction'
import { parsePack } from './pack-format'
import { recordSelectionQuery } from './pack-record-selection'
import { MAX_PACKED_ITEM_BYTES, PACK_MAX_ITEMS } from './pack-selection'
import { healSnapshotRemainder } from './pack-snapshot-heal'
import { snapshotRemainderQuery, snapshotSelectionQuery } from './pack-snapshot-selection'

/**
 * Query-plan, row-read, tie-breaking, and freshness regressions for pack
 * compaction selection (migration 0031 + removal of loadSnapshotMeta).
 *
 * Uses real SQLite provisioned by the real migration files so EXPLAIN QUERY
 * PLAN, tie-break pagination, and metadata capture are verified deterministically
 * without wall-clock timing.
 */

const USER = 'user-pack-seek'
const OTHER_USER = 'user-pack-other'
const VAULT = 'vault-main'
const SCOPE = { userId: USER, vaultId: VAULT }

interface CapturedQuery {
  sql: string
  bindings: unknown[]
}

const wrapSpyDb = (inner: D1Database) => {
  const queries: CapturedQuery[] = []
  const stmtMeta = new WeakMap<D1PreparedStatement, CapturedQuery>()

  const wrapBound = (bound: D1PreparedStatement, meta: CapturedQuery): D1PreparedStatement => {
    const proxy = {
      bind: (...args: unknown[]) => {
        const next = bound.bind(...args)
        const nextMeta = { sql: meta.sql, bindings: args }
        const nextProxy = wrapBound(next, nextMeta)
        stmtMeta.set(nextProxy, nextMeta)
        return nextProxy
      },
      first: async <T = unknown>(column?: string) => {
        queries.push(meta)
        return column === undefined ? bound.first<T>() : bound.first<T>(column)
      },
      all: async <T = Record<string, unknown>>() => {
        queries.push(meta)
        return bound.all<T>()
      },
      run: async <T = Record<string, unknown>>() => {
        queries.push(meta)
        return bound.run<T>()
      },
      raw: async <T = unknown[]>(options?: { columnNames?: boolean }) =>
        options ? bound.raw<T>(options as { columnNames: true }) : bound.raw<T>(),
      __inner: bound
    } as unknown as D1PreparedStatement
    stmtMeta.set(proxy, meta)
    return proxy
  }

  const unwrap = (stmt: D1PreparedStatement): D1PreparedStatement =>
    (stmt as unknown as { __inner?: D1PreparedStatement }).__inner ?? stmt

  const db = {
    prepare: (sql: string) => wrapBound(inner.prepare(sql), { sql, bindings: [] }),
    batch: async <T = unknown>(statements: D1PreparedStatement[]) => {
      for (const stmt of statements) {
        const meta = stmtMeta.get(stmt)
        if (meta) queries.push(meta)
      }
      return inner.batch<T>(statements.map(unwrap))
    },
    exec: (sql: string) => inner.exec(sql)
  } as unknown as D1Database

  return {
    db,
    queries,
    reset: () => {
      queries.length = 0
    }
  }
}

let harness: SqliteD1
let storage: R2Bucket

const seedUsers = (): void => {
  for (const [id, email] of [
    [USER, 'seek@example.com'],
    [OTHER_USER, 'other@example.com']
  ] as const) {
    harness.raw
      .prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES (?, ?, 'otp', 1, 1)`
      )
      .run(id, email)
    harness.raw
      .prepare(
        `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
         VALUES (?, ?, 'Desktop', 'macos', '1.0.0', 'pk', 1, 1)`
      )
      .run(`dev-${id}`, id)
  }
}

const seedSnapshot = async (opts: {
  userId?: string
  vaultId?: string
  noteId: string
  createdAt: number
  sequenceNum?: number
  revision?: string
  blobKey?: string
  bytes?: Uint8Array
}): Promise<string> => {
  const userId = opts.userId ?? USER
  const vaultId = opts.vaultId ?? VAULT
  const seq = opts.sequenceNum ?? 1
  const rev = opts.revision ?? `rev-${opts.noteId}-${seq}`
  const bytes = opts.bytes ?? new Uint8Array(32).fill((opts.noteId.length + seq) % 251)
  const blobKey = opts.blobKey ?? `${userId}/vaults/${vaultId}/crdt/${opts.noteId}/snapshot/v${seq}`
  harness.raw
    .prepare(
      `INSERT INTO crdt_snapshots
         (id, user_id, vault_id, note_id, blob_key, sequence_num, size_bytes, signer_device_id, created_at, revision)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      `snap-${userId}-${vaultId}-${opts.noteId}`,
      userId,
      vaultId,
      opts.noteId,
      blobKey,
      seq,
      bytes.byteLength,
      `dev-${userId}`,
      opts.createdAt,
      rev
    )
  await storage.put(blobKey, bytes.slice().buffer)
  return blobKey
}

const seedRecord = (opts: {
  userId?: string
  vaultId?: string
  itemId: string
  type?: string
  cursor: number
  updatedAt?: number
}): void => {
  const userId = opts.userId ?? USER
  const vaultId = opts.vaultId ?? VAULT
  const type = opts.type ?? 'task'
  harness.raw
    .prepare(
      `INSERT INTO sync_items
         (id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash,
          version, crypto_version, operation, server_cursor, signer_device_id, signature, clock, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 64, 'hash', 1, 1, 'update', ?, ?, 'sig', '{}', ?, ?)`
    )
    .run(
      `rec-${userId}-${vaultId}-${opts.cursor}`,
      userId,
      vaultId,
      type,
      opts.itemId,
      `${userId}/vaults/${vaultId}/items-v3/${type}/${opts.itemId}/hash`,
      opts.cursor,
      `dev-${userId}`,
      opts.updatedAt ?? 1000,
      opts.updatedAt ?? 1000
    )
}

const explain = (sql: string, bind: unknown[]): string[] =>
  (
    harness.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...bind) as Array<{
      detail: string
    }>
  ).map((row) => row.detail)

const packOf = async (key: string): Promise<Uint8Array> => {
  const obj = await storage.get(key)
  if (!obj) throw new Error(`missing pack object: ${key}`)
  return new Uint8Array(await obj.arrayBuffer())
}

beforeEach(() => {
  harness = createSqliteD1()
  storage = createMemoryR2()
  seedUsers()
})

afterEach(() => {
  harness.close()
  vi.restoreAllMocks()
})

describe('pack compaction seek query plans', () => {
  it('uses exact index seeks with no temp B-tree before and after ANALYZE', async () => {
    // Seed enough rows across two users so ANALYZE has realistic cardinality stats.
    for (let i = 1; i <= 400; i++) {
      seedRecord({ itemId: `item-${i}`, cursor: i })
      await seedSnapshot({
        noteId: `note-${String(i).padStart(4, '0')}`,
        createdAt: 1700000000 + Math.floor(i / 5),
        sequenceNum: i
      })
    }
    for (let i = 1; i <= 50; i++) {
      seedRecord({ userId: OTHER_USER, itemId: `other-${i}`, cursor: i })
      await seedSnapshot({
        userId: OTHER_USER,
        noteId: `other-${i}`,
        createdAt: 1700000000 + i
      })
    }

    const assertPlans = (): void => {
      const rec = recordSelectionQuery(
        SCOPE,
        { last_sort_value: 200, last_sort_tiebreak: 'task:item-200' },
        PACK_MAX_ITEMS
      )
      const recPlan = explain(rec.sql, rec.bind)
      expect(recPlan).toEqual([
        'SEARCH sync_items USING INDEX idx_sync_user_cursor (user_id=? AND vault_id=? AND server_cursor>?)'
      ])

      const snap = snapshotSelectionQuery(
        SCOPE,
        { last_sort_value: 1700000040, last_sort_tiebreak: 'note-0200' },
        PACK_MAX_ITEMS
      )
      const snapPlan = explain(snap.sql, snap.bind)
      expect(snapPlan).toEqual([
        'SEARCH s USING INDEX idx_crdt_snapshots_created_note (user_id=? AND vault_id=? AND (created_at,note_id)>(?,?))'
      ])

      const rem = snapshotRemainderQuery(
        SCOPE,
        { last_sort_value: 1700000040, last_sort_tiebreak: 'note-0200' },
        MAX_PACKED_ITEM_BYTES,
        PACK_MAX_ITEMS
      )
      const remPlan = explain(rem.sql, rem.bind)
      expect(remPlan[0]).toBe(
        'SEARCH s USING INDEX idx_crdt_snapshots_created_note (user_id=? AND vault_id=? AND (created_at,note_id)<(?,?))'
      )
      expect(remPlan.some((line) => line.includes('USE TEMP B-TREE'))).toBe(false)
      expect(remPlan.some((line) => /\bSCAN s\b/.test(line))).toBe(false)
    }

    // Before ANALYZE
    assertPlans()

    // After ANALYZE
    harness.raw.exec('ANALYZE')
    assertPlans()
  })
})

describe('snapshot metadata selection without loadSnapshotMeta', () => {
  it('builds a full 256-snapshot pack with zero blob_key IN queries and exact metadata', async () => {
    for (let i = 0; i < 300; i++) {
      await seedSnapshot({
        noteId: `note-${String(i).padStart(4, '0')}`,
        createdAt: 1700000000 + Math.floor(i / 4),
        sequenceNum: i + 10,
        revision: `rev-snap-${i}`
      })
    }

    const spy = wrapSpyDb(harness.db)
    const result = await compactOneRange(spy.db, storage, SCOPE, 'crdt_snapshot')

    expect(result.built).toBe(true)
    expect(result.itemCount).toBe(PACK_MAX_ITEMS)
    // Eliminated loadSnapshotMeta: zero chunked blob_key IN queries.
    expect(spy.queries.filter((q) => q.sql.includes('blob_key IN'))).toEqual([])

    const parsed = await parsePack(await packOf(result.packKey!))
    expect(parsed.entries).toHaveLength(PACK_MAX_ITEMS)
    for (let i = 0; i < PACK_MAX_ITEMS; i++) {
      expect(parsed.entries[i].id).toBe(`note-${String(i).padStart(4, '0')}`)
      expect(parsed.entries[i].meta).toEqual({
        sequenceNum: i + 10,
        revision: `rev-snap-${i}`
      })
    }
  })

  it('preserves snapshot freshness metadata in healSnapshotRemainder without loadSnapshotMeta', async () => {
    for (let i = 0; i < 4; i++) {
      await seedSnapshot({
        noteId: `kept-${i}`,
        createdAt: 1000,
        sequenceNum: i + 1,
        revision: `rev-kept-${i}`
      })
    }
    await seedSnapshot({
      noteId: 'late-1',
      createdAt: 2000,
      sequenceNum: 50,
      revision: 'rev-late-1'
    })
    expect((await compactOneRange(harness.db, storage, SCOPE, 'crdt_snapshot')).built).toBe(true)

    // Add remainder snapshots below the watermark at second 1000.
    for (let i = 0; i < 3; i++) {
      await seedSnapshot({
        noteId: `left-${i}`,
        createdAt: 1000,
        sequenceNum: 100 + i,
        revision: `rev-left-${i}`
      })
    }

    const spy = wrapSpyDb(harness.db)
    const healed = await healSnapshotRemainder(spy.db, storage, SCOPE)

    expect(healed.built).toBe(true)
    expect(healed.itemCount).toBe(3)
    expect(spy.queries.filter((q) => q.sql.includes('blob_key IN'))).toEqual([])

    const parsed = await parsePack(await packOf(healed.packKey!))
    expect(parsed.entries.map((entry) => ({ id: entry.id, meta: entry.meta }))).toEqual([
      { id: 'left-0', meta: { sequenceNum: 100, revision: 'rev-left-0' } },
      { id: 'left-1', meta: { sequenceNum: 101, revision: 'rev-left-1' } },
      { id: 'left-2', meta: { sequenceNum: 102, revision: 'rev-left-2' } }
    ])
  })
})

describe('differential selection equivalence and same-created_at tie breaking', () => {
  it('matches legacy OR-predicate selection across random timestamps, heavy ties, and record cursors', async () => {
    // Deterministic LCG PRNG for reproducible random timestamps & ties.
    let state = 42
    const nextInt = (max: number): number => {
      state = (state * 1664525 + 1013904223) >>> 0
      return state % max
    }

    const timestamps = [1700000100, 1700000101, 1700000102, 1700000200, 1700000200, 1700000200]
    for (let i = 1; i <= 180; i++) {
      seedRecord({ itemId: `r-${String(i).padStart(4, '0')}`, cursor: i * 3 })
      const ts = timestamps[nextInt(timestamps.length)]
      await seedSnapshot({
        noteId: `n-${String(nextInt(10000)).padStart(4, '0')}-${i}`,
        createdAt: ts,
        sequenceNum: i,
        revision: `rev-${i}`
      })
    }
    // Noise in another user/vault must never leak into selection.
    for (let i = 1; i <= 20; i++) {
      seedRecord({ userId: OTHER_USER, itemId: `other-${i}`, cursor: i })
      await seedSnapshot({
        userId: OTHER_USER,
        noteId: `other-${i}`,
        createdAt: 1700000100
      })
    }

    // Walk snapshots in small pages of 17 so page boundaries repeatedly cut through ties.
    let snapWm = { last_sort_value: 0, last_sort_tiebreak: '' }
    let totalSnaps = 0
    for (;;) {
      const legacy = harness.raw
        .prepare(
          `SELECT created_at AS sort_key, note_id AS tiebreak, blob_key, size_bytes, sequence_num, revision
           FROM crdt_snapshots
           WHERE user_id = ? AND vault_id = ?
             AND (created_at > ? OR (created_at = ? AND note_id > ?))
           ORDER BY created_at ASC, note_id ASC
           LIMIT ?`
        )
        .all(
          USER,
          VAULT,
          snapWm.last_sort_value,
          snapWm.last_sort_value,
          snapWm.last_sort_tiebreak,
          17
        )

      const q = snapshotSelectionQuery(SCOPE, snapWm, 17)
      const current = harness.raw
        .prepare(q.sql)
        .all(...q.bind)
        .map((row) => {
          const r = row as {
            sort_key: number
            tiebreak: string
            blob_key: string
            size_bytes: number
            sequence_num: number
            revision: string
          }
          return {
            sort_key: r.sort_key,
            tiebreak: r.tiebreak,
            blob_key: r.blob_key,
            size_bytes: r.size_bytes,
            sequence_num: r.sequence_num,
            revision: r.revision
          }
        })

      expect(current).toEqual(legacy)
      if (current.length === 0) break
      totalSnaps += current.length
      const last = current[current.length - 1]
      snapWm = { last_sort_value: last.sort_key, last_sort_tiebreak: last.tiebreak }
    }
    expect(totalSnaps).toBe(180)

    // Walk records in pages of 23 and compare against legacy OR query.
    let recWm = { last_sort_value: 0, last_sort_tiebreak: '' }
    let totalRecs = 0
    for (;;) {
      const legacy = harness.raw
        .prepare(
          `SELECT server_cursor AS sort_key, item_type || ':' || item_id AS tiebreak, blob_key, size_bytes
           FROM sync_items
           WHERE user_id = ? AND vault_id = ?
             AND (server_cursor > ? OR (server_cursor = ? AND (item_type || ':' || item_id) > ?))
           ORDER BY server_cursor ASC, tiebreak ASC
           LIMIT ?`
        )
        .all(
          USER,
          VAULT,
          recWm.last_sort_value,
          recWm.last_sort_value,
          recWm.last_sort_tiebreak,
          23
        )

      const q = recordSelectionQuery(SCOPE, recWm, 23)
      const current = harness.raw
        .prepare(q.sql)
        .all(...q.bind)
        .map((row) => {
          const r = row as {
            sort_key: number
            tiebreak: string
            blob_key: string
            size_bytes: number
          }
          return {
            sort_key: r.sort_key,
            tiebreak: r.tiebreak,
            blob_key: r.blob_key,
            size_bytes: r.size_bytes
          }
        })

      expect(current).toEqual(legacy)
      if (current.length === 0) break
      totalRecs += current.length
      const last = current[current.length - 1]
      recWm = { last_sort_value: last.sort_key, last_sort_tiebreak: last.tiebreak }
    }
    expect(totalRecs).toBe(180)
  })

  it('paginates 300 snapshots sharing the exact same created_at cleanly across packs', async () => {
    const tieTs = 1700000000
    for (let i = 0; i < 300; i++) {
      await seedSnapshot({
        noteId: `tie-${String(i).padStart(4, '0')}`,
        createdAt: tieTs,
        sequenceNum: i + 1,
        revision: `rev-tie-${i + 1}`
      })
    }

    const first = await compactOneRange(harness.db, storage, SCOPE, 'crdt_snapshot')
    expect(first.built).toBe(true)
    expect(first.itemCount).toBe(256)

    const wm1 = harness.raw
      .prepare(
        `SELECT last_sort_value, last_sort_tiebreak FROM pack_watermarks WHERE user_id = ? AND item_kind = 'crdt_snapshot'`
      )
      .get(USER) as { last_sort_value: number; last_sort_tiebreak: string }
    expect(wm1).toEqual({ last_sort_value: tieTs, last_sort_tiebreak: 'tie-0255' })

    // Second pass rolls the 44 remaining ties into the colliding pack at tieTs.
    const second = await compactOneRange(harness.db, storage, SCOPE, 'crdt_snapshot')
    expect(second.built).toBe(true)
    expect(second.itemCount).toBe(300)

    const wm2 = harness.raw
      .prepare(
        `SELECT last_sort_value, last_sort_tiebreak FROM pack_watermarks WHERE user_id = ? AND item_kind = 'crdt_snapshot'`
      )
      .get(USER) as { last_sort_value: number; last_sort_tiebreak: string }
    expect(wm2).toEqual({ last_sort_value: tieTs, last_sort_tiebreak: 'tie-0299' })

    const parsed = await parsePack(await packOf(second.packKey!))
    expect(parsed.entries).toHaveLength(300)
    expect(parsed.entries[0]).toMatchObject({
      id: 'tie-0000',
      meta: { sequenceNum: 1, revision: 'rev-tie-1' }
    })
    expect(parsed.entries[299]).toMatchObject({
      id: 'tie-0299',
      meta: { sequenceNum: 300, revision: 'rev-tie-300' }
    })
  })
})

describe('mid-build freshness invariant and empty vault', () => {
  it('never advertises snapshot metadata newer than fetched bytes when a push lands mid-build', async () => {
    const stableKey = `${USER}/vaults/${VAULT}/crdt/note-race/snapshot`
    await seedSnapshot({
      noteId: 'note-race',
      createdAt: 1000,
      sequenceNum: 1,
      revision: 'rev-v1',
      blobKey: stableKey,
      bytes: new Uint8Array(32).fill(1)
    })

    // Intercept the R2 GET (after selection, before bytes are read) and simulate
    // a newer snapshot write overwriting both D1 metadata and R2 bytes in place.
    const realGet = storage.get.bind(storage)
    vi.spyOn(storage, 'get').mockImplementation(async (key: string) => {
      if (key === stableKey) {
        harness.raw
          .prepare(
            `UPDATE crdt_snapshots SET sequence_num = 2, revision = 'rev-v2' WHERE user_id = ? AND note_id = 'note-race'`
          )
          .run(USER)
        await storage.put(stableKey, new Uint8Array(32).fill(2).buffer)
      }
      return realGet(key)
    })

    const result = await compactOneRange(harness.db, storage, SCOPE, 'crdt_snapshot')
    expect(result.built).toBe(true)

    const parsed = await parsePack(await packOf(result.packKey!))
    // Advertised meta came from selection BEFORE the R2 GET (v1), while bytes
    // are v2 -> safe direction (client under-trusts pack and falls back to GET).
    expect(parsed.entries[0].meta).toEqual({ sequenceNum: 1, revision: 'rev-v1' })
  })

  it('rejects a snapshot pack when a mid-build push rotates the blob_key', async () => {
    const v1Key = await seedSnapshot({
      noteId: 'note-rotate',
      createdAt: 1000,
      sequenceNum: 1,
      revision: 'rev-v1'
    })

    const realGet = storage.get.bind(storage)
    vi.spyOn(storage, 'get').mockImplementation(async (key: string) => {
      if (key === v1Key) {
        harness.raw
          .prepare(
            `UPDATE crdt_snapshots SET blob_key = ?, sequence_num = 2, revision = 'rev-v2'
             WHERE user_id = ? AND note_id = 'note-rotate'`
          )
          .run(`${USER}/vaults/${VAULT}/crdt/note-rotate/snapshot/v2`, USER)
      }
      return realGet(key)
    })

    const result = await compactOneRange(harness.db, storage, SCOPE, 'crdt_snapshot')
    expect(result.built).toBe(false)
    expect(result.reason).toBe('unlisted')
  })

  it('handles an empty vault cleanly without errors or watermark writes', async () => {
    const results = await compactVault(harness.db, storage, SCOPE)
    expect(results.map((r) => ({ built: r.built, reason: r.reason }))).toEqual([
      { built: false, reason: 'not_ready' },
      { built: false, reason: 'not_ready' }
    ])
    expect(harness.raw.prepare('SELECT COUNT(*) AS c FROM pack_watermarks').get()).toEqual({ c: 0 })
    expect(harness.raw.prepare('SELECT COUNT(*) AS c FROM pack_index').get()).toEqual({ c: 0 })
  })
})
