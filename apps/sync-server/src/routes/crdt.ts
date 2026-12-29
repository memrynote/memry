import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  CRDT_MANIFEST_PAGE_LIMIT,
  CrdtSnapshotBaseRevisionSchema,
  CrdtSnapshotBatchPullRequestSchema,
  CrdtSnapshotCoversThroughSchema
} from '@memry/contracts/sync-api'
import { safeBase64Decode, safeBase64Encode } from '../lib/encoding'
import { AppError, ErrorCodes } from '../lib/errors'
import { createRateLimiter, deviceIdentifier } from '../middleware/rate-limit'
import { bootstrapRateLimitElevation } from '../services/bootstrap-session'
import { snapshotClaimsEnabled } from '../services/client-policies'
import { logCrdtTraffic, logSyncValidationFailure } from '../services/sync-telemetry'
import { waitUntilCaptured } from '../services/analytics'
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
import type { AppContext } from '../types'
import { broadcast } from './notifications'
import { getRequestPath, logQueryValidationFailure, parseTransportRequest } from './sync-validation'

const MAX_UPDATE_BYTES = 5 * 1024 * 1024 // 5MB per individual update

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
    broadcast(
      c,
      userId,
      {
        excludeDeviceId: deviceId,
        vaultId,
        type: 'crdt_updated',
        noteId: parsed.noteId,
        cursor
      },
      'crdt_update_broadcast_failed'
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
    broadcast(
      c,
      userId,
      {
        excludeDeviceId: deviceId,
        vaultId,
        messages: broadcastTargets.map((outcome) => ({
          type: 'crdt_updated',
          noteId: outcome.noteId,
          cursor: outcome.cursor
        }))
      },
      'crdt_update_broadcast_failed'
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
    c.env.PACK_QUEUE &&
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
  broadcast(
    c,
    userId,
    {
      excludeDeviceId: deviceId,
      vaultId,
      type: 'crdt_updated',
      noteId: parsed.noteId,
      cursor: result.cursor
    },
    'crdt_snapshot_broadcast_failed'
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
      c.env.PACK_QUEUE &&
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
    broadcast(
      c,
      userId,
      {
        excludeDeviceId: deviceId,
        vaultId,
        messages: accepted.map((outcome) => ({
          type: 'crdt_updated',
          noteId: outcome.noteId,
          ...(outcome.cursor !== undefined ? { cursor: outcome.cursor } : {})
        }))
      },
      'crdt_snapshot_broadcast_failed'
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

export const crdtSync = new Hono<AppContext>()

crdtSync.post('/updates', crdtPushRateLimit, handleCrdtUpdatePush)
crdtSync.post('/updates/push-batch', crdtPushRateLimit, handleCrdtUpdateBatchPush)
crdtSync.get('/updates', crdtPullRateLimit, handleCrdtUpdatePull)
crdtSync.post('/updates/batch', crdtBatchPullRateLimit, handleCrdtBatchPull)
crdtSync.get('/manifest', crdtManifestRateLimit, handleCrdtManifest)
crdtSync.post('/snapshot', crdtPushRateLimit, handleCrdtSnapshotPush)
crdtSync.post('/snapshot/batch', crdtPushRateLimit, handleCrdtSnapshotBatchPush)
crdtSync.post('/snapshots/batch', crdtBatchPullRateLimit, handleCrdtSnapshotBatchPull)
crdtSync.get('/snapshot/:noteId', crdtPullRateLimit, handleCrdtSnapshotPull)
