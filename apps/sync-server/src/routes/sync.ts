import type { Context } from 'hono'
import { Hono } from 'hono'
import { z } from 'zod'

import {
  CRDT_MANIFEST_PAGE_LIMIT,
  CrdtSnapshotBaseRevisionSchema,
  CrdtSnapshotBatchPullRequestSchema,
  CrdtSnapshotCoversThroughSchema,
  PullRequestSchema,
  RecordPushEnvelopeSchema,
  RecordPushItemIdentitySchema,
  RecordPushItemSchema
} from '@memry/contracts/sync-api'
import type { RecordPushItemInput } from '@memry/contracts/sync-api'
import { safeBase64Decode, safeBase64Encode } from '../lib/encoding'
import { AppError, ErrorCodes } from '../lib/errors'
import { authMiddleware } from '../middleware/auth'
import { clientGateMiddleware } from '../middleware/client-gate'
import {
  getClientPolicy,
  snapshotClaimsEnabled,
  toPolicySnapshot
} from '../services/client-policies'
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
  getSyncEntitlement,
  isPaidSyncEntitlementActive
} from '../services/entitlements'
import { deleteVaultData, vaultExistsForUser } from '../services/vault-deletion'
import {
  logCrdtTraffic,
  logRecordPushBatch,
  logRecordQueryBatch,
  logSyncValidationFailure
} from '../services/sync-telemetry'
import { captureBusinessEvent, safeWaitUntil, waitUntilCaptured } from '../services/analytics'
import { recordFirstSync, updateDevice } from '../services/device'
import { getStorageBreakdown } from '../services/storage'
import {
  CRDT_UPDATE_BATCH_MAX_NOTES,
  CRDT_UPDATE_BATCH_MAX_TOTAL_UPDATES,
  CRDT_UPDATE_BATCH_MAX_UPDATES_PER_NOTE,
  storeUpdatesWithCursor,
  storeUpdatesBatch,
  getUpdates,
  getBatchUpdates,
  getSnapshotMeta,
  storeSnapshot,
  storeSnapshotBatch,
  getSnapshot,
  getSnapshotBatch,
  pruneUpdatesBeforeSnapshot,
  pruneUpdatesBeforeSnapshotBatch,
  type SnapshotBatchOutcome,
  type SnapshotClaim,
  type UpdateBatchOutcome
} from '../services/crdt'
import { getCrdtManifestPage } from '../services/crdt-manifest'
import { enqueuePackCompaction, shouldEnqueuePackNudge } from '../services/pack-queue'
import { PACK_PURGE_RETRY_DELAY_SECONDS } from '../services/pack-replaced-objects'
import { listPacks } from '../services/pack-list'
import { resolveR2PresignConfig } from '../services/r2-presign'
import type { AppContext } from '../types'

export const sync = new Hono<AppContext>()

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
  const vaults = await listUserVaults(c.env.DB, userId)
  if (c.req.query('includeReset') === '1') {
    const resetAt = await c.env.DB.prepare('SELECT sync_reset_at FROM users WHERE id = ?')
      .bind(userId)
      .first<number>('sync_reset_at')
    return c.json({ vaults, owner: userId, resetAt: resetAt ?? 0 })
  }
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

  const entitlement = await getSyncEntitlement(c.env.DB, userId)
  if (!isPaidSyncEntitlementActive(entitlement)) {
    return c.json({ error: 'Active sync subscription required' }, 402)
  }

  await ensureSyncVaultAllowed(c.env.DB, userId, parsed.data.vaultUuid, entitlement)
  await setVaultName(
    c.env.DB,
    userId,
    parsed.data.vaultUuid,
    parsed.data.encryptedName,
    parsed.data.nameNonce
  )

  safeWaitUntil(c, captureBusinessEvent(c.env, 'vault_registered', userId, {}))

  return c.json({ success: true })
}

sync.post('/vaults', vaultsRateLimit, handleRegisterVault)

// Auth-only like GET/POST /vaults, and registered before paidSyncMiddleware for
// a sharper reason: that middleware runs ensureSyncVaultAllowed, which UPSERTS.
// Below it, this route would have its own target re-created mid-request.
const handleDeleteVault = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const vaultId = c.req.param('vaultId')

  if (!vaultId || !/^[a-zA-Z0-9_-]{1,128}$/.test(vaultId)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid vault id', 400)
  }

  if (!(await vaultExistsForUser(c.env.DB, userId, vaultId))) {
    throw new AppError(ErrorCodes.SYNC_VAULT_NOT_FOUND, 'Vault not found', 404)
  }

  await deleteVaultData(c.env.DB, c.env.STORAGE, userId, vaultId)

  safeWaitUntil(c, captureBusinessEvent(c.env, 'vault_deleted', userId, {}))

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

  const entitlement = await getSyncEntitlement(c.env.DB, userId)
  if (!isPaidSyncEntitlementActive(entitlement)) {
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

const MAX_UPDATE_BYTES = 5 * 1024 * 1024 // 5MB per individual update

const getRequestPath = (c: Context<AppContext>): string => new URL(c.req.url).pathname

function parseTransportRequest<T>(
  schema: z.ZodType<T>,
  body: unknown,
  params: {
    transport: 'record' | 'crdt'
    endpoint: string
    label: string
  }
): T {
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? 'validation failed'
    logSyncValidationFailure({
      transport: params.transport,
      endpoint: params.endpoint,
      issue
    })
    throw new AppError(ErrorCodes.VALIDATION_ERROR, `Invalid ${params.label}: ${issue}`, 400)
  }

  return parsed.data
}

