import type {
  PushResponse,
  RecordSyncItemType,
  RecordChangesResponse,
  RecordPullResponse
} from '@memry/contracts/sync-api'
import { Hono } from 'hono'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { encodeSignaturePayload } from '../lib/cbor'
import { ErrorCodes, errorHandler } from '../lib/errors'
import { generateItemBlobKey } from '../services/blob'
import { cleanupExpiredTombstones } from '../services/cleanup'
import { serializePayload } from '../services/sync'
import type { AppContext, Bindings } from '../types'
import { createMemoryR2, createSqliteD1 } from './d1-sqlite'

const USER = 'accounting-test'
const DEVICE = 'accounting-device'
const ID = 'journal-test'

vi.mock('../middleware/auth', () => ({
  authMiddleware: async (
    c: { set: (key: string, value: string) => void },
    next: () => Promise<void>
  ) => {
    c.set('userId', USER)
    c.set('deviceId', DEVICE)
    await next()
  }
}))

const { sync } = await import('../routes/sync')
const app = new Hono<AppContext>().onError(errorHandler).route('/sync', sync)
let harness: ReturnType<typeof createSqliteD1>
let storage: R2Bucket
let signingKey: CryptoKey
const broadcasts: unknown[] = []
const b64 = (size: number) => Buffer.alloc(size, 7).toString('base64')

beforeEach(async () => {
  harness = createSqliteD1()
  storage = createMemoryR2()
  broadcasts.length = 0
  const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
  if (!('privateKey' in keys)) throw new Error('Expected Ed25519 key pair')
  signingKey = keys.privateKey
  const exportKey = crypto.subtle.exportKey.bind(crypto.subtle) as (
    format: string,
    key: CryptoKey
  ) => Promise<ArrayBuffer>
  const publicKey = Buffer.from(await exportKey('raw', keys.publicKey)).toString('base64')
  harness.raw
    .prepare(`INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
    VALUES (?, 'accounting@example.com', 1, 'otp', 0, 0, 1, 1)`)
    .run(USER)
  harness.raw
    .prepare(`INSERT INTO sync_entitlements (user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, updated_at)
    VALUES (?, 'plus', 'active', 'paddle', 100000, 100000, NULL, 30, 1)`)
    .run(USER)
  harness.raw
    .prepare(`INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
    VALUES (?, ?, 'Test', 'desktop', '1.0.0', ?, 1, 1)`)
    .run(DEVICE, USER, publicKey)
  harness.raw
    .prepare(`INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at)
    VALUES ('vault-row', ?, 'default', 1, 1)`)
    .run(USER)
})

afterEach(() => harness.close())

const item = async (
  clock: Record<string, number>,
  size: number,
  deletedAt?: number,
  id = ID,
  type: RecordSyncItemType = 'journal'
) => {
  const fields = {
    id,
    type,
    operation: deletedAt === undefined ? 'update' : 'delete',
    encryptedKey: b64(48),
    keyNonce: b64(24),
    encryptedData: b64(size),
    dataNonce: b64(24),
    ...(deletedAt === undefined ? {} : { deletedAt })
  } as const
  const signature = Buffer.from(
    await crypto.subtle.sign(
      'Ed25519',
      signingKey,
      new Uint8Array(
        encodeSignaturePayload({ ...fields, cryptoVersion: 1, metadata: { clock } }, 'SYNC_ITEM')
      )
    )
  ).toString('base64')
  return { ...fields, clock, signature, signerDeviceId: DEVICE }
}

type Item = Awaited<ReturnType<typeof item>>

const request = async <T>(path: string, body?: unknown, db = harness.db): Promise<T> => {
  const env = {
    DB: db,
    STORAGE: storage,
    RATE_LIMITER: {
      idFromName: () => 'rate-limit',
      get: () => ({
        fetch: async () => Response.json({ count: 1, windowStart: Math.floor(Date.now() / 1000) })
      })
    },
    USER_SYNC_STATE: {
      idFromName: () => 'sync-state',
      get: () => ({
        fetch: async (req: Request) => {
          broadcasts.push(await req.json())
          return new Response(null, { status: 204 })
        }
      })
    }
  } as unknown as Bindings
  const background: Promise<unknown>[] = []
  const response = await app.request(
    `/sync/${path}`,
    body === undefined
      ? undefined
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        },
    env,
    {
      waitUntil: (task: Promise<unknown>) => {
        background.push(task)
      },
      passThroughOnException: () => undefined
    } as unknown as ExecutionContext
  )
  await Promise.all(background)
  expect(response.status).toBe(200)
  return response.json<T>()
}

