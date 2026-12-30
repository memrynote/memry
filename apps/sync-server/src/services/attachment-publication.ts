import { z } from 'zod'
import { encodeSignaturePayload } from '../lib/cbor'
import { verifyEd25519 } from '../lib/encoding'
import { AppError, ErrorCodes } from '../lib/errors'
import { isStandalone, RESERVE_OWNER_STORAGE } from '../standalone/access'
import type { Bindings } from '../types'
import { generateAttachmentChunkKey, generateAttachmentManifestKey, getBlob, putBlob } from './blob'
import { chunkHeldSql, publishedRefsSql } from './chunk-holds'
import { getDevice } from './device'
import { assertFileSizeAllowed } from './entitlements'
import { reclaimUnusedPresignedChunks } from './presigned-chunk-reclaim'
import { deleteReleasableSessionChunkObjects } from './upload-chunk-release'
import {
  expectedEncryptedTotal,
  getUploadedByteTotal,
  readUploadedChunks,
  type UploadedChunkEntry
} from './upload-size'

type Store = Pick<Bindings, 'DB' | 'STORAGE'>

export interface UploadSessionRow {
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
  r2_upload_id: string | null
  r2_key: string | null
  expires_at: number
  created_at: number
}

const privateManifest = z.object({
  encryptedManifest: z.base64().min(1),
  manifestNonce: z.base64().length(32),
  encryptedFileKey: z.base64().length(64),
  keyNonce: z.base64().length(32),
  manifestSignature: z.base64(),
  signerDeviceId: z.string().min(1)
})

const publication = privateManifest.extend({ sessionId: z.string().optional() })

async function verifiedPrivateManifest(db: D1Database, userId: string, body: unknown) {
  const parsed = publication.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid attachment manifest', 400)
  }
  const { sessionId, ...envelope } = parsed.data
  const { signerDeviceId, manifestSignature, ...fields } = envelope
  const signer = await getDevice(db, signerDeviceId, userId)
  if (signer?.revoked_at !== null) {
    throw new AppError(ErrorCodes.STORAGE_UNAUTHORIZED, 'Inactive attachment signer', 403)
  }
  const payload = encodeSignaturePayload(fields, 'ATTACHMENT_MANIFEST')
  if (!(await verifyEd25519(signer.auth_public_key, manifestSignature, payload))) {
    throw new AppError(ErrorCodes.SYNC_INVALID_SIGNATURE, 'Invalid attachment signature', 403)
  }
  return { sessionId, envelope }
}

// Private v39 uses no multipart uploads. r2_upload_id identifies a queued
// replacement or split completion. r2_key journals a pending rename.
const intent = z.object({ version: z.literal(1), etag: z.string(), delta: z.number().int() })
const storedManifest = privateManifest.extend({
  receipt: z
    .object({
      version: z.literal(1),
      sessionId: z.string(),
      chunks: z.array(z.object({ h: z.string(), b: z.number().int() })).min(1)
    })
    .optional()
})

export async function readAttachmentManifest(env: Store, key: string, userId: string) {
  const obj = await getBlob(env.STORAGE, key, userId)
  if (!obj) return null
  const data: unknown = JSON.parse(await obj.text())
  if (!isStandalone(env.DB)) return data
  const { receipt, ...envelope } = storedManifest.parse(data)
  // A failed close stays invisible until the next writer reconciles the rename.
  if (
    receipt &&
    (await env.DB.prepare('SELECT 1 FROM upload_sessions WHERE id = ? AND user_id = ?')
      .bind(receipt.sessionId, userId)
      .first())
  )
    return null
  return envelope
}

async function verifyStoredChunks(
  storage: R2Bucket,
  userId: string,
  vaultId: string,
  entries: Pick<UploadedChunkEntry, 'h' | 'b'>[]
) {
  for (const entry of entries) {
    const key = generateAttachmentChunkKey(userId, vaultId, entry.h)
    const stored = await storage.head(key).catch(() => {
      throw new AppError(ErrorCodes.STORAGE_HASH_MISMATCH, 'Unreadable chunk; retry upload', 409)
    })
    if (!stored || stored.size !== entry.b || stored.etag !== entry.h) {
      throw new AppError(ErrorCodes.UPLOAD_INCOMPLETE, 'Missing chunk; retry upload', 409)
    }
  }
}