function logQueryValidationFailure(
  transport: 'record' | 'crdt',
  endpoint: string,
  issue: string,
  code: keyof typeof ErrorCodes = 'VALIDATION_ERROR'
): never {
  logSyncValidationFailure({ transport, endpoint, issue })
  throw new AppError(ErrorCodes[code], issue, 400)
}

function decodeCrdtPayload(base64: string, endpoint: string, tooLargeMessage: string): ArrayBuffer {
  try {
    const bytes = safeBase64Decode(base64)
    if (bytes.byteLength > MAX_UPDATE_BYTES) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, tooLargeMessage, 413)
    }
    return bytes.slice().buffer
  } catch (error) {
    if (error instanceof AppError) {
      logSyncValidationFailure({
        transport: 'crdt',
        endpoint,
        issue: error.message
      })
    }
    throw error
  }
}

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
    if (result.purgeRetry) {
      waitUntilCaptured(
        c,
        enqueuePackCompaction(c.env, { userId, vaultId }, PACK_PURGE_RETRY_DELAY_SECONDS),
        { source: 'PackQueue', action: 'pack_enqueue_failed' }
      )
    }
    const doId = c.env.USER_SYNC_STATE.idFromName(userId)
    const stub = c.env.USER_SYNC_STATE.get(doId)
    // Only sockets that opted in ever see these (protocol 09 §9.13, #2300).
    const socketItems = selectSocketItems(result.committedItems, socketItemsBudget)
    waitUntilCaptured(
      c,
      stub.fetch(
        new Request(new URL('/broadcast', c.req.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            excludeDeviceId: deviceId,
            cursor: result.maxCursor,
            vaultId,
            ...(socketItems ? { items: socketItems, committedAtMs: result.committedAtMs } : {})
          })
        })
      ),
      { source: 'UserSyncState', action: 'record_push_broadcast_failed' }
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

// ============================================================================
// CRDT Endpoints
// ============================================================================

const NoteIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]+$/)
  .max(128)

// The CRDT budgets are per device, not per account. Body sync is device-local
// work: each device pulls the note bodies it does not have yet, and a second
// device on the same account is normal use rather than contention. Under the
// default per-user bucket the two devices split one budget, so signing in on
// device B made device A's ordinary syncing start failing with 429s. Requests
// without a deviceId keep the userId/IP fallback, so nothing gets less strict.
const crdtPushRateLimit = createRateLimiter({
  keyPrefix: 'crdt_push',
  maxRequests: 300,
  windowSeconds: 60,
  identifier: deviceIdentifier,
  // P1.2 (#1837) seam, wired for parity with the pull buckets. It is INERT
  // today by design: elevation multiplies only for buckets listed in
  // BOOTSTRAP_ELEVATION_MULTIPLIERS, and that map is deliberately pull-only —
  // "pushes keep their abuse ceilings untouched". A bulk seed does not need it
  // either: /snapshot/batch carries 50 notes per request, so a 1000-note vault
  // costs 20 requests against a 300/min budget. Registering a `crdt_push`
  // multiplier is the only change that would make this widen anything, and
  // that is an abuse-posture decision, not a wiring one.
  getElevatedLimits: bootstrapRateLimitElevation
})

// Sized for one device pulling an entire vault's bodies after a fresh sign-in.
// That sweep costs two GETs per note (snapshot + updates), so a 121-note vault
// spends ~242 requests in a few seconds; 600/min leaves room for a vault twice
// that size plus the normal editing traffic running alongside it. The client
// paces and batches its sweep, so treat this ceiling as the safety margin for
// when that pacing is wrong or missing, not as the thing shaping the traffic.
const crdtPullRateLimit = createRateLimiter({
  keyPrefix: 'crdt_pull',
  maxRequests: 600,
  windowSeconds: 60,
  identifier: deviceIdentifier,
  // P1.2 (#1837): the whole point of the seam — a fresh device sweeping a
  // 10k-note vault is ~80x this bucket's design point. Elevation only ever
  // widens; requests without a bootstrap token keep the exact ceiling above.
  getElevatedLimits: bootstrapRateLimitElevation
})

const crdtBatchPullRateLimit = createRateLimiter({
  keyPrefix: 'crdt_batch_pull',
  maxRequests: 30,
  windowSeconds: 60,
  identifier: deviceIdentifier,
  getElevatedLimits: bootstrapRateLimitElevation
})

// One page answers up to 1,000 documents, so a 13,527-document vault reads in
// 14 pages; 30/min runs them back to back with room for a retry, and a
// bootstrap session triples it (BOOTSTRAP_ELEVATION_MULTIPLIERS).
const crdtManifestRateLimit = createRateLimiter({
  keyPrefix: 'crdt_manifest',
  maxRequests: 30,
  windowSeconds: 60,
  identifier: deviceIdentifier,
  getElevatedLimits: bootstrapRateLimitElevation
})