const push = (value: Item, db?: D1Database) => request<PushResponse>('push', { items: [value] }, db)
const changes = (cursor: number) => request<RecordChangesResponse>(`changes?cursor=${cursor}`)
const row = () =>
  harness.raw
    .prepare('SELECT blob_key, server_cursor FROM sync_items WHERE item_id = ?')
    .get(ID) as { blob_key: string; server_cursor: number }

const expectWinner = async (winner: Item, cursor: number) => {
  const { blob_key: key, server_cursor: revision } = row()
  expect(revision).toBe(cursor)
  const bytes = await (await storage.get(key))?.arrayBuffer()
  expect(bytes).toBeDefined()
  expect(harness.raw.prepare('SELECT storage_used FROM users WHERE id = ?').get(USER)).toEqual({
    storage_used: bytes?.byteLength
  })
  expect((await storage.list()).objects).toHaveLength(1)
  const pulled = await request<RecordPullResponse>('pull', { itemIds: [ID] })
  expect(pulled.items).toMatchObject([
    { signature: winner.signature, blob: { encryptedData: winner.encryptedData } }
  ])
}

const holdPut = (failFirst = false) => {
  const reached = Promise.withResolvers<string>()
  const resume = Promise.withResolvers<void>()
  const put = storage.put.bind(storage)
  const keys: string[] = []
  storage.put = async (key, value, options) => {
    keys.push(key)
    if (keys.length === 1) {
      reached.resolve(key)
      await resume.promise
      if (failFirst) throw new Error('local transient put failure')
    }
    return put(key, value, options)
  }
  return { reached: reached.promise, resume: resume.resolve, keys }
}

// #6658: two valid writes from the same base, in both D1 commit orders.
it.each([false, true])(
  'accounts for update and delete overlap (delete commits first: %s)',
  async (deleteFirst) => {
    const base = await item({ a: 1 }, 200)
    const edit = await item({ a: 2 }, 400)
    const remove = await item({ a: 1, b: 1 }, 50, Math.floor(Date.now() / 1000))
    await push(base)
    const gate = holdPut()
    const pending = push(deleteFirst ? edit : remove)
    await Promise.race([
      gate.reached,
      pending.then(() => {
        throw new Error('Push returned before staging')
      })
    ])
    try {
      const first = await push(deleteFirst ? remove : edit)
      expect(first).toMatchObject({ accepted: [ID], maxCursor: 2 })
      const page = await changes(1)
      expect(page.nextCursor).toBe(2)
      expect(page.deleted).toEqual(deleteFirst ? [ID] : [])
    } finally {
      gate.resume()
    }
    const last = await pending
    expect(last).toMatchObject(
      deleteFirst
        ? { accepted: [], rejected: [{ id: ID, reason: ErrorCodes.SYNC_DELETE_WINS }] }
        : { accepted: [ID], rejected: [], maxCursor: 3 }
    )
    expect(await changes(2)).toMatchObject({ items: [], deleted: deleteFirst ? [] : [ID] })
    expect(broadcasts).toHaveLength(deleteFirst ? 2 : 3)
    await expectWinner(remove, deleteFirst ? 2 : 3)
  }
)

it('rechecks a shed tombstone at the same cursor and rejects growth that no longer fits (#6658)', async () => {
  const tombstone = await item({ a: 1 }, 400, 1)
  const update = await item({ a: 2 }, 50)
  await push(tombstone)
  const gate = holdPut()
  const pending = push(update)
  await Promise.race([
    gate.reached,
    pending.then(() => {
      throw new Error('Push returned before staging')
    })
  ])
  try {
    expect(await cleanupExpiredTombstones(harness.db, storage)).toBe(1)
    expect(row()).toEqual({ blob_key: '', server_cursor: 1 })
    harness.raw
      .prepare('UPDATE sync_entitlements SET storage_limit = 1 WHERE user_id = ?')
      .run(USER)
  } finally {
    gate.resume()
  }
  expect((await pending).rejected).toEqual([{ id: ID, reason: ErrorCodes.STORAGE_QUOTA_EXCEEDED }])
  expect(row()).toEqual({ blob_key: '', server_cursor: 1 })
  expect((await storage.list()).objects).toEqual([])
  expect(broadcasts).toHaveLength(1)
})

