import { Hono, type Context } from 'hono'

import { AppError, ErrorCodes } from '../lib/errors'
import { createLogger } from '../lib/logger'
import { authMiddleware } from '../middleware/auth'
import { clientGateMiddleware } from '../middleware/client-gate'
import { paidSyncMiddleware } from '../middleware/paid-sync'
import { createRateLimiter } from '../middleware/rate-limit'
import { bootstrapRateLimitElevation } from '../services/bootstrap-session'
import {
  deleteBlob,
  generateAttachmentChunkKey,
  generateAttachmentManifestKey,
  generateBlobKey,
  getBlob,
  putBlob,
  verifiedPrivateManifest
} from '../services/blob'
import { cleanupExpiredUploadSessions } from '../services/cleanup'
import { chunkHeldSql, holdChunks, publishedRefsSql, releaseHolds } from '../services/chunk-holds'
import { assertFileSizeAllowed } from '../services/entitlements'
import {
  parsePresignedChunkHashes,
  reclaimUnusedPresignedChunks
} from '../services/presigned-chunk-reclaim'
import { adjustStorageUsed, reserveStorage } from '../services/quota'
import {
  collectReleasableSessionChunkKeys,
  deleteReleasableSessionChunkObjects
} from '../services/upload-chunk-release'
import {
  DEFAULT_PRESIGN_TTL_SECONDS,
  assertPresignKeyInVault,
  presignR2Url,
  resolveR2PresignConfig
} from '../services/r2-presign'
import {
  MAX_CHUNK_CRYPTO_OVERHEAD,
  expectedEncryptedTotal,
  getUploadedByteTotal,
  readUploadedChunks,
  type UploadedChunkEntry
} from '../services/upload-size'
import {
  AttachmentManifestBatchRequestSchema,
  ChunkHoldReleaseRequestSchema,
  ChunkHoldRequestSchema,
  DereferenceRequestSchema,
  DirectChunkEntrySchema,
  PresignBatchRequestSchema,
  UploadInitRequestSchema,
  type DirectChunkEntry
} from '@memry/contracts/blob-api'
import { SelfHostedUploadInitRequestSchema } from '@memry/contracts/self-hosted'
import { isStandalone, MAX_FILE_BYTES } from '../standalone/access'
import type { AppContext } from '../types'

const logger = createLogger('BlobRoutes')

/**
 * Refunds a storage reservation after a failed write.
 *
 * The refund is itself a D1 write, so during a D1 outage it fails too. It must
 * never replace the error that actually caused the write to fail: that turns a
 * typed, handled error into an unhandled one and hides the real cause. A failed
 * refund leaves the reservation charged to the user until reconciliation.
 */
const refundReservation = async (
  db: D1Database,
  userId: string,
  reservedBytes: number,
  context: Record<string, unknown>
): Promise<void> => {
  if (reservedBytes <= 0) return
  try {
    await adjustStorageUsed(db, userId, -reservedBytes)
  } catch (refundError) {
    logger.error('storage refund failed', {
      ...context,
      reservedBytes,
      error: refundError instanceof Error ? refundError.message : String(refundError)
    })
  }
}

export const blob = new Hono<AppContext>()

blob.use('*', authMiddleware)
blob.use('*', clientGateMiddleware)
blob.use('*', paidSyncMiddleware)

const UPLOAD_SESSION_TTL = 24 * 60 * 60
// D1 caps bound parameters per statement at 100; 90 leaves headroom for
// fixed WHERE/scope binds across batched IN(...) statements.
const D1_BIND_BATCH = 90
// SQLite caps arguments to a single SQL function (`SQLITE_MAX_FUNCTION_ARG`,
// 100–127 depending on build). Each `json_insert` append adds 2 args (`'$[#]',
// json(?)`), so 40 entries keeps each call at 81 args and 43 bound parameters.
const D1_JSON_INSERT_BATCH = 40
// Bounded parallel R2 head window during direct-upload reconciliation.
const DIRECT_CHUNK_HEAD_CONCURRENCY = 25

const checkFileSizeAllowed = async (
  c: Context<AppContext>,
  userId: string,
  fileSizeBytes: number
): Promise<void> => {
  const access = c.get('syncEntitlement')
  if (access) return assertFileSizeAllowed(c.env.DB, userId, fileSizeBytes, access)
  await assertFileSizeAllowed(c.env.DB, userId, fileSizeBytes)
}

const blobUploadLimit = createRateLimiter({
  keyPrefix: 'blob_upload',
  maxRequests: 50,
  windowSeconds: 60
})

// 600/min (was 200): a bootstrap of an attachment-heavy vault downloads one GET
// per chunk plus manifest reads, and the #1829 download queue paces itself
// against THIS bucket — the ceiling is the throughput knob, and 200/min made a
// 200-chunk vault take a full minute per device pair sharing the per-user
// bucket. 600 matches the crdt_pull ceiling and is still trivial load per
// request (one indexed D1 row + one R2 read). Only the number may change here:
// the key prefix and 60s window are a contract with the client's pacing.
const blobDownloadBucket = {
  keyPrefix: 'blob_download',
  maxRequests: 600,
  windowSeconds: 60,
  // P1.2 (#1837): attachment-heavy bootstraps ride the same elevation seam.
  // The client pacer multiplies its own 150/min by the granted factor, so the
  // widened ceiling stays a safety margin rather than the shaping force.
  getElevatedLimits: bootstrapRateLimitElevation
}
const blobDownloadLimit = createRateLimiter(blobDownloadBucket)

/**
 * `blob_download` charged one token per requested id: a manifest batch does
 * the R2 reads of that many single manifest GETs (#5329). A body that is not
 * JSON or fails the schema costs one token and answers 400.
 */
const manifestBatchLimit = createRateLimiter({
  ...blobDownloadBucket,
  cost: async (c) => {
    const parsed = AttachmentManifestBatchRequestSchema.safeParse(
      await c.req.json().catch(() => null)
    )
    return parsed.success ? new Set(parsed.data.attachmentIds).size : 1
  }
})

// 300/min (was 100): chunks are ~1MB, so 100/min capped uploads at ~100MB/min
// per user — a single large file saturated the bucket for everything else.
// Each request is one R2 put plus one D1 upsert, so 300/min is still cheap
// server-side while allowing ~3 concurrent large-file uploads. Same contract
// note as blob_download: only the numeric ceiling may change.
const chunkUploadLimit = createRateLimiter({
  keyPrefix: 'chunk_upload',
  maxRequests: 300,
  windowSeconds: 60
})

