import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryR2, createSqliteD1, type SqliteD1 } from '../__tests__/d1-sqlite'
import { finishReset } from '../__tests__/finish-reset'
import { compactOneRange } from './pack-compaction'
import { packSha256 } from './pack-format'
import { ALWAYS } from './pack-index-write'
import { deleteReplacedPackObjects, packKindReset } from './pack-replaced-objects'
import { rollupKind } from './pack-rollup'
import { PACK_SETTLE_SECONDS } from './pack-sizing'

/**
 * REVIEW-5277 P3: a pack object written before a listing batch that throws was
 * never recorded, so only the 1 h orphan sweep reached it, past the 900 s
 * purge deadline. A batch can also commit and lose its response, or commit
 * after its error came back (#5247), so the object goes only through the
 * deletion pass, and only while no row lists its key.
 */

const USER = 'user-listing-batch'
const VAULT = 'default'
const SCOPE = { userId: USER, vaultId: VAULT }

let harness: SqliteD1
let storage: R2Bucket

const settled = () => Math.floor(Date.now() / 1000) - PACK_SETTLE_SECONDS - 1

const writeRecord = async (cursor: number): Promise<void> => {
  const id = `task-${cursor}`
  const bytes = new TextEncoder().encode(JSON.stringify({ encryptedData: `${id}@${cursor}` }))
  const hash = Buffer.from(await packSha256(bytes)).toString('hex')
  const blobKey = `${USER}/vaults/${VAULT}/items-v3/task/${id}/${hash}`
  await storage.put(blobKey, bytes.slice().buffer)
  const at = settled()
  harness.raw
    .prepare(
      `INSERT INTO sync_items (id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash, version, crypto_version, operation, server_cursor, signer_device_id, signature, clock, created_at, updated_at)
       VALUES (?, ?, ?, 'task', ?, ?, ?, ?, 1, 1, 'update', ?, 'device-1', 'sig', ?, ?, ?)`
    )
    .run(
      `row-${id}`,
      USER,
      VAULT,
      id,
      blobKey,
      bytes.byteLength,
      hash,
      cursor,
      `{"device-1":${cursor}}`,
      at,
      at
    )
}

const packKeys = async (): Promise<string[]> =>
  (await storage.list({ prefix: `${USER}/vaults/${VAULT}/packs/record/` })).objects.map(
    (o) => o.key
  )
const listedKeys = (): string[] =>
  harness.raw.prepare('SELECT pack_key FROM pack_index').pluck().all() as string[]
const unlisted = (): string[] =>
  harness.raw
    .prepare("SELECT pack_key FROM pack_replaced_objects WHERE replaced_by = 'unlisted'")
    .pluck()
    .all() as string[]

/**
 * The next listing batch throws: after committing (`before`), never (`never`),
 * or after its error reached the caller (`after`, run by the returned commit).
 */
const failNextBatch = (commits: 'before' | 'never' | 'after'): (() => Promise<void>) => {
  const batch = harness.db.batch.bind(harness.db)
  let late: D1PreparedStatement[] = []
  vi.spyOn(harness.db, 'batch').mockImplementationOnce(async (statements) => {
    if (commits === 'before') await batch(statements)
    if (commits === 'after') late = statements
    throw new Error('D1_ERROR: network')
  })
  return async () => {
    await batch(late)
  }
}

/** Runs `step` once, right after the first deletion pass selected its due records. */
const afterFirstDueSelect = (step: () => Promise<void>): void => {
  const prepare = harness.db.prepare.bind(harness.db)
  let ran = false
  vi.spyOn(harness.db, 'prepare').mockImplementation((sql) => {
    const statement = prepare(sql)
    if (!sql.includes('AS listed')) return statement
    const bind = statement.bind.bind(statement)
    statement.bind = (...values) => {
      const bound = bind(...values)
      const all = bound.all.bind(bound)
      bound.all = (async () => {
        const result = await all()
        if (!ran) {
          ran = true
          await step()
        }
        return result
      }) as typeof bound.all
      return bound
    }
    return statement
  })
}