export async function verifySessionChunks(
  env: Store,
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

  if (isStandalone(env.DB))
    await verifyStoredChunks(env.STORAGE, session.user_id, session.vault_id, entries)
  return missing
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', data)
  const bytes = new Uint8Array(hash)
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export async function markSplitComplete(db: D1Database, sessionId: string, deviceId: string) {
  await db
    .prepare('UPDATE upload_sessions SET r2_upload_id = ? WHERE id = ? AND r2_upload_id IS NULL')
    .bind('split:' + deviceId, sessionId)
    .run()
}

async function verifyCompleteUpload(env: Store, session: UploadSessionRow) {
  const read = readUploadedChunks(session.uploaded_chunks)
  if (!read.ok || (await verifySessionChunks(env, session, read.entries)).length)
    throw new AppError(ErrorCodes.UPLOAD_INCOMPLETE, 'Missing chunks; retry upload', 409)
}

async function splitSession(
  env: Store,
  userId: string,
  vaultId: string,
  attachmentId: string,
  deviceId: string,
  sessionId: string | undefined,
  binding: string
) {
  const session =
    sessionId &&
    (await env.DB.prepare(
      `SELECT * FROM upload_sessions WHERE id = ? AND user_id = ? AND vault_id = ?
       AND attachment_id = ? AND expires_at >= ? AND r2_upload_id IN (?, ?)`
    )
      .bind(
        sessionId,
        userId,
        vaultId,
        attachmentId,
        Math.floor(Date.now() / 1000),
        'split:' + deviceId,
        binding
      )
      .first<UploadSessionRow>())
  if (!session)
    throw new AppError(
      ErrorCodes.UPLOAD_INCOMPLETE,
      'Complete the matching upload before publication',
      409
    )
  await verifyCompleteUpload(env, session)
  return session
}

async function closePublished(db: D1Database, session: UploadSessionRow, delta: number) {
  // The reservation becomes a charge, less any bytes already paid for by
  // another publication or hold. Negative manifest deltas credit only on commit.
  const refund = db
    .prepare(
      `UPDATE users SET storage_used = MAX(0, storage_used + ? - (
       SELECT COALESCE(SUM(c.size_bytes), 0) FROM blob_chunks c
       WHERE c.user_id = ? AND c.vault_id = ?
         AND c.hash IN (SELECT json_extract(value, '$.h') FROM json_each(?))
         AND (${publishedRefsSql(db, 'c')} > 0 OR ${chunkHeldSql('c')})))
     WHERE id = ?`
    )
    .bind(
      Math.min(0, delta),
      session.user_id,
      session.vault_id,
      session.uploaded_chunks,
      session.user_id
    )
  await db.batch([refund, db.prepare('DELETE FROM upload_sessions WHERE id = ?').bind(session.id)])
}

// The standalone writer lock spans the object rename and SQLite batches.
// On interruption, only the exact bytes prepared by this session can commit.
export async function recoverPublications(env: Store, userId: string, vaultId: string) {
  const db = env.DB
  const pending = await db
    .prepare(
      'SELECT * FROM upload_sessions WHERE user_id = ? AND vault_id = ? AND r2_key IS NOT NULL'
    )
    .bind(userId, vaultId)
    .all<UploadSessionRow>()
  for (const session of pending.results) {
    const { etag, delta } = intent.parse(JSON.parse(session.r2_key!))
    const key = generateAttachmentManifestKey(
      session.user_id,
      session.attachment_id,
      session.vault_id
    )
    if ((await env.STORAGE.head(key))?.etag === etag) {
      await verifyCompleteUpload(env, session)
      await closePublished(db, session, delta)
    } else {
      await db.batch([
        db.prepare('UPDATE upload_sessions SET r2_key = NULL WHERE id = ?').bind(session.id),
        db
          .prepare('UPDATE users SET storage_used = MAX(0,storage_used - ?) WHERE id = ?')
          .bind(Math.max(0, delta), session.user_id)
      ])
    }
  }
}

export async function publishPrivateManifest(
  env: Store,
  userId: string,
  vaultId: string,
  attachmentId: string,
  deviceId: string,
  body: unknown,
  inline?: UploadSessionRow
) {
  const db = env.DB
  const { sessionId, envelope } = await verifiedPrivateManifest(db, userId, body)
  const key = generateAttachmentManifestKey(userId, attachmentId, vaultId)
  const previous = await getBlob(env.STORAGE, key, userId)
  if (previous) {
    const stored = storedManifest.parse(await previous.json())
    if (!inline && stored.manifestSignature === envelope.manifestSignature) {
      // A pre-receipt private manifest remains readable but cannot prove a retry.
      if (!stored.receipt || (sessionId !== undefined && stored.receipt.sessionId !== sessionId))
        throw new AppError(ErrorCodes.UPLOAD_INCOMPLETE, 'Retry the upload', 409)
      await verifyStoredChunks(env.STORAGE, userId, vaultId, stored.receipt.chunks)
      return
    }
  }
  const prior = previous?.etag ?? ''
  const signed = await sha256Hex(
    Uint8Array.from(new TextEncoder().encode(JSON.stringify(envelope))).buffer
  )
  const binding = 'signed:' + deviceId + ':' + signed + ':' + prior
  const session =
    inline ?? (await splitSession(env, userId, vaultId, attachmentId, deviceId, sessionId, binding))
  const receipt = {
    version: 1,
    sessionId: session.id,
    chunks: readUploadedChunks(session.uploaded_chunks).entries
  }
  const bytes = Uint8Array.from(
    new TextEncoder().encode(JSON.stringify({ ...envelope, receipt }))
  ).buffer
  await assertFileSizeAllowed(db, userId, bytes.byteLength)
  const delta = bytes.byteLength - (previous?.size ?? 0)
  const etag = await sha256Hex(bytes)
  const reserve = Math.max(0, delta)
  const [, charge] = await db.batch([
    db
      .prepare('UPDATE upload_sessions SET r2_upload_id = ? WHERE id = ?')
      .bind(inline ? session.r2_upload_id : binding, session.id),
    db.prepare(RESERVE_OWNER_STORAGE).bind(reserve, Math.floor(Date.now() / 1000), userId, reserve),
    db
      .prepare('UPDATE upload_sessions SET r2_key = ? WHERE id = ? AND changes() > 0')
      .bind(JSON.stringify({ version: 1, etag, delta }), session.id)
  ])
  if (!charge.meta.changes)
    throw new AppError(ErrorCodes.STORAGE_QUOTA_EXCEEDED, 'Storage quota exceeded', 413)
  try {
    await putBlob(env.STORAGE, key, bytes, userId)
  } catch (error) {
    await recoverPublications(env, userId, vaultId)
    throw error
  }
  await closePublished(db, session, delta)
}

export async function releasePrivateUpload(env: Store, session: UploadSessionRow) {
  const db = env.DB
  await reclaimUnusedPresignedChunks(db, env.STORAGE, session)
  const hashes = `SELECT json_extract(j.value,'$.h') FROM upload_sessions s, json_each(s.uploaded_chunks) j WHERE s.id = ?`
  const scope = [session.user_id, session.vault_id, session.id]
  const [deleted] = await db.batch<{ r2_key: string }>([
    db
      .prepare(`DELETE FROM blob_chunks WHERE user_id = ? AND vault_id = ? AND hash IN (${hashes})
      AND ref_count <= 1 AND NOT ${chunkHeldSql('blob_chunks')} RETURNING r2_key`)
      .bind(...scope),
    db
      .prepare(`UPDATE blob_chunks SET ref_count = ref_count - 1 WHERE user_id = ? AND vault_id = ?
      AND hash IN (${hashes}) AND ref_count > 0`)
      .bind(...scope),
    db.prepare('DELETE FROM upload_sessions WHERE id = ?').bind(session.id),
    db
      .prepare(
        'UPDATE users SET storage_used = MAX(0, storage_used - ?) WHERE id = ? AND changes() > 0'
      )
      .bind(session.encrypted_size ?? session.total_size, session.user_id)
  ])
  await deleteReleasableSessionChunkObjects(
    env.STORAGE,
    session.user_id,
    session.vault_id,
    deleted.results.map((row) => row.r2_key)
  )
}

// A queued retry starts with fresh ciphertext. Its predecessor may have lost
// both the publication request and the cancellation, including across restart.
export async function replaceQueuedUpload(
  env: Store,
  userId: string,
  vaultId: string,
  attachmentId: string,
  deviceId: string
) {
  const marker = 'queue:' + deviceId
  const previous = await env.DB.prepare(
    `SELECT * FROM upload_sessions WHERE user_id = ? AND vault_id = ? AND attachment_id = ?
       AND r2_upload_id IN (?, ?)`
  )
    .bind(userId, vaultId, attachmentId, marker, 'split:' + deviceId)
    .all<UploadSessionRow>()
  for (const session of previous.results) await releasePrivateUpload(env, session)
  return marker
}

export async function expirePrivateUploads(env: Store) {
  // Other vaults may still need their journaled chunks after the session TTL.
  const stale = await env.DB.prepare(
    'SELECT * FROM upload_sessions WHERE expires_at < ? AND r2_key IS NULL'
  )
    .bind(Math.floor(Date.now() / 1000))
    .all<UploadSessionRow>()
  for (const session of stale.results) await releasePrivateUpload(env, session)
}
