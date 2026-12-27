import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { encodeSignaturePayload } from '../lib/cbor'
import { errorHandler } from '../lib/errors'
import {
  PACK_NUDGE_CURSOR_STRIDE,
  PACK_NUDGE_MIN_BATCH_ITEMS,
  PACK_NUDGE_MIN_BYTES,
  shouldEnqueuePackNudge
} from '../services/pack-queue'
import { PACK_SETTLE_SECONDS } from '../services/pack-sizing'
import type { AppContext, Bindings } from '../types'
import { createMemoryR2, createSqliteD1, type SqliteD1 } from './d1-sqlite'
import { runBackfillTick } from './pack-queue-memory'

const USER_ID = 'user-w4-nudge'
const DEVICE_ID = 'device-w4-nudge'
const VAULT_ID = 'default'

vi.mock('../middleware/auth', () => ({
  authMiddleware: async (
    c: { set: (k: string, v: unknown) => void },
    next: () => Promise<void>
  ) => {
    c.set('userId', USER_ID)
    c.set('deviceId', DEVICE_ID)
    await next()
  }
}))

const { sync } = await import('../routes/sync')

let harness: SqliteD1
let storage: R2Bucket
let send: ReturnType<typeof vi.fn>
let env: Bindings
let signingKey: CryptoKey

const now = () => Math.floor(Date.now() / 1000)
const b64 = (length: number, fill: number) => Buffer.alloc(length, fill).toString('base64')

const buildApp = () => {
  const app = new Hono<AppContext>()
  app.onError(errorHandler)
  app.route('/sync', sync)
  return app
}

const seed = async (): Promise<void> => {
  const keyPair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify'
  ])) as CryptoKeyPair
  signingKey = keyPair.privateKey
  const publicKey = Buffer.from(
    await (crypto.subtle.exportKey as (format: string, key: CryptoKey) => Promise<ArrayBuffer>)(
      'raw',
      keyPair.publicKey
    )
  ).toString('base64')

  harness.raw
    .prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
       VALUES (?, ?, 1, 'otp', 0, 0, ?, ?)`
    )
    .run(USER_ID, 'w4@example.com', now(), now())
  harness.raw
    .prepare(
      `INSERT INTO sync_entitlements (user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, updated_at)
       VALUES (?, 'pro', 'active', 'paddle', ?, ?, 10, 365, ?)`
    )
    .run(USER_ID, 50 * 1024 * 1024 * 1024, 100 * 1024 * 1024, now())
  harness.raw
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
       VALUES (?, ?, 'Wave4 desktop', 'desktop', '1.0.0', ?, ?, ?)`
    )
    .run(DEVICE_ID, USER_ID, publicKey, now(), now())
  harness.raw
    .prepare(
      `INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`
    )
    .run('vault-w4', USER_ID, VAULT_ID, now(), now())
}

const signedItem = async (id: string, tick: number, operation: 'update' | 'delete' = 'update') => {
  const item = {
    id,
    type: 'note' as const,
    operation,
    encryptedKey: b64(48, 0x11),
    keyNonce: b64(24, 0x22),
    encryptedData: Buffer.from(`payload-${id}`).toString('base64'),
    dataNonce: b64(24, 0x33),
    clock: { [DEVICE_ID]: tick },
    ...(operation === 'delete' ? { deletedAt: now() } : {})
  }
  const payload = encodeSignaturePayload(
    {
      id: item.id,
      type: item.type,
      operation: item.operation,
      cryptoVersion: 1,
      encryptedKey: item.encryptedKey,
      keyNonce: item.keyNonce,
      encryptedData: item.encryptedData,
      dataNonce: item.dataNonce,
      metadata: { clock: item.clock },
      ...(operation === 'delete' ? { deletedAt: item.deletedAt } : {})
    },
    'SYNC_ITEM'
  )
  const sig = await crypto.subtle.sign('Ed25519', signingKey, payload)
  return { ...item, signerDeviceId: DEVICE_ID, signature: Buffer.from(sig).toString('base64') }
}

const requestWithWaitUntil = async (
  app: Hono<AppContext>,
  path: string,
  body: unknown
): Promise<Response> => {
  const pending: Promise<unknown>[] = []
  const ctx = {
    waitUntil: (p: Promise<unknown>) => {
      pending.push(p)
    },
    passThroughOnException: () => {}
  } as unknown as ExecutionContext
  const res = await app.request(
    path,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Memry-Client': 'desktop/1.0.0'
      },
      body: JSON.stringify(body)
    },
    env,
    ctx
  )
  await Promise.allSettled(pending)
  return res
}