const CrdtBatchPullSchema = z.object({
  notes: z
    .array(
      z.object({
        noteId: NoteIdSchema,
        since: z.number().int().nonnegative().default(0)
      })
    )
    .min(1)
    .max(100)
    .refine(
      (arr) => new Set(arr.map((n) => n.noteId)).size === arr.length,
      'Duplicate noteIds are not allowed'
    ),
  limit: z.number().int().min(1).max(100).default(100)
})

const CrdtPushSchema = z.object({
  noteId: NoteIdSchema,
  updates: z.array(z.string().max(MAX_UPDATE_BYTES * 2)).max(100)
})

const CrdtUpdateBatchPushSchema = z.object({
  items: z
    .array(
      z.object({
        noteId: NoteIdSchema,
        updates: z.array(z.unknown())
      })
    )
    .min(1)
    .max(CRDT_UPDATE_BATCH_MAX_NOTES)
    .refine(
      (arr) => new Set(arr.map((item) => item.noteId)).size === arr.length,
      'Duplicate noteIds are not allowed'
    )
    .refine(
      (arr) =>
        arr.reduce((sum, item) => sum + item.updates.length, 0) <=
        CRDT_UPDATE_BATCH_MAX_TOTAL_UPDATES,
      `Batch exceeds maximum of ${CRDT_UPDATE_BATCH_MAX_TOTAL_UPDATES} total updates`
    )
})

const CrdtSnapshotPushSchema = z.object({
  noteId: NoteIdSchema,
  snapshot: z.string(),
  coversThrough: CrdtSnapshotCoversThroughSchema.optional(),
  baseRevision: CrdtSnapshotBaseRevisionSchema.optional()
})

/** The #2299 claim of one push; `baseRevision` means nothing without `coversThrough`. */
const snapshotClaim = (entry: {
  coversThrough?: number
  baseRevision?: string
}): SnapshotClaim | undefined =>
  entry.coversThrough === undefined
    ? undefined
    : { coversThrough: entry.coversThrough, baseRevision: entry.baseRevision }

/**
 * #1857. 50 notes per request: a snapshot is up to 5MB decoded (~6.7MB of
 * base64), so a full batch is the largest request the Worker body limit and the
 * per-invocation subrequest budget comfortably take, and it already turns a
 * 1000-note seed from 1000 requests into 20.
 *
 * `snapshot` is deliberately unbounded here. An oversized payload is a per-note
 * failure reported in `results`, not a 400 that throws away the 49 good notes
 * riding with it — decodeCrdtPayload enforces the 5MB ceiling per entry.
 * `coversThrough` and `baseRevision` (#2299) are unchecked here for the same
 * reason: a malformed one is that note's VALIDATION_ERROR, checked per entry.
 */
const CrdtSnapshotBatchPushSchema = z.object({
  snapshots: z
    .array(
      z.object({
        noteId: NoteIdSchema,
        snapshot: z.string(),
        coversThrough: z.unknown().optional(),
        baseRevision: z.unknown().optional()
      })
    )
    .min(1)
    .max(50)
    .refine(
      (arr) => new Set(arr.map((s) => s.noteId)).size === arr.length,
      'Duplicate noteIds are not allowed'
    )
})

const handleCrdtUpdatePush = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const deviceId = c.get('deviceId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)
  const startedAt = Date.now()
  const body = await c.req.json()
  const parsed = parseTransportRequest(CrdtPushSchema, body, {
    transport: 'crdt',
    endpoint,
    label: 'CRDT updates request'
  })

  const buffers = parsed.updates.map((payload) =>
    decodeCrdtPayload(payload, endpoint, 'Individual update exceeds 5MB limit')
  )

  const totalBytes = buffers.reduce((sum, buf) => sum + buf.byteLength, 0)
  let stored: { sequences: number[]; cursor?: number }
  try {
    stored = await storeUpdatesWithCursor(
      c.env.DB,
      userId,
      vaultId,
      parsed.noteId,
      deviceId,
      buffers,
      c.get('client') ?? null
    )
  } catch (error) {
    if (error instanceof AppError && error.code === ErrorCodes.STORAGE_QUOTA_EXCEEDED) {
      logCrdtTraffic({
        endpoint,
        event: 'updates_rejected',
        noteId: parsed.noteId,
        updateCount: parsed.updates.length,
        totalBytes,
        latencyMs: Date.now() - startedAt,
        reason: error.code
      })
    }
    throw error
  }
  const { sequences, cursor } = stored

  // `cursor` (#2420) is the highest cursor this push inserted; a duplicate-only
  // retry (or empty batch) inserted nothing, so skip the DO wake.
  if (cursor !== undefined) {
    const doId = c.env.USER_SYNC_STATE.idFromName(userId)
    const stub = c.env.USER_SYNC_STATE.get(doId)
    waitUntilCaptured(
      c,
      stub.fetch(
        new Request(new URL('/broadcast', c.req.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            excludeDeviceId: deviceId,
            vaultId,
            type: 'crdt_updated',
            noteId: parsed.noteId,
            cursor
          })
        })
      ),
      { source: 'UserSyncState', action: 'crdt_update_broadcast_failed' }
    )
  }

  logCrdtTraffic({
    endpoint,
    event: 'updates_stored',
    noteId: parsed.noteId,
    updateCount: sequences.length,
    totalBytes,
    latencyMs: Date.now() - startedAt
  })

  return c.json({ sequences })
}

