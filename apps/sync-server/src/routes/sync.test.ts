import { Hono, type MiddlewareHandler } from 'hono'
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'

import { AppError, ErrorCodes, errorHandler } from '../lib/errors'
import { LEGACY_RECORD_SYNC_ITEM_TYPES } from '@memry/contracts/sync-api'
import { deviceIdentifier, type RateLimitOptions } from '../middleware/rate-limit'
import type * as RateLimitModule from '../middleware/rate-limit'
import type { AppContext } from '../types'

// ============================================================================
// Module mocks
// ============================================================================

vi.mock('../services/sync', () => ({
  getSyncStatus: vi.fn().mockResolvedValue({
    connected: true,
    pendingItems: 0,
    serverTime: 1000
  }),
  getManifest: vi.fn().mockResolvedValue({
    items: [],
    serverTime: 1000
  }),
  getChanges: vi.fn().mockResolvedValue({
    items: [],
    deleted: [],
    hasMore: false,
    nextCursor: 0
  }),
  processRecordPushBatch: vi.fn().mockResolvedValue({
    accepted: ['550e8400-e29b-41d4-a716-446655440000'],
    rejected: [],
    serverTime: 1000,
    maxCursor: 1,
    outcomes: [
      {
        id: '550e8400-e29b-41d4-a716-446655440000',
        type: 'note',
        accepted: true,
        serverCursor: 1
      }
    ],
    committedItems: [],
    committedAtMs: 0,
    purgeRetry: false
  }),
  pullItems: vi.fn().mockResolvedValue({ items: [], purgedTombstones: [], blobMissing: [] }),
  getItem: vi.fn().mockResolvedValue({
    itemId: '550e8400-e29b-41d4-a716-446655440000',
    type: 'note',
    version: 1,
    payload: { encryptedKey: 'ek', keyNonce: 'kn', encryptedData: 'ed', dataNonce: 'dn' },
    serverCursor: 1
  }),
  updateDeviceCursor: vi.fn().mockResolvedValue(undefined),
  listUserVaults: vi.fn().mockResolvedValue([
    {
      vaultUuid: 'v-a',
      itemCount: 367,
      createdAt: 1000,
      encryptedName: 'enc-a',
      nameNonce: 'n-a',
      encryptedIcon: 'enc-icon',
      iconNonce: 'n-icon',
      iconUpdatedAt: 1700000000000
    },
    {
      vaultUuid: 'v-b',
      itemCount: 4,
      createdAt: 2000,
      encryptedName: null,
      nameNonce: null,
      encryptedIcon: null,
      iconNonce: null,
      iconUpdatedAt: null
    }
  ]),
  setVaultName: vi.fn().mockResolvedValue(undefined),
  setVaultIcon: vi.fn().mockResolvedValue(true)
}))

vi.mock('../services/entitlements', () => ({
  getSyncEntitlement: vi
    .fn()
    .mockResolvedValue({ plan: 'pro', status: 'active', expires_at: null }),
  isPaidSyncEntitlementActive: vi.fn().mockReturnValue(true),
  ensureSyncVaultAllowed: vi.fn().mockResolvedValue(undefined),
  ensureLocalAdminPaidSyncAccessForUser: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../services/vault-deletion', () => ({
  vaultExistsForUser: vi.fn().mockResolvedValue(true),
  deleteVaultData: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../services/crdt', () => ({
  CRDT_UPDATE_BATCH_MAX_NOTES: 50,
  CRDT_UPDATE_BATCH_MAX_UPDATES_PER_NOTE: 100,
  CRDT_UPDATE_BATCH_MAX_TOTAL_UPDATES: 250,
  storeUpdatesWithCursor: vi.fn().mockResolvedValue({ sequences: [1] }),
  storeUpdatesBatch: vi.fn().mockResolvedValue([]),
  getUpdates: vi.fn().mockResolvedValue({ updates: [], hasMore: false }),
  getBatchUpdates: vi.fn().mockResolvedValue({}),
  getSnapshotMeta: vi.fn().mockResolvedValue(null),
  storeSnapshot: vi.fn().mockResolvedValue({ sequenceNum: 0, revision: 'rev-0' }),
  storeSnapshotBatch: vi.fn().mockResolvedValue([]),
  getSnapshot: vi.fn().mockResolvedValue(null),
  getSnapshotBatch: vi.fn().mockResolvedValue({ snapshots: {}, truncated: false }),
  pruneUpdatesBeforeSnapshot: vi.fn().mockResolvedValue(0),
  pruneUpdatesBeforeSnapshotBatch: vi.fn().mockResolvedValue(0)
}))

vi.mock('../services/crdt-manifest', () => ({
  getCrdtManifestPage: vi.fn().mockResolvedValue({ documents: [], nextCursor: null })
}))

vi.mock('../services/device', () => ({
  recordFirstSync: vi.fn().mockResolvedValue(undefined),
  updateDevice: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../services/pack-list', () => ({
  listPacks: vi.fn().mockResolvedValue({ packs: [], serverTime: 1000 })
}))

vi.mock('../middleware/auth', () => ({
  authMiddleware: vi.fn().mockImplementation(async (c: any, next: any) => {
    c.set('userId', 'user-1')
    c.set('deviceId', 'device-1')
    c.set('vaultId', 'vault-1')
    await next()
  })
}))

vi.mock('../middleware/paid-sync', () => ({
  paidSyncMiddleware: vi.fn().mockImplementation(async (_c: any, next: any) => {
    await next()
  }),
  paidSyncReadMiddleware: vi.fn().mockImplementation(async (_c: any, next: any) => {
    await next()
  })
}))

// Records what each limiter was built with. The array is plain state, so it
// survives the vi.clearAllMocks() below — the limiters are created once, at
// module load, long before any test runs.
const { rateLimiterOptions } = vi.hoisted(() => ({
  rateLimiterOptions: [] as RateLimitOptions[]
}))

vi.mock('../middleware/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof RateLimitModule>()
  return {
    ...actual,
    createRateLimiter: vi.fn().mockImplementation((options: RateLimitOptions) => {
      rateLimiterOptions.push(options)
      return vi.fn().mockImplementation(async (_c: any, next: any) => {
        await next()
      })
    })
  }
})

vi.mock('../services/storage', () => ({
  getStorageBreakdown: vi.fn().mockResolvedValue({
    usedBytes: 10,
    quotaBytes: 100,
    remainingBytes: 90
  })
}))

import { sync } from './sync'
import {
  getSyncStatus,
  getManifest,
  getChanges,
  processRecordPushBatch,
  pullItems,
  getItem,
  updateDeviceCursor,
  listUserVaults,
  setVaultIcon,
  setVaultName
} from '../services/sync'
import { ensureSyncVaultAllowed, isPaidSyncEntitlementActive } from '../services/entitlements'
import { paidSyncMiddleware } from '../middleware/paid-sync'
import { deleteVaultData, vaultExistsForUser } from '../services/vault-deletion'
import {
  storeUpdatesWithCursor,
  storeUpdatesBatch,
  getUpdates,
  getBatchUpdates,
  storeSnapshot,
  storeSnapshotBatch,
  getSnapshot,
  getSnapshotBatch,
  pruneUpdatesBeforeSnapshot,
  pruneUpdatesBeforeSnapshotBatch
} from '../services/crdt'
import { getCrdtManifestPage } from '../services/crdt-manifest'
import { bootstrapRateLimitElevation } from '../services/bootstrap-session'
import { authMiddleware } from '../middleware/auth'
import { recordFirstSync, updateDevice } from '../services/device'
import { getStorageBreakdown } from '../services/storage'
import { listPacks } from '../services/pack-list'

// ============================================================================
// Helpers
// ============================================================================

const createApp = () => {
  const app = new Hono<AppContext>()
  app.onError(errorHandler)
  app.route('/sync', sync)
  return app
}

const mockDoStub = {
  fetch: vi.fn().mockResolvedValue(Response.json({ sent: 0 }))
}

function bytes(value: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(value)
  const copy = new Uint8Array(encoded.byteLength)
  copy.set(encoded)
  return copy.buffer
}

const createEnv = () => ({
  DB: {} as D1Database,
  STORAGE: {} as R2Bucket,
  USER_SYNC_STATE: {
    idFromName: vi.fn().mockReturnValue('do-id-1'),
    get: vi.fn().mockReturnValue(mockDoStub)
  } as unknown as DurableObjectNamespace,
  LINKING_SESSION: {} as DurableObjectNamespace,
  ENVIRONMENT: 'development',
  JWT_PUBLIC_KEY: 'pk',
  JWT_PRIVATE_KEY: 'sk',
  RESEND_API_KEY: 'rk',
  GOOGLE_CLIENT_ID: 'gc',
  GOOGLE_CLIENT_SECRET: 'gs',
  GOOGLE_REDIRECT_URI: 'http://localhost/callback',
  RECOVERY_DUMMY_SECRET: 'mock-dummy-secret'
})

const executionCtx = {
  waitUntil: vi.fn(),
  passThroughOnException: vi.fn(),
  props: {}
}

const VALID_UUID = '550e8400-e29b-41d4-a716-446655440000'

const jsonPost = (path: string, body: unknown) => ({
  method: 'POST' as const,
  body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json' }
})

const makePushItem = (overrides: Record<string, unknown> = {}) => ({
  id: VALID_UUID,
  type: 'note',
  operation: 'create',
  encryptedKey: 'ek',
  keyNonce: 'kn',
  encryptedData: 'ed',
  dataNonce: 'dn',
  signature: 'sig',
  signerDeviceId: 'device-1',
  clock: { 'device-1': 1 },
  ...overrides
})

const makePushBatchResult = (
  overrides: Partial<Awaited<ReturnType<typeof processRecordPushBatch>>> = {}
) => ({
  accepted: [VALID_UUID],
  rejected: [],
  serverTime: 1000,
  maxCursor: 1,
  outcomes: [
    {
      id: VALID_UUID,
      type: 'note' as const,
      accepted: true,
      serverCursor: 1
    }
  ],
  committedItems: [],
  committedAtMs: 0,
  purgeRetry: false,
  ...overrides
})

// ============================================================================
// Tests
// ============================================================================

