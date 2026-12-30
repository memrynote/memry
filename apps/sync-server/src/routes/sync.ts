import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'

import {
  PullRequestSchema,
  RecordPushEnvelopeSchema,
  RecordPushItemIdentitySchema,
  RecordPushItemSchema
} from '@memry/contracts/sync-api'
import type { RecordPushItemInput } from '@memry/contracts/sync-api'
import { AppError, ErrorCodes } from '../lib/errors'
import { authMiddleware } from '../middleware/auth'
import { clientGateMiddleware, isReadRequest } from '../middleware/client-gate'
import { getClientPolicy, toPolicySnapshot } from '../services/client-policies'
import { paidSyncMiddleware, paidSyncReadMiddleware } from '../middleware/paid-sync'
import { createRateLimiter, deviceIdentifier } from '../middleware/rate-limit'
import { bootstrapRateLimitElevation } from '../services/bootstrap-session'
import { syncTypesMiddleware } from '../middleware/sync-types'
import { selectSocketItems, socketItemsMaxBytes } from '../lib/socket-items'
import {
  getChanges,
  getItem,
  getManifest,
  getSyncStatus,
  listUserVaults,
  processRecordPushBatch,
  pullItems,
  setVaultIcon,
  setVaultName,
  updateDeviceCursor,
  type ManifestPage,
  type RecordPushBatchOutcome
} from '../services/sync'
import {
  ensureLocalAdminPaidSyncAccessForUser,
  ensureSyncVaultAllowed,
  getSyncAccess
} from '../services/entitlements'
import { deleteVaultData, vaultExistsForUser } from '../services/vault-deletion'
import {
  logRecordPushBatch,
  logRecordQueryBatch,
  logSyncValidationFailure
} from '../services/sync-telemetry'
import { captureBusinessEvent, safeWaitUntil, waitUntilCaptured } from '../services/analytics'
import { recordFirstSync, updateDevice } from '../services/device'
import { getStorageBreakdown } from '../services/storage'
import { enqueuePackCompaction, shouldEnqueuePackNudge } from '../services/pack-queue'
import { PACK_PURGE_RETRY_DELAY_SECONDS } from '../services/pack-replaced-objects'
import { listPacks } from '../services/pack-list'
import { resolveR2PresignConfig } from '../services/r2-presign'
import { isStandalone, requireReadyOwner } from '../standalone/access'
import type { AppContext } from '../types'
import { crdtSync } from './crdt'
import { broadcast } from './notifications'
import { getRequestPath, logQueryValidationFailure, parseTransportRequest } from './sync-validation'

export const sync = new Hono<AppContext>()

// A private volume has one owner and one quota. Keep the row and byte budget
// a writer reads current until its objects, SQLite batch and cleanup finish.
// Queue before auth so a waiting request cannot outlive a device revocation.
const writers = new WeakMap<D1Database, Promise<void>>()
sync.use('*', async (c, next) => {
  const db = c.env.DB
  if (!isStandalone(db) || isReadRequest(c.req.method, c.req.path)) return next()

  const previous = writers.get(db)
  const { promise, resolve } = Promise.withResolvers<void>()
  writers.set(db, promise)
  await previous
  try {
    await next()
  } finally {
    resolve()
    if (writers.get(db) === promise) writers.delete(db)
  }
})

sync.use('*', authMiddleware)
sync.use('*', clientGateMiddleware)

// Auth-only, NOT single-vault-gated: a joining device must enumerate every vault
// on the account, so this route is registered before paidSyncMiddleware (which
// runs ensureSyncVaultAllowed against a single X-Memry-Vault-Id). Hono applies
// `use('*')` only to routes registered after it.
const vaultsRateLimit = createRateLimiter({
  keyPrefix: 'sync_vaults',
  maxRequests: 60,
  windowSeconds: 60
})

const handleListVaults = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  if (isStandalone(c.env.DB)) await requireReadyOwner(c.env.DB, userId)
  const vaults = await listUserVaults(c.env.DB, userId)
  return c.json({ vaults })
}

sync.get('/vaults', vaultsRateLimit, handleListVaults)

const RegisterVaultSchema = z.object({
  vaultUuid: z.string().min(1).max(128),
  encryptedName: z.string().min(1).max(2048),
  nameNonce: z.string().min(1).max(128)
})