it('keeps the winning blob when the same envelope retries a failed R2 put (#6658)', async () => {
  const candidate = await item({ a: 1 }, 80)
  const gate = holdPut(true)
  const pending = push(candidate)
  const firstKey = await Promise.race([
    gate.reached,
    pending.then(() => {
      throw new Error('Push returned before staging')
    })
  ])
  try {
    expect(await push(candidate)).toMatchObject({ accepted: [ID], maxCursor: 1 })
  } finally {
    gate.resume()
  }
  expect((await pending).rejected).toEqual([{ id: ID, reason: ErrorCodes.SYNC_REPLAY_DETECTED }])
  expect(gate.keys).toEqual([firstKey, row().blob_key, firstKey])
  expect(firstKey).not.toBe(row().blob_key)
  expect(broadcasts).toHaveLength(1)
  await expectWinner(candidate, 1)
})

it.each([false, true])(
  'admits only fitting neighbours, even when a put stores bytes then fails (failure: %s)',
  async (failedPut) => {
    const left = await item({ a: 1 }, 50, undefined, 'left')
    const right = await item({ a: 1 }, 80, undefined, 'right')
    const middle = await item({ a: 1 }, failedPut ? 50 : 500, undefined, 'middle')
    const limit =
      Buffer.byteLength(serializePayload(left)) + Buffer.byteLength(serializePayload(right))
    harness.raw
      .prepare('UPDATE sync_entitlements SET storage_limit = ? WHERE user_id = ?')
      .run(limit, USER)
    if (failedPut) {
      const put = storage.put.bind(storage)
      storage.put = async (key, value, options) => {
        const result = await put(key, value, options)
        if (key.includes('/middle/')) throw new Error('local R2 acknowledgement lost')
        return result
      }
    }
    const result = await request<PushResponse>('push', { items: [left, middle, right] })
    expect(result).toMatchObject({
      accepted: ['left', 'right'],
      rejected: [
        {
          id: 'middle',
          reason: failedPut ? ErrorCodes.STORAGE_UPLOAD_FAILED : ErrorCodes.STORAGE_QUOTA_EXCEEDED
        }
      ],
      maxCursor: 2
    })
    expect((await changes(0)).items.map(({ id }) => id)).toEqual(['left', 'right'])
    expect(harness.raw.prepare('SELECT storage_used FROM users WHERE id = ?').get(USER)).toEqual({
      storage_used: limit
    })
    expect((await storage.list()).objects).toHaveLength(2)
  }
)

it('pushes and pulls a multibyte folder path at the legacy R2 key limit (#6658)', async () => {
  const prefixBytes = Buffer.byteLength(
    generateItemBlobKey(USER, 'folder_config', '', 'default', 'a'.repeat(64))
  )
  const room = 1024 - prefixBytes
  const id = 'é'.repeat(Math.floor(room / 2)) + 'a'.repeat(room % 2)
  const candidate = await item({ a: 1 }, 80, undefined, id, 'folder_config')
  const put = storage.put.bind(storage)
  storage.put = async (key, value, options) => {
    if (Buffer.byteLength(key) > 1024)
      throw new Error('R2 InvalidObjectName: key length exceeds 1024 bytes')
    return put(key, value, options)
  }
  expect(await push(candidate)).toMatchObject({ accepted: [id], maxCursor: 1 })
  const pulled = await request<RecordPullResponse>('pull', { itemIds: [id] })
  expect(pulled.items).toMatchObject([
    { id, signature: candidate.signature, blob: { encryptedData: candidate.encryptedData } }
  ])
})