const uploadSessionLimit = createRateLimiter({
  keyPrefix: 'upload_session',
  maxRequests: 20,
  windowSeconds: 60
})

const dereferenceLimit = createRateLimiter({
  keyPrefix: 'dereference',
  maxRequests: 20,
  windowSeconds: 60
})

// #3022: desktop holds a canvas's images before each canvas push, so this
// follows the push rate rather than the rarer dereference.
const chunkHoldLimit = createRateLimiter({
  keyPrefix: 'chunk_hold',
  maxRequests: 120,
  windowSeconds: 60
})

// 120/min, additive (#1836): presigning is pure CPU (one HMAC chain per URL)
// plus one indexed D1 read per hash — cheap per request — but every issued URL
// unlocks a direct R2 transfer that bypasses the proxied blob buckets above, so
// issuance stays an order of magnitude under the chunk ceilings it serves. One
// batch arms up to a full manifest's chunks; a bootstrap re-issues at most once
// per TTL window.
const presignLimit = createRateLimiter({
  keyPrefix: 'blob_presign',
  maxRequests: 120,
  windowSeconds: 60
})

// ============================================================================
// Simple Blob Operations
// ============================================================================

// There is deliberately no PUT here. The old simple-blob PUT advertised a 500MB
// ceiling that was unreachable — the body-limit middleware (index.ts) caps blob
// routes at 10MB, so the route's own size check could never fire — and no
// client, current or historical, has ever called it (all attachment uploads go
// through the chunked /attachments/upload sessions below). Removed rather than
// fixed; GET/DELETE stay because item blobs written server-side remain
// addressable.

blob.get('/blob/:blob_key', blobDownloadLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const blobKey = c.req.param('blob_key')
  const key = generateBlobKey(userId, blobKey, vaultId)

  const rangeHeader = c.req.header('Range')

  if (rangeHeader) {
    const obj = await c.env.STORAGE.get(key, { range: parseRange(rangeHeader) })
    if (!obj) {
      throw new AppError(ErrorCodes.STORAGE_BLOB_NOT_FOUND, 'Blob not found', 404)
    }
    assertBlobOwner(key, userId)

    const headers = new Headers()
    headers.set('Content-Type', 'application/octet-stream')
    headers.set('Accept-Ranges', 'bytes')
    obj.writeHttpMetadata(headers)

    const body = obj
    const total = obj.size
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
    const range = obj.range as R2Range & { offset?: number; length?: number }
    const start = range.offset ?? 0
    const end = start + (range.length ?? total) - 1

    headers.set('Content-Range', `bytes ${start}-${end}/${total}`)
    headers.set('Content-Length', String(end - start + 1))

    return new Response(body.body, { status: 206, headers })
  }

  const obj = await getBlob(c.env.STORAGE, key, userId)
  if (!obj) {
    throw new AppError(ErrorCodes.STORAGE_BLOB_NOT_FOUND, 'Blob not found', 404)
  }

  const headers = new Headers()
  headers.set('Content-Type', 'application/octet-stream')
  headers.set('Accept-Ranges', 'bytes')
  headers.set('Content-Length', String(obj.size))
  obj.writeHttpMetadata(headers)

  return new Response(obj.body, { status: 200, headers })
})

blob.delete('/blob/:blob_key', blobUploadLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const blobKey = c.req.param('blob_key')
  const key = generateBlobKey(userId, blobKey, vaultId)

  const existing = await c.env.STORAGE.head(key)
  if (!existing) {
    throw new AppError(ErrorCodes.STORAGE_BLOB_NOT_FOUND, 'Blob not found', 404)
  }
  assertBlobOwner(key, userId)

  const size = existing.size
  await deleteBlob(c.env.STORAGE, key, userId)
  await adjustStorageUsed(c.env.DB, userId, -size)

  return new Response(null, { status: 204 })
})

// ============================================================================
// Chunked Upload Sessions
// ============================================================================

