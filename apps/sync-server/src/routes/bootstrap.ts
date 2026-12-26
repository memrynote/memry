import { Hono } from 'hono'

import { BOOTSTRAP_TOKEN_HEADER } from '@memry/contracts/bootstrap-api'
import { AppError, ErrorCodes } from '../lib/errors'
import { authMiddleware } from '../middleware/auth'
import { clientGateMiddleware } from '../middleware/client-gate'
import { paidSyncMiddleware } from '../middleware/paid-sync'
import { syncTypesMiddleware } from '../middleware/sync-types'
import { createRateLimiter, deviceIdentifier } from '../middleware/rate-limit'
import {
  closeBootstrapSession,
  openBootstrapSession,
  renewBootstrapSession
} from '../services/bootstrap-session'
import { waitUntilCaptured } from '../services/analytics'
import { reportBootstrapCoverage } from '../services/pack-coverage'
import { listPacks, MAX_PACK_PAGE_LIMIT } from '../services/pack-list'
import {
  buildManifestResponse,
  MAX_MANIFEST_PAGE_LIMIT,
  prepareManifestStatement,
  type ManifestRow
} from '../services/sync'
import { resolveR2PresignConfig } from '../services/r2-presign'
import type { AppContext } from '../types'

/**
 * Bootstrap session endpoints (#1837).
 *
 * Mounted on `/sync/bootstrap` as its own router (paths below are relative to
 * that prefix) because these routes must carry their own middleware stack
 * (Hono's `use('*')` inside one router does not leak into another) and because
 * they sit behind the same paid-sync gate as everything else in the vault pull
 * path.
 *
 * Compat: old servers never mount these routes (404); new clients treat any
 * open failure as "no bootstrap" and fall back silently to steady-state
 * pacing. Nothing about an existing route changes.
 */

export const bootstrap = new Hono<AppContext>()

bootstrap.use('*', authMiddleware)
bootstrap.use('*', clientGateMiddleware)
bootstrap.use('*', paidSyncMiddleware)
bootstrap.use('*', syncTypesMiddleware)

// Open/renew/close are once-per-run operations, not hot-path traffic — the
// elevation itself lives on the regular sync buckets. Device-keyed like the
// CRDT buckets, since eligibility is per device.
const bootstrapSessionLimit = createRateLimiter({
  keyPrefix: 'bootstrap_session',
  maxRequests: 30,
  windowSeconds: 60,
  identifier: deviceIdentifier
})

/** First keyset page of chunk hashes handed to the client for batch presigning. */
const CHUNK_HASH_PAGE_LIMIT = 512

const requireSecret = (secret: string | undefined): string => {
  if (!secret) {
    // Typed, permanent signal — mirrors STORAGE_PRESIGN_UNAVAILABLE. Clients
    // treat this (and any failure) as "bootstrap not available here".
    throw new AppError(
      ErrorCodes.BOOTSTRAP_UNAVAILABLE,
      'Bootstrap sessions are not configured on this deployment',
      501
    )
  }
  return secret
}

const readSessionToken = (token: string | undefined): string => {
  if (!token) {
    throw new AppError(
      ErrorCodes.BOOTSTRAP_SESSION_INVALID,
      `Missing ${BOOTSTRAP_TOKEN_HEADER} header`,
      401
    )
  }
  return token
}

/** The authenticated caller context every ledger mutation must match. */
const requestIdentity = (c: {
  get: (key: 'userId' | 'deviceId' | 'vaultId') => string | undefined
}) => ({
  userId: c.get('userId')!,
  deviceId: c.get('deviceId')!,
  vaultId: c.get('vaultId')!
})

