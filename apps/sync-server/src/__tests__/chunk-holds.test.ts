import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { holdChunks, releaseHolds } from '../services/chunk-holds'
import { cleanupOrphanedBlobChunks } from '../services/cleanup'
import { createMemoryR2, createSqliteD1, type SqliteD1 } from './d1-sqlite'

const USER_ID = 'user-1'
const VAULT_ID = 'vault-1'
const HOLDER_A = 'a'.repeat(64)
const HOLDER_B = 'b'.repeat(64)

// #3022: holds keep a reused image's chunks alive after the upload's own
// reference is gone, are idempotent per holder, and refund the bytes once.
describe('attachment chunk holds (#3022)', () => {
  let d1: SqliteD1
  let storage: R2Bucket

  const insertChunk = (hash: string, refCount: number): string => {
    const key = `${USER_ID}/vaults/${VAULT_ID}/chunks/${hash}`
    d1.raw
      .prepare(
        `INSERT INTO blob_chunks (id, hash, user_id, vault_id, r2_key, size_bytes, ref_count, created_at)
         VALUES (?, ?, ?, ?, ?, 100, ?, 1)`
      )
      .run(`id-${hash}`, hash, USER_ID, VAULT_ID, key, refCount)
    return key
  }

  const storageUsed = (): number =>
    (
      d1.raw.prepare('SELECT storage_used FROM users WHERE id = ?').get(USER_ID) as {
        storage_used: number
      }
    ).storage_used

  const chunkHashes = (): string[] =>
    (
      d1.raw.prepare('SELECT hash FROM blob_chunks ORDER BY hash').all() as Array<{ hash: string }>
    ).map((row) => row.hash)

  const setRefCount = (hash: string, refCount: number): void => {
    d1.raw.prepare('UPDATE blob_chunks SET ref_count = ? WHERE hash = ?').run(refCount, hash)
  }

  beforeEach(() => {
    d1 = createSqliteD1()
    storage = createMemoryR2()
    d1.raw
      .prepare(
        `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
         VALUES (?, 'holds@example.com', 1, 'otp', 1000, 0, 1, 1)`
      )
      .run(USER_ID)
  })

  afterEach(() => d1.close())

  it('keeps a held chunk through the orphan sweep after its upload ref is gone', async () => {
    const key = insertChunk('h1', 1)
    await storage.put(key, new ArrayBuffer(100))

    expect(
      await holdChunks(d1.db, USER_ID, VAULT_ID, [{ holderId: HOLDER_A, chunkHashes: ['h1'] }])
    ).toEqual([])
    setRefCount('h1', 0)

    expect(await cleanupOrphanedBlobChunks(d1.db, storage)).toBe(0)
    expect(chunkHashes()).toEqual(['h1'])
    expect(await storage.head(key)).not.toBeNull()

    await releaseHolds(d1.db, USER_ID, VAULT_ID, [HOLDER_A])
    expect(await cleanupOrphanedBlobChunks(d1.db, storage)).toBe(1)
    expect(chunkHashes()).toEqual([])
  })

  it('reports a holder whose chunk is gone or dead as missing and holds none of it', async () => {
    insertChunk('live', 1)
    insertChunk('dead', 0)

    const missing = await holdChunks(d1.db, USER_ID, VAULT_ID, [
      { holderId: HOLDER_A, chunkHashes: ['live', 'reaped'] },
      { holderId: HOLDER_B, chunkHashes: ['dead'] }
    ])

    expect(missing).toEqual([HOLDER_A, HOLDER_B])
    const holds = d1.raw.prepare('SELECT holder_id, chunk_hash FROM attachment_chunk_holds').all()
    expect(holds).toEqual([{ holder_id: HOLDER_A, chunk_hash: 'live' }])
  })

  it('treats a repeated hold as one hold', async () => {
    insertChunk('h1', 1)
    const hold = () =>
      holdChunks(d1.db, USER_ID, VAULT_ID, [{ holderId: HOLDER_A, chunkHashes: ['h1', 'h1'] }])

    expect(await hold()).toEqual([])
    expect(await hold()).toEqual([])
    setRefCount('h1', 0)

    // One release drops it: a second count would have kept the chunk alive.
    expect(await releaseHolds(d1.db, USER_ID, VAULT_ID, [HOLDER_A])).toBe(1)
    expect(await cleanupOrphanedBlobChunks(d1.db, storage)).toBe(1)
  })

  it('refunds a chunk once when its last hold is released twice', async () => {
    insertChunk('h1', 1)
    await holdChunks(d1.db, USER_ID, VAULT_ID, [
      { holderId: HOLDER_A, chunkHashes: ['h1'] },
      { holderId: HOLDER_B, chunkHashes: ['h1'] }
    ])
    setRefCount('h1', 0)

    expect(await releaseHolds(d1.db, USER_ID, VAULT_ID, [HOLDER_A])).toBe(1)
    expect(storageUsed()).toBe(1000)
    expect(await releaseHolds(d1.db, USER_ID, VAULT_ID, [HOLDER_B])).toBe(1)
    expect(storageUsed()).toBe(900)
    expect(await releaseHolds(d1.db, USER_ID, VAULT_ID, [HOLDER_B, HOLDER_A])).toBe(0)
    expect(storageUsed()).toBe(900)
  })

  // #3034: two devices releasing the last two holds at once must refund once.
  it('refunds a chunk once when its last two holds are released concurrently', async () => {
    insertChunk('h1', 0)
    d1.raw
      .prepare(
        `INSERT INTO attachment_chunk_holds (user_id, vault_id, holder_id, chunk_hash, created_at)
         VALUES (?, ?, ?, 'h1', 1), (?, ?, ?, 'h1', 1)`
      )
      .run(USER_ID, VAULT_ID, HOLDER_A, USER_ID, VAULT_ID, HOLDER_B)

    const released = await Promise.all([
      releaseHolds(d1.db, USER_ID, VAULT_ID, [HOLDER_A]),
      releaseHolds(d1.db, USER_ID, VAULT_ID, [HOLDER_B])
    ])

    expect(released).toEqual([1, 1])
    expect(storageUsed()).toBe(900)
  })

  it('does not refund a released chunk that an upload still references', async () => {
    insertChunk('h1', 1)
    await holdChunks(d1.db, USER_ID, VAULT_ID, [{ holderId: HOLDER_A, chunkHashes: ['h1'] }])

    await releaseHolds(d1.db, USER_ID, VAULT_ID, [HOLDER_A])

    expect(storageUsed()).toBe(1000)
    expect(await cleanupOrphanedBlobChunks(d1.db, storage)).toBe(0)
  })

  it('refunds a shared chunk once when multiple holders are released in the same batch', async () => {
    insertChunk('shared', 0)
    insertChunk('only-a', 0)
    insertChunk('only-b', 0)
    d1.raw
      .prepare(
        `INSERT INTO attachment_chunk_holds (user_id, vault_id, holder_id, chunk_hash, created_at)
         VALUES
           (?, ?, ?, 'shared', 1),
           (?, ?, ?, 'only-a', 1),
           (?, ?, ?, 'shared', 1),
           (?, ?, ?, 'only-b', 1)`
      )
      .run(
        USER_ID,
        VAULT_ID,
        HOLDER_A,
        USER_ID,
        VAULT_ID,
        HOLDER_A,
        USER_ID,
        VAULT_ID,
        HOLDER_B,
        USER_ID,
        VAULT_ID,
        HOLDER_B
      )

    const released = await releaseHolds(d1.db, USER_ID, VAULT_ID, [HOLDER_A, HOLDER_B, HOLDER_A])

    expect(released).toBe(4)
    expect(storageUsed()).toBe(700)
    expect(d1.raw.prepare('SELECT COUNT(*) AS n FROM attachment_chunk_holds').get()).toEqual({
      n: 0
    })
  })

  it('resets changes() on a 0-row DELETE after a 1-row UPDATE inside the same release batch', async () => {
    // Pair 0 (HOLDER_A, c1) deletes 1 row and updates users (changes()=1).
    // Before the batch executes, a concurrent worker deletes and refunds Pair 1
    // (HOLDER_B, c2). Pair 1's DELETE then touches 0 rows and must reset
    // changes() to 0 so c2 is never refunded twice.
    insertChunk('c1', 0)
    insertChunk('c2', 0)
    d1.raw
      .prepare(
        `INSERT INTO attachment_chunk_holds (user_id, vault_id, holder_id, chunk_hash, created_at)
         VALUES (?, ?, ?, 'c1', 1), (?, ?, ?, 'c2', 1)`
      )
      .run(USER_ID, VAULT_ID, HOLDER_A, USER_ID, VAULT_ID, HOLDER_B)

    let injectedConcurrentRelease = false
    let concurrentReleased = -1
    let storageAfterConcurrent = -1
    const racedDb = {
      prepare: (sql: string) => d1.db.prepare(sql),
      exec: (sql: string) => d1.db.exec(sql),
      batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
        if (!injectedConcurrentRelease) {
          injectedConcurrentRelease = true
          concurrentReleased = await releaseHolds(d1.db, USER_ID, VAULT_ID, [HOLDER_B])
          storageAfterConcurrent = storageUsed()
        }
        return d1.db.batch<T>(stmts)
      }
    } as unknown as D1Database

    const released = await releaseHolds(racedDb, USER_ID, VAULT_ID, [HOLDER_A, HOLDER_B])

    expect(concurrentReleased).toBe(1)
    expect(storageAfterConcurrent).toBe(900)
    expect(released).toBe(1)
    expect(storageUsed()).toBe(800)
  })

  it('handles empty inputs and unknown holders without issuing writes', async () => {
    let trips = 0
    const countingDb = {
      prepare: (sql: string) => {
        const stmt = d1.db.prepare(sql)
        const wrap = (inner: D1PreparedStatement): D1PreparedStatement =>
          ({
            bind: (...args: unknown[]) => wrap(inner.bind(...args)),
            first: async (col?: string) => {
              trips++
              return col === undefined ? inner.first() : inner.first(col)
            },
            all: async () => {
              trips++
              return inner.all()
            },
            run: async () => {
              trips++
              return inner.run()
            },
            raw: async () => inner.raw()
          }) as unknown as D1PreparedStatement
        return wrap(stmt)
      },
      batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
        trips++
        return d1.db.batch<T>(stmts)
      }
    } as unknown as D1Database

    expect(await holdChunks(countingDb, USER_ID, VAULT_ID, [])).toEqual([])
    expect(
      await holdChunks(countingDb, USER_ID, VAULT_ID, [{ holderId: HOLDER_A, chunkHashes: [] }])
    ).toEqual([])
    expect(await releaseHolds(countingDb, USER_ID, VAULT_ID, [])).toBe(0)
    expect(trips).toBe(0)

    expect(await releaseHolds(countingDb, USER_ID, VAULT_ID, [HOLDER_A, HOLDER_B])).toBe(0)
    expect(trips).toBe(1)
  })

  it('handles duplicate holder entries in holdChunks and >90 chunks per holder under D1 bind limit', async () => {
    const hashes = Array.from({ length: 105 }, (_, i) => `chunk-${String(i).padStart(3, '0')}`)
    for (const hash of hashes) {
      insertChunk(hash, 1)
    }
    insertChunk('dead-chunk', 0)

    const missing = await holdChunks(d1.db, USER_ID, VAULT_ID, [
      { holderId: HOLDER_A, chunkHashes: [...hashes, hashes[0]] },
      { holderId: HOLDER_B, chunkHashes: [hashes[0], 'dead-chunk'] },
      { holderId: HOLDER_B, chunkHashes: [hashes[0]] }
    ])

    expect(missing).toEqual([HOLDER_B])
    expect(
      d1.raw
        .prepare('SELECT COUNT(*) AS n FROM attachment_chunk_holds WHERE holder_id = ?')
        .get(HOLDER_A)
    ).toEqual({ n: 105 })
    expect(
      d1.raw
        .prepare('SELECT COUNT(*) AS n FROM attachment_chunk_holds WHERE holder_id = ?')
        .get(HOLDER_B)
    ).toEqual({ n: 1 })
  })

  it('chunks >90 holders on release and refunds shared chunks once across batch boundaries', async () => {
    const holderCount = 105
    d1.raw.prepare('UPDATE users SET storage_used = 100000 WHERE id = ?').run(USER_ID)
    const holderIds = Array.from(
      { length: holderCount },
      (_, i) => `h${String(i).padStart(63, '0')}`
    )

    // Each holder has 1 unique chunk + every holder shares 'shared-all' (210 hold pairs total,
    // spanning >90 holders on SELECT and 6 batches of 40 pairs on DELETE/UPDATE).
    insertChunk('shared-all', 1)
    const holds = holderIds.map((holderId, i) => {
      const uniqueHash = `u-${String(i).padStart(3, '0')}`
      insertChunk(uniqueHash, 1)
      return { holderId, chunkHashes: [uniqueHash, 'shared-all'] }
    })

    expect(await holdChunks(d1.db, USER_ID, VAULT_ID, holds)).toEqual([])
    d1.raw.prepare('UPDATE blob_chunks SET ref_count = 0').run()

    const released = await releaseHolds(d1.db, USER_ID, VAULT_ID, holderIds)

    expect(released).toBe(holderCount * 2)
    // 105 unique chunks + 1 shared chunk = 106 chunks * 100 bytes = 10,600 bytes refunded.
    expect(storageUsed()).toBe(100000 - (holderCount + 1) * 100)
    expect(d1.raw.prepare('SELECT COUNT(*) AS n FROM attachment_chunk_holds').get()).toEqual({
      n: 0
    })
  })

  it('keeps D1 roundtrips bounded when holding and releasing 50 holders x 3 chunks', async () => {
    d1.raw.prepare('UPDATE users SET storage_used = 50000 WHERE id = ?').run(USER_ID)
    let trips = 0
    const countingDb = {
      prepare: (sql: string) => {
        const stmt = d1.db.prepare(sql)
        const wrap = (inner: D1PreparedStatement): D1PreparedStatement =>
          ({
            bind: (...args: unknown[]) => wrap(inner.bind(...args)),
            first: async (col?: string) => {
              trips++
              return col === undefined ? inner.first() : inner.first(col)
            },
            all: async () => {
              trips++
              return inner.all()
            },
            run: async () => {
              trips++
              return inner.run()
            },
            raw: async () => inner.raw(),
            __inner: inner
          }) as unknown as D1PreparedStatement
        return wrap(stmt)
      },
      batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
        trips++
        const rawStmts = stmts.map(
          (s) => (s as unknown as { __inner: D1PreparedStatement }).__inner ?? s
        )
        return d1.db.batch<T>(rawStmts)
      }
    } as unknown as D1Database

    const holds = Array.from({ length: 50 }, (_, i) => {
      const holderId = `b${String(i).padStart(63, '0')}`
      const hashes = [0, 1, 2].map((j) => {
        const hash = `c-${i}-${j}`
        insertChunk(hash, 1)
        return hash
      })
      return { holderId, chunkHashes: hashes }
    })

    trips = 0
    expect(await holdChunks(countingDb, USER_ID, VAULT_ID, holds)).toEqual([])
    expect(trips).toBe(3)

    d1.raw.prepare('UPDATE blob_chunks SET ref_count = 0').run()

    trips = 0
    expect(
      await releaseHolds(
        countingDb,
        USER_ID,
        VAULT_ID,
        holds.map((h) => h.holderId)
      )
    ).toBe(150)
    expect(trips).toBe(5)
    expect(storageUsed()).toBe(50000 - 150 * 100)
  })
})