blob.post('/attachments/upload/initiate', uploadSessionLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!

  const body: unknown = await c.req.json()
  const standalone = isStandalone(c.env.DB)
  const schema = standalone ? SelfHostedUploadInitRequestSchema : UploadInitRequestSchema
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `Invalid upload init: ${parsed.error.issues[0]?.message ?? 'validation failed'}`,
      400
    )
  }

  const { attachmentId, filename, totalSize, chunkCount, encryptedSize, chunkHashes } = parsed.data

  if (totalSize > MAX_FILE_BYTES && !standalone) {
    throw new AppError(
      ErrorCodes.VALIDATION_BODY_TOO_LARGE,
      `File exceeds ${MAX_FILE_BYTES} byte limit`,
      413
    )
  }

  // encryptedSize drives storage quota, so never trust it blindly: it must be at
  // least the plaintext and no larger than the plaintext plus per-chunk overhead.
  if (
    encryptedSize !== undefined &&
    (encryptedSize < totalSize ||
      encryptedSize > totalSize + MAX_CHUNK_CRYPTO_OVERHEAD * chunkCount)
  ) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      'encryptedSize is not plausible for the declared totalSize and chunkCount',
      400
    )
  }

  // Plan file-size limits apply to the plaintext the user picked; encryption
  // overhead must not eat into their limit. Storage is reserved on ciphertext.
  await checkFileSizeAllowed(c, userId, totalSize)

  const expectedEncrypted = expectedEncryptedTotal(totalSize, chunkCount, encryptedSize ?? null)
  // No Worker cron on a private volume. Reclaim expired work before testing capacity.
  if (standalone) await cleanupExpiredUploadSessions(c.env.DB, c.env.STORAGE)
  await reserveStorage(c.env.DB, userId, expectedEncrypted)

  // Direct-to-R2 opt-in (#1836): the client finished encrypting BEFORE
  // initiating, so it already knows every ciphertext hash and can be handed
  // presigned PUTs here. Additive + graceful: clients that omit chunkHashes
  // (and deployments without the R2 secrets) get exactly the legacy response
  // shape — no chunkUrls key at all.
  let chunkUrls: Record<string, string> | null = null
  // Persisted alongside the session: an armed URL writes bytes the Worker never
  // sees, so without this record an abandoned session leaves those objects
  // invisible to every reclaim path (see migrations/0008).
  let presignedChunks: string | null = null
  if (chunkHashes && chunkHashes.length > 0) {
    if (chunkHashes.length !== chunkCount || new Set(chunkHashes).size !== chunkHashes.length) {
      await refundReservation(c.env.DB, userId, expectedEncrypted, {
        operation: 'uploadInitiate',
        userId
      })
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'chunkHashes must match chunkCount without duplicates',
        400
      )
    }
    const presignConfig = standalone ? null : resolveR2PresignConfig(c.env)
    if (presignConfig) {
      const presignNow = new Date()
      const keyedHashes = chunkHashes.map((hash) => {
        // Keys derive from the caller's own scope; the assertion is defense in
        // depth on the exact bytes that go into a signed URL.
        const chunkKey = generateAttachmentChunkKey(userId, vaultId, hash)
        assertPresignKeyInVault(chunkKey, userId, vaultId)
        return [hash, chunkKey] as const
      })
      chunkUrls = Object.fromEntries(
        await Promise.all(
          keyedHashes.map(
            async ([hash, chunkKey]) =>
              [
                hash,
                await presignR2Url(presignConfig, {
                  method: 'PUT',
                  key: chunkKey,
                  now: presignNow
                })
              ] as const
          )
        )
      )
    }
    // The same ordered hash list also lets a private host verify each proxied PUT
    // after a restart and reclaim an object if it crashed before registration.
    if (presignConfig || standalone) presignedChunks = JSON.stringify(chunkHashes)
    // No credentials → fall through silently: the session is still valid, the
    // client sees no chunkUrls and uploads through the proxied path.
  }

  const now = Math.floor(Date.now() / 1000)
  const sessionId = crypto.randomUUID()
  const expiresAt = now + UPLOAD_SESSION_TTL

  try {
    await c.env.DB.prepare(
      `INSERT INTO upload_sessions (id, user_id, vault_id, attachment_id, filename, total_size, chunk_count, encrypted_size, uploaded_chunks, presigned_chunks, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)`
    )
      .bind(
        sessionId,
        userId,
        vaultId,
        attachmentId,
        filename,
        totalSize,
        chunkCount,
        expectedEncrypted,
        presignedChunks,
        expiresAt,
        now
      )
      .run()
  } catch (error) {
    // main's refundReservation (swallows a failed refund so it never masks the
    // real error) with #740's corrected amount: refund exactly what initiate
    // reserved — the encrypted total, not the plaintext totalSize.
    await refundReservation(c.env.DB, userId, expectedEncrypted, {
      operation: 'uploadInitiate',
      userId,
      sessionId
    })
    throw error
  }

  return c.json(
    chunkUrls
      ? {
          sessionId,
          expiresAt,
          chunkUrls,
          urlExpiresAt: Math.floor(Date.now() / 1000) + DEFAULT_PRESIGN_TTL_SECONDS
        }
      : { sessionId, expiresAt },
    201
  )
})

blob.put('/attachments/upload/:session_id/chunk/:chunk_index', chunkUploadLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const sessionId = c.req.param('session_id')
  const chunkIndex = parseInt(c.req.param('chunk_index'), 10)

  if (isNaN(chunkIndex) || chunkIndex < 0) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid chunk_index', 400)
  }

  const session = await getUploadSession(c.env.DB, sessionId, userId, vaultId)

  if (chunkIndex >= session.chunk_count) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `chunk_index ${chunkIndex} exceeds chunk_count ${session.chunk_count}`,
      400
    )
  }

  const uploadedChunks = readSessionChunksOrThrow(session, 'uploadChunk')
  if (uploadedChunks.some((chunk) => chunk.i === chunkIndex)) {
    throw new AppError(ErrorCodes.UPLOAD_CHUNK_CONFLICT, 'Chunk already uploaded', 409)
  }

  const chunkData = await c.req.arrayBuffer()
  const uploadedBytes = getUploadedByteTotal(uploadedChunks)
  // Chunks arrive encrypted, so compare against the encrypted total, not total_size.
  const expectedEncrypted = expectedEncryptedTotal(
    session.total_size,
    session.chunk_count,
    session.encrypted_size
  )
  if (uploadedBytes === null || uploadedBytes + chunkData.byteLength > expectedEncrypted) {
    throw new AppError(
      ErrorCodes.STORAGE_FILE_TOO_LARGE,
      'Uploaded chunks exceed declared file size',
      413
    )
  }

  const chunkHash = await sha256Hex(chunkData)
  const standalone = isStandalone(c.env.DB)
  if (
    standalone &&
    session.presigned_chunks !== null &&
    parsePresignedChunkHashes(session.presigned_chunks)[chunkIndex] !== chunkHash
  ) {
    throw new AppError(ErrorCodes.STORAGE_HASH_MISMATCH, 'Chunk digest mismatch', 400)
  }
  if (standalone && uploadedChunks.some((entry) => entry.h === chunkHash)) {
    throw new AppError(ErrorCodes.UPLOAD_CHUNK_CONFLICT, 'Duplicate ciphertext chunk', 409)
  }

  const chunkR2Key = generateAttachmentChunkKey(userId, vaultId, chunkHash)

  // No dedup lookup: the hash is of the ENCRYPTED chunk, and every encryption
  // uses a fresh random nonce, so the same plaintext never reproduces a hash —
  // a pre-flight SELECT was a guaranteed-miss D1 round trip on every chunk.
  // The write must still be an upsert, not a plain INSERT: blob_chunks has
  // UNIQUE (user_id, vault_id, hash), and a client retrying the SAME encrypted
  // bytes (chunk landed but the session append below failed mid-request) would
  // otherwise 500 on the constraint. On that rare conflict the ref_count
  // increment and the idempotent R2 overwrite of the identical bytes reproduce
  // exactly what the old lookup-then-branch path did.
  await putBlob(c.env.STORAGE, chunkR2Key, chunkData, userId)

  const now = Math.floor(Date.now() / 1000)
  const register = c.env.DB.prepare(
    `INSERT INTO blob_chunks (id, hash, user_id, vault_id, r2_key, size_bytes, ref_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT (user_id, vault_id, hash) DO UPDATE SET ref_count = ref_count + 1`
  ).bind(crypto.randomUUID(), chunkHash, userId, vaultId, chunkR2Key, chunkData.byteLength, now)

  // Append atomically in one statement. Clients upload up to MAX_CONCURRENT_CHUNKS
  // chunks in parallel, so a read-modify-write of the whole array here loses
  // entries: each request writes back the snapshot it read, and the last writer
  // wins. The dropped index then fails `complete` with 400 "Missing chunks".
  // `json_insert(x, '$[#]', ...)` appends without re-sending the array we read.
  const append = c.env.DB.prepare(
    `UPDATE upload_sessions
       SET uploaded_chunks = json_insert(uploaded_chunks, '$[#]', json(?))
     WHERE id = ? AND user_id = ? AND vault_id = ?`
  ).bind(
    JSON.stringify({ i: chunkIndex, h: chunkHash, b: chunkData.byteLength }),
    sessionId,
    userId,
    vaultId
  )
  if (standalone) {
    // A crash must not leave a ref that a resumed PUT will increment again.
    await c.env.DB.batch([register, append])
  } else {
    await register.run()
    await append.run()
  }
  uploadedChunks.push({ i: chunkIndex, h: chunkHash, b: chunkData.byteLength })

  return c.json({
    success: true,
    uploadedChunks: uploadedChunks.length
  })
})

