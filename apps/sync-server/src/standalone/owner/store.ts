import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { SelfHostedIdentity } from '@memry/contracts/self-hosted'
import { z } from 'zod'
import {
  FirstDeviceSetupRequestSchema,
  type EncryptionKeyState,
  type FirstDeviceSetupRequest
} from '@memry/contracts/auth-api'
import { AppError, ErrorCodes } from '../../lib/errors'
import { deviceLimitReached, type prepareRegistration } from '../../routes/device-registration'
import { SETUP_TOKEN_RENEWAL_WINDOW_SECONDS } from '../../services/auth'
import { SYNCED_CLOUD_DATA_TABLES } from '../../services/user-encryption'
import { transaction } from '../sqlite/statements'

const digest = (credential: string) => createHash('sha256').update(credential).digest()
const now = () => Math.floor(Date.now() / 1000)

const keySchema = FirstDeviceSetupRequestSchema.extend({
  kdfSalt: z
    .base64()
    .length(24)
    .regex(/[AQgw]==$/),
  keyVerifier: z
    .base64()
    .length(44)
    .regex(/[AEIMQUYcgkosw048]=$/)
})

export const setup = keySchema.extend({ confirmed: z.literal(true) })

function readOwner(db: DatabaseSync) {
  const rows = db
    .prepare('SELECT id, auth_method, kdf_salt, key_verifier, key_confirmed_at FROM users LIMIT 2')
    .all()
  const owner = rows[0]
  if (!owner) return null
  if (rows.length !== 1 || typeof owner.id !== 'string' || owner.auth_method !== 'operator')
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid owner state', 409)

  const userId = owner.id
  if (typeof owner.key_confirmed_at === 'number') {
    const key = keySchema.safeParse({ kdfSalt: owner.kdf_salt, keyVerifier: owner.key_verifier })
    if (key.success) return { userId, encryptionKeyState: 'configured', key: key.data } as const
  }
  if (
    owner.kdf_salt !== null ||
    owner.key_verifier !== null ||
    owner.key_confirmed_at !== null ||
    SYNCED_CLOUD_DATA_TABLES.some((table) =>
      db.prepare(`SELECT 1 FROM ${table} WHERE user_id = ? LIMIT 1`).get(userId)
    )
  ) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Incomplete encryption state', 409)
  }
  return { userId, encryptionKeyState: 'unconfigured' } as const
}

function requireOwner(db: DatabaseSync, userId: string, state: EncryptionKeyState) {
  const owner = readOwner(db)
  if (owner?.userId !== userId || owner.encryptionKeyState !== state)
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Owner setup state changed', 409)
  return owner
}

export function readKey(db: DatabaseSync, userId: string) {
  const owner = requireOwner(db, userId, 'configured')
  return { ...owner.key, encryptionKeyState: owner.encryptionKeyState }
}

export function issueCredential(db: DatabaseSync, identity: SelfHostedIdentity) {
  const credential = randomBytes(32).toString('hex')
  transaction(db, () => {
    const owner = readOwner(db)
    db.prepare('DELETE FROM operator_credentials WHERE expires_at < ?').run(now() - 86400)
    db.prepare(`INSERT INTO operator_credentials (digest, instance_id, generation, owner_id, expires_at)
      VALUES (?, ?, ?, ?, ?)`).run(
      digest(credential),
      identity.instanceId,
      identity.generation,
      owner?.userId ?? null,
      now() + 300
    )
  })
  return credential
}