/**
 * POST /sync/crdt/updates/push-batch.
 *
 * Batched sibling of `POST /sync/crdt/updates` for up to 50 distinct documents:
 * same per-update & per-document bounds, `#2296` hash dedup, atomic storage
 * reservation, monotonic per-note `sequence_num`, dirty-pack stamping, and one
 * DO batch `/broadcast` across all notes that inserted new rows. Answers 200
 * with per-note `results` in request order so one invalid/oversized note never
 * fails or falsely acks sibling notes.
 */
const handleCrdtUpdateBatchPush = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const deviceId = c.get('deviceId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)
  const startedAt = Date.now()
  const body: unknown = await c.req.json()
  const parsed = parseTransportRequest(CrdtUpdateBatchPushSchema, body, {
    transport: 'crdt',
    endpoint,
    label: 'CRDT updates batch request'
  })

  const results = Array.from<UpdateBatchOutcome | undefined>({ length: parsed.items.length })
  const decoded: Array<{ index: number; noteId: string; updates: ArrayBuffer[] }> = []

  parsed.items.forEach((entry, index) => {
    try {
      if (entry.updates.length > CRDT_UPDATE_BATCH_MAX_UPDATES_PER_NOTE) {
        const message = `Too many updates for note (max ${CRDT_UPDATE_BATCH_MAX_UPDATES_PER_NOTE})`
        logSyncValidationFailure({ transport: 'crdt', endpoint, issue: message })
        throw new AppError(ErrorCodes.VALIDATION_ERROR, message, 400)
      }
      const buffers: ArrayBuffer[] = []
      for (const rawUpdate of entry.updates) {
        if (typeof rawUpdate !== 'string' || rawUpdate.length > MAX_UPDATE_BYTES * 2) {
          const message = 'Invalid CRDT update payload'
          logSyncValidationFailure({ transport: 'crdt', endpoint, issue: message })
          throw new AppError(ErrorCodes.VALIDATION_ERROR, message, 400)
        }
        buffers.push(decodeCrdtPayload(rawUpdate, endpoint, 'Individual update exceeds 5MB limit'))
      }
      decoded.push({ index, noteId: entry.noteId, updates: buffers })
    } catch (error) {
      results[index] = {
        noteId: entry.noteId,
        accepted: false,
        reason: error instanceof AppError ? error.code : ErrorCodes.INTERNAL_ERROR
      }
    }
  })

  const totalBytes = decoded.reduce(
    (sum, entry) => sum + entry.updates.reduce((noteSum, buf) => noteSum + buf.byteLength, 0),
    0
  )
  const totalUpdateCount = decoded.reduce((sum, entry) => sum + entry.updates.length, 0)

  let outcomes: UpdateBatchOutcome[] = []
  if (decoded.length > 0) {
    try {
      outcomes = await storeUpdatesBatch(
        c.env.DB,
        userId,
        vaultId,
        deviceId,
        decoded.map(({ noteId, updates }) => ({ noteId, updates })),
        c.get('client') ?? null
      )
    } catch (error) {
      if (error instanceof AppError && error.code === ErrorCodes.STORAGE_QUOTA_EXCEEDED) {
        logCrdtTraffic({
          endpoint,
          event: 'updates_rejected',
          noteCount: decoded.length,
          updateCount: totalUpdateCount,
          totalBytes,
          latencyMs: Date.now() - startedAt,
          reason: error.code
        })
      }
      throw error
    }
    decoded.forEach((entry, position) => {
      results[entry.index] = outcomes[position]
    })
  }

  const broadcastTargets = outcomes.filter(
    (outcome): outcome is Extract<UpdateBatchOutcome, { accepted: true }> & { cursor: number } =>
      outcome.accepted === true && outcome.cursor !== undefined
  )

  if (broadcastTargets.length > 0) {
    const doId = c.env.USER_SYNC_STATE.idFromName(userId)
    const stub = c.env.USER_SYNC_STATE.get(doId)
    waitUntilCaptured(
      c,
      stub.fetch(
        new Request(new URL('/broadcast', c.req.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            excludeDeviceId: deviceId,
            vaultId,
            messages: broadcastTargets.map((outcome) => ({
              type: 'crdt_updated',
              noteId: outcome.noteId,
              cursor: outcome.cursor
            }))
          })
        })
      ),
      { source: 'UserSyncState', action: 'crdt_update_broadcast_failed' }
    )
  }

  const acceptedOutcomes = outcomes.filter((outcome) => outcome.accepted === true)
  logCrdtTraffic({
    endpoint,
    event: 'updates_stored',
    noteCount: acceptedOutcomes.length,
    updateCount: acceptedOutcomes.reduce((sum, outcome) => sum + outcome.sequences.length, 0),
    totalBytes,
    latencyMs: Date.now() - startedAt
  })

  return c.json({
    results: results.map(
      (outcome, index) =>
        outcome ?? {
          noteId: parsed.items[index].noteId,
          accepted: false,
          reason: ErrorCodes.INTERNAL_ERROR
        }
    )
  })
}

