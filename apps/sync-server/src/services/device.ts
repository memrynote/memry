import { AppError, ErrorCodes } from '../lib/errors'
import { revokeDeviceTokens } from './auth'

export interface Device {
  id: string
  user_id: string
  name: string
  platform: string
  /** 'phone' or 'tablet'; NULL for devices registered before #4375. */
  form_factor?: string | null
  os_version: string | null
  app_version: string
  auth_public_key: string
  push_token: string | null
  last_sync_at: number | null
  revoked_at: number | null
  created_at: number
  updated_at: number
}

export const listDevices = async (db: D1Database, userId: string): Promise<Device[]> => {
  const result = await db
    .prepare(
      'SELECT * FROM devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_sync_at DESC'
    )
    .bind(userId)
    .all<Device>()
  return result.results
}

/**
 * Whether the account still lists an unrevoked device with this signing key.
 * A device that passes signs back in with the email code alone (#2612); a
 * revoked one has to bring the recovery phrase again.
 */
export const isActiveDeviceKey = async (
  db: D1Database,
  userId: string,
  authPublicKey: string | undefined
): Promise<boolean> => {
  if (!authPublicKey) return false
  const row = await db
    .prepare(
      'SELECT 1 AS found FROM devices WHERE user_id = ? AND auth_public_key = ? AND revoked_at IS NULL'
    )
    .bind(userId, authPublicKey)
    .first<{ found: number }>()
  return row !== null
}

export type DeviceSigningKeyRow = Pick<
  Device,
  'id' | 'name' | 'platform' | 'auth_public_key' | 'revoked_at'
>

/**
 * Every device of the user, revoked ones included, for signature verification.
 * Revoking stops a device from writing (push rejects a revoked signer and auth
 * rejects its tokens), so everything it signed was accepted before revocation.
 * Omitting its key made that history unverifiable on every other device: a new
 * install pulled the vault and rejected each item with "No public key for signer".
 */
export const listDeviceSigningKeys = async (
  db: D1Database,
  userId: string
): Promise<DeviceSigningKeyRow[]> => {
  const result = await db
    .prepare(
      'SELECT id, name, platform, auth_public_key, revoked_at FROM devices WHERE user_id = ? ORDER BY created_at ASC'
    )
    .bind(userId)
    .all<DeviceSigningKeyRow>()
  return result.results
}

export const getDevice = async (
  db: D1Database,
  deviceId: string,
  userId: string
): Promise<Device | null> => {
  const result = await db
    .prepare('SELECT * FROM devices WHERE id = ? AND user_id = ?')
    .bind(deviceId, userId)
    .first<Device>()
  return result
}

// #6319: a device that pulled with nothing new (one filled by a bootstrap
// snapshot, or an idle account) has still synced. Writes only while the column
// is NULL, so every later empty pull changes no row.
export const recordFirstSync = async (
  db: D1Database,
  deviceId: string,
  userId: string
): Promise<void> => {
  const now = Math.floor(Date.now() / 1000)
  await db
    .prepare(
      'UPDATE devices SET last_sync_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND last_sync_at IS NULL'
    )
    .bind(now, now, deviceId, userId)
    .run()
}

export const updateDevice = async (
  db: D1Database,
  deviceId: string,
  userId: string,
  updates: Partial<Pick<Device, 'name' | 'last_sync_at'>>
): Promise<void> => {
  const setClauses: string[] = []
  const values: unknown[] = []

  if (updates.name !== undefined) {
    setClauses.push('name = ?')
    values.push(updates.name)
  }
  if (updates.last_sync_at !== undefined) {
    setClauses.push('last_sync_at = ?')
    values.push(updates.last_sync_at)
  }

  if (setClauses.length === 0) return

  setClauses.push('updated_at = ?')
  values.push(Math.floor(Date.now() / 1000))
  values.push(deviceId)
  values.push(userId)

  await db
    .prepare(`UPDATE devices SET ${setClauses.join(', ')} WHERE id = ? AND user_id = ?`)
    .bind(...values)
    .run()
}

export const revokeDevice = async (
  db: D1Database,
  deviceId: string,
  userId: string
): Promise<void> => {
  const device = await db
    .prepare('SELECT id FROM devices WHERE id = ? AND user_id = ?')
    .bind(deviceId, userId)
    .first<{ id: string }>()

  if (!device) {
    throw new AppError(ErrorCodes.AUTH_DEVICE_NOT_FOUND, 'Device not found', 404)
  }

  await db
    .prepare('UPDATE devices SET revoked_at = ? WHERE id = ? AND user_id = ?')
    .bind(Math.floor(Date.now() / 1000), deviceId, userId)
    .run()

  await revokeDeviceTokens(db, deviceId)
}