export function claimOwner(db: DatabaseSync, identity: SelfHostedIdentity, credential: string) {
  return transaction(db, () => {
    const hash = digest(credential)
    const row = db.prepare('SELECT * FROM operator_credentials WHERE digest = ?').get(hash)
    const message = 'Request a new credential.'
    if (!row) throw new AppError(ErrorCodes.AUTH_CREDENTIAL_INVALID, message, 401)
    if (row.instance_id !== identity.instanceId)
      throw new AppError(ErrorCodes.INSTANCE_MISMATCH, message, 409)
    if (row.generation !== identity.generation)
      throw new AppError(ErrorCodes.INSTANCE_RESTORED, message, 409)
    if (row.consumed) throw new AppError(ErrorCodes.AUTH_CREDENTIAL_USED, message, 409)
    const time = now()
    if (Number(row.expires_at) <= time)
      throw new AppError(ErrorCodes.AUTH_CREDENTIAL_EXPIRED, message, 410)
    const owner = readOwner(db)
    // A null owner binds issuance to the unclaimed state, never a later sign-in.
    if ((owner?.userId ?? null) !== row.owner_id)
      throw new AppError(ErrorCodes.AUTH_CREDENTIAL_INVALID, message, 401)
    if (owner !== null) {
      db.prepare('UPDATE operator_credentials SET consumed = 1 WHERE digest = ?').run(hash)
      return { userId: owner.userId, encryptionKeyState: owner.encryptionKeyState }
    }
    const id = randomUUID()
    db.prepare(`INSERT INTO users (id, email, auth_method, created_at, updated_at)
      VALUES (?, 'owner@localhost.invalid', 'operator', ?, ?)`).run(id, time, time)
    db.exec('UPDATE operator_credentials SET consumed = 1 WHERE owner_id IS NULL')
    return { userId: id, encryptionKeyState: 'unconfigured' } as const
  })
}

export function retireGrant(
  db: DatabaseSync,
  userId: string,
  jti: string,
  state: EncryptionKeyState
) {
  requireOwner(db, userId, state)
  if (
    !db
      .prepare(
        'INSERT OR IGNORE INTO consumed_setup_tokens (jti, user_id, expires_at) VALUES (?, ?, ?)'
      )
      .run(jti, userId, now() + SETUP_TOKEN_RENEWAL_WINDOW_SECONDS).changes
  ) {
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Invalid or used setup token', 401)
  }
}

export function register(
  db: DatabaseSync,
  jti: string,
  state: EncryptionKeyState,
  registration: Awaited<ReturnType<typeof prepareRegistration>>
) {
  return transaction(db, () => {
    const { sql, args, userId } = registration
    retireGrant(db, userId, jti, state)
    const device = db.prepare(sql + ', registration_id').get(...args)
    if (!device || typeof device.id !== 'string') return deviceLimitReached()
    db.prepare('INSERT INTO temp.signing_registrations (jti) VALUES (?)').run(jti)
    db.prepare('UPDATE devices SET registration_id = ?, setup_epoch = ? WHERE id = ?').run(
      jti,
      randomUUID(),
      device.id
    )
    db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE device_id = ?').run(device.id)
    return { deviceId: device.id, replaced: device.registration_id !== null }
  })
}

export function confirmKey(
  db: DatabaseSync,
  userId: string,
  deviceId: string,
  registrationId: string,
  key: FirstDeviceSetupRequest
) {
  return transaction(db, () => {
    const time = now()
    requireOwner(db, userId, 'unconfigured')
    if (
      !db
        .prepare(`SELECT 1 FROM devices
      WHERE id = ? AND user_id = ? AND registration_id = ? AND revoked_at IS NULL`)
        .get(deviceId, userId, registrationId)
    ) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Initial setup unavailable', 409)
    }
    db.prepare(
      'UPDATE users SET kdf_salt = ?, key_verifier = ?, key_confirmed_at = ?, updated_at = ? WHERE id = ?'
    ).run(key.kdfSalt, key.keyVerifier, time, time, userId)
    const retired = db
      .prepare(
        'UPDATE devices SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL RETURNING id'
      )
      .all(time, userId, deviceId)
    db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ? AND device_id <> ?').run(
      userId,
      deviceId
    )
    db.exec('UPDATE operator_credentials SET consumed = 1 WHERE consumed = 0')
    return retired.map((row) => String(row.id))
  })
}