blob.post('/attachments/upload/:session_id/complete', chunkUploadLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const sessionId = c.req.param('session_id')

  const session = await getUploadSession(c.env.DB, sessionId, userId, vaultId)

  // One body read feeds both consumers below: the additive directChunks report
  // (#1836) and the encryptedManifest commit. Parsing is additive — an old
  // client sends no directChunks key and takes exactly the legacy path.
  // Additive direct-to-R2 reporting: chunks PUT straight to R2 with presigned
  // URLs never transited the Worker, so nothing appended them to
  // uploaded_chunks yet. They are reconciled here — head-verified against R2 so
  // quota credits only bytes that actually exist — then merged into the session
  // state, after which the legacy completeness/byte-total logic runs unchanged.
  const body: unknown = await c.req.json()
  const standalone = isStandalone(c.env.DB)
  let directChunks: DirectChunkEntry[] | null = null
  if (body && typeof body === 'object' && 'directChunks' in body) {
    if (standalone) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Use proxied chunks', 400)
    }
    const parsed = DirectChunkEntrySchema.array().safeParse(body.directChunks)
    if (!parsed.success) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `Invalid directChunks: ${parsed.error.issues[0]?.message ?? 'validation failed'}`,
        400
      )
    }
    directChunks = parsed.data
  }

  const uploadedEntries = readSessionChunksOrThrow(session, 'uploadComplete')
  if (directChunks && directChunks.length > 0) {
    await reconcileDirectChunks(
      c.env,
      userId,
      vaultId,
      sessionId,
      session,
      uploadedEntries,
      directChunks
    )
  }
  const missing = await verifySessionChunks(c, session, uploadedEntries)

  if (missing.length > 0) {
    return c.json(
      {
        error: 'Missing chunks',
        missing_chunks: missing
      },
      400
    )
  }

  // Plan file-size limit stays on the plaintext size.
  await checkFileSizeAllowed(c, userId, session.total_size)
  let manifestKey: string | null = null
  let manifestBytes: Uint8Array | null = null
  let manifestDeltaBytes = 0

  if (body && typeof body === 'object' && 'encryptedManifest' in body) {
    manifestKey = generateAttachmentManifestKey(userId, session.attachment_id, vaultId)
    manifestBytes = standalone
      ? await verifiedPrivateManifest(c.env.DB, userId, body)
      : new TextEncoder().encode(JSON.stringify(body))
    await checkFileSizeAllowed(c, userId, manifestBytes.byteLength)
    const existingManifest = await c.env.STORAGE.head(manifestKey)
    manifestDeltaBytes = manifestBytes.byteLength - (existingManifest?.size ?? 0)
  }

  if (manifestDeltaBytes > 0) {
    await reserveStorage(c.env.DB, userId, manifestDeltaBytes)
  }

  if (manifestKey && manifestBytes) {
    try {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
      await putBlob(c.env.STORAGE, manifestKey, manifestBytes.buffer as ArrayBuffer, userId)
    } catch (error) {
      await refundReservation(c.env.DB, userId, manifestDeltaBytes, {
        operation: 'uploadComplete',
        userId,
        key: manifestKey
      })
      throw error
    }
  }

  if (manifestDeltaBytes < 0) {
    await adjustStorageUsed(c.env.DB, userId, manifestDeltaBytes)
  }

  // Mobile sends the manifest in a separate PUT. Keep the private session
  // until that write so the host can still check its chunks before publication.
  if (!standalone || manifestKey) await closeUpload(c, session)

  return c.json({
    attachment_id: session.attachment_id,
    manifest_key: generateAttachmentManifestKey(userId, session.attachment_id, vaultId),
    size: session.total_size
  })
})

blob.get('/attachments/upload/:session_id', uploadSessionLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const sessionId = c.req.param('session_id')

  const session = await getUploadSession(c.env.DB, sessionId, userId, vaultId)

  const entries = readSessionChunksOrThrow(session, 'uploadStatus')
  return c.json({
    sessionId: session.id,
    attachmentId: session.attachment_id,
    totalSize: session.total_size,
    chunkCount: session.chunk_count,
    uploadedChunks: entries.map((e) => e.i),
    expiresAt: session.expires_at
  })
})