const handleCrdtUpdatePull = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)
  const startedAt = Date.now()
  const noteIdRaw = c.req.query('note_id')
  const since = parseInt(c.req.query('since') ?? '0', 10)
  const limit = parseInt(c.req.query('limit') ?? '100', 10)

  if (!noteIdRaw) {
    logQueryValidationFailure('crdt', endpoint, 'note_id is required')
  }
  const noteId = noteIdRaw
  const noteIdResult = NoteIdSchema.safeParse(noteId)
  if (!noteIdResult.success) {
    logQueryValidationFailure('crdt', endpoint, 'Invalid note_id format')
  }
  if (isNaN(since) || since < 0) {
    logQueryValidationFailure('crdt', endpoint, 'Invalid since value')
  }
  if (isNaN(limit) || limit < 1) {
    logQueryValidationFailure('crdt', endpoint, 'Invalid limit value')
  }

  const result = await getUpdates(
    c.env.DB,
    userId,
    vaultId,
    noteIdResult.data,
    since,
    Math.min(limit, 500)
  )

  // Additive (#2299): null means "no snapshot"; an old server omits the key.
  const snapshotMeta = await getSnapshotMeta(c.env.DB, userId, vaultId, noteIdResult.data)

  const encoded = result.updates.map((u) => ({
    sequenceNum: u.sequence_num,
    data: safeBase64Encode(u.update_data),
    signerDeviceId: u.signer_device_id,
    createdAt: u.created_at
  }))

  logCrdtTraffic({
    endpoint,
    event: 'updates_fetched',
    noteId: noteIdResult.data,
    updateCount: encoded.length,
    totalBytes: result.updates.reduce((sum, update) => sum + update.update_data.byteLength, 0),
    latencyMs: Date.now() - startedAt
  })

  // `floor` (#5228): additive, read with the updates; protocol 08 §8.4.3.
  return c.json({ updates: encoded, hasMore: result.hasMore, floor: result.floor, snapshotMeta })
}

const handleCrdtBatchPull = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)
  const startedAt = Date.now()
  const body: unknown = await c.req.json()
  const parsed = parseTransportRequest(CrdtBatchPullSchema, body, {
    transport: 'crdt',
    endpoint,
    label: 'CRDT batch request'
  })

  const batchResult = await getBatchUpdates(c.env.DB, userId, vaultId, parsed.notes, parsed.limit)

  const response: Record<string, { updates: unknown[]; hasMore: boolean; floor: number }> = {}
  for (const [noteId, result] of Object.entries(batchResult.notes)) {
    response[noteId] = {
      updates: result.updates.map((update) => ({
        sequenceNum: update.sequence_num,
        data: safeBase64Encode(update.update_data),
        signerDeviceId: update.signer_device_id,
        createdAt: update.created_at
      })),
      hasMore: result.hasMore,
      floor: result.floor
    }
  }

  logCrdtTraffic({
    endpoint,
    event: 'batch_fetched',
    noteCount: parsed.notes.length,
    updateCount: Object.values(batchResult.notes).reduce(
      (sum, result) => sum + result.updates.length,
      0
    ),
    totalBytes: Object.values(batchResult.notes).reduce(
      (sum, result) =>
        sum +
        result.updates.reduce((noteSum, update) => noteSum + update.update_data.byteLength, 0),
      0
    ),
    latencyMs: Date.now() - startedAt
  })

  // `snapshotMeta` is additive and present on every response from a server that
  // supports it, so a client can tell "the server is old" (key absent) from "the
  // server has no snapshot for this note" (key present, note absent). Old
  // clients read this response through an unvalidated TypeScript cast, so the
  // extra key is ignored.
  return c.json({ notes: response, snapshotMeta: batchResult.snapshotMeta })
}

/**
 * GET /sync/crdt/manifest (#5232, protocol 07 §7.4.1): per document its floor,
 * snapshot revision and highest stored update, metadata only, so a pack reader
 * answers the chapter 08 §8.4.3 and §8.10 checks in ceil(n / 1000) requests.
 */
const handleCrdtManifest = async (c: Context<AppContext>): Promise<Response> => {
  const endpoint = getRequestPath(c)
  const cursor = c.req.query('cursor')
  const limitParam = c.req.query('limit')

  if (cursor !== undefined && !NoteIdSchema.safeParse(cursor).success) {
    logQueryValidationFailure('crdt', endpoint, 'Invalid cursor value', 'SYNC_INVALID_CURSOR')
  }
  const limit = limitParam === undefined ? CRDT_MANIFEST_PAGE_LIMIT : Number(limitParam)
  if (!Number.isInteger(limit) || limit < 1) {
    logQueryValidationFailure('crdt', endpoint, 'Invalid limit value')
  }

  const page = await getCrdtManifestPage(
    c.env.DB,
    c.get('userId')!,
    c.get('vaultId')!,
    cursor ?? '',
    Math.min(limit, CRDT_MANIFEST_PAGE_LIMIT)
  )
  return c.json(page)
}