bootstrap.post('/', bootstrapSessionLimit, async (c) => {
  const userId = c.get('userId')!
  const deviceId = c.get('deviceId')!
  const vaultId = c.get('vaultId')!
  const secret = requireSecret(c.env.BOOTSTRAP_SESSION_HMAC_KEY)

  const { session, token } = await openBootstrapSession(c.env.DB, secret, {
    userId,
    deviceId,
    vaultId
  })

  const presignConfig = resolveR2PresignConfig(c.env)
  const manifestPrep = prepareManifestStatement(
    c.env.DB,
    userId,
    vaultId,
    c.get('syncSubscription')!.recordTypes,
    { cursor: 0, limit: MAX_MANIFEST_PAGE_LIMIT }
  )

  // Batch the independent first-page reads (manifest, tail cursor, optional
  // chunk hash overview) into one D1 round trip, running concurrently with
  // listPacks' own batch.
  const readStatements: D1PreparedStatement[] = []
  let manifestIndex = -1
  if (manifestPrep) {
    manifestIndex = readStatements.length
    readStatements.push(manifestPrep.statement)
  }

  const tailIndex = readStatements.length
  readStatements.push(
    c.env.DB.prepare(
      'SELECT MAX(server_cursor) AS max_cursor FROM sync_items WHERE user_id = ? AND vault_id = ?'
    ).bind(userId, vaultId)
  )

  // Attachment chunks overview: hash page only — URLs come from the existing
  // presign-batch endpoint (≤1024 per call), which keeps THIS response bounded
  // no matter how attachment-heavy the vault is. Absent entirely on
  // deployments without R2 presign credentials (#1836 graceful degradation).
  //
  // RESERVED-for-future: this is the FIRST keyset page
  // only. No continuation endpoint ships in #1837, so a vault with more than
  // CHUNK_HASH_PAGE_LIMIT chunks gets an informational overview whose
  // `nextChunkCursor` names where continuation WILL start once the pack
  // pipeline (#1840) consumes chunk hashes and brings real pagination.
  let chunksIndex = -1
  if (presignConfig) {
    chunksIndex = readStatements.length
    readStatements.push(
      c.env.DB.prepare(
        `SELECT hash FROM blob_chunks WHERE user_id = ? AND vault_id = ? AND hash > ?
         ORDER BY hash LIMIT ?`
      ).bind(userId, vaultId, '', CHUNK_HASH_PAGE_LIMIT + 1)
    )
  }

  type BootstrapReadRow = ManifestRow | { max_cursor: number | null } | { hash: string }

  const [readResults, packPage] = await Promise.all([
    c.env.DB.batch<BootstrapReadRow>(readStatements),
    // The first page of GET /sync/packs with its coverage statement, one D1
    // batch (protocol 08 §8.9-8.10), so a client starts without a listing request.
    listPacks(
      c.env.DB,
      userId,
      vaultId,
      { limit: MAX_PACK_PAGE_LIMIT, coverageDisabled: c.env.PACK_COVERAGE_DISABLED },
      presignConfig
    )
  ])

  const manifest =
    manifestPrep && manifestIndex >= 0
      ? buildManifestResponse(
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- manifestIndex selects ManifestRow
          (readResults[manifestIndex]?.results ?? []) as ManifestRow[],
          manifestPrep.effectiveLimit
        )
      : { items: [], serverTime: Math.floor(Date.now() / 1000) }

  const rawTailRow = readResults[tailIndex]?.results?.[0]
  const tailCursor =
    rawTailRow && 'max_cursor' in rawTailRow && typeof rawTailRow.max_cursor === 'number'
      ? rawTailRow.max_cursor
      : 0

  let attachments: { chunkHashes: string[]; nextChunkCursor?: string } | undefined
  if (chunksIndex >= 0) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- chunksIndex selects hash rows
    const rows = (readResults[chunksIndex]?.results ?? []) as { hash: string }[]
    const hasMore = rows.length > CHUNK_HASH_PAGE_LIMIT
    const pageRows = hasMore ? rows.slice(0, CHUNK_HASH_PAGE_LIMIT) : rows
    attachments = {
      chunkHashes: pageRows.map((row) => row.hash),
      ...(hasMore && pageRows.length > 0
        ? { nextChunkCursor: pageRows[pageRows.length - 1].hash }
        : {})
    }
  }
  // After the response: the per-bootstrap coverage log line, and compaction
  // for each kind a build can extend, at most once per window (#5230).
  waitUntilCaptured(c, reportBootstrapCoverage(c.env, { userId, vaultId }), {
    source: 'PackCoverage',
    action: 'bootstrap_coverage_failed'
  })

  return c.json({
    session: {
      token,
      expiresAt: session.expiresAt,
      ttlSeconds: session.expiresAt - Math.floor(Date.now() / 1000)
    },
    manifest,
    tailCursor,
    ...(attachments ? { attachments } : {}),
    packs: packPage.packs,
    ...(packPage.nextCursor ? { packsNextCursor: packPage.nextCursor } : {}),
    coverage: packPage.coverage ?? []
  })
})

bootstrap.post('/renew', bootstrapSessionLimit, async (c) => {
  const secret = requireSecret(c.env.BOOTSTRAP_SESSION_HMAC_KEY)
  // Identity-bound: the authenticated caller must be the session's own
  // user/device/vault — a stolen token replayed elsewhere is refused (403).
  const { session, token } = await renewBootstrapSession(
    c.env.DB,
    secret,
    readSessionToken(c.req.header(BOOTSTRAP_TOKEN_HEADER)),
    requestIdentity(c)
  )
  return c.json({
    session: {
      token,
      expiresAt: session.expiresAt,
      ttlSeconds: session.expiresAt - Math.floor(Date.now() / 1000)
    }
  })
})

bootstrap.post('/close', bootstrapSessionLimit, async (c) => {
  const secret = requireSecret(c.env.BOOTSTRAP_SESSION_HMAC_KEY)
  await closeBootstrapSession(
    c.env.DB,
    secret,
    readSessionToken(c.req.header(BOOTSTRAP_TOKEN_HEADER)),
    requestIdentity(c)
  )
  return c.json({ success: true })
})