blob.delete('/attachments/upload/:session_id', uploadSessionLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const sessionId = c.req.param('session_id')
  const now = Math.floor(Date.now() / 1000)

  // Atomically claim and delete an active session in one D1 round trip so a
  // concurrent double-abort cannot double-decrement shared chunks or
  // double-refund quota. Missing/expired sessions fall through to
  // getUploadSession to return the exact 404/410 error.
  const session = await c.env.DB.prepare(
    `DELETE FROM upload_sessions
     WHERE id = ? AND user_id = ? AND vault_id = ? AND expires_at >= ?
     RETURNING *`
  )
    .bind(sessionId, userId, vaultId, now)
    .first<UploadSessionRow>()

  if (!session) {
    await getUploadSession(c.env.DB, sessionId, userId, vaultId)
    return new Response(null, { status: 204 })
  }

  // Abort RELEASES storage, so unlike the upload paths it must never be blocked
  // by a corrupt column: refusing here would strand the reservation refunded
  // below and leave the user paying for an upload they cancelled, with no way
  // to clear it. Degrade to "no chunks" and still refund. The skipped
  // ref_count decrements leave those blob_chunks rows charged until the vault
  // is deleted — a bounded residue, and far better than a session that can
  // never be aborted.
  const abortRead = readUploadedChunks(session.uploaded_chunks)
  if (!abortRead.ok) {
    logger.error('upload session uploaded_chunks is corrupt; aborting without chunk cleanup', {
      operation: 'uploadAbort',
      sessionId: session.id,
      userId,
      vaultId,
      reason: abortRead.reason
    })
  }
  const sessionHashes = new Set(abortRead.entries.map((e) => e.h))

  // Abort erases the row immediately, so it has to reclaim what the expiry
  // sweep otherwise would: armed presigned keys the client never registered.
  // Runs before chunk release below, while blob_chunks still holds a row for
  // every registered hash.
  await reclaimUnusedPresignedChunks(c.env.DB, c.env.STORAGE, session)

  const doomedKeys = await collectReleasableSessionChunkKeys(
    c.env.DB,
    userId,
    vaultId,
    sessionHashes
  )

  // Refund exactly what initiate reserved — never re-derive it. `encrypted_size`
  // records the reservation; a NULL means the row was written by the old server,
  // which reserved the plaintext total_size. Migration 0002 deliberately does NOT
  // backfill, so those rows stay NULL permanently (and the old worker can still open
  // fresh NULL rows during the migrate-then-deploy window). The `?? total_size`
  // fallback is load-bearing — do not remove it, and do not add a backfill: it would
  // false-413 the last chunk of every in-flight session (see migrations/0002).
  await Promise.all([
    adjustStorageUsed(c.env.DB, userId, -(session.encrypted_size ?? session.total_size)),
    deleteReleasableSessionChunkObjects(c.env.STORAGE, userId, vaultId, doomedKeys)
  ])

  return new Response(null, { status: 204 })
})

// Decrements ref_count for each hash by 1. Decrement-only, on purpose: unlike
// the cancel-session path above, this never eager-deletes R2 — the
// `cleanupOrphanedBlobChunks` cron reaps rows once ref_count <= 0.
//
// The decrement floors at zero, so a replayed request (a client that crashed
// after the server answered, or two devices freeing the same deleted item) is a
// no-op instead of driving the count negative (#3015). The decrement that takes
// a chunk to zero refunds its bytes: an upload charges `storage_used` for every
// chunk it stores, and the reaper does not refund, so without this a freed
// image kept counting against the plan's storage quota.
blob.post('/attachments/dereference', dereferenceLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!

  const body: unknown = await c.req.json()
  const parsed = DereferenceRequestSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `Invalid dereference: ${parsed.error.issues[0]?.message ?? 'validation failed'}`,
      400
    )
  }

  const uniqueHashes = [...new Set(parsed.data.chunkHashes)]
  const refs = publishedRefsSql(c.env.DB, 'blob_chunks')
  const statements: D1PreparedStatement[] = []
  for (let i = 0; i < uniqueHashes.length; i += D1_BIND_BATCH) {
    const slice = uniqueHashes.slice(i, i + D1_BIND_BATCH)
    const placeholders = slice.map(() => '?').join(', ')
    // A held chunk keeps its bytes charged; the release of its last hold refunds them.
    statements.push(
      c.env.DB.prepare(
        `UPDATE blob_chunks SET ref_count = ref_count - 1
         WHERE user_id = ? AND vault_id = ? AND hash IN (${placeholders}) AND ${refs} > 0
         RETURNING ${refs} AS ref_count, size_bytes, ${chunkHeldSql('blob_chunks')} AS held`
      ).bind(userId, vaultId, ...slice)
    )
  }

  const results = await c.env.DB.batch<{
    ref_count: number
    size_bytes: number
    held?: number
  }>(statements)

  let dereferenced = 0
  let refundBytes = 0
  for (const result of results) {
    for (const row of result.results) {
      dereferenced++
      if (row.ref_count === 0 && !row.held) {
        refundBytes += row.size_bytes
      }
    }
  }

  if (refundBytes > 0) {
    await adjustStorageUsed(c.env.DB, userId, -refundBytes)
  }

  return c.json({ dereferenced }, 200)
})

// #3022: idempotent holds keyed by an opaque holder id (protocol 14 §14.8).
// `missing` names the holders whose chunks are no longer stored; the client
// re-uploads those from its local copy.
blob.post('/attachments/holds', chunkHoldLimit, async (c) => {
  const body: unknown = await c.req.json()
  const parsed = ChunkHoldRequestSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `Invalid hold: ${parsed.error.issues[0]?.message ?? 'validation failed'}`,
      400
    )
  }
  const missing = await holdChunks(c.env.DB, c.get('userId')!, c.get('vaultId')!, parsed.data.holds)
  return c.json({ missing }, 200)
})

blob.post('/attachments/holds/release', chunkHoldLimit, async (c) => {
  const body: unknown = await c.req.json()
  const parsed = ChunkHoldReleaseRequestSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `Invalid hold release: ${parsed.error.issues[0]?.message ?? 'validation failed'}`,
      400
    )
  }
  const released = await releaseHolds(
    c.env.DB,
    c.get('userId')!,
    c.get('vaultId')!,
    parsed.data.holderIds
  )
  return c.json({ released }, 200)
})

// ============================================================================
// Presigned Direct Transfers (#1836)
// ============================================================================

/**
 * Batch-issues presigned GET URLs for chunks the caller already owns.
 *
 * Scope enforcement is structural: clients send chunk HASHES only — the R2
 * keys come back from D1 rows scoped by `user_id AND vault_id`, exactly the
 * ownership check the proxied chunk GET performs — so a foreign vault's or
 * user's hash is left out of `urls`. assertPresignKeyInVault runs before
 * signing as defense in depth on the bytes that enter the URL.
 *
 * The manifest endpoint deliberately stays opaque (its body is E2E-encrypted
 * and client-signed), which is why URL issuance is a separate route rather
 * than embedded fields on the manifest response.
 */