const handleCrdtSnapshotPush = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const deviceId = c.get('deviceId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)
  const startedAt = Date.now()
  const body = await c.req.json()
  const parsed = parseTransportRequest(CrdtSnapshotPushSchema, body, {
    transport: 'crdt',
    endpoint,
    label: 'CRDT snapshot request'
  })

  const snapshotBytes = decodeCrdtPayload(parsed.snapshot, endpoint, 'Snapshot exceeds 5MB limit')

  const claim =
    parsed.coversThrough !== undefined &&
    (await snapshotClaimsEnabled(c.env.DB, c.env.CRDT_CLAIM_MIN_DESKTOP_VERSION))
      ? snapshotClaim(parsed)
      : undefined
  let result: { sequenceNum: number; revision: string; cursor?: number }
  try {
    result = await storeSnapshot(
      c.env.DB,
      c.env.STORAGE,
      userId,
      vaultId,
      parsed.noteId,
      deviceId,
      snapshotBytes,
      c.get('client') ?? null,
      claim
    )
  } catch (error) {
    if (
      error instanceof AppError &&
      (error.code === ErrorCodes.STORAGE_QUOTA_EXCEEDED ||
        error.code === ErrorCodes.CRDT_SNAPSHOT_NOT_COVERED)
    ) {
      logCrdtTraffic({
        endpoint,
        event: 'snapshot_rejected',
        noteId: parsed.noteId,
        totalBytes: snapshotBytes.byteLength,
        latencyMs: Date.now() - startedAt,
        reason: error.code
      })
    }
    throw error
  }

  // A claimed write pruned inside its own commit (#2299); only the
  // pre-#2299 watermark rule prunes here.
  if (!claim) await pruneUpdatesBeforeSnapshot(c.env.DB, userId, vaultId, parsed.noteId)

  // Snapshot pushes are pack candidates too (#1839): nudge after the store +
  // prune settle, coalesced on cursor stride or payload size.
  if (
    shouldEnqueuePackNudge({
      itemCount: 1,
      maxCursor: result.cursor,
      bytes: snapshotBytes.byteLength
    })
  ) {
    waitUntilCaptured(c, enqueuePackCompaction(c.env, { userId, vaultId }), {
      source: 'PackQueue',
      action: 'pack_enqueue_failed'
    })
  }

  // A snapshot is a body write like any other and has to wake the peers the way
  // an incremental does. It is not a duplicate of the update path: a device that
  // edited while signed out never enqueued those edits as updates — they exist
  // only as document state — so a snapshot is the only shape they can leave in.
  // Silently stored, that backlog stayed invisible on every other device, because
  // note bodies never travel in the record feed and the next vault sweep is up to
  // 15 minutes away. Typing one more character used to be the only cure: the
  // incremental broadcast, and the pull it triggered picked up the snapshot too.
  //
  // Ordering is deliberate — after the store and after the prune, never between
  // them, so a peer is never told to pull while the pre-snapshot updates are
  // still being removed. Delivery is best-effort for the same reason as the
  // update path: the write already succeeded, so a failed broadcast is captured
  // in the background rather than returned as an error the client would retry.
  //
  // `cursor` (#2420) is the stored row's; an older own encode wrote nothing and
  // is still announced, without one.
  const doId = c.env.USER_SYNC_STATE.idFromName(userId)
  const stub = c.env.USER_SYNC_STATE.get(doId)
  waitUntilCaptured(
    c,
    stub.fetch(
      new Request(new URL('/broadcast', c.req.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          excludeDeviceId: deviceId,
          vaultId,
          type: 'crdt_updated',
          noteId: parsed.noteId,
          cursor: result.cursor
        })
      })
    ),
    { source: 'UserSyncState', action: 'crdt_snapshot_broadcast_failed' }
  )

  logCrdtTraffic({
    endpoint,
    event: 'snapshot_stored',
    noteId: parsed.noteId,
    totalBytes: snapshotBytes.byteLength,
    sequenceNum: result.sequenceNum,
    latencyMs: Date.now() - startedAt
  })

  // `revision` is additive (#2187): the token the upsert just wrote, so a client
  // that pushed a snapshot can record it instead of leaving `server_revision`
  // undefined until the next pull. Old clients read this body through an
  // unvalidated cast and ignore the extra key.
  return c.json({ sequenceNum: result.sequenceNum, revision: result.revision })
}

/**
 * POST /sync/crdt/snapshot/batch (#1857).
 *
 * The amortised sibling of the single-note push: same writes, same invariants,
 * six serial D1/R2 ops for FIFTY notes instead of for one. Answers 200 with a
 * per-note `results` array in request order, so one bad payload or one failed R2
 * put costs its own entry and nothing else. Whole-batch conditions — malformed
 * request shape, storage quota — still surface as the status codes the
 * single-note endpoint gives (400 / 413), because they are properties of the
 * request rather than of any note in it.
 *
 * /sync/crdt/snapshot is untouched and stays the path every existing client uses.
 */