it.each([false, true])(
  'keeps wave quota priority after a compare miss (later item shrinks: %s)',
  async (shrinking) => {
    const pendingBase = await item({ a: 1 }, 40)
    const peer = await item({ a: 1, b: 1 }, 40)
    const earlier = await item({ a: 2 }, 400)
    const later = await item({ a: 2 }, 40, undefined, 'later')
    const priorLater = await item({ a: 1 }, 600, undefined, 'later')
    const bytes = (value: Item) => Buffer.byteLength(serializePayload(value))
    const quota =
      bytes(peer) +
      (shrinking ? bytes(priorLater) : Math.max(bytes(earlier) - bytes(peer), bytes(later)))
    await push(pendingBase)
    if (shrinking) await push(priorLater)
    harness.raw
      .prepare('UPDATE sync_entitlements SET storage_limit = ? WHERE user_id = ?')
      .run(quota, USER)
    const gate = holdPut()
    const pending = request<PushResponse>('push', { items: [earlier, later] })
    await Promise.race([
      gate.reached,
      pending.then(() => {
        throw new Error('Push returned before staging')
      })
    ])
    let peerCursor: number
    try {
      const result = await push(peer)
      expect(result.accepted).toEqual([ID])
      peerCursor = result.maxCursor
    } finally {
      gate.resume()
    }
    const accepted = shrinking ? later : earlier
    const rejected = shrinking ? earlier : later
    expect(await pending).toMatchObject({
      accepted: [accepted.id],
      rejected: [{ id: rejected.id, reason: ErrorCodes.STORAGE_QUOTA_EXCEEDED }],
      maxCursor: peerCursor + 1
    })
    expect((await changes(peerCursor)).items.map(({ id }) => id)).toEqual([accepted.id])
    const expectedBytes = shrinking ? bytes(peer) + bytes(later) : bytes(earlier)
    expect(harness.raw.prepare('SELECT storage_used FROM users WHERE id = ?').get(USER)).toEqual({
      storage_used: expectedBytes
    })
  }
)

it('keeps the prior cursor, debit and blob if the record transaction rolls back (#6658)', async () => {
  const base = await item({ a: 1 }, 40)
  const candidate = await item({ a: 2 }, 400)
  await push(base)
  const before = row()
  let armed = false
  const put = storage.put.bind(storage)
  storage.put = async (key, value, options) => {
    const result = await put(key, value, options)
    armed = true
    return result
  }
  const db: D1Database = Object.assign({}, harness.db, {
    batch: <T>(statements: D1PreparedStatement[]) =>
      harness.db.batch<T>(
        armed ? [...statements, harness.db.prepare('SELECT abs(-9223372036854775808)')] : statements
      )
  })
  expect(await push(candidate, db)).toMatchObject({
    accepted: [],
    rejected: [{ id: ID, reason: ErrorCodes.INTERNAL_ERROR }]
  })
  expect(row()).toEqual(before)
  expect(await storage.get(before.blob_key)).not.toBeNull()
  expect(
    harness.raw
      .prepare('SELECT current_cursor FROM server_cursor_sequence WHERE user_id = ?')
      .get(USER)
  ).toEqual({ current_cursor: 1 })
  expect(harness.raw.prepare('SELECT storage_used FROM users WHERE id = ?').get(USER)).toEqual({
    storage_used: Buffer.byteLength(serializePayload(base))
  })
  expect(await push(candidate)).toMatchObject({ accepted: [ID], maxCursor: 2 })
})

it('leaves a committed blob and its debit intact when D1 loses the acknowledgement (#6658)', async () => {
  const candidate = await item({ a: 1 }, 90)
  const db: D1Database = Object.assign({}, harness.db, {
    batch: async <T>(statements: D1PreparedStatement[]) => {
      const result = await harness.db.batch<T>(statements)
      if (row()) throw new Error('local D1 acknowledgement lost')
      return result
    }
  })
  expect((await push(candidate, db)).rejected).toEqual([
    { id: ID, reason: ErrorCodes.INTERNAL_ERROR }
  ])
  expect((await push(candidate)).rejected).toEqual([
    { id: ID, reason: ErrorCodes.SYNC_REPLAY_DETECTED }
  ])
  expect(broadcasts).toEqual([])
  expect((await changes(0)).items).toEqual([expect.objectContaining({ id: ID })])
  await expectWinner(candidate, 1)
})