describe('shouldEnqueuePackNudge', () => {
  it('throttles single-item pushes to once per cursor stride', () => {
    const fired: number[] = []
    for (let cursor = 1; cursor <= PACK_NUDGE_CURSOR_STRIDE * 3; cursor++) {
      if (shouldEnqueuePackNudge({ itemCount: 1, maxCursor: cursor })) {
        fired.push(cursor)
      }
    }
    expect(fired).toEqual([
      PACK_NUDGE_CURSOR_STRIDE,
      PACK_NUDGE_CURSOR_STRIDE * 2,
      PACK_NUDGE_CURSOR_STRIDE * 3
    ])
  })

  it('catches stride crossings on multi-item batches without skipping boundaries', () => {
    expect(shouldEnqueuePackNudge({ itemCount: 5, maxCursor: PACK_NUDGE_CURSOR_STRIDE - 1 })).toBe(
      false
    )
    expect(shouldEnqueuePackNudge({ itemCount: 5, maxCursor: PACK_NUDGE_CURSOR_STRIDE + 2 })).toBe(
      true
    )
  })

  it('always nudges on bulk batches and large payloads regardless of cursor', () => {
    expect(shouldEnqueuePackNudge({ itemCount: PACK_NUDGE_MIN_BATCH_ITEMS, maxCursor: 16 })).toBe(
      true
    )
    expect(
      shouldEnqueuePackNudge({
        itemCount: 1,
        maxCursor: 1,
        bytes: PACK_NUDGE_MIN_BYTES
      })
    ).toBe(true)
  })

  it('returns false on empty or unknown-cursor small pushes', () => {
    expect(shouldEnqueuePackNudge({ itemCount: 0, maxCursor: PACK_NUDGE_CURSOR_STRIDE })).toBe(
      false
    )
    expect(shouldEnqueuePackNudge({ itemCount: 1, maxCursor: undefined })).toBe(false)
    expect(shouldEnqueuePackNudge({ itemCount: 1, maxCursor: 0 })).toBe(false)
  })
})

describe('PACK_QUEUE nudge coalescing on sync routes', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.UTC(2026, 11, 1, 12, 0, 0))
    harness = createSqliteD1()
    storage = createMemoryR2()
    send = vi.fn().mockResolvedValue(undefined)
    env = {
      DB: harness.db,
      STORAGE: storage,
      ENVIRONMENT: 'development',
      PACK_QUEUE: { send },
      USER_SYNC_STATE: {
        idFromName: (name: string) => name,
        get: () => ({ fetch: async () => new Response(null, { status: 204 }) })
      },
      RATE_LIMITER: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: async () => Response.json({ count: 1, windowStart: Math.floor(Date.now() / 1000) })
        })
      }
    } as unknown as Bindings
    await seed()
  })

  afterEach(() => {
    harness.close()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('coalesces 32 single-item record pushes to 1 nudge while dirty-vault backfill still packs the tail', async () => {
    const app = buildApp()
    for (let i = 1; i <= PACK_NUDGE_CURSOR_STRIDE; i++) {
      const res = await requestWithWaitUntil(app, '/sync/push', {
        items: [await signedItem(`note-${i}`, i)]
      })
      expect(res.status).toBe(200)
    }

    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith({ userId: USER_ID, vaultId: VAULT_ID })

    // One more single-item push after the stride boundary does NOT nudge, but
    // still stamps pack_backfill_dirty so the cron packs the settled tail.
    send.mockClear()
    const tailRes = await requestWithWaitUntil(app, '/sync/push', {
      items: [await signedItem('note-tail', PACK_NUDGE_CURSOR_STRIDE + 1)]
    })
    expect(tailRes.status).toBe(200)
    expect(send).not.toHaveBeenCalled()

    const dirty = harness.raw
      .prepare(
        `SELECT dirty_seq FROM pack_backfill_dirty WHERE user_id = ? AND vault_id = ? AND item_kind = 'record'`
      )
      .get(USER_ID, VAULT_ID) as { dirty_seq: number } | undefined
    expect(dirty).toBeDefined()

    // Advance past PACK_SETTLE_SECONDS: pack_backfill picks up and packs the tail.
    vi.setSystemTime(Date.now() + (PACK_SETTLE_SECONDS + 60) * 1000)
    await runBackfillTick(harness.db, storage)
    const packed = harness.raw
      .prepare(
        `SELECT SUM(item_count) AS total FROM pack_index WHERE user_id = ? AND vault_id = ? AND item_kind = 'record'`
      )
      .get(USER_ID, VAULT_ID) as { total: number | null }
    expect(packed.total).toBe(PACK_NUDGE_CURSOR_STRIDE + 1)
  })

  it('enqueues immediately for bulk record pushes and bulk snapshot batches', async () => {
    const app = buildApp()
    const items = await Promise.all(
      Array.from({ length: PACK_NUDGE_MIN_BATCH_ITEMS }, (_, i) => signedItem(`bulk-${i}`, i + 1))
    )
    const pushRes = await requestWithWaitUntil(app, '/sync/push', { items })
    expect(pushRes.status).toBe(200)
    expect(send).toHaveBeenCalledTimes(1)

    send.mockClear()
    const snapshots = Array.from({ length: PACK_NUDGE_MIN_BATCH_ITEMS }, (_, i) => ({
      noteId: `bulk-snap-${i}`,
      snapshot: b64(64, i + 1)
    }))
    const snapRes = await requestWithWaitUntil(app, '/sync/crdt/snapshot/batch', { snapshots })
    expect(snapRes.status).toBe(200)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('coalesces 32 single-note snapshot pushes to 1 nudge', async () => {
    const app = buildApp()
    for (let i = 1; i <= PACK_NUDGE_CURSOR_STRIDE; i++) {
      const res = await requestWithWaitUntil(app, '/sync/crdt/snapshot', {
        noteId: `snap-${i}`,
        snapshot: b64(128, i)
      })
      expect(res.status).toBe(200)
    }

    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith({ userId: USER_ID, vaultId: VAULT_ID })
  })
})