const handleCrdtSnapshotBatchPush = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const deviceId = c.get('deviceId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)
  const startedAt = Date.now()
  const body = await c.req.json()
  const parsed = parseTransportRequest(CrdtSnapshotBatchPushSchema, body, {
    transport: 'crdt',
    endpoint,
    label: 'CRDT snapshot batch request'
  })

  // Decode per note: an unusable payload is that note's result, not the batch's.
  const results = Array.from<SnapshotBatchOutcome | undefined>({ length: parsed.snapshots.length })
  const decoded: Array<{
    index: number
    noteId: string
    snapshotData: ArrayBuffer
    claim?: SnapshotClaim
  }> = []
  parsed.snapshots.forEach((entry, index) => {
    try {
      const coversThrough = CrdtSnapshotCoversThroughSchema.optional().safeParse(
        entry.coversThrough
      )
      const baseRevision = CrdtSnapshotBaseRevisionSchema.optional().safeParse(entry.baseRevision)
      if (!coversThrough.success || !baseRevision.success) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid snapshot claim', 400)
      }
      decoded.push({
        index,
        noteId: entry.noteId,
        snapshotData: decodeCrdtPayload(entry.snapshot, endpoint, 'Snapshot exceeds 5MB limit'),
        claim: snapshotClaim({
          coversThrough: coversThrough.data,
          baseRevision: baseRevision.data
        })
      })
    } catch (error) {
      results[index] = {
        noteId: entry.noteId,
        accepted: false,
        reason: error instanceof AppError ? error.code : ErrorCodes.INTERNAL_ERROR
      }
    }
  })

  // One policy read for the whole request; a closed gate drops every claim.
  if (
    decoded.some((entry) => entry.claim) &&
    !(await snapshotClaimsEnabled(c.env.DB, c.env.CRDT_CLAIM_MIN_DESKTOP_VERSION))
  ) {
    for (const entry of decoded) entry.claim = undefined
  }

  const totalBytes = decoded.reduce((sum, entry) => sum + entry.snapshotData.byteLength, 0)

  let outcomes: SnapshotBatchOutcome[] = []
  if (decoded.length > 0) {
    try {
      outcomes = await storeSnapshotBatch(
        c.env.DB,
        c.env.STORAGE,
        userId,
        vaultId,
        deviceId,
        decoded.map(({ noteId, snapshotData, claim }) => ({ noteId, snapshotData, claim })),
        c.get('client') ?? null
      )
    } catch (error) {
      if (error instanceof AppError && error.code === ErrorCodes.STORAGE_QUOTA_EXCEEDED) {
        logCrdtTraffic({
          endpoint,
          event: 'snapshot_rejected',
          noteCount: decoded.length,
          totalBytes,
          latencyMs: Date.now() - startedAt,
          reason: error.code
        })
      }
      throw error
    }
    // The response keeps its shape: the cursor rides only on the broadcast.
    decoded.forEach((entry, position) => {
      const outcome = outcomes[position]
      results[entry.index] = outcome.accepted
        ? {
            noteId: outcome.noteId,
            accepted: true,
            sequenceNum: outcome.sequenceNum,
            revision: outcome.revision
          }
        : outcome
    })
  }

  const accepted = outcomes.filter((outcome) => outcome.accepted === true)

  if (accepted.length > 0) {
    // Claimed writes pruned inside their own commit (#2299).
    const claimedNotes = new Set(
      decoded.filter((entry) => entry.claim).map((entry) => entry.noteId)
    )
    await pruneUpdatesBeforeSnapshotBatch(
      c.env.DB,
      userId,
      vaultId,
      accepted
        .filter((outcome) => !claimedNotes.has(outcome.noteId))
        .map((outcome) => ({ noteId: outcome.noteId, sequenceNum: outcome.sequenceNum }))
    )

    // One nudge for the whole batch — coalesced via shouldEnqueuePackNudge so
    // bulk snapshot uploads pack promptly while 1-note batches wait for stride.
    let maxSnapshotCursor: number | undefined
    for (const outcome of accepted) {
      if (
        outcome.cursor !== undefined &&
        (maxSnapshotCursor === undefined || outcome.cursor > maxSnapshotCursor)
      ) {
        maxSnapshotCursor = outcome.cursor
      }
    }
    if (
      shouldEnqueuePackNudge({
        itemCount: accepted.length,
        maxCursor: maxSnapshotCursor,
        bytes: totalBytes
      })
    ) {
      waitUntilCaptured(c, enqueuePackCompaction(c.env, { userId, vaultId }), {
        source: 'PackQueue',
        action: 'pack_enqueue_failed'
      })
    }

    // Same reasoning and same ordering as the single-note path: peers are told
    // only after the stores AND the prune settle, delivered in a single DO
    // /broadcast fetch that emits one `crdt_updated` frame per note so the
    // WebSocket message shape older clients parse is unchanged. Best-effort —
    // the writes are already durable, so a failed broadcast must not ask the
    // client to push fifty snapshots again.
    const doId = c.env.USER_SYNC_STATE.idFromName(userId)
    const stub = c.env.USER_SYNC_STATE.get(doId)
    waitUntilCaptured(
      c,
      stub.fetch(
        new Request(new URL('/broadcast', c.req.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            excludeDeviceId: deviceId,
            vaultId,
            messages: accepted.map((outcome) => ({
              type: 'crdt_updated',
              noteId: outcome.noteId,
              ...(outcome.cursor !== undefined ? { cursor: outcome.cursor } : {})
            }))
          })
        })
      ),
      { source: 'UserSyncState', action: 'crdt_snapshot_broadcast_failed' }
    )
  }

  logCrdtTraffic({
    endpoint,
    event: 'snapshot_stored',
    noteCount: accepted.length,
    totalBytes,
    latencyMs: Date.now() - startedAt
  })

  return c.json({
    results: results.map(
      (outcome, index) =>
        outcome ?? {
          noteId: parsed.snapshots[index].noteId,
          accepted: false,
          reason: ErrorCodes.INTERNAL_ERROR
        }
    )
  })
}