blob.post('/attachments/presign-batch', presignLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!

  const config = isStandalone(c.env.DB) ? null : resolveR2PresignConfig(c.env)
  if (!config) {
    // Typed, permanent signal — old servers answer 404 here instead; clients
    // treat both as "use the proxied path".
    throw new AppError(
      ErrorCodes.STORAGE_PRESIGN_UNAVAILABLE,
      'Presigned R2 transfers are not configured on this deployment',
      501
    )
  }

  const parsed = PresignBatchRequestSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `Invalid presign batch: ${parsed.error.issues[0]?.message ?? 'validation failed'}`,
      400
    )
  }

  const requested = [...new Set(parsed.data.chunkHashes)]
  const found = new Map<string, string>()
  // D1 caps bound parameters per statement; 90 leaves headroom under 100 while
  // covering the 1024-hash ceiling in ≤12 indexed lookups executed in one batch.
  const statements: D1PreparedStatement[] = []
  for (let i = 0; i < requested.length; i += D1_BIND_BATCH) {
    const slice = requested.slice(i, i + D1_BIND_BATCH)
    const placeholders = slice.map(() => '?').join(', ')
    statements.push(
      c.env.DB.prepare(
        `SELECT hash, r2_key FROM blob_chunks WHERE user_id = ? AND vault_id = ? AND hash IN (${placeholders})`
      ).bind(userId, vaultId, ...slice)
    )
  }
  const results = await c.env.DB.batch<{ hash: string; r2_key: string }>(statements)
  for (const result of results) {
    for (const row of result.results) found.set(row.hash, row.r2_key)
  }

  // A hash this vault does not own is left out, and the client fetches that
  // chunk through the proxy, which answers its 404 (#5247 C47.2). A 404 here
  // reads as "no presign on this server" to desktop and proxies every chunk.
  const now = new Date()
  const entries = [...found.entries()]
  for (const [, r2Key] of entries) {
    assertPresignKeyInVault(r2Key, userId, vaultId)
  }
  const urls: Record<string, string> = Object.fromEntries(
    await Promise.all(
      entries.map(
        async ([hash, r2Key]) =>
          [hash, await presignR2Url(config, { method: 'GET', key: r2Key, now })] as const
      )
    )
  )

  return c.json({
    urls,
    expiresAt: Math.floor(now.getTime() / 1000) + DEFAULT_PRESIGN_TTL_SECONDS
  })
})

// ============================================================================
// Chunk Dedup
// ============================================================================

blob.on('HEAD', '/attachments/chunks/:chunk_hash', blobDownloadLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const chunkHash = c.req.param('chunk_hash')

  const chunk = await c.env.DB.prepare(
    'SELECT size_bytes FROM blob_chunks WHERE user_id = ? AND vault_id = ? AND hash = ?'
  )
    .bind(userId, vaultId, chunkHash)
    .first<{ size_bytes: number }>()

  if (!chunk) {
    return new Response(null, { status: 404 })
  }

  return new Response(null, {
    status: 200,
    headers: { 'X-Chunk-Size': String(chunk.size_bytes) }
  })
})

blob.get('/attachments/chunks/:chunk_hash', blobDownloadLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const chunkHash = c.req.param('chunk_hash')

  const chunk = await c.env.DB.prepare(
    'SELECT r2_key FROM blob_chunks WHERE user_id = ? AND vault_id = ? AND hash = ?'
  )
    .bind(userId, vaultId, chunkHash)
    .first<{ r2_key: string }>()

  if (!chunk) {
    throw new AppError(ErrorCodes.STORAGE_BLOB_NOT_FOUND, 'Chunk not found', 404)
  }

  const obj = await getBlob(c.env.STORAGE, chunk.r2_key, userId)
  if (!obj) {
    throw new AppError(ErrorCodes.STORAGE_BLOB_NOT_FOUND, 'Chunk data missing from storage', 404)
  }

  const headers = new Headers()
  headers.set('Content-Type', 'application/octet-stream')
  headers.set('Content-Length', String(obj.size))

  return new Response(obj.body, { status: 200, headers })
})

// ============================================================================
// Manifest
// ============================================================================

blob.get('/attachments/:attachment_id/manifest', blobDownloadLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const attachmentId = c.req.param('attachment_id')
  const manifestKey = generateAttachmentManifestKey(userId, attachmentId, vaultId)

  const obj = await getBlob(c.env.STORAGE, manifestKey, userId)
  if (!obj) {
    throw new AppError(ErrorCodes.ATTACHMENT_NOT_FOUND, 'Attachment manifest not found', 404)
  }

  const data = await obj.text()
  return c.json(JSON.parse(data))
})

/**
 * The manifests of up to 100 attachments in one call (#5329). A fresh device
 * downloads every attachment, and one GET per manifest was most of its requests.
 * It spends one `blob_download` token per id, like the GETs it replaces.
 * Each manifest is returned exactly as the single GET returns it; an id with no
 * stored manifest is left out, so the client fetches it alone and sees the 404.
 */
blob.post('/attachments/manifests/batch', manifestBatchLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const parsed = AttachmentManifestBatchRequestSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `Invalid manifest batch: ${parsed.error.issues[0]?.message ?? 'validation failed'}`,
      400
    )
  }
  const ids = [...new Set(parsed.data.attachmentIds)]
  const found = await Promise.all(
    ids.map(async (attachmentId) => {
      const key = generateAttachmentManifestKey(userId, attachmentId, vaultId)
      const obj = await getBlob(c.env.STORAGE, key, userId)
      return obj ? ([attachmentId, JSON.parse(await obj.text())] as const) : null
    })
  )
  return c.json({ manifests: Object.fromEntries(found.filter((entry) => entry !== null)) })
})

blob.put('/attachments/:attachment_id/manifest', blobUploadLimit, async (c) => {
  const userId = c.get('userId')!
  const vaultId = c.get('vaultId')!
  const attachmentId = c.req.param('attachment_id')
  const manifestKey = generateAttachmentManifestKey(userId, attachmentId, vaultId)

  const standalone = isStandalone(c.env.DB)
  const body = standalone
    ? Uint8Array.from(await verifiedPrivateManifest(c.env.DB, userId, await c.req.json())).buffer
    : await c.req.arrayBuffer()
  await checkFileSizeAllowed(c, userId, body.byteLength)

  const existing = await c.env.STORAGE.head(manifestKey)
  let session: UploadSessionRow | null = null
  if (standalone) {
    session = await c.env.DB.prepare(
      `SELECT * FROM upload_sessions WHERE user_id = ? AND vault_id = ? AND attachment_id = ?
       AND expires_at >= ? ORDER BY created_at DESC LIMIT 1`
    )
      .bind(userId, vaultId, attachmentId, Math.floor(Date.now() / 1000))
      .first<UploadSessionRow>()
    if (!session) {
      if (existing?.etag === (await sha256Hex(body))) return c.json({ manifest_key: manifestKey })
      throw new AppError(ErrorCodes.UPLOAD_INCOMPLETE, 'No live upload; retry upload', 409)
    }
    const missing = await verifySessionChunks(
      c,
      session,
      readSessionChunksOrThrow(session, 'manifestPut')
    )
    if (missing.length) throw new AppError(ErrorCodes.UPLOAD_INCOMPLETE, 'Missing chunks', 409)
  }
  const deltaBytes = body.byteLength - (existing?.size ?? 0)
  if (deltaBytes > 0) {
    await reserveStorage(c.env.DB, userId, deltaBytes)
  }

  try {
    await putBlob(c.env.STORAGE, manifestKey, body, userId)
  } catch (error) {
    await refundReservation(c.env.DB, userId, deltaBytes, {
      operation: 'manifestPut',
      userId,
      key: manifestKey
    })
    throw error
  }
  if (deltaBytes < 0) {
    await adjustStorageUsed(c.env.DB, userId, deltaBytes)
  }

  if (session) await closeUpload(c, session)
  return c.json({ manifest_key: manifestKey })
})