/** A build whose listing batch lost its response and then committed: listed, and recorded as unlisted. */
const listAfterLostResponse = async (): Promise<void> => {
  await writeRecord(1)
  const commit = failNextBatch('after')
  await expect(compactOneRange(harness.db, storage, SCOPE, 'record')).rejects.toThrow('D1_ERROR')
  await commit()
}

const buildRecordPacks = async (count: number): Promise<void> => {
  for (let i = 1; i <= count; i++) {
    await writeRecord(i)
    expect((await compactOneRange(harness.db, storage, SCOPE, 'record')).built).toBe(true)
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  harness = createSqliteD1()
  storage = createMemoryR2()
  harness.raw
    .prepare(
      `INSERT INTO users (id, email, auth_method, created_at, updated_at) VALUES (?, 'batch@example.com', 'otp', 1, 1)`
    )
    .run(USER)
  harness.raw
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
       VALUES ('device-1', ?, 'desktop', 'desktop', '1.0.0', 'key', 1, 1)`
    )
    .run(USER)
})

afterEach(() => {
  harness.close()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('discards a rollup that lands between the last empty R2 list and the D1 purge (#8722)', async () => {
  await buildRecordPacks(8)
  const put = storage.put.bind(storage)
  const list = storage.list.bind(storage)
  vi.spyOn(storage, 'put').mockImplementationOnce(async (key, value, options) => {
    harness.raw
      .prepare(`INSERT INTO encrypted_data_resets
      (user_id, request_id, scheduled_at, delete_at, started_at) VALUES (?, 'due', 1, 86401, 86401)`)
      .run(USER)
    await storage.delete((await list()).objects.map((object) => object.key))
    return put(key, value, options)
  })

  await rollupKind(harness.db, storage, SCOPE, 'record')
  expect(await packKeys()).toEqual([])
})

it('a delayed pack rebuild cannot restart a retired watermark (#8722)', async () => {
  await buildRecordPacks(1)
  const rebuild = packKindReset(harness.db, SCOPE, 'record', ALWAYS)
  await finishReset(harness.db, storage, USER)
  await harness.db.batch(rebuild)
  expect(harness.raw.prepare('SELECT * FROM pack_watermarks').all()).toEqual([])
  expect(harness.raw.prepare('SELECT * FROM pack_backfill_dirty').all()).toEqual([])
})

describe('a listing batch that throws (REVIEW-5277 P3)', () => {
  it('build: an uncommitted batch records its object and the deletion pass deletes it', async () => {
    await writeRecord(1)
    failNextBatch('never')

    await expect(compactOneRange(harness.db, storage, SCOPE, 'record')).rejects.toThrow('D1_ERROR')

    expect(listedKeys()).toEqual([])
    expect(unlisted()).toHaveLength(1)
    await deleteReplacedPackObjects(harness.db, storage, SCOPE)
    expect(await packKeys()).toEqual([])
    expect(unlisted()).toEqual([])
  })

  // #5247: the catch read the row, found it absent and deleted the object; the
  // commit then landed and listed a pack with no object.
  it('build: a commit that lands after the error keeps its listed object', async () => {
    await listAfterLostResponse()
    await deleteReplacedPackObjects(harness.db, storage, SCOPE)

    expect(listedKeys()).toHaveLength(1)
    expect(await packKeys()).toEqual(listedKeys())
    expect(unlisted()).toEqual([])
  })

  // #5247 C19.2: the deletion pass read the row as absent, the late commit
  // listed the pack, and the pass then deleted the listed object.
  it('build: a commit that lands during the deletion pass keeps its listed object', async () => {
    await writeRecord(1)
    const commit = failNextBatch('after')
    await expect(compactOneRange(harness.db, storage, SCOPE, 'record')).rejects.toThrow('D1_ERROR')
    afterFirstDueSelect(commit)

    await deleteReplacedPackObjects(harness.db, storage, SCOPE)

    expect(listedKeys()).toHaveLength(1)
    expect(await packKeys()).toEqual(listedKeys())
    expect(unlisted()).toEqual([])
  })

  // VERIFY-5449: a second pass that runs after the late commit drops the
  // record as stale; the first pass must still see the relisted pack.
  it('build: a concurrent pass that drops the record after the late commit keeps the object', async () => {
    await writeRecord(1)
    const commit = failNextBatch('after')
    await expect(compactOneRange(harness.db, storage, SCOPE, 'record')).rejects.toThrow('D1_ERROR')
    afterFirstDueSelect(async () => {
      await commit()
      await deleteReplacedPackObjects(harness.db, storage, SCOPE)
      expect(unlisted()).toEqual([])
    })

    await deleteReplacedPackObjects(harness.db, storage, SCOPE)

    expect(listedKeys()).toHaveLength(1)
    expect(await packKeys()).toEqual(listedKeys())
  })

  // VERIFY-5449 r2 #2: the stale-record delete probed pack_index by pack_key
  // alone, which no index covers, so D1 read the whole table per stale key.
  it('the deletion pass reads pack_index through its vault index, never a table scan', async () => {
    await listAfterLostResponse()
    const prepared: Array<{ sql: string; values: unknown[] }> = []
    const prepare = harness.db.prepare.bind(harness.db)
    vi.spyOn(harness.db, 'prepare').mockImplementation((sql) => {
      const statement = prepare(sql)
      const bind = statement.bind.bind(statement)
      statement.bind = (...values) => {
        prepared.push({ sql, values })
        return bind(...values)
      }
      return statement
    })

    await deleteReplacedPackObjects(harness.db, storage, SCOPE)

    expect(unlisted()).toEqual([])
    expect(prepared.some(({ sql }) => sql.includes('DELETE FROM pack_replaced_objects'))).toBe(true)
    for (const { sql, values } of prepared) {
      const plan = harness.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{
        detail: string
      }>
      expect(
        plan.map((row) => row.detail).filter((detail) => /^SCAN (p|pack_index)\b/.test(detail))
      ).toEqual([])
    }
  })

  // A listed pack's record is dropped as stale only while the pack is still
  // listed at the delete: a reset in between made it the record of a due object.
  it('a reset between the select and the stale-record delete keeps the record, so the next pass deletes the object', async () => {
    await listAfterLostResponse()
    afterFirstDueSelect(async () => {
      await harness.db.batch(packKindReset(harness.db, SCOPE, 'record', ALWAYS))
    })

    await deleteReplacedPackObjects(harness.db, storage, SCOPE)
    await deleteReplacedPackObjects(harness.db, storage, SCOPE)

    expect(listedKeys()).toEqual([])
    expect(await packKeys()).toEqual([])
  })

  it('build: a committed batch keeps its listed object', async () => {
    await writeRecord(1)
    failNextBatch('before')

    await expect(compactOneRange(harness.db, storage, SCOPE, 'record')).rejects.toThrow('D1_ERROR')

    expect(listedKeys()).toHaveLength(1)
    expect(unlisted()).toEqual([])
    expect(await packKeys()).toEqual(listedKeys())
  })

  it('rollup: an uncommitted swap records the merged object and the deletion pass deletes it', async () => {
    await buildRecordPacks(8)
    const before = listedKeys().toSorted()
    failNextBatch('never')

    await expect(rollupKind(harness.db, storage, SCOPE, 'record')).rejects.toThrow('D1_ERROR')

    expect(listedKeys().toSorted()).toEqual(before)
    expect(unlisted()).toHaveLength(1)
    await deleteReplacedPackObjects(harness.db, storage, SCOPE)
    expect((await packKeys()).toSorted()).toEqual(before)
  })

  it('rollup: a committed swap keeps the merged object', async () => {
    await buildRecordPacks(8)
    failNextBatch('before')

    await expect(rollupKind(harness.db, storage, SCOPE, 'record')).rejects.toThrow('D1_ERROR')

    const [merged] = listedKeys()
    expect(listedKeys()).toHaveLength(1)
    expect(unlisted()).toEqual([])
    expect(await storage.get(merged)).not.toBeNull()
  })
})