// Auth-only like GET /vaults: registration must work for a vault that has never
// pushed (paidSyncMiddleware gates on the X-Memry-Vault-Id header, which a brand
// new vault cannot satisfy yet). Paid access is enforced inline instead.
const handleRegisterVault = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const parsed = RegisterVaultSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json({ error: 'Invalid vault registration payload' }, 400)
  }

  const access = await getSyncAccess(c.env.DB, userId)
  if (!access) {
    return c.json({ error: 'Active sync subscription required' }, 402)
  }

  await ensureSyncVaultAllowed(c.env.DB, userId, parsed.data.vaultUuid, access)
  await setVaultName(
    c.env.DB,
    userId,
    parsed.data.vaultUuid,
    parsed.data.encryptedName,
    parsed.data.nameNonce
  )

  if (c.env.POSTHOG_KEY)
    safeWaitUntil(c, captureBusinessEvent(c.env, 'vault_registered', userId, {}))

  return c.json({ success: true })
}

sync.post('/vaults', vaultsRateLimit, handleRegisterVault)

// Auth-only like GET/POST /vaults, and registered before paidSyncMiddleware for
// a sharper reason: that middleware runs ensureSyncVaultAllowed, which UPSERTS.
// Below it, this route would have its own target re-created mid-request.
const handleDeleteVault = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  if (isStandalone(c.env.DB)) await requireReadyOwner(c.env.DB, userId)
  const vaultId = c.req.param('vaultId')

  if (!vaultId || !/^[a-zA-Z0-9_-]{1,128}$/.test(vaultId)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid vault id', 400)
  }

  if (!(await vaultExistsForUser(c.env.DB, userId, vaultId))) {
    throw new AppError(ErrorCodes.SYNC_VAULT_NOT_FOUND, 'Vault not found', 404)
  }

  await deleteVaultData(c.env.DB, c.env.STORAGE, userId, vaultId)

  if (c.env.POSTHOG_KEY) safeWaitUntil(c, captureBusinessEvent(c.env, 'vault_deleted', userId, {}))

  return c.json({ success: true })
}

sync.delete('/vaults/:vaultId', vaultsRateLimit, handleDeleteVault)

/** A change time this far past the server clock is a broken client clock, not a real edit. */
const ICON_MAX_FUTURE_MS = 24 * 60 * 60 * 1000

const SetVaultIconSchema = z
  .object({
    encryptedIcon: z.string().min(1).max(2048).nullable(),
    iconNonce: z.string().min(1).max(128).nullable(),
    iconUpdatedAt: z.number().int().positive()
  })
  // Both set (an icon) or both null (a reset), never half of an envelope.
  .refine((body) => (body.encryptedIcon === null) === (body.iconNonce === null))

// Auth-only and above paidSyncMiddleware for the same reason as DELETE: that
// middleware UPSERTS the vault row, and an icon write must never create a vault.
// Paid access is enforced inline, like registration.
const handleSetVaultIcon = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const vaultId = c.req.param('vaultId')

  if (!vaultId || !/^[a-zA-Z0-9_-]{1,128}$/.test(vaultId)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid vault id', 400)
  }

  const parsed = SetVaultIconSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success || parsed.data.iconUpdatedAt > Date.now() + ICON_MAX_FUTURE_MS) {
    return c.json({ error: 'Invalid vault icon payload' }, 400)
  }

  if (!(await getSyncAccess(c.env.DB, userId))) {
    return c.json({ error: 'Active sync subscription required' }, 402)
  }

  if (!(await vaultExistsForUser(c.env.DB, userId, vaultId))) {
    throw new AppError(ErrorCodes.SYNC_VAULT_NOT_FOUND, 'Vault not found', 404)
  }

  const applied = await setVaultIcon(c.env.DB, userId, vaultId, parsed.data)
  return c.json({ success: true, applied })
}

sync.put('/vaults/:vaultId/icon', vaultsRateLimit, handleSetVaultIcon)

const storageRateLimit = createRateLimiter({
  keyPrefix: 'sync_storage',
  maxRequests: 30,
  windowSeconds: 60
})