// ============================================================================
// Helpers
// ============================================================================

async function verifySessionChunks(
  c: Context<AppContext>,
  session: UploadSessionRow,
  entries: UploadedChunkEntry[]
) {
  const indices = new Set(entries.map((entry) => entry.i))
  const missing = Array.from({ length: session.chunk_count }, (_, i) => i).filter(
    (i) => !indices.has(i)
  )
  if (missing.length) return missing
  const expected = expectedEncryptedTotal(
    session.total_size,
    session.chunk_count,
    session.encrypted_size
  )
  if (getUploadedByteTotal(entries) !== expected) {
    throw new AppError(
      ErrorCodes.UPLOAD_INCOMPLETE,
      'Uploaded chunks do not match declared file size',
      400
    )
  }

  // Standalone head verifies the bytes on disk. A 409 makes the sender start a
  // fresh upload instead of resuming a session that would skip the lost chunk.
  if (isStandalone(c.env.DB)) {
    for (const entry of entries) {
      const key = generateAttachmentChunkKey(session.user_id, session.vault_id, entry.h)
      const stored = await c.env.STORAGE.head(key).catch(() => {
        throw new AppError(ErrorCodes.STORAGE_HASH_MISMATCH, 'Unreadable chunk; retry upload', 409)
      })
      if (!stored || stored.size !== entry.b || stored.etag !== entry.h) {
        throw new AppError(ErrorCodes.UPLOAD_INCOMPLETE, 'Missing chunk; retry upload', 409)
      }
    }
  }
  return missing
}

async function closeUpload(c: Context<AppContext>, session: UploadSessionRow) {
  const db = c.env.DB
  const remove = db
    .prepare('DELETE FROM upload_sessions WHERE id = ? AND user_id = ? AND vault_id = ?')
    .bind(session.id, session.user_id, session.vault_id)
  if (!isStandalone(db)) {
    // The session is the last record of any unused presigned keys.
    await reclaimUnusedPresignedChunks(db, c.env.STORAGE, session)
    await remove.run()
    return
  }

  // Before removing this reservation, credit any bytes a live attachment
  // or hold already pays for. The first publisher keeps the charge.
  const refund = db
    .prepare(
      `UPDATE users SET storage_used = MAX(0, storage_used - (
       SELECT COALESCE(SUM(c.size_bytes), 0) FROM blob_chunks c
       WHERE c.user_id = ? AND c.vault_id = ?
         AND c.hash IN (SELECT json_extract(value, '$.h') FROM json_each(?))
         AND (${publishedRefsSql(db, 'c')} > 0 OR ${chunkHeldSql('c')})))
     WHERE id = ?`
    )
    .bind(session.user_id, session.vault_id, session.uploaded_chunks, session.user_id)
  await db.batch([refund, remove])
}

interface UploadSessionRow {
  id: string
  user_id: string
  vault_id: string
  attachment_id: string
  filename: string
  total_size: number
  chunk_count: number
  /** NULL for sessions opened before this column existed, or by clients that omit it. */
  encrypted_size: number | null
  uploaded_chunks: string
  /** Ordered ciphertext hashes for private verification or Cloud presigned PUTs. */
  presigned_chunks: string | null
  expires_at: number
  created_at: number
}

/**
 * Read a session's chunk list for a path that ACQUIRES storage, refusing to
 * continue when the column is corrupt.
 *
 * Degrading a corrupt `uploaded_chunks` to "no chunks" is unsafe here in three
 * separate ways: it reports zero landed bytes, silently resetting the quota
 * ceiling compared on every chunk PUT; it re-opens the duplicate-chunk guard;
 * and at complete it blames the client for chunks it may well have sent. The
 * chunk PUT could not succeed anyway — the `json_insert` append needs the
 * column to be valid JSON — so continuing would merely write the chunk to R2
 * and touch blob_chunks before failing untyped.
 *
 * `uploaded_chunks` is written solely by this server, so a corrupt value is a
 * server fault, not a client one: log it and raise a typed 500 (captured by
 * errorHandler) instead of mis-billing quietly. Aborting the session still
 * works and refunds the reservation, which is the way out.
 */
function readSessionChunksOrThrow(
  session: UploadSessionRow,
  operation: string
): UploadedChunkEntry[] {
  const read = readUploadedChunks(session.uploaded_chunks)
  if (read.ok) return read.entries

  logger.error('upload session uploaded_chunks is corrupt', {
    operation,
    sessionId: session.id,
    userId: session.user_id,
    vaultId: session.vault_id,
    reason: read.reason
  })
  throw new AppError(
    ErrorCodes.INTERNAL_ERROR,
    'Upload session state is corrupt; abort the session and retry the upload',
    500
  )
}

async function getUploadSession(
  db: D1Database,
  sessionId: string,
  userId: string,
  vaultId: string
): Promise<UploadSessionRow> {
  const session = await db
    .prepare('SELECT * FROM upload_sessions WHERE id = ? AND user_id = ? AND vault_id = ?')
    .bind(sessionId, userId, vaultId)
    .first<UploadSessionRow>()

  if (!session) {
    throw new AppError(ErrorCodes.UPLOAD_SESSION_NOT_FOUND, 'Upload session not found', 404)
  }

  const now = Math.floor(Date.now() / 1000)
  if (session.expires_at < now) {
    throw new AppError(ErrorCodes.UPLOAD_SESSION_EXPIRED, 'Upload session expired', 410)
  }

  return session
}
function assertBlobOwner(key: string, userId: string): void {
  if (!key.startsWith(`${userId}/`)) {
    throw new AppError(ErrorCodes.STORAGE_UNAUTHORIZED, 'Blob access denied', 403)
  }
}

