import { AppError, ErrorCodes } from '../lib/errors'

// The shared write services receive the database, not the HTTP environment.
// Bind the policy to a fresh handle so a Worker never inherits it from the underlying store.
const standalone = Symbol('standalone')

export function standaloneDatabase(db: D1Database) {
  return Object.assign({ [standalone]: true }, db)
}

export function isStandalone(db: D1Database) {
  return standalone in db
}

export const MAX_FILE_BYTES = 500 * 1024 * 1024
const soleOwner = 'NOT EXISTS (SELECT 1 FROM users other WHERE other.id <> users.id)'
const confirmed =
  'length(kdf_salt) > 0 AND length(key_verifier) > 0 AND key_confirmed_at IS NOT NULL'

// An unset local ceiling leaves capacity to the volume, not a Cloud plan.
const capacity = `COALESCE(NULLIF(storage_limit, 0), ${Number.MAX_SAFE_INTEGER})`

export async function ownerAccess(db: D1Database, userId: string) {
  const owner = await db
    .prepare(
      `SELECT storage_used, ${capacity} AS storage_limit, (${confirmed}) AS ready
       FROM users WHERE id = ? AND ${soleOwner}`
    )
    .bind(userId)
    .first<{ storage_used: number; storage_limit: number; ready: number | null }>()
  if (!owner) throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Invalid owner session', 401)
  return {
    access: 'self-hosted',
    userId,
    encryptionKeyState: owner.ready === 1 ? 'configured' : 'unconfigured',
    storage_used: owner.storage_used,
    storage_limit: owner.storage_limit,
    max_vaults: null,
    max_file_size: MAX_FILE_BYTES
  } as const
}

export async function requireReadyOwner(db: D1Database, userId: string) {
  const owner = await ownerAccess(db, userId)
  if (owner.encryptionKeyState !== 'configured') {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Confirm encryption before syncing', 409)
  }
  return owner
}

export const RESERVE_OWNER_STORAGE = `UPDATE users
  SET storage_used = storage_used + ?, updated_at = ?
  WHERE id = ? AND storage_used + ? <= ${capacity} AND ${soleOwner} AND ${confirmed}`