// Account-wide, so above paidSyncMiddleware: that middleware UPSERTS the
// request's vault, and a usage read must never create one (iOS sends it with
// no X-Memry-Vault-Id). getStorageBreakdown enforces paid access itself.
sync.get('/storage', storageRateLimit, async (c) => {
  const userId = c.get('userId')!
  await ensureLocalAdminPaidSyncAccessForUser(
    c.env.DB,
    c.env.ENVIRONMENT,
    userId,
    c.env.LOCAL_ADMIN_SYNC_EMAILS
  )
  const breakdown = await getStorageBreakdown(c.env.DB, userId)
  return c.json(breakdown)
})

const statusRateLimit = createRateLimiter({
  keyPrefix: 'sync_status',
  maxRequests: 60,
  windowSeconds: 60
})

const handleRecordStatus = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const deviceId = c.get('deviceId')!
  const vaultId = c.get('vaultId')!
  const status = await getSyncStatus(c.env.DB, userId, deviceId, vaultId)

  // Status is what a client polls on startup and on foreground, so it is where
  // a flipped kill switch reaches a device WITHOUT the device first attempting
  // a write and eating a 403 (contract §2, last bullet). Only clients that
  // identified themselves get the field: a header-less desktop build receives
  // byte-for-byte the response it received before this shipped, and pays no
  // extra query for it.
  const client = c.get('client')
  if (!client) return c.json(status)

  const prefetched = c.get('syncMiddlewareState')?.prefetched
  const policy =
    prefetched?.clientPolicyLoaded && prefetched.clientPolicyPlatform === client.platform
      ? prefetched.clientPolicy
      : await getClientPolicy(c.env.DB, client.platform)
  return c.json({ ...status, clientPolicy: toPolicySnapshot(client.platform, policy) })
}

// Above paidSyncMiddleware, which UPSERTS the request's vault: memry-core polls
// status with no X-Memry-Vault-Id at the start of a pass, racing vault
// registration, and on an account with no vaults that poll minted a phantom
// `default` (#3967). paidSyncReadMiddleware resolves the vault and returns the
// same 400/402s, but never inserts.
sync.get('/status', paidSyncReadMiddleware, statusRateLimit, handleRecordStatus)
sync.get('/records/status', paidSyncReadMiddleware, statusRateLimit, handleRecordStatus)

sync.use('*', paidSyncMiddleware)
sync.use('*', syncTypesMiddleware)

// Per device, like crdt_push: record pushes are device-local work, and a per-user
// bucket made every device on an account share one 60/min budget (#2288).
// Deviceless requests keep the userId/IP fallback. Not elevated: pushes keep
// their abuse ceilings (BOOTSTRAP_ELEVATION_MULTIPLIERS is pull-only).
const pushRateLimit = createRateLimiter({
  keyPrefix: 'sync_push',
  maxRequests: 300,
  windowSeconds: 60,
  identifier: deviceIdentifier
})

const changesRateLimit = createRateLimiter({
  keyPrefix: 'sync_changes',
  maxRequests: 60,
  windowSeconds: 60,
  getElevatedLimits: bootstrapRateLimitElevation
})

const pullRateLimit = createRateLimiter({
  keyPrefix: 'sync_pull',
  maxRequests: 120,
  windowSeconds: 60,
  // P1.2 (#1837): a valid bootstrap session on THIS request widens the
  // ceiling; no token changes nothing. See BOOTSTRAP_ELEVATION_MULTIPLIERS.
  getElevatedLimits: bootstrapRateLimitElevation
})

// 30/min (was 10): a paginated client spends ceil(rows / page) requests per
// integrity check instead of 1, so the old ceiling would have stalled any vault
// past 10 pages. Each paged request is a bounded indexed scan — strictly
// cheaper than the single unbounded full scan the old ceiling was budgeted for.
const manifestRateLimit = createRateLimiter({
  keyPrefix: 'sync_manifest',
  maxRequests: 30,
  windowSeconds: 60,
  getElevatedLimits: bootstrapRateLimitElevation
})

// Per device, like sync_push and crdt_*: a reconnect wave across a multi-device
// account (network flap or deploy restart) must not let devices starve each other
// while still rate-limiting a single misbehaving client.
const wsRateLimit = createRateLimiter({
  keyPrefix: 'sync_ws',
  maxRequests: 15,
  windowSeconds: 60,
  identifier: deviceIdentifier
})