/**
 * Register chunks a client uploaded DIRECT to R2 with presigned PUTs (#1836).
 *
 * These bytes never transited the Worker, so unlike the proxied chunk PUT they
 * arrive here only as claims. Every claim is therefore reconciled before it is
 * credited:
 * - structural guards first (index bounds, duplicate index/hash inside the
 *   report, collision with an already-proxied-registered index),
 * - then an R2 `head` per chunk proving the object exists at the derived key
 *   with EXACTLY the reported byte count — quota is only ever charged for
 *   storage that verifiably exists.
 * Only after all heads pass do the blob_chunks upserts and session appends
 * run, mirroring statement-for-statement what the proxied PUT did per chunk.
 * Merged entries are pushed onto `uploadedEntries`, so the legacy
 * completeness/byte-total checks downstream see one uniform list.
 */
async function reconcileDirectChunks(
  env: { DB: D1Database; STORAGE: R2Bucket },
  userId: string,
  vaultId: string,
  sessionId: string,
  session: UploadSessionRow,
  uploadedEntries: UploadedChunkEntry[],
  directChunks: DirectChunkEntry[]
): Promise<void> {
  const knownIndices = new Set(uploadedEntries.map((e) => e.i))
  const knownHashes = new Set(uploadedEntries.map((e) => e.h))

  const pending: DirectChunkEntry[] = []
  const pendingIndices = new Set<number>()
  const pendingHashes = new Set<string>()
  for (const entry of directChunks) {
    if (entry.i >= session.chunk_count) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        `direct chunk index ${entry.i} exceeds chunk_count ${session.chunk_count}`,
        400
      )
    }
    if (pendingIndices.has(entry.i) || pendingHashes.has(entry.h)) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'directChunks contains a duplicate index or hash',
        400
      )
    }
    // A proxied retry that landed after a "failed" direct PUT wins by
    // registration order; the stale direct claim for that index is ignored.
    if (knownIndices.has(entry.i)) continue
    if (knownHashes.has(entry.h)) {
      throw new AppError(
        ErrorCodes.UPLOAD_CHUNK_CONFLICT,
        `chunk ${entry.h} was already registered under a different index`,
        409
      )
    }
    pendingIndices.add(entry.i)
    pendingHashes.add(entry.h)
    pending.push(entry)
  }

  if (pending.length === 0) return

  const pendingWithKeys = pending.map((entry) => {
    const key = generateAttachmentChunkKey(userId, vaultId, entry.h)
    assertPresignKeyInVault(key, userId, vaultId)
    return { entry, key }
  })

  const now = Math.floor(Date.now() / 1000)
  const budget = expectedEncryptedTotal(
    session.total_size,
    session.chunk_count,
    session.encrypted_size
  )
  const verified: Array<{ entry: DirectChunkEntry; key: string }> = []
  for (let i = 0; i < pendingWithKeys.length; i += DIRECT_CHUNK_HEAD_CONCURRENCY) {
    const window = pendingWithKeys.slice(i, i + DIRECT_CHUNK_HEAD_CONCURRENCY)
    const heads = await Promise.all(
      window.map(async ({ entry, key }) => ({
        entry,
        key,
        obj: await env.STORAGE.head(key)
      }))
    )
    for (const { entry, key, obj } of heads) {
      if (!obj) {
        throw new AppError(
          ErrorCodes.UPLOAD_INCOMPLETE,
          `Direct-uploaded chunk ${entry.h} is missing from storage`,
          400
        )
      }
      // Content-Length is not covered by the presigned signature, so an armed URL
      // accepts any number of bytes. Checked BEFORE the reported-size comparison
      // so an over-sized object is reclaimed immediately whatever `b` claims: one
      // chunk can never legitimately exceed the whole session's ciphertext total.
      // The reclaim skips a hash that already has a blob_chunks row, so declaring
      // an existing chunk's hash cannot turn this into a delete of live data.
      if (obj.size > budget) {
        await reclaimUnusedPresignedChunks(env.DB, env.STORAGE, {
          user_id: userId,
          vault_id: vaultId,
          presigned_chunks: JSON.stringify([entry.h])
        })
        throw new AppError(
          ErrorCodes.UPLOAD_INCOMPLETE,
          `Direct-uploaded chunk ${entry.h} is ${obj.size} bytes, over this session's ${budget}-byte ciphertext budget`,
          400
        )
      }
      if (obj.size !== entry.b) {
        throw new AppError(
          ErrorCodes.UPLOAD_INCOMPLETE,
          `Direct-uploaded chunk ${entry.h} size mismatch: stored ${obj.size}, reported ${entry.b}`,
          400
        )
      }
      verified.push({ entry, key })
    }
  }

  const statements: D1PreparedStatement[] = verified.map(({ entry, key }) =>
    env.DB.prepare(
      `INSERT INTO blob_chunks (id, hash, user_id, vault_id, r2_key, size_bytes, ref_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT (user_id, vault_id, hash) DO UPDATE SET ref_count = ref_count + 1`
    ).bind(crypto.randomUUID(), entry.h, userId, vaultId, key, entry.b, now)
  )
  for (let i = 0; i < verified.length; i += D1_JSON_INSERT_BATCH) {
    const slice = verified.slice(i, i + D1_JSON_INSERT_BATCH)
    const appendArgs = slice.map(() => `'$[#]', json(?)`).join(', ')
    const entryPayloads = slice.map(({ entry }) =>
      JSON.stringify({ i: entry.i, h: entry.h, b: entry.b })
    )
    statements.push(
      env.DB.prepare(
        `UPDATE upload_sessions
           SET uploaded_chunks = json_insert(uploaded_chunks, ${appendArgs})
         WHERE id = ? AND user_id = ? AND vault_id = ?`
      ).bind(...entryPayloads, sessionId, userId, vaultId)
    )
  }
  await env.DB.batch(statements)
  for (const { entry } of verified) {
    uploadedEntries.push({ i: entry.i, h: entry.h, b: entry.b })
  }
}

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', data)
  const bytes = new Uint8Array(hash)
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function parseRange(header: string): R2Range {
  const match = header.match(/^bytes=(\d+)-(\d*)$/)
  if (!match) {
    return { offset: 0 }
  }
  const offset = parseInt(match[1], 10)
  if (match[2]) {
    const end = parseInt(match[2], 10)
    return { offset, length: end - offset + 1 }
  }
  return { offset }
}
