import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryR2, createSqliteD1, type SqliteD1 } from './d1-sqlite'
import { encodeSignaturePayload } from '../lib/cbor'
import { errorHandler } from '../lib/errors'
import { resolveSyncSubscription } from '../lib/sync-types'
import { logRecordPushBatch, logRecordQueryBatch } from '../services/sync-telemetry'
import type { AppContext, Bindings } from '../types'

/**
 * Canonical PDF highlights (#1726, #8040) sync as `pdf_highlight` record
 * items with required vector clocks. Legacy clients without `X-Memry-Sync-Types`
 * must receive zero `pdf_highlight` rows across changes, manifest, and pull.
 */

const USER_ID = 'user-pdf-highlights'
const DEVICE_ID = 'device-pdf-highlights'
const VAULT_ID = 'default'
const HIGHLIGHT_AWARE_TYPES = 'note,task,pdf_highlight'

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
let env: Bindings
let signingKey: CryptoKey

const now = (): number => Math.floor(Date.now() / 1000)
const b64 = (length: number, fill: number): string => Buffer.alloc(length, fill).toString('base64')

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
    .run(USER_ID, 'highlights@example.com', now(), now())

  harness.raw
    .prepare(
      `INSERT INTO sync_entitlements (user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, updated_at)
       VALUES (?, 'plus', 'active', 'paddle', ?, ?, NULL, 30, ?)`
    )
    .run(USER_ID, 50 * 1024 * 1024 * 1024, 100 * 1024 * 1024, now())

  harness.raw
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
       VALUES (?, ?, 'Desktop', 'desktop', '1.0.0', ?, ?, ?)`
    )
    .run(DEVICE_ID, USER_ID, publicKey, now(), now())

  harness.raw
    .prepare(
      `INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`
    )
    .run('vault-row', USER_ID, VAULT_ID, now(), now())
}

const buildApp = (): Hono<AppContext> => {
  const app = new Hono<AppContext>()
  app.onError(errorHandler)
  app.route('/sync', sync)
  return app
}

type WireItem = Record<string, unknown>

const signedItem = async (
  itemId: string,
  type: 'pdf_highlight' | 'note',
  tick: number,
  options: { omitClock?: boolean } = {}
): Promise<WireItem> => {
  const clock = options.omitClock ? undefined : { [DEVICE_ID]: tick }
  const base = {
    id: itemId,
    type,
    operation: 'create' as const,
    cryptoVersion: 1,
    encryptedKey: b64(48, 0x11),
    keyNonce: b64(24, 0x22),
    encryptedData: b64(64, 0x30 + tick),
    dataNonce: b64(24, 0x44),
    metadata: clock ? { clock } : {}
  }
  const signature = Buffer.from(
    await crypto.subtle.sign(
      'Ed25519',
      signingKey,
      encodeSignaturePayload(base, 'SYNC_ITEM') as unknown as ArrayBuffer
    )
  ).toString('base64')

  const { metadata: _metadata, cryptoVersion: _cryptoVersion, ...wire } = base
  return {
    ...wire,
    ...(clock ? { clock } : {}),
    signature,
    signerDeviceId: DEVICE_ID
  }
}

const request = (
  app: Hono<AppContext>,
  path: string,
  init: RequestInit = {},
  headers: Record<string, string> = {}
): Promise<Response> =>
  Promise.resolve(
    app.request(
      path,
      { ...init, headers: { 'Content-Type': 'application/json', ...headers } },
      env as unknown as Record<string, unknown>,
      {
        waitUntil: () => undefined,
        passThroughOnException: () => undefined
      } as unknown as ExecutionContext
    )
  )

const push = async (
  app: Hono<AppContext>,
  items: WireItem[]
): Promise<{ accepted: string[]; rejected: Array<{ id: string; reason: string }> }> => {
  const res = await request(app, '/sync/push', { method: 'POST', body: JSON.stringify({ items }) })
  expect(res.status).toBe(200)
  return (await res.json()) as {
    accepted: string[]
    rejected: Array<{ id: string; reason: string }>
  }
}

const changedIds = async (app: Hono<AppContext>, types?: string): Promise<string[]> => {
  const res = await request(
    app,
    '/sync/changes?cursor=0',
    {},
    types ? { 'X-Memry-Sync-Types': types } : {}
  )
  expect(res.status).toBe(200)
  const body = (await res.json()) as { items: Array<{ id: string; type: string }> }
  return body.items.map((item) => `${item.type}/${item.id}`).toSorted()
}

beforeEach(async () => {
  harness = createSqliteD1()
  env = {
    DB: harness.db,
    STORAGE: createMemoryR2(),
    ENVIRONMENT: 'development',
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
  vi.restoreAllMocks()
})

describe('pdf_highlight records (#8040)', () => {
  it('accepts clock-bearing pdf_highlight push and rejects clock-less push', async () => {
    const app = buildApp()

    const body = await push(app, [
      await signedItem('hl-1', 'pdf_highlight', 1),
      await signedItem('hl-missing-clock', 'pdf_highlight', 1, { omitClock: true }),
      await signedItem('note-1', 'note', 1)
    ])

    expect(body.accepted.toSorted()).toEqual(['hl-1', 'note-1'])
    expect(body.rejected).toEqual([expect.objectContaining({ id: 'hl-missing-clock' })])
  })

  it('serves pdf_highlight only to clients that declare it, never to legacy clients', async () => {
    const app = buildApp()
    await push(app, [
      await signedItem('hl-1', 'pdf_highlight', 1),
      await signedItem('note-1', 'note', 1)
    ])

    expect(await changedIds(app, HIGHLIGHT_AWARE_TYPES)).toEqual([
      'note/note-1',
      'pdf_highlight/hl-1'
    ])
    expect(await changedIds(app, 'note,task')).toEqual(['note/note-1'])
    expect(await changedIds(app)).toEqual(['note/note-1'])

    const manifestLegacy = await request(app, '/sync/manifest')
    expect(manifestLegacy.status).toBe(200)
    const manifestBody = (await manifestLegacy.json()) as {
      items: Array<{ id: string; type: string }>
    }
    expect(manifestBody.items.map((item) => item.type)).toEqual(['note'])

    const pullLegacy = await request(app, '/sync/pull', {
      method: 'POST',
      body: JSON.stringify({ itemIds: ['hl-1'] })
    })
    expect(pullLegacy.status).toBe(200)
    expect(await pullLegacy.json()).toMatchObject({ items: [] })

    const pullAware = await request(
      app,
      '/sync/pull',
      { method: 'POST', body: JSON.stringify({ itemIds: ['hl-1'] }) },
      { 'X-Memry-Sync-Types': HIGHLIGHT_AWARE_TYPES }
    )
    expect(pullAware.status).toBe(200)
    expect(await pullAware.json()).toMatchObject({
      items: [expect.objectContaining({ id: 'hl-1', type: 'pdf_highlight' })]
    })

    expect(resolveSyncSubscription(HIGHLIGHT_AWARE_TYPES).recordTypes).toContain('pdf_highlight')
    expect(resolveSyncSubscription(null).recordTypes).not.toContain('pdf_highlight')
  })

  it('reports pdf_highlight traffic under the pdf_highlights telemetry domain', () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})

    logRecordPushBatch({
      endpoint: '/sync/push',
      vaultId: VAULT_ID,
      latencyMs: 12,
      outcomes: [{ id: 'hl-1', type: 'pdf_highlight', accepted: true, serverCursor: 1 }]
    })
    logRecordQueryBatch({
      endpoint: '/sync/changes',
      operation: 'changes',
      latencyMs: 8,
      itemTypes: ['pdf_highlight']
    })

    const [pushLog, queryLog] = infoSpy.mock.calls.map(
      (call) => JSON.parse(String(call[0])) as Record<string, unknown>
    )
    expect(pushLog.domains).toMatchObject({ pdf_highlights: { accepted: 1 } })
    expect(pushLog.domainTypes).toMatchObject({ pdf_highlight: { accepted: 1, rejected: 0 } })
    expect(queryLog.domains).toEqual({ pdf_highlights: 1 })
    expect(queryLog.domainTypes).toEqual({ pdf_highlight: 1 })
  })
})