sync.get('/ws', wsRateLimit, async (c) => {
  if (c.req.header('Upgrade') !== 'websocket') {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Expected WebSocket upgrade', 426)
  }
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  if (c.env.privateSockets && c.env.socketUpgrade) {
    return c.env.privateSockets.accept(c, c.env.socketUpgrade)
  }
  const id = c.env.USER_SYNC_STATE.idFromName(userId)
  const stub = c.env.USER_SYNC_STATE.get(id)
  const headers = new Headers(c.req.raw.headers)
  headers.set('X-Memry-Vault-Id', vaultId)
  return stub.fetch(
    new Request(new URL('/connect', c.req.url), {
      headers
    })
  )
})

const handleRecordManifest = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)

  // Pagination is OPT-IN via `limit` (+ optional `cursor`). A param-less
  // request — every already-shipped client — keeps the original complete
  // single-response behavior, nextCursor field and all absent.
  const limitParam = c.req.query('limit')
  const cursorParam = c.req.query('cursor')

  let page: ManifestPage | undefined
  if (limitParam !== undefined) {
    const limit = parseInt(limitParam, 10)
    if (isNaN(limit) || limit < 1) {
      logQueryValidationFailure('record', endpoint, 'Invalid limit value')
    }
    const cursor = cursorParam ? parseInt(cursorParam, 10) : 0
    if (isNaN(cursor) || cursor < 0) {
      logQueryValidationFailure('record', endpoint, 'Invalid cursor value', 'SYNC_INVALID_CURSOR')
    }
    page = { cursor, limit }
  } else if (cursorParam !== undefined) {
    // A cursor without a limit is a malformed pagination attempt; answering it
    // with the full manifest would silently duplicate the pages already served.
    logQueryValidationFailure('record', endpoint, 'cursor requires limit')
  }

  const manifest = await getManifest(
    c.env.DB,
    userId,
    vaultId,
    c.get('syncSubscription')!.recordTypes,
    page
  )
  return c.json(manifest)
}

const handleRecordChanges = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const deviceId = c.get('deviceId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)
  const startedAt = Date.now()

  const cursorParam = c.req.query('cursor')
  const limitParam = c.req.query('limit')

  const cursor = cursorParam ? parseInt(cursorParam, 10) : 0
  if (isNaN(cursor) || cursor < 0) {
    logQueryValidationFailure('record', endpoint, 'Invalid cursor value', 'SYNC_INVALID_CURSOR')
  }

  const limit = limitParam ? parseInt(limitParam, 10) : undefined
  if (limit !== undefined && (isNaN(limit) || limit < 1)) {
    logQueryValidationFailure('record', endpoint, 'Invalid limit value')
  }

  // Opt-in and strict (#2292, protocol 05 §5.11.2): absent keeps today's bytes,
  // `1` inlines, anything else is a 400 rather than a silently ignored value.
  const inlineParam = c.req.query('inline')
  if (inlineParam !== undefined && inlineParam !== '1') {
    logQueryValidationFailure('record', endpoint, 'Invalid inline value')
  }

  const subscription = c.get('syncSubscription')!
  const changes =
    inlineParam === '1'
      ? await getChanges(c.env.DB, userId, cursor, limit, vaultId, subscription, c.env.STORAGE)
      : await getChanges(c.env.DB, userId, cursor, limit, vaultId, subscription)

  if (
    changes.items.length > 0 ||
    changes.deleted.length > 0 ||
    (changes.noteBodies?.length ?? 0) > 0
  ) {
    await updateDeviceCursor(c.env.DB, deviceId, userId, changes.nextCursor, vaultId)
    await updateDevice(c.env.DB, deviceId, userId, {
      last_sync_at: Math.floor(Date.now() / 1000)
    })
  } else {
    await recordFirstSync(c.env.DB, deviceId, userId)
  }

  logRecordQueryBatch({
    endpoint,
    operation: 'changes',
    latencyMs: Date.now() - startedAt,
    itemTypes: changes.items.map((item) => item.type),
    deletedCount: changes.deleted.length
  })

  return c.json({ ...changes, serverTimeMs: Date.now() })
}