const handleCrdtSnapshotPull = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)
  const startedAt = Date.now()
  const noteIdRaw = c.req.param('noteId')

  const noteIdResult = NoteIdSchema.safeParse(noteIdRaw)
  if (!noteIdResult.success) {
    logQueryValidationFailure('crdt', endpoint, 'Invalid noteId format')
  }

  const result = await getSnapshot(c.env.DB, c.env.STORAGE, userId, vaultId, noteIdResult.data)
  if (!result) {
    logCrdtTraffic({
      endpoint,
      event: 'snapshot_fetched',
      noteId: noteIdResult.data,
      totalBytes: 0,
      sequenceNum: 0,
      latencyMs: Date.now() - startedAt
    })
    return c.json({ snapshot: null, sequenceNum: 0, signerDeviceId: null, revision: null })
  }

  logCrdtTraffic({
    endpoint,
    event: 'snapshot_fetched',
    noteId: noteIdResult.data,
    totalBytes: result.snapshotData.byteLength,
    sequenceNum: result.sequenceNum,
    latencyMs: Date.now() - startedAt
  })

  // The revision the client just merged, so the next batch pull can tell it this
  // baseline is still current and skip the download.
  return c.json({
    snapshot: safeBase64Encode(result.snapshotData),
    sequenceNum: result.sequenceNum,
    signerDeviceId: result.signerDeviceId,
    revision: result.revision
  })
}

const handleCrdtSnapshotBatchPull = async (c: Context<AppContext>): Promise<Response> => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const endpoint = getRequestPath(c)
  const startedAt = Date.now()
  const body: unknown = await c.req.json()
  const parsed = parseTransportRequest(CrdtSnapshotBatchPullRequestSchema, body, {
    transport: 'crdt',
    endpoint,
    label: 'CRDT snapshot batch pull request'
  })

  const result = await getSnapshotBatch(c.env.DB, c.env.STORAGE, userId, vaultId, parsed.noteIds)

  const snapshots: Record<
    string,
    {
      snapshot: string
      sequenceNum: number
      signerDeviceId: string
      revision: string
    } | null
  > = {}
  let totalBytes = 0
  for (const [noteId, entry] of Object.entries(result.snapshots)) {
    if (!entry) {
      snapshots[noteId] = null
      continue
    }
    totalBytes += entry.snapshotData.byteLength
    snapshots[noteId] = {
      snapshot: safeBase64Encode(entry.snapshotData),
      sequenceNum: entry.sequenceNum,
      signerDeviceId: entry.signerDeviceId,
      revision: entry.revision
    }
  }

  logCrdtTraffic({
    endpoint,
    event: 'snapshot_fetched',
    noteCount: Object.keys(snapshots).length,
    totalBytes,
    latencyMs: Date.now() - startedAt
  })

  return c.json({
    snapshots,
    ...(result.truncated ? { truncated: true } : {})
  })
}

const crdtSync = new Hono<AppContext>()

crdtSync.post('/updates', crdtPushRateLimit, handleCrdtUpdatePush)
crdtSync.post('/updates/push-batch', crdtPushRateLimit, handleCrdtUpdateBatchPush)
crdtSync.get('/updates', crdtPullRateLimit, handleCrdtUpdatePull)
crdtSync.post('/updates/batch', crdtBatchPullRateLimit, handleCrdtBatchPull)
crdtSync.get('/manifest', crdtManifestRateLimit, handleCrdtManifest)
crdtSync.post('/snapshot', crdtPushRateLimit, handleCrdtSnapshotPush)
crdtSync.post('/snapshot/batch', crdtPushRateLimit, handleCrdtSnapshotBatchPush)
crdtSync.post('/snapshots/batch', crdtBatchPullRateLimit, handleCrdtSnapshotBatchPull)
crdtSync.get('/snapshot/:noteId', crdtPullRateLimit, handleCrdtSnapshotPull)

sync.route('/crdt', crdtSync)
