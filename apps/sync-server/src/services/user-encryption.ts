import type { EncryptionKeyState } from '@memry/contracts/auth-api'
import { ACTIVE_DEVICE_USER_SQL } from './active-device'
import type { User } from './user'

/**
 * Tables that hold synced cloud state for an account. A row in any of these
 * proves ciphertext or sync metadata already exists under the stored key, so a
 * legacy unconfirmed key (`key_confirmed_at IS NULL`) must never be replaced.
 *
 * Every table here must have a `user_id`-leading index (enforced by
 * `schema/d1.test.ts`) so `hasAnySyncedCloudData` and confirmed `POST /auth/setup`
 * stay indexed per table.
 */
export const SYNCED_CLOUD_DATA_TABLES = [
  'sync_vaults',
  'sync_items',
  'crdt_updates',
  'crdt_snapshots',
  'crdt_sequence_floors',
  'blob_chunks',
  'attachment_chunk_holds',
  'upload_sessions',
  'pack_index',
  'pack_watermarks',
  'server_cursor_sequence',
  'device_sync_state'
] as const

/**
 * Every other D1 table that carries a `user_id` column without proving synced
 * encrypted vault state under the stored key. `schema/d1.test.ts` enforces
 * that every `user_id`-bearing table in the migrated schema appears in either
 * `SYNCED_CLOUD_DATA_TABLES` or this allowlist so a new sync table cannot
 * silently bypass the legacy-key overwrite guard.
 */
export const NON_SYNC_USER_TABLES = [
  // Auth & device session state (created before paid sync / recovery key setup)
  'user_identities',
  'devices',
  'refresh_tokens',
  'consumed_setup_tokens',
  'encrypted_data_reset_challenges',
  'encrypted_data_resets',
  'linking_sessions',
  // Billing & entitlement state (created on checkout before recovery key confirmation)
  'sync_entitlements',
  'paddle_grants',
  'app_store_grants',
  // Device-local Google Calendar push webhook registrations (not E2EE vault data)
  'google_calendar_channels',
  // Transient rate-limit, queue-dedup, and cron GC/sweep bookkeeping (no vault ciphertext)
  'bootstrap_sessions',
  'pack_bootstrap_enqueues',
  'pack_backfill_dirty',
  'pack_replaced_objects',
  'pack_orphan_sweep'
] as const

const HAS_ANY_SYNCED_CLOUD_DATA_SQL = `SELECT 1 AS found WHERE ${SYNCED_CLOUD_DATA_TABLES.map(
  (table) => `EXISTS (SELECT 1 FROM ${table} WHERE user_id = ?)`
).join(' OR ')}`

const CONFIRMED_SETUP_SQL = `UPDATE users
SET kdf_salt = ?, key_verifier = ?, key_confirmed_at = ?, updated_at = ?
WHERE id = ? AND id = ${ACTIVE_DEVICE_USER_SQL}
  AND (
    kdf_salt IS NULL
    OR (
      key_confirmed_at IS NULL
      AND ${SYNCED_CLOUD_DATA_TABLES.map(
        (table) => `NOT EXISTS (SELECT 1 FROM ${table} WHERE user_id = ?)`
      ).join('\n      AND ')}
    )
  )`

const LEGACY_SETUP_SQL = `UPDATE users SET kdf_salt = ?, key_verifier = ?, updated_at = ? WHERE id = ? AND id = ${ACTIVE_DEVICE_USER_SQL} AND kdf_salt IS NULL`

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
  deviceId: string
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
            params.deviceId,
            ...SYNCED_CLOUD_DATA_TABLES.map(() => params.userId)
          )
          .run()
      : await db
          .prepare(LEGACY_SETUP_SQL)
          .bind(params.kdfSalt, params.keyVerifier, now, params.userId, params.deviceId)
          .run()

  return (result.meta.changes ?? 0) > 0
}