const handleRecordPush = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const deviceId = c.get('deviceId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)
  const startedAt = Date.now()

  const body: unknown = await c.req.json()
  const envelope = parseTransportRequest(RecordPushEnvelopeSchema, body, {
    transport: 'record',
    endpoint,
    label: 'push request'
  })

  // Per item, not per request. One item the schema refuses used to fail the
  // whole body with a 400 that named no item, which left the client re-sending
  // the same batch forever (#2320) — see RecordPushEnvelopeSchema.
  const items: RecordPushItemInput[] = []
  const invalidOutcomes: RecordPushBatchOutcome[] = []
  for (const raw of envelope.items) {
    const parsedItem = RecordPushItemSchema.safeParse(raw)
    if (parsedItem.success) {
      items.push(parsedItem.data)
      continue
    }

    const issue = parsedItem.error.issues[0]?.message ?? 'validation failed'
    logSyncValidationFailure({ transport: 'record', endpoint, issue })

    // Without an id and a known type the item cannot be named in `rejected[]`
    // nor attributed in batch telemetry. Dropping it silently is still safe:
    // the client marks every id it sent and got no verdict for as failed, so
    // the row leaves the queue either way.
    const identity = RecordPushItemIdentitySchema.safeParse(raw)
    if (!identity.success) continue

    invalidOutcomes.push({
      id: identity.data.id,
      type: identity.data.type,
      accepted: false,
      reason: `${ErrorCodes.SYNC_INVALID_ITEM}: ${issue}`
    })
  }

  // Nothing storable left. Answering the verdicts straight back skips a quota
  // read that could raise a 413 for a batch that writes no bytes, which would
  // tell the client its storage is full when the real problem is the items.
  if (items.length === 0) {
    logRecordPushBatch({
      endpoint,
      vaultId,
      latencyMs: Date.now() - startedAt,
      outcomes: invalidOutcomes
    })

    return c.json({
      accepted: [],
      rejected: invalidOutcomes.map((outcome) => ({
        id: outcome.id,
        reason: outcome.reason ?? ErrorCodes.SYNC_INVALID_ITEM
      })),
      serverTime: Math.floor(Date.now() / 1000),
      maxCursor: 0
    })
  }

  const socketItemsBudget = socketItemsMaxBytes(c.env)
  let result
  try {
    result = await processRecordPushBatch(
      c.env.DB,
      c.env.STORAGE,
      userId,
      deviceId,
      items,
      vaultId,
      c.get('client') ?? null,
      socketItemsBudget
    )
  } catch (error) {
    if (error instanceof AppError && error.code === ErrorCodes.STORAGE_QUOTA_EXCEEDED) {
      logRecordPushBatch({
        endpoint,
        vaultId,
        latencyMs: Date.now() - startedAt,
        outcomes: [
          ...invalidOutcomes,
          ...items.map((item) => ({
            id: item.id,
            type: item.type,
            accepted: false,
            reason: error.code
          }))
        ]
      })
    }
    throw error
  }

  if (result.accepted.length > 0) {
    await updateDevice(c.env.DB, deviceId, userId, {
      last_sync_at: Math.floor(Date.now() / 1000)
    })
    // Pack compaction nudge (#1839): AFTER the commit above (a failed enqueue
    // must never fail an already-committed push). Coalesced so single-item
    // pushes do not wake the consumer for no-op `not_ready` checks; every
    // write still stamps `pack_backfill_dirty` so tails compact on cron.
    if (
      c.env.PACK_QUEUE &&
      shouldEnqueuePackNudge({
        itemCount: result.accepted.length,
        maxCursor: result.maxCursor
      })
    ) {
      waitUntilCaptured(c, enqueuePackCompaction(c.env, { userId, vaultId }), {
        source: 'PackQueue',
        action: 'pack_enqueue_failed'
      })
    }
    // The body purge left pack objects due (protocol 08 §8.13): this delayed
    // message retries their deletion.
    if (result.purgeRetry && c.env.PACK_QUEUE) {
      waitUntilCaptured(
        c,
        enqueuePackCompaction(c.env, { userId, vaultId }, PACK_PURGE_RETRY_DELAY_SECONDS),
        { source: 'PackQueue', action: 'pack_enqueue_failed' }
      )
    }
    // Only sockets that opted in ever see these (protocol 09 §9.13, #2300).
    const socketItems = selectSocketItems(result.committedItems, socketItemsBudget)
    broadcast(
      c,
      userId,
      {
        excludeDeviceId: deviceId,
        cursor: result.maxCursor,
        vaultId,
        ...(socketItems ? { items: socketItems, committedAtMs: result.committedAtMs } : {})
      },
      'record_push_broadcast_failed'
    )
  }

  logRecordPushBatch({
    endpoint,
    vaultId,
    latencyMs: Date.now() - startedAt,
    outcomes: [...invalidOutcomes, ...result.outcomes]
  })

  return c.json({
    accepted: result.accepted,
    rejected: [
      ...result.rejected,
      ...invalidOutcomes.map((outcome) => ({
        id: outcome.id,
        reason: outcome.reason ?? ErrorCodes.SYNC_INVALID_ITEM
      }))
    ],
    serverTime: result.serverTime,
    maxCursor: result.maxCursor
  })
}