describe('sync routes', () => {
  let app: ReturnType<typeof createApp>
  let env: ReturnType<typeof createEnv>

  beforeEach(() => {
    vi.clearAllMocks()
    mockDoStub.fetch.mockResolvedValue(Response.json({ sent: 0 }))
    app = createApp()
    env = createEnv()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // ==========================================================================
  // Auth middleware wiring
  // ==========================================================================

  describe('auth enforcement', () => {
    it('should invoke authMiddleware on every request', async () => {
      // #when
      await app.request('/sync/status', { method: 'GET' }, env, executionCtx)

      // #then
      expect(authMiddleware).toHaveBeenCalled()
    })
  })

  // ==========================================================================
  // GET /sync/status
  // ==========================================================================

  describe('GET /sync/status', () => {
    it('should return 200 with sync status', async () => {
      // #when
      const res = await app.request('/sync/status', { method: 'GET' }, env, executionCtx)

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual({ connected: true, pendingItems: 0, serverTime: 1000 })
    })

    it('should pass userId and deviceId to getSyncStatus', async () => {
      // #when
      await app.request('/sync/status', { method: 'GET' }, env, executionCtx)

      // #then
      expect(getSyncStatus).toHaveBeenCalledWith(env.DB, 'user-1', 'device-1', 'vault-1')
    })
  })

  describe('GET /sync/ws and /sync/storage', () => {
    it('requires a websocket upgrade header before forwarding to the durable object', async () => {
      const res = await app.request(
        'http://localhost/sync/ws',
        { method: 'GET' },
        env,
        executionCtx
      )

      expect(res.status).toBe(426)
      expect(mockDoStub.fetch).not.toHaveBeenCalled()
    })

    it('forwards websocket upgrade requests to the user sync durable object', async () => {
      mockDoStub.fetch.mockResolvedValueOnce(Response.json({ connected: true }))

      const res = await app.request(
        'http://localhost/sync/ws',
        { method: 'GET', headers: { Upgrade: 'websocket' } },
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ connected: true })
      expect(env.USER_SYNC_STATE.idFromName).toHaveBeenCalledWith('user-1')
      expect(mockDoStub.fetch).toHaveBeenCalledWith(expect.any(Request))
    })

    it('returns storage usage for the authenticated user', async () => {
      const res = await app.request('/sync/storage', { method: 'GET' }, env, executionCtx)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ usedBytes: 10, quotaBytes: 100, remainingBytes: 90 })
      expect(getStorageBreakdown).toHaveBeenCalledWith(env.DB, 'user-1')
    })
  })

  // ==========================================================================
  // GET /sync/vaults
  // ==========================================================================

  describe('GET /sync/vaults', () => {
    it('lists the user vaults with item counts and created dates', async () => {
      const res = await app.request('/sync/vaults', { method: 'GET' }, env, executionCtx)

      expect(res.status).toBe(200)
      const body = (await res.json()) as { vaults: unknown }
      expect(body.vaults).toEqual([
        {
          vaultUuid: 'v-a',
          itemCount: 367,
          createdAt: 1000,
          encryptedName: 'enc-a',
          nameNonce: 'n-a',
          encryptedIcon: 'enc-icon',
          iconNonce: 'n-icon',
          iconUpdatedAt: 1700000000000
        },
        {
          vaultUuid: 'v-b',
          itemCount: 4,
          createdAt: 2000,
          encryptedName: null,
          nameNonce: null,
          encryptedIcon: null,
          iconNonce: null,
          iconUpdatedAt: null
        }
      ])
      expect(listUserVaults).toHaveBeenCalledWith(env.DB, 'user-1')
    })
  })

  // ==========================================================================
  // POST /sync/vaults
  // ==========================================================================

  describe('POST /sync/vaults', () => {
    const postVault = (body: unknown) =>
      app.request(
        '/sync/vaults',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        },
        env,
        executionCtx
      )

    it('registers a vault and stores its encrypted name', async () => {
      const res = await postVault({
        vaultUuid: 'vault-new',
        encryptedName: 'enc-name',
        nameNonce: 'nonce'
      })

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true })
      expect(ensureSyncVaultAllowed).toHaveBeenCalledWith(
        env.DB,
        'user-1',
        'vault-new',
        expect.objectContaining({ plan: 'pro' })
      )
      expect(setVaultName).toHaveBeenCalledWith(env.DB, 'user-1', 'vault-new', 'enc-name', 'nonce')
    })

    it('rejects invalid payloads with 400', async () => {
      const res = await postVault({})

      expect(res.status).toBe(400)
      expect(setVaultName).not.toHaveBeenCalled()
    })

    it('returns 402 when the user has no active paid sync entitlement', async () => {
      vi.mocked(isPaidSyncEntitlementActive).mockReturnValueOnce(false)

      const res = await postVault({
        vaultUuid: 'vault-new',
        encryptedName: 'enc-name',
        nameNonce: 'nonce'
      })

      expect(res.status).toBe(402)
      expect(ensureSyncVaultAllowed).not.toHaveBeenCalled()
      expect(setVaultName).not.toHaveBeenCalled()
    })
  })

  // ==========================================================================
  // DELETE /sync/vaults/:vaultId
  // ==========================================================================

  describe('DELETE /sync/vaults/:vaultId', () => {
    beforeEach(() => {
      vi.mocked(vaultExistsForUser).mockResolvedValue(true)
      vi.mocked(deleteVaultData).mockResolvedValue(undefined)
    })

    it('purges the vault and returns success', async () => {
      const res = await app.request('/sync/vaults/vault-a', { method: 'DELETE' }, env, executionCtx)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true })
      expect(deleteVaultData).toHaveBeenCalledWith(env.DB, env.STORAGE, 'user-1', 'vault-a')
    })

    it('checks ownership scoped to the caller', async () => {
      await app.request('/sync/vaults/vault-a', { method: 'DELETE' }, env, executionCtx)

      expect(vaultExistsForUser).toHaveBeenCalledWith(env.DB, 'user-1', 'vault-a')
    })

    it('404s and purges nothing when the caller does not own the vault', async () => {
      vi.mocked(vaultExistsForUser).mockResolvedValue(false)

      const res = await app.request(
        '/sync/vaults/someone-elses',
        { method: 'DELETE' },
        env,
        executionCtx
      )

      expect(res.status).toBe(404)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.SYNC_VAULT_NOT_FOUND)
      expect(deleteVaultData).not.toHaveBeenCalled()
    })

    it('400s on a malformed vault id', async () => {
      const res = await app.request(
        '/sync/vaults/not%20a%20valid%20id!',
        { method: 'DELETE' },
        env,
        executionCtx
      )

      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
      expect(deleteVaultData).not.toHaveBeenCalled()
    })

    // REGRESSION — the sharpest edge in this feature.
    // paidSyncMiddleware runs ensureSyncVaultAllowed, which UPSERTS. If this route
    // ever registers below that middleware, the vault is re-created mid-request
    // and delete silently becomes a no-op that still returns 200.
    //
    // Assert on `paidSyncMiddleware` itself, not on `ensureSyncVaultAllowed`.
    // `../middleware/paid-sync` is module-mocked as a bare passthrough (see the
    // vi.mock above) that never calls the real ensureSyncVaultAllowed, so
    // `expect(ensureSyncVaultAllowed).not.toHaveBeenCalled()` would be true
    // unconditionally — it can't detect the route moving below the middleware.
    // `paidSyncMiddleware` is the thing Hono actually invokes based on
    // registration order, so only an assertion on that mock can fail when the
    // route regresses. Do not "simplify" this back to ensureSyncVaultAllowed.
    it('does not run ensureSyncVaultAllowed (would resurrect the vault)', async () => {
      await app.request(
        '/sync/vaults/vault-a',
        { method: 'DELETE', headers: { 'X-Memry-Vault-Id': 'vault-a' } },
        env,
        executionCtx
      )

      expect(
        paidSyncMiddleware,
        'DELETE must register above paidSyncMiddleware'
      ).not.toHaveBeenCalled()
      expect(
        ensureSyncVaultAllowed,
        'DELETE must register above paidSyncMiddleware'
      ).not.toHaveBeenCalled()
    })
  })

  // ==========================================================================
  // PUT /sync/vaults/:vaultId/icon
  // ==========================================================================

  describe('PUT /sync/vaults/:vaultId/icon', () => {
    const putIcon = (body: unknown, vaultId = 'vault-a') =>
      app.request(
        `/sync/vaults/${vaultId}/icon`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        },
        env,
        executionCtx
      )

    beforeEach(() => {
      vi.mocked(vaultExistsForUser).mockResolvedValue(true)
    })

    it('stores the sealed icon and reports whether it was applied', async () => {
      const res = await putIcon({
        encryptedIcon: 'enc-icon',
        iconNonce: 'nonce',
        iconUpdatedAt: 1700000000000
      })

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true, applied: true })
      expect(setVaultIcon).toHaveBeenCalledWith(env.DB, 'user-1', 'vault-a', {
        encryptedIcon: 'enc-icon',
        iconNonce: 'nonce',
        iconUpdatedAt: 1700000000000
      })
    })

    it('accepts a reset (both icon fields null)', async () => {
      const res = await putIcon({ encryptedIcon: null, iconNonce: null, iconUpdatedAt: 5 })

      expect(res.status).toBe(200)
      expect(setVaultIcon).toHaveBeenCalledWith(env.DB, 'user-1', 'vault-a', {
        encryptedIcon: null,
        iconNonce: null,
        iconUpdatedAt: 5
      })
    })

    it('passes through a stale write as applied: false', async () => {
      vi.mocked(setVaultIcon).mockResolvedValueOnce(false)

      const res = await putIcon({ encryptedIcon: 'e', iconNonce: 'n', iconUpdatedAt: 5 })

      expect(await res.json()).toEqual({ success: true, applied: false })
    })

    it('rejects half an envelope with 400', async () => {
      const res = await putIcon({ encryptedIcon: 'e', iconNonce: null, iconUpdatedAt: 5 })

      expect(res.status).toBe(400)
      expect(setVaultIcon).not.toHaveBeenCalled()
    })

    it('rejects a change time far in the future with 400', async () => {
      const res = await putIcon({
        encryptedIcon: 'e',
        iconNonce: 'n',
        iconUpdatedAt: Date.now() + 2 * 24 * 60 * 60 * 1000
      })

      expect(res.status).toBe(400)
      expect(setVaultIcon).not.toHaveBeenCalled()
    })

    it('returns 402 without an active paid sync entitlement', async () => {
      vi.mocked(isPaidSyncEntitlementActive).mockReturnValueOnce(false)

      const res = await putIcon({ encryptedIcon: 'e', iconNonce: 'n', iconUpdatedAt: 5 })

      expect(res.status).toBe(402)
      expect(setVaultIcon).not.toHaveBeenCalled()
    })

    it('404s when the caller does not own the vault', async () => {
      vi.mocked(vaultExistsForUser).mockResolvedValue(false)

      const res = await putIcon({ encryptedIcon: 'e', iconNonce: 'n', iconUpdatedAt: 5 })

      expect(res.status).toBe(404)
      expect(setVaultIcon).not.toHaveBeenCalled()
    })

    // Same edge as DELETE: paidSyncMiddleware upserts the vault row, so an icon
    // write below it could create a vault the account never registered.
    it('registers above paidSyncMiddleware', async () => {
      await putIcon({ encryptedIcon: 'e', iconNonce: 'n', iconUpdatedAt: 5 })

      expect(paidSyncMiddleware).not.toHaveBeenCalled()
    })
  })

  // ==========================================================================
  // GET /sync/manifest
  // ==========================================================================

  describe('GET /sync/manifest', () => {
    it('should return 200 with manifest', async () => {
      // #when
      const res = await app.request('/sync/manifest', { method: 'GET' }, env, executionCtx)

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual({ items: [], serverTime: 1000 })
    })

    it('should pass userId and negotiated types to getManifest, with NO page for a param-less call', async () => {
      // #when — the legacy call every shipped client makes
      await app.request('/sync/manifest', { method: 'GET' }, env, executionCtx)

      // #then — page stays undefined so the service serves the complete manifest
      expect(getManifest).toHaveBeenCalledWith(
        env.DB,
        'user-1',
        'vault-1',
        [...LEGACY_RECORD_SYNC_ITEM_TYPES],
        undefined
      )
    })

    it('should pass an opt-in page through to getManifest', async () => {
      // #when
      await app.request('/sync/manifest?limit=200&cursor=42', { method: 'GET' }, env, executionCtx)

      // #then
      expect(getManifest).toHaveBeenCalledWith(
        env.DB,
        'user-1',
        'vault-1',
        [...LEGACY_RECORD_SYNC_ITEM_TYPES],
        { cursor: 42, limit: 200 }
      )
    })

    it('should default the page cursor to 0 when only limit is given', async () => {
      // #when
      await app.request('/sync/manifest?limit=200', { method: 'GET' }, env, executionCtx)

      // #then
      expect(getManifest).toHaveBeenCalledWith(
        env.DB,
        'user-1',
        'vault-1',
        [...LEGACY_RECORD_SYNC_ITEM_TYPES],
        { cursor: 0, limit: 200 }
      )
    })

    it('should reject invalid pagination params', async () => {
      // #then — bad limit
      let res = await app.request('/sync/manifest?limit=abc', { method: 'GET' }, env, executionCtx)
      expect(res.status).toBe(400)

      // #then — bad cursor
      res = await app.request(
        '/sync/manifest?limit=10&cursor=-1',
        { method: 'GET' },
        env,
        executionCtx
      )
      expect(res.status).toBe(400)

      // #then — a cursor without a limit would silently re-serve already-paged
      // rows as a full manifest, so it is a malformed request
      res = await app.request('/sync/manifest?cursor=5', { method: 'GET' }, env, executionCtx)
      expect(res.status).toBe(400)
    })
  })

  // ==========================================================================
  // GET /sync/changes
  // ==========================================================================

  describe('GET /sync/changes', () => {
    it('should return 200 with changes', async () => {
      // #when
      const res = await app.request('/sync/changes', { method: 'GET' }, env, executionCtx)

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual({
        items: [],
        deleted: [],
        hasMore: false,
        nextCursor: 0,
        serverTimeMs: expect.any(Number)
      })
    })

    // #2280: the reference a client estimates its clock offset against.
    it('stamps the response with the server time in milliseconds', async () => {
      const before = Date.now()
      const res = await app.request('/sync/changes', { method: 'GET' }, env, executionCtx)
      const after = Date.now()

      const json = (await res.json()) as { serverTimeMs: number }
      expect(json.serverTimeMs).toBeGreaterThanOrEqual(before)
      expect(json.serverTimeMs).toBeLessThanOrEqual(after)
    })

    it('should forward cursor and limit query params', async () => {
      // #when
      await app.request('/sync/changes?cursor=5&limit=10', { method: 'GET' }, env, executionCtx)

      // #then
      expect(getChanges).toHaveBeenCalledWith(env.DB, 'user-1', 5, 10, 'vault-1', {
        recordTypes: [...LEGACY_RECORD_SYNC_ITEM_TYPES],
        noteBodies: false
      })
    })

    it('should default cursor to 0 when omitted', async () => {
      // #when
      await app.request('/sync/changes', { method: 'GET' }, env, executionCtx)

      // #then
      expect(getChanges).toHaveBeenCalledWith(env.DB, 'user-1', 0, undefined, 'vault-1', {
        recordTypes: [...LEGACY_RECORD_SYNC_ITEM_TYPES],
        noteBodies: false
      })
    })

    // #2292
    it('reads the inline page with R2 when asked with inline=1', async () => {
      vi.mocked(getChanges).mockResolvedValueOnce({
        items: [],
        deleted: [],
        hasMore: false,
        nextCursor: 5,
        inline: []
      })
      const res = await app.request(
        '/sync/changes?cursor=5&limit=500&inline=1',
        { method: 'GET' },
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(getChanges).toHaveBeenCalledWith(
        env.DB,
        'user-1',
        5,
        500,
        'vault-1',
        { recordTypes: [...LEGACY_RECORD_SYNC_ITEM_TYPES], noteBodies: false },
        env.STORAGE
      )
      await expect(res.json()).resolves.toMatchObject({ inline: [] })
    })

    // #2292
    it('should return 400 for an inline value other than 1', async () => {
      const res = await app.request(
        '/sync/changes?inline=true',
        { method: 'GET' },
        env,
        executionCtx
      )

      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
      expect(getChanges).not.toHaveBeenCalled()
    })

    it('should return 400 for non-numeric cursor', async () => {
      // #when
      const res = await app.request(
        '/sync/changes?cursor=abc',
        { method: 'GET' },
        env,
        executionCtx
      )

      // #then
      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.SYNC_INVALID_CURSOR)
    })

    it('should return 400 for negative cursor', async () => {
      // #when
      const res = await app.request('/sync/changes?cursor=-1', { method: 'GET' }, env, executionCtx)

      // #then
      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.SYNC_INVALID_CURSOR)
    })

    it('should return 400 for invalid limit', async () => {
      // #when
      const res = await app.request('/sync/changes?limit=0', { method: 'GET' }, env, executionCtx)

      // #then
      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('should update device cursor when changes contain items', async () => {
      // #given
      vi.mocked(getChanges).mockResolvedValueOnce({
        items: [{ id: VALID_UUID, type: 'note', version: 1, modifiedAt: 1000, size: 100 }],
        deleted: [],
        hasMore: false,
        nextCursor: 5
      })

      // #when
      await app.request('/sync/changes', { method: 'GET' }, env, executionCtx)

      // #then
      expect(updateDeviceCursor).toHaveBeenCalledWith(env.DB, 'device-1', 'user-1', 5, 'vault-1')
    })

    it('should not update device cursor when no changes', async () => {
      // #when
      await app.request('/sync/changes', { method: 'GET' }, env, executionCtx)

      // #then
      expect(updateDeviceCursor).not.toHaveBeenCalled()
    })

    it('should update device last_sync_at when changes contain items', async () => {
      // #given
      vi.mocked(getChanges).mockResolvedValueOnce({
        items: [{ id: VALID_UUID, type: 'note', version: 1, modifiedAt: 1000, size: 100 }],
        deleted: [],
        hasMore: false,
        nextCursor: 5
      })

      // #when
      await app.request('/sync/changes', { method: 'GET' }, env, executionCtx)

      // #then
      expect(updateDevice).toHaveBeenCalledWith(env.DB, 'device-1', 'user-1', {
        last_sync_at: expect.any(Number)
      })
      expect(recordFirstSync).not.toHaveBeenCalled()
    })

    it('records only a first sync when a pull has no changes (#6319)', async () => {
      // #when
      await app.request('/sync/changes', { method: 'GET' }, env, executionCtx)

      // #then
      expect(updateDevice).not.toHaveBeenCalled()
      expect(recordFirstSync).toHaveBeenCalledWith(env.DB, 'device-1', 'user-1')
    })
  })

  // ==========================================================================
  // POST /sync/push
  // ==========================================================================

  // ==========================================================================
  // GET /sync/packs (#1839)
  // ==========================================================================

  describe('GET /sync/packs', () => {
    it('returns the pack list for the authenticated vault', async () => {
      vi.mocked(listPacks).mockResolvedValueOnce({
        packs: [
          {
            id: 'pack-1',
            itemKind: 'record',
            packKey: 'user-1/vaults/vault-1/packs/record/1_100.pack',
            minCursor: 1,
            maxCursor: 100,
            itemCount: 42,
            byteSize: 65536,
            createdAt: 1700000000,
            url: 'https://r2.example.com/pack.pack?sig=1',
            expiresAt: 1700000300
          }
        ],
        serverTime: 1700000001
      })

      const res = await app.request('/sync/packs', { method: 'GET' }, env, executionCtx)

      expect(res.status).toBe(200)
      const json = (await res.json()) as { packs: unknown[]; serverTime: number }
      expect(json.packs).toHaveLength(1)
      // Scoped to the authenticated user + vault, never client-supplied keys;
      // presign config resolves to null without R2 env vars (graceful
      // degradation → no urls in the response).
      expect(listPacks).toHaveBeenCalledWith(
        env.DB,
        'user-1',
        'vault-1',
        {
          cursor: null,
          limit: undefined
        },
        null
      )
    })

    it('forwards PACK_COVERAGE_DISABLED to the listing (#5392)', async () => {
      await app.request(
        '/sync/packs',
        { method: 'GET' },
        { ...env, PACK_COVERAGE_DISABLED: 'vault-1' },
        executionCtx
      )
      expect(listPacks).toHaveBeenLastCalledWith(
        env.DB,
        'user-1',
        'vault-1',
        { cursor: null, limit: undefined, coverageDisabled: 'vault-1' },
        null
      )
    })

    it('forwards pagination params and rejects malformed cursors', async () => {
      await app.request('/sync/packs?limit=5&cursor=100:abc', { method: 'GET' }, env, executionCtx)
      expect(listPacks).toHaveBeenLastCalledWith(
        env.DB,
        'user-1',
        'vault-1',
        { cursor: '100:abc', limit: 5 },
        null
      )

      const bad = await app.request(
        '/sync/packs?cursor=nonsense',
        { method: 'GET' },
        env,
        executionCtx
      )
      expect(bad.status).toBe(400)
    })
  })

  describe('POST /sync/push', () => {
    it('should return 200 with accepted and rejected arrays', async () => {
      // #given
      const body = { items: [makePushItem()] }

      // #when
      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', body),
        env,
        executionCtx
      )

      // #then
      expect(res.status).toBe(200)
      const json = (await res.json()) as { accepted: string[]; rejected: unknown[] }
      expect(json.accepted).toEqual([VALID_UUID])
      expect(json.rejected).toEqual([])
      expect(json).toHaveProperty('serverTime')
    })

    it('should collect rejected items with reasons', async () => {
      // #given
      vi.mocked(processRecordPushBatch).mockResolvedValueOnce(
        makePushBatchResult({
          accepted: [],
          rejected: [{ id: VALID_UUID, reason: 'VERSION_CONFLICT' }],
          maxCursor: 0,
          outcomes: [
            {
              id: VALID_UUID,
              type: 'note',
              accepted: false,
              reason: 'VERSION_CONFLICT'
            }
          ]
        })
      )
      const body = { items: [makePushItem()] }

      // #when
      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', body),
        env,
        executionCtx
      )

      // #then
      expect(res.status).toBe(200)
      const json = (await res.json()) as {
        accepted: string[]
        rejected: Array<{ id: string; reason: string }>
      }
      expect(json.accepted).toEqual([])
      expect(json.rejected).toEqual([{ id: VALID_UUID, reason: 'VERSION_CONFLICT' }])
    })

    // #2280: the push-accept hop of the end-to-end trace names the vault.
    it('logs the accepted cursor range under the request vault', async () => {
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
      vi.mocked(processRecordPushBatch).mockResolvedValueOnce(
        makePushBatchResult({
          accepted: [VALID_UUID],
          maxCursor: 7,
          outcomes: [{ id: VALID_UUID, type: 'note', accepted: true, serverCursor: 7 }]
        })
      )

      await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', { items: [makePushItem()] }),
        env,
        executionCtx
      )

      const pushLine = infoSpy.mock.calls
        .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
        .find((line) => line.message === 'Record sync push processed')
      expect(pushLine).toMatchObject({ vaultId: 'vault-1', cursorRange: [7, 7], itemCount: 1 })
      infoSpy.mockRestore()
    })

    // #2303: the push service no longer checks the entitlement itself for a
    // batch that grows nothing, so the paid gate on /sync/push is this
    // middleware. The assertion is on the middleware mock, which Hono invokes
    // by registration order, so moving the route above it fails here.
    it('is gated by paidSyncMiddleware before the push service runs', async () => {
      vi.mocked(paidSyncMiddleware).mockImplementationOnce(async () => {
        throw new AppError(ErrorCodes.SYNC_PAYMENT_REQUIRED, 'paid plan required', 402)
      })

      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', { items: [makePushItem()] }),
        env,
        executionCtx
      )

      expect(res.status).toBe(402)
      expect(processRecordPushBatch).not.toHaveBeenCalled()
    })

    // #2283: last_cursor_seen records how far the device has PULLED. Its own
    // accepted rows say nothing about peer rows below them.
    it('should leave the device pull cursor alone when items are accepted', async () => {
      const body = { items: [makePushItem()] }

      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', body),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(updateDeviceCursor).not.toHaveBeenCalled()
    })

    it('should return 400 for empty items array', async () => {
      // #given
      const body = { items: [] }

      // #when
      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', body),
        env,
        executionCtx
      )

      // #then
      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('should return 500 for unparseable JSON body', async () => {
      // #when
      const res = await app.request(
        'http://localhost/sync/push',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: 'not-json'
        },
        env
      )

      // #then - SyntaxError from c.req.json() is not an AppError, falls through to 500
      expect(res.status).toBe(500)
    })

    it('should update device last_sync_at when items accepted', async () => {
      // #given
      const body = { items: [makePushItem()] }

      // #when
      await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', body),
        env,
        executionCtx
      )

      // #then
      expect(updateDevice).toHaveBeenCalledWith(env.DB, 'device-1', 'user-1', {
        last_sync_at: expect.any(Number)
      })
    })

    it('should not update device last_sync_at when all items rejected', async () => {
      // #given
      vi.mocked(processRecordPushBatch).mockResolvedValueOnce(
        makePushBatchResult({
          accepted: [],
          rejected: [{ id: VALID_UUID, reason: 'VERSION_CONFLICT' }],
          maxCursor: 0,
          outcomes: [
            {
              id: VALID_UUID,
              type: 'note',
              accepted: false,
              reason: 'VERSION_CONFLICT'
            }
          ]
        })
      )
      const body = { items: [makePushItem()] }

      // #when
      await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', body),
        env,
        executionCtx
      )

      // #then
      expect(updateDevice).not.toHaveBeenCalled()
    })

    it('should accept non-UUID item IDs when payload otherwise validates', async () => {
      // #given
      vi.mocked(processRecordPushBatch).mockResolvedValueOnce(
        makePushBatchResult({
          accepted: ['not-a-uuid'],
          outcomes: [
            {
              id: 'not-a-uuid',
              type: 'note',
              accepted: true,
              serverCursor: 1
            }
          ]
        })
      )
      const body = { items: [makePushItem({ id: 'not-a-uuid' })] }

      // #when
      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', body),
        env,
        executionCtx
      )

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual(
        expect.objectContaining({
          accepted: ['not-a-uuid'],
          rejected: []
        })
      )
    })

    it('should pass the parsed record batch to processRecordPushBatch', async () => {
      const body = { items: [makePushItem()] }

      await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', body),
        env,
        executionCtx
      )

      expect(processRecordPushBatch).toHaveBeenCalledWith(
        env.DB,
        env.STORAGE,
        'user-1',
        'device-1',
        [makePushItem()],
        'vault-1',
        // Attribution: no x-memry-client header on these requests, so the
        // handler passes null and the row is written unattributed.
        null,
        64 * 1024
      )
    })

    // An item the record schema refuses is rejected BY ITEM, never as a
    // request (#2320). A 400 names no item, so the client cannot learn which
    // queue row to retire and re-sends the same batch forever.
    it('should reject an unsupported record transport item type per item', async () => {
      const body = {
        items: [makePushItem({ type: 'attachment', clock: undefined })]
      }

      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', body),
        env,
        executionCtx
      )

      // An unknown type cannot be named in `rejected[]` either: the identity
      // parse needs a type the record transport knows. The client marks an id
      // it got no verdict for as failed on its own.
      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toMatchObject({ accepted: [], rejected: [] })
      expect(processRecordPushBatch).not.toHaveBeenCalled()
    })

    it('should reject a clock-less clock-required item per item', async () => {
      const body = {
        items: [makePushItem({ type: 'task', clock: undefined })]
      }

      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', body),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      const json = (await res.json()) as { rejected: Array<{ id: string; reason: string }> }
      expect(json.rejected).toHaveLength(1)
      expect(json.rejected[0].id).toBe(VALID_UUID)
      expect(json.rejected[0].reason).toContain(ErrorCodes.SYNC_INVALID_ITEM)
      // Nothing storable was left, so the batch never reaches the pipeline.
      expect(processRecordPushBatch).not.toHaveBeenCalled()
    })

    it('should still commit the valid items around a rejected one', async () => {
      const body = {
        items: [makePushItem(), makePushItem({ id: 'no-clock-note', clock: undefined })]
      }

      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', body),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      const json = (await res.json()) as {
        accepted: string[]
        rejected: Array<{ id: string }>
      }
      expect(json.accepted).toEqual([VALID_UUID])
      expect(json.rejected.map((entry) => entry.id)).toEqual(['no-clock-note'])
      expect(processRecordPushBatch).toHaveBeenCalledWith(
        env.DB,
        env.STORAGE,
        'user-1',
        'device-1',
        [makePushItem()],
        'vault-1',
        null,
        64 * 1024
      )
    })

    it('should allow settings pushes without top-level clock metadata', async () => {
      const body = {
        items: [makePushItem({ type: 'settings', clock: undefined })]
      }

      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', body),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(processRecordPushBatch).toHaveBeenCalledWith(
        env.DB,
        env.STORAGE,
        'user-1',
        'device-1',
        [makePushItem({ type: 'settings', clock: undefined })],
        'vault-1',
        null,
        64 * 1024
      )
    })

    it('logs and returns quota errors thrown while processing a record push', async () => {
      vi.mocked(processRecordPushBatch).mockRejectedValueOnce(
        new AppError(ErrorCodes.STORAGE_QUOTA_EXCEEDED, 'Storage quota exceeded', 413)
      )

      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', { items: [makePushItem()] }),
        env,
        executionCtx
      )

      expect(res.status).toBe(413)
      expect(updateDeviceCursor).not.toHaveBeenCalled()
      expect(updateDevice).not.toHaveBeenCalled()
    })

    // #2300: the committed items ride the broadcast only within the budget.
    it('attaches committed items and their commit time to the push broadcast', async () => {
      const committedItem = {
        id: VALID_UUID,
        type: 'note' as const,
        operation: 'create' as const,
        cryptoVersion: 1,
        signature: 'sig',
        signerDeviceId: 'device-1',
        clock: { 'device-1': 1 },
        blob: { encryptedKey: 'ek', keyNonce: 'kn', encryptedData: 'ed', dataNonce: 'dn' }
      }
      vi.mocked(processRecordPushBatch).mockResolvedValueOnce(
        makePushBatchResult({ committedItems: [committedItem], committedAtMs: 1234 })
      )

      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', { items: [makePushItem()] }),
        env,
        executionCtx
      )

      // The pushing client's response is unchanged: the items ride the broadcast only.
      expect(Object.keys(await res.json()).toSorted()).toEqual([
        'accepted',
        'maxCursor',
        'rejected',
        'serverTime'
      ])
      const broadcast = mockDoStub.fetch.mock.calls[0][0] as Request
      expect(await broadcast.json()).toEqual({
        excludeDeviceId: 'device-1',
        cursor: 1,
        vaultId: 'vault-1',
        items: [committedItem],
        committedAtMs: 1234
      })
    })

    // #2300
    it('broadcasts hint-only when SYNC_SOCKET_ITEMS_MAX_BYTES is "0"', async () => {
      vi.mocked(processRecordPushBatch).mockResolvedValueOnce(
        makePushBatchResult({
          committedItems: [
            {
              id: VALID_UUID,
              type: 'note',
              operation: 'create',
              cryptoVersion: 1,
              signature: 'sig',
              signerDeviceId: 'device-1',
              blob: { encryptedKey: 'ek', keyNonce: 'kn', encryptedData: 'ed', dataNonce: 'dn' }
            }
          ],
          committedAtMs: 1234
        })
      )

      await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', { items: [makePushItem()] }),
        { ...env, SYNC_SOCKET_ITEMS_MAX_BYTES: '0' },
        executionCtx
      )

      // The kill switch reaches the pipeline, which then builds nothing.
      expect(vi.mocked(processRecordPushBatch).mock.calls.at(-1)?.[7]).toBe(0)

      const broadcast = mockDoStub.fetch.mock.calls[0][0] as Request
      expect(await broadcast.text()).toBe(
        JSON.stringify({ excludeDeviceId: 'device-1', cursor: 1, vaultId: 'vault-1' })
      )
    })

    it('captures background broadcast failures without failing the push response', async () => {
      mockDoStub.fetch.mockRejectedValueOnce(new Error(`broadcast failed ${VALID_UUID}`))
      const scheduled: Promise<unknown>[] = []
      const localExecutionCtx = {
        waitUntil: vi.fn((promise: Promise<unknown>) => {
          scheduled.push(promise)
        }),
        passThroughOnException: vi.fn(),
        props: {}
      }
      const fetchSpy = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
      vi.stubGlobal('fetch', fetchSpy)
      const localEnv = {
        ...env,
        POSTHOG_KEY: 'phc_test',
        POSTHOG_HOST: 'https://us.i.posthog.com'
      }

      const res = await app.request(
        'http://localhost/sync/push',
        jsonPost('/sync/push', { items: [makePushItem()] }),
        localEnv,
        localExecutionCtx
      )
      await scheduled[0]

      expect(res.status).toBe(200)
      const captureCall = fetchSpy.mock.calls.find(([url]) => String(url).endsWith('/batch/'))
      expect(captureCall).toBeDefined()
      const point = JSON.parse((captureCall![1] as RequestInit).body as string).batch[0] as {
        event: string
        distinct_id: string
        properties: Record<string, unknown>
      }
      expect(point.event).toBe('server_error_seen') // event name
      expect(point.distinct_id).toBe('memry_server_development')
      expect(point.properties.action).toBe('record_push_broadcast_failed') // action
      expect(point.properties.source).toBe('UserSyncState') // source
      expect(point.properties.error_code).toBe('WAIT_UNTIL_REJECTED') // error_code
      expect(point.properties.path).toBe('/sync/push') // path
      expect(JSON.stringify(point)).not.toContain(VALID_UUID)
    })
  })

  // ==========================================================================
  // POST /sync/pull
  // ==========================================================================

  describe('POST /sync/pull', () => {
    it('should return 200 with items array', async () => {
      // #given
      const body = { itemIds: [VALID_UUID] }

      // #when
      const res = await app.request(
        'http://localhost/sync/pull',
        jsonPost('/sync/pull', body),
        env,
        executionCtx
      )

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual({ items: [] })
    })

    it('should pass userId and itemIds to pullItems', async () => {
      // #given
      const body = { itemIds: [VALID_UUID] }

      // #when
      await app.request(
        'http://localhost/sync/pull',
        jsonPost('/sync/pull', body),
        env,
        executionCtx
      )

      // #then
      expect(pullItems).toHaveBeenCalledWith(
        env.DB,
        env.STORAGE,
        'user-1',
        [VALID_UUID],
        'vault-1',
        [...LEGACY_RECORD_SYNC_ITEM_TYPES],
        false
      )
    })

    it('should return 400 for empty itemIds', async () => {
      // #given
      const body = { itemIds: [] }

      // #when
      const res = await app.request(
        'http://localhost/sync/pull',
        jsonPost('/sync/pull', body),
        env,
        executionCtx
      )

      // #then
      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('should accept non-UUID item IDs (nanoid format)', async () => {
      // #given
      const body = { itemIds: ['V1StGXR8_Z5jdHi6B-myT'] }

      // #when
      const res = await app.request(
        'http://localhost/sync/pull',
        jsonPost('/sync/pull', body),
        env,
        executionCtx
      )

      // #then
      expect(res.status).toBe(200)
    })
  })

  // ==========================================================================
  // GET /sync/items/:id
  // ==========================================================================

  describe('GET /sync/items/:id', () => {
    it('should return 200 with item data', async () => {
      // #when
      const res = await app.request(
        `/sync/items/${VALID_UUID}`,
        { method: 'GET' },
        env,
        executionCtx
      )

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual({
        itemId: VALID_UUID,
        type: 'note',
        version: 1,
        payload: { encryptedKey: 'ek', keyNonce: 'kn', encryptedData: 'ed', dataNonce: 'dn' },
        serverCursor: 1
      })
    })

    it('should pass userId and itemId to getItem', async () => {
      // #when
      await app.request(`/sync/items/${VALID_UUID}`, { method: 'GET' }, env, executionCtx)

      // #then
      expect(getItem).toHaveBeenCalledWith(env.DB, env.STORAGE, 'user-1', VALID_UUID, 'vault-1')
    })

    it('should return 400 for non-UUID id', async () => {
      // #when
      const res = await app.request('/sync/items/not-a-uuid', { method: 'GET' }, env, executionCtx)

      // #then
      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })
  })

  describe('record transport aliases', () => {
    it('supports /sync/records/push while keeping legacy /sync/push intact', async () => {
      const body = { items: [makePushItem()] }

      const res = await app.request(
        'http://localhost/sync/records/push',
        jsonPost('/sync/records/push', body),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(processRecordPushBatch).toHaveBeenCalledWith(
        env.DB,
        env.STORAGE,
        'user-1',
        'device-1',
        [makePushItem()],
        'vault-1',
        // Attribution: no x-memry-client header on these requests, so the
        // handler passes null and the row is written unattributed.
        null,
        64 * 1024
      )
    })

    it('supports /sync/records/pull', async () => {
      const body = { itemIds: [VALID_UUID] }

      const res = await app.request(
        'http://localhost/sync/records/pull',
        jsonPost('/sync/records/pull', body),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(pullItems).toHaveBeenCalledWith(
        env.DB,
        env.STORAGE,
        'user-1',
        [VALID_UUID],
        'vault-1',
        [...LEGACY_RECORD_SYNC_ITEM_TYPES],
        false
      )
    })
  })

  describe('GET /sync/crdt/manifest (#5232)', () => {
    it('answers the page for the cursor, a full page by default', async () => {
      const page = {
        documents: [
          {
            noteId: 'note_2',
            floor: 3,
            snapshot: { revision: 'rev-2', sequenceNum: 4 },
            maxSequenceNum: 6
          }
        ],
        nextCursor: 'note_2'
      }
      vi.mocked(getCrdtManifestPage).mockResolvedValueOnce(page)

      const res = await app.request(
        'http://localhost/sync/crdt/manifest?cursor=note_1',
        {},
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual(page)
      expect(getCrdtManifestPage).toHaveBeenCalledWith(env.DB, 'user-1', 'vault-1', 'note_1', 1000)
    })

    it('starts at the first document and caps the limit at 1000', async () => {
      const res = await app.request(
        'http://localhost/sync/crdt/manifest?limit=5000',
        {},
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(getCrdtManifestPage).toHaveBeenCalledWith(env.DB, 'user-1', 'vault-1', '', 1000)
    })

    it.each([['cursor=bad%20id'], ['limit=0'], ['limit=2x'], ['limit=']])(
      'rejects %s',
      async (query) => {
        const res = await app.request(
          `http://localhost/sync/crdt/manifest?${query}`,
          {},
          env,
          executionCtx
        )

        expect(res.status).toBe(400)
        expect(getCrdtManifestPage).not.toHaveBeenCalled()
      }
    )
  })

  describe('CRDT transport separation', () => {
    it('routes /sync/crdt/updates through CRDT services instead of record push', async () => {
      const payload = { noteId: 'note_1', updates: [btoa('hello')] }

      const res = await app.request(
        'http://localhost/sync/crdt/updates',
        jsonPost('/sync/crdt/updates', payload),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(storeUpdatesWithCursor).toHaveBeenCalledTimes(1)
      expect(processRecordPushBatch).not.toHaveBeenCalled()
    })

    it('returns 400 for invalid CRDT update payloads', async () => {
      const res = await app.request(
        'http://localhost/sync/crdt/updates',
        jsonPost('/sync/crdt/updates', { noteId: 'bad note id!', updates: [] }),
        env,
        executionCtx
      )

      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('returns encoded CRDT updates and caps oversized limits at 500', async () => {
      vi.mocked(getUpdates).mockResolvedValueOnce({
        updates: [
          {
            id: 'update-7',
            user_id: 'user-1',
            vault_id: 'vault-1',
            note_id: 'note_1',
            sequence_num: 7,
            update_data: bytes('hello'),
            signer_device_id: 'device-2',
            created_at: 111
          }
        ],
        hasMore: true,
        floor: 2
      })

      const res = await app.request(
        'http://localhost/sync/crdt/updates?note_id=note_1&since=3&limit=999',
        { method: 'GET' },
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        updates: [
          {
            sequenceNum: 7,
            data: btoa('hello'),
            signerDeviceId: 'device-2',
            createdAt: 111
          }
        ],
        hasMore: true,
        floor: 2,
        snapshotMeta: null
      })
      expect(getUpdates).toHaveBeenCalledWith(env.DB, 'user-1', 'vault-1', 'note_1', 3, 500)
    })

    it('validates CRDT update query params', async () => {
      let res = await app.request(
        'http://localhost/sync/crdt/updates',
        { method: 'GET' },
        env,
        executionCtx
      )
      expect(res.status).toBe(400)

      res = await app.request(
        'http://localhost/sync/crdt/updates?note_id=note_1&since=-1',
        { method: 'GET' },
        env,
        executionCtx
      )
      expect(res.status).toBe(400)

      res = await app.request(
        'http://localhost/sync/crdt/updates?note_id=note_1&limit=0',
        { method: 'GET' },
        env,
        executionCtx
      )
      expect(res.status).toBe(400)
    })

    it('returns encoded batch CRDT updates', async () => {
      vi.mocked(getBatchUpdates).mockResolvedValueOnce({
        notes: {
          note_1: {
            updates: [
              {
                id: 'update-8',
                user_id: 'user-1',
                vault_id: 'vault-1',
                note_id: 'note_1',
                sequence_num: 8,
                update_data: bytes('batch'),
                signer_device_id: 'device-2',
                created_at: 222
              }
            ],
            hasMore: false,
            floor: 3
          }
        },
        snapshotMeta: {
          note_1: { sequenceNum: 4, revision: 'rev-1', signerDeviceId: 'device-2' }
        }
      })

      const res = await app.request(
        'http://localhost/sync/crdt/updates/batch',
        jsonPost('/sync/crdt/updates/batch', {
          notes: [{ noteId: 'note_1', since: 4 }],
          limit: 10
        }),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        notes: {
          note_1: {
            updates: [
              {
                sequenceNum: 8,
                data: btoa('batch'),
                signerDeviceId: 'device-2',
                createdAt: 222
              }
            ],
            hasMore: false,
            floor: 3
          }
        },
        // Additive top-level key. A client that gets no `snapshotMeta` at all is
        // talking to a server that predates it; a note absent from a present map
        // has no server snapshot.
        snapshotMeta: {
          note_1: { sequenceNum: 4, revision: 'rev-1', signerDeviceId: 'device-2' }
        }
      })
      expect(getBatchUpdates).toHaveBeenCalledWith(
        env.DB,
        'user-1',
        'vault-1',
        [{ noteId: 'note_1', since: 4 }],
        10
      )
    })

    it('rejects duplicate note ids in CRDT batch pulls', async () => {
      const res = await app.request(
        'http://localhost/sync/crdt/updates/batch',
        jsonPost('/sync/crdt/updates/batch', {
          notes: [
            { noteId: 'note_1', since: 0 },
            { noteId: 'note_1', since: 1 }
          ],
          limit: 10
        }),
        env,
        executionCtx
      )

      expect(res.status).toBe(400)
      expect(getBatchUpdates).not.toHaveBeenCalled()
    })

    it('stores CRDT snapshots and prunes prior updates', async () => {
      vi.mocked(storeSnapshot).mockResolvedValueOnce({ sequenceNum: 12, revision: 'rev-12' })

      const res = await app.request(
        'http://localhost/sync/crdt/snapshot',
        jsonPost('/sync/crdt/snapshot', {
          noteId: 'note_1',
          snapshot: btoa('snapshot')
        }),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ sequenceNum: 12, revision: 'rev-12' })
      expect(storeSnapshot).toHaveBeenCalledWith(
        env.DB,
        env.STORAGE,
        'user-1',
        'vault-1',
        'note_1',
        'device-1',
        expect.any(ArrayBuffer),
        null,
        undefined
      )
      expect(pruneUpdatesBeforeSnapshot).toHaveBeenCalledWith(env.DB, 'user-1', 'vault-1', 'note_1')
    })

    // A snapshot is the only shape edits made while signed out can leave in, so a
    // stored-but-unannounced snapshot is invisible on every peer until the next
    // vault sweep — up to 15 minutes.
    it('broadcasts crdt_updated to the other devices after a snapshot push', async () => {
      vi.mocked(storeSnapshot).mockResolvedValueOnce({ sequenceNum: 12, revision: 'rev-12' })

      const res = await app.request(
        'http://localhost/sync/crdt/snapshot',
        jsonPost('/sync/crdt/snapshot', { noteId: 'note_1', snapshot: btoa('snapshot') }),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(mockDoStub.fetch).toHaveBeenCalledTimes(1)
      const broadcast = mockDoStub.fetch.mock.calls[0][0] as Request
      expect(new URL(broadcast.url).pathname).toBe('/broadcast')
      expect(broadcast.method).toBe('POST')
      expect(await broadcast.json()).toEqual({
        excludeDeviceId: 'device-1',
        vaultId: 'vault-1',
        type: 'crdt_updated',
        noteId: 'note_1'
      })
    })

    // A peer told early can pull while the pre-snapshot updates are still being
    // removed, so the broadcast must trail both writes.
    it('broadcasts only after the snapshot is stored and prior updates are pruned', async () => {
      const order: string[] = []
      vi.mocked(storeSnapshot).mockImplementationOnce(async () => {
        order.push('store')
        return { sequenceNum: 12, revision: 'rev-12' }
      })
      vi.mocked(pruneUpdatesBeforeSnapshot).mockImplementationOnce(async () => {
        order.push('prune')
        return 0
      })
      mockDoStub.fetch.mockImplementationOnce(async () => {
        order.push('broadcast')
        return Response.json({ sent: 1 })
      })

      const res = await app.request(
        'http://localhost/sync/crdt/snapshot',
        jsonPost('/sync/crdt/snapshot', { noteId: 'note_1', snapshot: btoa('snapshot') }),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(order).toEqual(['store', 'prune', 'broadcast'])
    })

    it('captures a failed snapshot broadcast without failing the push response', async () => {
      vi.mocked(storeSnapshot).mockResolvedValueOnce({ sequenceNum: 12, revision: 'rev-12' })
      mockDoStub.fetch.mockRejectedValueOnce(new Error('broadcast failed'))
      const scheduled: Promise<unknown>[] = []
      const localExecutionCtx = {
        waitUntil: vi.fn((promise: Promise<unknown>) => {
          scheduled.push(promise)
        }),
        passThroughOnException: vi.fn(),
        props: {}
      }
      const fetchSpy = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
      vi.stubGlobal('fetch', fetchSpy)
      const localEnv = {
        ...env,
        POSTHOG_KEY: 'phc_test',
        POSTHOG_HOST: 'https://us.i.posthog.com'
      }

      const res = await app.request(
        'http://localhost/sync/crdt/snapshot',
        jsonPost('/sync/crdt/snapshot', { noteId: 'note_1', snapshot: btoa('snapshot') }),
        localEnv,
        localExecutionCtx
      )
      await scheduled[0]

      // The snapshot is already durable; a broadcast failure must not ask the
      // client to push it again.
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ sequenceNum: 12, revision: 'rev-12' })
      const captureCall = fetchSpy.mock.calls.find(([url]) => String(url).endsWith('/batch/'))
      expect(captureCall).toBeDefined()
      const point = JSON.parse((captureCall![1] as RequestInit).body as string).batch[0] as {
        event: string
        properties: Record<string, unknown>
      }
      expect(point.event).toBe('server_error_seen')
      expect(point.properties.action).toBe('crdt_snapshot_broadcast_failed')
      expect(point.properties.source).toBe('UserSyncState')
      expect(point.properties.error_code).toBe('WAIT_UNTIL_REJECTED')
      expect(point.properties.path).toBe('/sync/crdt/snapshot')
    })

    // ========================================================================
    // POST /sync/crdt/snapshot/batch (#1857)
    //
    // The single-note endpoint stays byte-for-byte what it was; these cover the
    // batch sibling's wire contract. The writer's own invariants (watermark,
    // revision, storage accounting, bind ceiling) are proven against the real
    // schema in __tests__/crdt-snapshot-batch.test.ts.
    // ========================================================================

    const batchBody = (noteIds: string[]) => ({
      snapshots: noteIds.map((noteId) => ({ noteId, snapshot: btoa(`body-${noteId}`) }))
    })

    it('stores a snapshot batch and answers one result per note in request order', async () => {
      vi.mocked(storeSnapshotBatch).mockResolvedValueOnce([
        { noteId: 'note_b', accepted: true, sequenceNum: 7, revision: 'rev-b' },
        { noteId: 'note_a', accepted: true, sequenceNum: 0, revision: 'rev-a' }
      ])

      const res = await app.request(
        'http://localhost/sync/crdt/snapshot/batch',
        jsonPost('/sync/crdt/snapshot/batch', batchBody(['note_b', 'note_a'])),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        results: [
          { noteId: 'note_b', accepted: true, sequenceNum: 7, revision: 'rev-b' },
          { noteId: 'note_a', accepted: true, sequenceNum: 0, revision: 'rev-a' }
        ]
      })
      expect(storeSnapshotBatch).toHaveBeenCalledWith(
        env.DB,
        env.STORAGE,
        'user-1',
        'vault-1',
        'device-1',
        [
          { noteId: 'note_b', snapshotData: expect.any(ArrayBuffer) },
          { noteId: 'note_a', snapshotData: expect.any(ArrayBuffer) }
        ],
        null
      )
      // One prune round trip for the whole batch, at each note's own watermark.
      expect(pruneUpdatesBeforeSnapshotBatch).toHaveBeenCalledTimes(1)
      expect(pruneUpdatesBeforeSnapshotBatch).toHaveBeenCalledWith(env.DB, 'user-1', 'vault-1', [
        { noteId: 'note_b', sequenceNum: 7 },
        { noteId: 'note_a', sequenceNum: 0 }
      ])
    })

    // A snapshot is the only shape edits made while signed out can leave in, so
    // an unannounced batch is invisible on every peer until the next sweep.
    it('broadcasts crdt_updated for accepted notes in a single DO fetch, and never for a rejected one', async () => {
      vi.mocked(storeSnapshotBatch).mockResolvedValueOnce([
        { noteId: 'note_a', accepted: true, sequenceNum: 1, revision: 'rev-a' },
        { noteId: 'note_b', accepted: false, reason: ErrorCodes.STORAGE_UPLOAD_FAILED },
        { noteId: 'note_c', accepted: true, sequenceNum: 2, revision: 'rev-c' }
      ])

      const res = await app.request(
        'http://localhost/sync/crdt/snapshot/batch',
        jsonPost('/sync/crdt/snapshot/batch', batchBody(['note_a', 'note_b', 'note_c'])),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(mockDoStub.fetch).toHaveBeenCalledTimes(1)
      const broadcast = await (mockDoStub.fetch.mock.calls[0][0] as Request).json()
      expect(broadcast).toEqual({
        excludeDeviceId: 'device-1',
        vaultId: 'vault-1',
        messages: [
          { type: 'crdt_updated', noteId: 'note_a' },
          { type: 'crdt_updated', noteId: 'note_c' }
        ]
      })
      expect(pruneUpdatesBeforeSnapshotBatch).toHaveBeenCalledWith(env.DB, 'user-1', 'vault-1', [
        { noteId: 'note_a', sequenceNum: 1 },
        { noteId: 'note_c', sequenceNum: 2 }
      ])
    })

    it('makes exactly 1 DO /broadcast fetch for a full 50-note snapshot batch', async () => {
      const noteIds = Array.from({ length: 50 }, (_, i) => `note_${i}`)
      vi.mocked(storeSnapshotBatch).mockResolvedValueOnce(
        noteIds.map((noteId, i) => ({
          noteId,
          accepted: true as const,
          sequenceNum: 1,
          revision: `rev-${i}`,
          cursor: 500 + i
        }))
      )

      const res = await app.request(
        'http://localhost/sync/crdt/snapshot/batch',
        jsonPost('/sync/crdt/snapshot/batch', batchBody(noteIds)),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(mockDoStub.fetch).toHaveBeenCalledTimes(1)
      const broadcast = (await (mockDoStub.fetch.mock.calls[0][0] as Request).json()) as {
        excludeDeviceId: string
        vaultId: string
        messages: Array<{ type: string; noteId: string; cursor: number }>
      }
      expect(broadcast.excludeDeviceId).toBe('device-1')
      expect(broadcast.vaultId).toBe('vault-1')
      expect(broadcast.messages).toHaveLength(50)
      expect(broadcast.messages[0]).toEqual({ type: 'crdt_updated', noteId: 'note_0', cursor: 500 })
      expect(broadcast.messages[49]).toEqual({
        type: 'crdt_updated',
        noteId: 'note_49',
        cursor: 549
      })
    })

    // Peers told early can pull while the pre-snapshot updates are still going.
    it('broadcasts only after the batch is stored and prior updates are pruned', async () => {
      const order: string[] = []
      vi.mocked(storeSnapshotBatch).mockImplementationOnce(async () => {
        order.push('store')
        return [{ noteId: 'note_a', accepted: true, sequenceNum: 1, revision: 'rev-a' }]
      })
      vi.mocked(pruneUpdatesBeforeSnapshotBatch).mockImplementationOnce(async () => {
        order.push('prune')
        return 0
      })
      mockDoStub.fetch.mockImplementationOnce(async () => {
        order.push('broadcast')
        return Response.json({ sent: 1 })
      })

      const res = await app.request(
        'http://localhost/sync/crdt/snapshot/batch',
        jsonPost('/sync/crdt/snapshot/batch', batchBody(['note_a'])),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(order).toEqual(['store', 'prune', 'broadcast'])
    })

    it('reports an undecodable payload against its own note and keeps the batch at 200', async () => {
      vi.mocked(storeSnapshotBatch).mockResolvedValueOnce([
        { noteId: 'note_a', accepted: true, sequenceNum: 1, revision: 'rev-a' }
      ])

      const res = await app.request(
        'http://localhost/sync/crdt/snapshot/batch',
        jsonPost('/sync/crdt/snapshot/batch', {
          snapshots: [
            { noteId: 'note_a', snapshot: btoa('body-a') },
            { noteId: 'note_bad', snapshot: 'not base64 !!!' }
          ]
        }),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      const json = (await res.json()) as { results: Array<Record<string, unknown>> }
      expect(json.results[0]).toEqual({
        noteId: 'note_a',
        accepted: true,
        sequenceNum: 1,
        revision: 'rev-a'
      })
      expect(json.results[1]).toMatchObject({ noteId: 'note_bad', accepted: false })
      expect(json.results[1].reason).toBe(ErrorCodes.VALIDATION_ERROR)
      // The good note still reached the writer, alone.
      expect(vi.mocked(storeSnapshotBatch).mock.calls[0][5]).toEqual([
        { noteId: 'note_a', snapshotData: expect.any(ArrayBuffer) }
      ])
    })

    it('rejects duplicate note ids in a snapshot batch', async () => {
      const res = await app.request(
        'http://localhost/sync/crdt/snapshot/batch',
        jsonPost('/sync/crdt/snapshot/batch', batchBody(['note_1', 'note_1'])),
        env,
        executionCtx
      )

      expect(res.status).toBe(400)
      expect(storeSnapshotBatch).not.toHaveBeenCalled()
    })

    it('caps a snapshot batch at 50 notes', async () => {
      const overCap = Array.from({ length: 51 }, (_, i) => `note_${i}`)

      let res = await app.request(
        'http://localhost/sync/crdt/snapshot/batch',
        jsonPost('/sync/crdt/snapshot/batch', batchBody(overCap)),
        env,
        executionCtx
      )
      expect(res.status).toBe(400)
      expect(storeSnapshotBatch).not.toHaveBeenCalled()

      vi.mocked(storeSnapshotBatch).mockResolvedValueOnce(
        overCap
          .slice(0, 50)
          .map((noteId) => ({ noteId, accepted: true as const, sequenceNum: 0, revision: noteId }))
      )
      res = await app.request(
        'http://localhost/sync/crdt/snapshot/batch',
        jsonPost('/sync/crdt/snapshot/batch', batchBody(overCap.slice(0, 50))),
        env,
        executionCtx
      )
      expect(res.status).toBe(200)
      expect(storeSnapshotBatch).toHaveBeenCalledTimes(1)
    })

    it('rejects an empty snapshot batch', async () => {
      const res = await app.request(
        'http://localhost/sync/crdt/snapshot/batch',
        jsonPost('/sync/crdt/snapshot/batch', { snapshots: [] }),
        env,
        executionCtx
      )

      expect(res.status).toBe(400)
      expect(storeSnapshotBatch).not.toHaveBeenCalled()
    })

    it('returns the quota status for a batch the account cannot afford', async () => {
      vi.mocked(storeSnapshotBatch).mockRejectedValueOnce(
        new AppError(ErrorCodes.STORAGE_QUOTA_EXCEEDED, 'Storage quota exceeded', 413)
      )

      const res = await app.request(
        'http://localhost/sync/crdt/snapshot/batch',
        jsonPost('/sync/crdt/snapshot/batch', batchBody(['note_a', 'note_b'])),
        env,
        executionCtx
      )

      expect(res.status).toBe(413)
      expect(pruneUpdatesBeforeSnapshotBatch).not.toHaveBeenCalled()
      expect(mockDoStub.fetch).not.toHaveBeenCalled()
    })

    // Every shipped client posts to /sync/crdt/snapshot. Adding the batch route
    // must not move that path onto the new writer.
    it('leaves the single-note snapshot endpoint on the single-note writer', async () => {
      vi.mocked(storeSnapshot).mockResolvedValueOnce({ sequenceNum: 12, revision: 'rev-12' })

      const res = await app.request(
        'http://localhost/sync/crdt/snapshot',
        jsonPost('/sync/crdt/snapshot', { noteId: 'note_1', snapshot: btoa('snapshot') }),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ sequenceNum: 12, revision: 'rev-12' })
      expect(storeSnapshotBatch).not.toHaveBeenCalled()
      expect(pruneUpdatesBeforeSnapshotBatch).not.toHaveBeenCalled()
      expect(storeSnapshot).toHaveBeenCalledTimes(1)
      expect(pruneUpdatesBeforeSnapshot).toHaveBeenCalledTimes(1)
    })

    it('logs and returns quota errors for CRDT update and snapshot writes', async () => {
      vi.mocked(storeUpdatesWithCursor).mockRejectedValueOnce(
        new AppError(ErrorCodes.STORAGE_QUOTA_EXCEEDED, 'Storage quota exceeded', 413)
      )

      let res = await app.request(
        'http://localhost/sync/crdt/updates',
        jsonPost('/sync/crdt/updates', { noteId: 'note_1', updates: [btoa('hello')] }),
        env,
        executionCtx
      )
      expect(res.status).toBe(413)
      expect(storeUpdatesWithCursor).toHaveBeenCalled()

      vi.mocked(storeSnapshot).mockRejectedValueOnce(
        new AppError(ErrorCodes.STORAGE_QUOTA_EXCEEDED, 'Storage quota exceeded', 413)
      )

      res = await app.request(
        'http://localhost/sync/crdt/snapshot',
        jsonPost('/sync/crdt/snapshot', { noteId: 'note_1', snapshot: btoa('snapshot') }),
        env,
        executionCtx
      )
      expect(res.status).toBe(413)
      expect(storeSnapshot).toHaveBeenCalled()
    })

    // ========================================================================
    // POST /sync/crdt/updates/push-batch
    // ========================================================================

    const updateBatchBody = (noteIds: string[]) => ({
      items: noteIds.map((noteId) => ({ noteId, updates: [btoa(`upd-${noteId}`)] }))
    })

    it('stores a CRDT update batch and broadcasts accepted new notes in 1 DO fetch', async () => {
      vi.mocked(storeUpdatesBatch).mockResolvedValueOnce([
        { noteId: 'note_b', accepted: true, sequences: [3, 4], cursor: 10 },
        { noteId: 'note_dup', accepted: true, sequences: [1] },
        { noteId: 'j2026-05-01', accepted: true, sequences: [1], cursor: 11 }
      ])

      const res = await app.request(
        'http://localhost/sync/crdt/updates/push-batch',
        jsonPost('/sync/crdt/updates/push-batch', {
          items: [
            { noteId: 'note_b', updates: [btoa('b1'), btoa('b2')] },
            { noteId: 'note_dup', updates: [btoa('dup')] },
            { noteId: 'j2026-05-01', updates: [btoa('j1')] }
          ]
        }),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        results: [
          { noteId: 'note_b', accepted: true, sequences: [3, 4], cursor: 10 },
          { noteId: 'note_dup', accepted: true, sequences: [1] },
          { noteId: 'j2026-05-01', accepted: true, sequences: [1], cursor: 11 }
        ]
      })
      // Pure-retry note_dup (no cursor) is omitted from the single DO broadcast.
      expect(mockDoStub.fetch).toHaveBeenCalledTimes(1)
      const broadcast = await (mockDoStub.fetch.mock.calls[0][0] as Request).json()
      expect(broadcast).toEqual({
        excludeDeviceId: 'device-1',
        vaultId: 'vault-1',
        messages: [
          { type: 'crdt_updated', noteId: 'note_b', cursor: 10 },
          { type: 'crdt_updated', noteId: 'j2026-05-01', cursor: 11 }
        ]
      })
    })

    it('skips DO broadcast when every note in a push-batch is a pure retry', async () => {
      vi.mocked(storeUpdatesBatch).mockResolvedValueOnce([
        { noteId: 'note_a', accepted: true, sequences: [1] },
        { noteId: 'note_b', accepted: true, sequences: [2] }
      ])

      const res = await app.request(
        'http://localhost/sync/crdt/updates/push-batch',
        jsonPost('/sync/crdt/updates/push-batch', updateBatchBody(['note_a', 'note_b'])),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(mockDoStub.fetch).not.toHaveBeenCalled()
    })

    it('isolates an invalid or over-limit note inside push-batch without failing siblings', async () => {
      vi.mocked(storeUpdatesBatch).mockResolvedValueOnce([
        { noteId: 'note_ok', accepted: true, sequences: [5], cursor: 20 }
      ])

      const res = await app.request(
        'http://localhost/sync/crdt/updates/push-batch',
        jsonPost('/sync/crdt/updates/push-batch', {
          items: [
            { noteId: 'note_ok', updates: [btoa('good')] },
            { noteId: 'note_bad_b64', updates: ['not base64 !!!'] },
            { noteId: 'note_too_many', updates: Array.from({ length: 101 }, () => btoa('x')) }
          ]
        }),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        results: [
          { noteId: 'note_ok', accepted: true, sequences: [5], cursor: 20 },
          { noteId: 'note_bad_b64', accepted: false, reason: ErrorCodes.VALIDATION_ERROR },
          { noteId: 'note_too_many', accepted: false, reason: ErrorCodes.VALIDATION_ERROR }
        ]
      })
      expect(vi.mocked(storeUpdatesBatch).mock.calls[0][4]).toEqual([
        { noteId: 'note_ok', updates: [expect.any(ArrayBuffer)] }
      ])
    })

    it('rejects duplicate noteIds, empty items, >50 notes, and >250 total updates with 400', async () => {
      let res = await app.request(
        'http://localhost/sync/crdt/updates/push-batch',
        jsonPost('/sync/crdt/updates/push-batch', updateBatchBody(['note_1', 'note_1'])),
        env,
        executionCtx
      )
      expect(res.status).toBe(400)

      res = await app.request(
        'http://localhost/sync/crdt/updates/push-batch',
        jsonPost('/sync/crdt/updates/push-batch', { items: [] }),
        env,
        executionCtx
      )
      expect(res.status).toBe(400)

      const overNotes = Array.from({ length: 51 }, (_, i) => `note_${i}`)
      res = await app.request(
        'http://localhost/sync/crdt/updates/push-batch',
        jsonPost('/sync/crdt/updates/push-batch', updateBatchBody(overNotes)),
        env,
        executionCtx
      )
      expect(res.status).toBe(400)

      const overUpdates = Array.from({ length: 5 }, (_, i) => ({
        noteId: `note_${i}`,
        updates: Array.from({ length: 51 }, () => btoa('u'))
      }))
      res = await app.request(
        'http://localhost/sync/crdt/updates/push-batch',
        jsonPost('/sync/crdt/updates/push-batch', { items: overUpdates }),
        env,
        executionCtx
      )
      expect(res.status).toBe(400)
      expect(storeUpdatesBatch).not.toHaveBeenCalled()
    })

    it('returns 413 on storage quota exceeded for push-batch and broadcasts nothing', async () => {
      vi.mocked(storeUpdatesBatch).mockRejectedValueOnce(
        new AppError(ErrorCodes.STORAGE_QUOTA_EXCEEDED, 'Storage quota exceeded', 413)
      )

      const res = await app.request(
        'http://localhost/sync/crdt/updates/push-batch',
        jsonPost('/sync/crdt/updates/push-batch', updateBatchBody(['note_a', 'note_b'])),
        env,
        executionCtx
      )

      expect(res.status).toBe(413)
      expect(mockDoStub.fetch).not.toHaveBeenCalled()
    })

    it('leaves POST /sync/crdt/updates untouched on the single-note writer', async () => {
      vi.mocked(storeUpdatesWithCursor).mockResolvedValueOnce({ sequences: [9], cursor: 44 })

      const res = await app.request(
        'http://localhost/sync/crdt/updates',
        jsonPost('/sync/crdt/updates', { noteId: 'note_1', updates: [btoa('hello')] }),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ sequences: [9] })
      expect(storeUpdatesBatch).not.toHaveBeenCalled()
      expect(storeUpdatesWithCursor).toHaveBeenCalledTimes(1)
    })

    it('returns null when no CRDT snapshot exists', async () => {
      vi.mocked(getSnapshot).mockResolvedValueOnce(null)

      const res = await app.request(
        'http://localhost/sync/crdt/snapshot/note_1',
        { method: 'GET' },
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        snapshot: null,
        sequenceNum: 0,
        signerDeviceId: null,
        revision: null
      })
    })

    it('returns encoded CRDT snapshots and validates snapshot ids', async () => {
      vi.mocked(getSnapshot).mockResolvedValueOnce({
        snapshotData: bytes('snapshot'),
        sequenceNum: 20,
        signerDeviceId: 'device-2',
        revision: 'rev-1'
      })

      let res = await app.request(
        'http://localhost/sync/crdt/snapshot/note_1',
        { method: 'GET' },
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      // The revision the client just merged, so the next batch pull can tell it
      // this baseline is still current.
      expect(await res.json()).toEqual({
        snapshot: btoa('snapshot'),
        sequenceNum: 20,
        signerDeviceId: 'device-2',
        revision: 'rev-1'
      })

      res = await app.request(
        'http://localhost/sync/crdt/snapshot/bad%20note',
        { method: 'GET' },
        env,
        executionCtx
      )
      expect(res.status).toBe(400)
    })

    it('serves batched CRDT snapshots, deduplicates noteIds, and reports truncation', async () => {
      vi.mocked(getSnapshotBatch).mockResolvedValueOnce({
        snapshots: {
          note_1: {
            snapshotData: bytes('snap-1'),
            sequenceNum: 5,
            signerDeviceId: 'device-2',
            revision: 'rev-1'
          },
          note_2: null
        },
        truncated: false
      })

      const res = await app.request(
        'http://localhost/sync/crdt/snapshots/batch',
        jsonPost('/sync/crdt/snapshots/batch', { noteIds: ['note_1', 'note_1', 'note_2'] }),
        env,
        executionCtx
      )

      expect(res.status).toBe(200)
      expect(getSnapshotBatch).toHaveBeenCalledWith(env.DB, env.STORAGE, 'user-1', 'vault-1', [
        'note_1',
        'note_2'
      ])
      expect(await res.json()).toEqual({
        snapshots: {
          note_1: {
            snapshot: btoa('snap-1'),
            sequenceNum: 5,
            signerDeviceId: 'device-2',
            revision: 'rev-1'
          },
          note_2: null
        }
      })

      vi.mocked(getSnapshotBatch).mockResolvedValueOnce({
        snapshots: {
          note_1: {
            snapshotData: bytes('snap-1'),
            sequenceNum: 5,
            signerDeviceId: 'device-2',
            revision: 'rev-1'
          }
        },
        truncated: true
      })

      const truncatedRes = await app.request(
        'http://localhost/sync/crdt/snapshots/batch',
        jsonPost('/sync/crdt/snapshots/batch', { noteIds: ['note_1', 'note_2'] }),
        env,
        executionCtx
      )
      expect(truncatedRes.status).toBe(200)
      expect(await truncatedRes.json()).toEqual({
        snapshots: {
          note_1: {
            snapshot: btoa('snap-1'),
            sequenceNum: 5,
            signerDeviceId: 'device-2',
            revision: 'rev-1'
          }
        },
        truncated: true
      })
    })

    it('validates POST /sync/crdt/snapshots/batch bounds and noteId format', async () => {
      const empty = await app.request(
        'http://localhost/sync/crdt/snapshots/batch',
        jsonPost('/sync/crdt/snapshots/batch', { noteIds: [] }),
        env,
        executionCtx
      )
      expect(empty.status).toBe(400)

      const overCap = Array.from({ length: 51 }, (_, i) => `note_${i}`)
      const tooMany = await app.request(
        'http://localhost/sync/crdt/snapshots/batch',
        jsonPost('/sync/crdt/snapshots/batch', { noteIds: overCap }),
        env,
        executionCtx
      )
      expect(tooMany.status).toBe(400)

      const badId = await app.request(
        'http://localhost/sync/crdt/snapshots/batch',
        jsonPost('/sync/crdt/snapshots/batch', { noteIds: ['bad note'] }),
        env,
        executionCtx
      )
      expect(badId.status).toBe(400)
    })
  })

  // ==========================================================================
  // Sync-type negotiation
  // ==========================================================================

  describe('sync-type negotiation', () => {
    // A client that predates negotiation sends no header. It must never be
    // served a type its z.enum would reject — that drops a whole pull page.
    it('serves the frozen legacy list to a header-less client', async () => {
      // #when
      await app.request('/sync/changes', { method: 'GET' }, env, executionCtx)

      // #then
      expect(getChanges).toHaveBeenCalledWith(env.DB, 'user-1', 0, undefined, 'vault-1', {
        recordTypes: [...LEGACY_RECORD_SYNC_ITEM_TYPES],
        noteBodies: false
      })
    })

    it('narrows to the declared types when the header is sent', async () => {
      // #when
      await app.request(
        '/sync/changes',
        { method: 'GET', headers: { 'X-Memry-Sync-Types': 'note,task' } },
        env,
        executionCtx
      )

      // #then
      expect(getChanges).toHaveBeenCalledWith(env.DB, 'user-1', 0, undefined, 'vault-1', {
        recordTypes: ['note', 'task'],
        noteBodies: false
      })
    })

    it('passes negotiated types to pullItems', async () => {
      // #when
      await app.request(
        '/sync/pull',
        {
          ...jsonPost('/sync/pull', { itemIds: [VALID_UUID] }),
          headers: { 'Content-Type': 'application/json', 'X-Memry-Sync-Types': 'note' }
        },
        env,
        executionCtx
      )

      // #then
      expect(pullItems).toHaveBeenCalledWith(
        env.DB,
        env.STORAGE,
        'user-1',
        [VALID_UUID],
        'vault-1',
        ['note'],
        false
      )
    })

    it('applies negotiation on the /sync/records/* mount too', async () => {
      // #when
      await app.request(
        '/sync/records/changes',
        { method: 'GET', headers: { 'X-Memry-Sync-Types': 'note' } },
        env,
        executionCtx
      )

      // #then
      expect(getChanges).toHaveBeenCalledWith(env.DB, 'user-1', 0, undefined, 'vault-1', {
        recordTypes: ['note'],
        noteBodies: false
      })
    })

    // #2295: note_body is served by /sync/changes only; pull and manifest get
    // the record types alone.
    it('keeps a declared note_body out of pull and manifest', async () => {
      const headers = { 'X-Memry-Sync-Types': 'note,note_body' }

      await app.request('/sync/changes', { method: 'GET', headers }, env, executionCtx)
      await app.request(
        '/sync/pull',
        {
          ...jsonPost('/sync/pull', { itemIds: [VALID_UUID] }),
          headers: { 'Content-Type': 'application/json', ...headers }
        },
        env,
        executionCtx
      )
      await app.request('/sync/manifest', { method: 'GET', headers }, env, executionCtx)

      expect(getChanges).toHaveBeenCalledWith(env.DB, 'user-1', 0, undefined, 'vault-1', {
        recordTypes: ['note'],
        noteBodies: true
      })
      expect(pullItems).toHaveBeenCalledWith(
        env.DB,
        env.STORAGE,
        'user-1',
        [VALID_UUID],
        'vault-1',
        ['note'],
        false
      )
      expect(getManifest).toHaveBeenCalledWith(env.DB, 'user-1', 'vault-1', ['note'], undefined)
    })
  })
})

// ============================================================================
// CRDT rate limit wiring
//
// The limiter itself is mocked out in this file, so its behaviour is covered in
// middleware/rate-limit.test.ts. What is asserted here is the wiring: which
// bucket key each CRDT route was built with, and how big the pull budget is.
// ============================================================================

describe('CRDT rate limit wiring', () => {
  const optionsFor = (keyPrefix: string) =>
    rateLimiterOptions.find((o) => o.keyPrefix === keyPrefix)

  it('keys every CRDT limiter by device, not by account', () => {
    // #then — a second device on one account is normal use, not contention
    for (const keyPrefix of ['crdt_push', 'crdt_pull', 'crdt_batch_pull', 'crdt_manifest']) {
      expect(optionsFor(keyPrefix)?.identifier).toBe(deviceIdentifier)
    }
  })

  it('wires the bootstrap elevation seam into every CRDT bucket, push included', () => {
    // #then — the seam is uniform across the CRDT buckets. On `crdt_push` it is
    // inert on purpose: elevation multiplies only for key prefixes registered in
    // BOOTSTRAP_ELEVATION_MULTIPLIERS, and that map is deliberately pull-only.
    // Wiring it here is what lets a future policy change be a one-line map edit
    // instead of a route edit; the ceiling itself must not move.
    for (const keyPrefix of ['crdt_push', 'crdt_pull', 'crdt_batch_pull', 'crdt_manifest']) {
      expect(optionsFor(keyPrefix)?.getElevatedLimits).toBe(bootstrapRateLimitElevation)
    }
    expect(optionsFor('crdt_push')).toMatchObject({ maxRequests: 300, windowSeconds: 60 })
  })

  it('allows 30 body manifest pages per minute, room for 14 back to back', () => {
    // #then — ceil(n / 1000) pages back to back, elevated x3 under bootstrap
    expect(optionsFor('crdt_manifest')).toMatchObject({ maxRequests: 30, windowSeconds: 60 })
  })

  it('gives the CRDT pull budget room for a whole-vault body sweep', () => {
    // #then — two GETs per note, so ~242 requests for a 121-note vault
    expect(optionsFor('crdt_pull')).toMatchObject({ maxRequests: 600, windowSeconds: 60 })
  })

  it('leaves the record pull limiters keyed by the default user/IP chain', () => {
    // #then — sync_changes moves to per-device only once pulls are coalesced (#2290)
    expect(optionsFor('sync_pull')?.identifier).toBeUndefined()
    expect(optionsFor('sync_changes')?.identifier).toBeUndefined()
  })

  it('gives the manifest bucket room for a paginated integrity check', () => {
    // #then — a paginated client spends ceil(rows / 1000) requests per check
    // instead of 1; 30/min keeps a 30k-row vault inside a single window.
    expect(optionsFor('sync_manifest')).toMatchObject({ maxRequests: 30, windowSeconds: 60 })
  })
})

// ============================================================================
// Record push rate limit (#2288)
//
// Runs the real limiter middleware with the options the route was built with,
// against a counting RATE_LIMITER stand-in, so the assertion covers both the
// route wiring and the ceiling comparison.
// ============================================================================

describe('record push rate limit', () => {
  const pushOptions = () => {
    const options = rateLimiterOptions.find((o) => o.keyPrefix === 'sync_push')
    if (!options) throw new Error('sync_push limiter was not built')
    return options
  }

  const createCountingNamespace = () => {
    const counts = new Map<string, number>()
    const namespace = {
      idFromName: (name: string) => name,
      get: (key: string) => ({
        fetch: async () => {
          const count = (counts.get(key) ?? 0) + 1
          counts.set(key, count)
          return Response.json({ count, windowStart: Math.floor(Date.now() / 1000) })
        }
      })
    }
    return { namespace, counts }
  }

  const sendPush = async (
    limiter: MiddlewareHandler<AppContext>,
    namespace: unknown,
    deviceId: string
  ) => {
    const c = {
      env: { RATE_LIMITER: namespace },
      get: (key: string) =>
        key === 'userId' ? 'user-1' : key === 'deviceId' ? deviceId : undefined,
      req: { url: 'http://localhost/sync/push', header: () => undefined },
      header: vi.fn()
    }
    const next = vi.fn().mockResolvedValue(undefined)
    await limiter(c as never, next)
    return next
  }

  it('is 300 per 60 s keyed by device, with no bootstrap elevation', () => {
    // #then — #2288: was 60/min per user, shared by every device on the account
    expect(pushOptions()).toMatchObject({
      keyPrefix: 'sync_push',
      maxRequests: 300,
      windowSeconds: 60,
      identifier: deviceIdentifier
    })
    expect(pushOptions().getElevatedLimits).toBeUndefined()
  })

  it('lets one device push 300 times a minute and 429s the 301st', async () => {
    // #given — #2288
    const { createRateLimiter } = await vi.importActual<typeof RateLimitModule>(
      '../middleware/rate-limit'
    )
    const limiter = createRateLimiter(pushOptions())
    const { namespace } = createCountingNamespace()

    // #when
    for (let i = 0; i < 300; i++) {
      expect(await sendPush(limiter, namespace, 'device-a')).toHaveBeenCalled()
    }

    // #then
    await expect(sendPush(limiter, namespace, 'device-a')).rejects.toMatchObject({
      code: ErrorCodes.RATE_LIMITED,
      statusCode: 429
    })
  })

  it('gives a second device of the same user its own push bucket', async () => {
    // #given — #2288: device A spent its whole budget
    const { createRateLimiter } = await vi.importActual<typeof RateLimitModule>(
      '../middleware/rate-limit'
    )
    const limiter = createRateLimiter(pushOptions())
    const { namespace, counts } = createCountingNamespace()
    for (let i = 0; i < 300; i++) {
      await sendPush(limiter, namespace, 'device-a')
    }

    // #when
    const next = await sendPush(limiter, namespace, 'device-b')

    // #then
    expect(next).toHaveBeenCalled()
    expect([...counts.keys()].toSorted()).toEqual([
      'sync_push:device:device-a',
      'sync_push:device:device-b'
    ])
  })
})

describe('websocket connect rate limit', () => {
  const wsOptions = () => {
    const options = rateLimiterOptions.find((o) => o.keyPrefix === 'sync_ws')
    if (!options) throw new Error('sync_ws limiter was not built')
    return options
  }

  const createCountingNamespace = () => {
    const counts = new Map<string, number>()
    const namespace = {
      idFromName: (name: string) => name,
      get: (key: string) => ({
        fetch: async () => {
          const count = (counts.get(key) ?? 0) + 1
          counts.set(key, count)
          return Response.json({ count, windowStart: Math.floor(Date.now() / 1000) })
        }
      })
    }
    return { namespace, counts }
  }

  const sendWsConnect = async (
    limiter: MiddlewareHandler<AppContext>,
    namespace: unknown,
    deviceId: string
  ) => {
    const c = {
      env: { RATE_LIMITER: namespace },
      get: (key: string) =>
        key === 'userId' ? 'user-1' : key === 'deviceId' ? deviceId : undefined,
      req: { url: 'http://localhost/sync/ws', header: () => undefined },
      header: vi.fn()
    }
    const next = vi.fn().mockResolvedValue(undefined)
    await limiter(c as never, next)
    return next
  }

  it('is 15 per 60 s keyed by device so multi-device reconnect storms do not cross-throttle', () => {
    expect(wsOptions()).toMatchObject({
      keyPrefix: 'sync_ws',
      maxRequests: 15,
      windowSeconds: 60,
      identifier: deviceIdentifier
    })
  })

  it('allows 10 devices on one account to reconnect across two waves with zero 429s', async () => {
    const { createRateLimiter } = await vi.importActual<typeof RateLimitModule>(
      '../middleware/rate-limit'
    )
    const limiter = createRateLimiter(wsOptions())
    const { namespace, counts } = createCountingNamespace()

    // Wave 1 + wave 2 across 10 devices (20 total connects within 60s)
    for (let wave = 0; wave < 2; wave++) {
      for (let d = 0; d < 10; d++) {
        expect(await sendWsConnect(limiter, namespace, `device-${d}`)).toHaveBeenCalled()
      }
    }

    expect(counts.size).toBe(10)
  })

  it('still rate-limits a single misbehaving device on its 16th connect within 60s', async () => {
    const { createRateLimiter } = await vi.importActual<typeof RateLimitModule>(
      '../middleware/rate-limit'
    )
    const limiter = createRateLimiter(wsOptions())
    const { namespace } = createCountingNamespace()

    for (let i = 0; i < 15; i++) {
      expect(await sendWsConnect(limiter, namespace, 'device-abusive')).toHaveBeenCalled()
    }

    await expect(sendWsConnect(limiter, namespace, 'device-abusive')).rejects.toMatchObject({
      code: ErrorCodes.RATE_LIMITED,
      statusCode: 429
    })
  })
})
