import type { EncryptionKeyState } from '@memry/contracts/auth-api'
import type { User } from './user'

/**
 * Tables that hold synced cloud state for an account. A row in any of these
 * proves ciphertext or sync metadata already exists under the stored key, so a
 * legacy unconfirmed key (`key_confirmed_at IS NULL`) must never be replaced.
 */
export const SYNCED_CLOUD_DATA_TABLES = [
  'sync_vaults',
  'sync_items',
  'crdt_updates',
  'crdt_snapshots',
  'blob_chunks',
  'pack_index',
  'server_cursor_sequence',
  'device_sync_state'
] as const

const HAS_ANY_SYNCED_CLOUD_DATA_SQL = `SELECT 1 AS found WHERE ${SYNCED_CLOUD_DATA_TABLES.map(
  (table) => `EXISTS (SELECT 1 FROM ${table} WHERE user_id = ?)`
).join(' OR ')}`

const CONFIRMED_SETUP_SQL = `UPDATE users
SET kdf_salt = ?, key_verifier = ?, key_confirmed_at = ?, updated_at = ?
WHERE id = ?
  AND (
    kdf_salt IS NULL
    OR (
      key_confirmed_at IS NULL
      AND ${SYNCED_CLOUD_DATA_TABLES.map(
        (table) => `NOT EXISTS (SELECT 1 FROM ${table} WHERE user_id = ?)`
      ).join('\n      AND ')}
    )
  )`

const LEGACY_SETUP_SQL =
  'UPDATE users SET kdf_salt = ?, key_verifier = ?, updated_at = ? WHERE id = ? AND kdf_salt IS NULL'

export async function hasAnySyncedCloudData(db: D1Database, userId: string): Promise<boolean> {
  const row = await db
    .prepare(HAS_ANY_SYNCED_CLOUD_DATA_SQL)
    .bind(...SYNCED_CLOUD_DATA_TABLES.map(() => userId))
    .first<{ found: number }>()
  return row !== null
}

export async function resolveEncryptionKeyState(
  db: D1Database,
  user: Pick<User, 'id' | 'kdf_salt' | 'key_confirmed_at'>
): Promise<EncryptionKeyState> {
  if (!user.kdf_salt) return 'unconfigured'
  if (typeof user.key_confirmed_at === 'number') return 'configured'
  return (await hasAnySyncedCloudData(db, user.id)) ? 'configured' : 'unconfigured'
}

export interface SetupEncryptionKeyParams {
  userId: string
  kdfSalt: string
  keyVerifier: string
  confirmed?: boolean
}

export async function setupUserEncryptionKey(
  db: D1Database,
  params: SetupEncryptionKeyParams
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000)

  const result =
    params.confirmed === true
      ? await db
          .prepare(CONFIRMED_SETUP_SQL)
          .bind(
            params.kdfSalt,
            params.keyVerifier,
            now,
            now,
            params.userId,
            ...SYNCED_CLOUD_DATA_TABLES.map(() => params.userId)
          )
          .run()
      : await db
          .prepare(LEGACY_SETUP_SQL)
          .bind(params.kdfSalt, params.keyVerifier, now, params.userId)
          .run()

  return (result.meta.changes ?? 0) > 0
}