const handleRecordPull = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)
  const startedAt = Date.now()

  const body: unknown = await c.req.json()
  const parsed = parseTransportRequest(PullRequestSchema, body, {
    transport: 'record',
    endpoint,
    label: 'pull request'
  })

  const { items, purgedTombstones, blobMissing } = await pullItems(
    c.env.DB,
    c.env.STORAGE,
    userId,
    parsed.itemIds,
    vaultId,
    c.get('syncSubscription')!.recordTypes,
    c.get('syncSubscription')!.purgedTombstones === true
  )
  logRecordQueryBatch({
    endpoint,
    operation: 'pull',
    latencyMs: Date.now() - startedAt,
    itemTypes: items.map((item) => item.type)
  })

  // The #2302 siblings are sent only when non-empty, so a page without a purged
  // or lost row stays byte-identical to what every older client reads.
  return c.json({
    items,
    ...(purgedTombstones.length > 0 ? { purgedTombstones } : {}),
    ...(blobMissing.length > 0 ? { blobMissing } : {})
  })
}

const handleRecordItem = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const itemId = c.req.param('id')

  // oxlint-disable-next-line typescript/no-deprecated -- zod 4 top-level validators accept different inputs than the shipped string validators
  const parseResult = z.string().uuid().safeParse(itemId)
  if (!parseResult.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid item ID format', 400)
  }

  const item = await getItem(c.env.DB, c.env.STORAGE, userId, parseResult.data, vaultId)
  return c.json(item)
}

// Pack discovery for bootstrap (#1839). Paginated newest-first; presigned GET
// per pack when the deployment opted into direct R2 transfers. Additive and
// unused by old clients — the item-granular endpoints remain the source of
// truth, packs are a derived cache on top.
const packsRateLimit = createRateLimiter({
  keyPrefix: 'sync_packs',
  maxRequests: 60,
  windowSeconds: 60
})

const handleListPacks = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)

  const limitParam = c.req.query('limit')
  const cursorParam = c.req.query('cursor')

  let limit: number | undefined
  if (limitParam !== undefined) {
    limit = parseInt(limitParam, 10)
    if (isNaN(limit) || limit < 1) {
      logQueryValidationFailure('record', endpoint, 'Invalid limit value')
    }
  }
  if (cursorParam !== undefined && !/^\d+:\S+$/.test(cursorParam)) {
    logQueryValidationFailure('record', endpoint, 'Invalid cursor value', 'SYNC_INVALID_CURSOR')
  }

  const result = await listPacks(
    c.env.DB,
    userId,
    vaultId,
    { cursor: cursorParam ?? null, limit, coverageDisabled: c.env.PACK_COVERAGE_DISABLED },
    resolveR2PresignConfig(c.env)
  )
  return c.json(result)
}

const recordSync = new Hono<AppContext>()

recordSync.get('/manifest', manifestRateLimit, handleRecordManifest)
recordSync.get('/changes', changesRateLimit, handleRecordChanges)
recordSync.post('/push', pushRateLimit, handleRecordPush)
recordSync.post('/pull', pullRateLimit, handleRecordPull)
recordSync.get('/items/:id', handleRecordItem)
recordSync.get('/packs', packsRateLimit, handleListPacks)

sync.route('/records', recordSync)

sync.get('/manifest', manifestRateLimit, handleRecordManifest)
sync.get('/changes', changesRateLimit, handleRecordChanges)
sync.post('/push', pushRateLimit, handleRecordPush)
sync.post('/pull', pullRateLimit, handleRecordPull)
sync.get('/items/:id', handleRecordItem)
sync.get('/packs', packsRateLimit, handleListPacks)

sync.route('/crdt', crdtSync)
