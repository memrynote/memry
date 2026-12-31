import type { Context } from 'hono'

import { DeviceRegisterRequestSchema } from '@memry/contracts/auth-api'
import { verifyEd25519 } from '../lib/encoding'
import { AppError, ErrorCodes } from '../lib/errors'
import { captureBusinessEvent, safeWaitUntil } from '../services/analytics'
import { issueTokens } from '../services/auth'
import type { AppContext } from '../types'

const MAX_DEVICES_PER_USER = 50
// oxlint-disable-next-line no-control-regex -- strips control characters from device names on purpose
const DEVICE_TEXT_UNSAFE_CHARS = /[\u0000-\u001F\u007F<>"'`&]/g

const sanitizeDeviceText = (value: string, maxLength: number): string =>
  value.replace(DEVICE_TEXT_UNSAFE_CHARS, '').trim().slice(0, maxLength)

export const verifyDeviceChallenge = (
  publicKeyBase64: string,
  challengePayload: string,
  signatureBase64: string
): Promise<boolean> =>
  verifyEd25519(publicKeyBase64, signatureBase64, new TextEncoder().encode(challengePayload))

export const registerDevice = async (c: Context<AppContext>): Promise<Response> => {
  const body = await c.req.json()
  const parsed = DeviceRegisterRequestSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }

  const userId = c.get('userId')!
  const tokenJti = c.get('tokenJti')!

  const consumeResult = await c.env.DB.prepare(
    'INSERT OR IGNORE INTO consumed_setup_tokens (jti, user_id, expires_at) VALUES (?, ?, ?)'
  )
    .bind(tokenJti, userId, Math.floor(Date.now() / 1000) + 300)
    .run()

  if ((consumeResult.meta.changes ?? 0) === 0) {
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Setup token already used', 401)
  }

  const {
    name,
    platform,
    formFactor,
    osVersion,
    appVersion,
    authPublicKey,
    challengeSignature,
    challengeNonce,
    sessionNonce,
    vaultId
  } = parsed.data

  const sanitizedName = sanitizeDeviceText(name, 255)
  const sanitizedPlatform = sanitizeDeviceText(platform, 32)
  const sanitizedVaultId = sanitizeDeviceText(vaultId ?? 'default', 128)

  if (!sanitizedName || !sanitizedPlatform || !sanitizedVaultId) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid device metadata', 400)
  }

  const tokenSessionNonce = c.get('sessionNonce')
  if (tokenSessionNonce && tokenSessionNonce !== sessionNonce) {
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Session nonce mismatch', 401)
  }

  const challengePayload = `${challengeNonce}:${tokenJti}`
  const isValid = await verifyDeviceChallenge(authPublicKey, challengePayload, challengeSignature)
  if (!isValid) {
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Device challenge verification failed', 401)
  }

  const resetAware = c.req.header('X-Memry-Reset-Aware') === '1'
  // Older mobile builds reuse local key confirmation across registrations.
  const legacyMobile = !resetAware && (platform === 'ios' || platform === 'android')
  const candidateDeviceId = crypto.randomUUID()
  const now = Math.floor(Date.now() / 1000)

  // Check capacity in the write so two new keys cannot claim the last slot.
  const { results } = await c.env.DB.prepare(
    `INSERT INTO devices (id, user_id, name, platform, form_factor, os_version, app_version, auth_public_key, vault_id, created_at, updated_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE EXISTS (
       SELECT 1 FROM users WHERE id = ? AND (sync_reset_at IS NULL OR (sync_reset_at < ? AND ? = 0))
     ) AND NOT EXISTS (
       SELECT 1 FROM encrypted_data_resets WHERE user_id = ? AND completed_at IS NULL AND (started_at IS NOT NULL OR ? = 0)
     ) AND (EXISTS (
       SELECT 1 FROM devices WHERE user_id = ? AND auth_public_key = ? AND revoked_at IS NULL
     ) OR (SELECT COUNT(*) FROM devices WHERE user_id = ? AND revoked_at IS NULL) < ?)
     ON CONFLICT(user_id, auth_public_key) DO UPDATE SET
       -- Keep a live device's custom label on renewal; clients send their hardware name
       -- on re-registration, while explicit renames go through PATCH /devices/:id (#8106).
       name = CASE
         WHEN devices.revoked_at IS NULL AND TRIM(devices.name) != '' THEN devices.name
         ELSE excluded.name
       END,
       platform = excluded.platform,
       -- Same key, same hardware: an older build of the app re-registering
       -- sends no form factor and must not erase the one already known.
       form_factor = COALESCE(excluded.form_factor, devices.form_factor),
       os_version = excluded.os_version,
       app_version = excluded.app_version,
       vault_id = excluded.vault_id,
       updated_at = excluded.updated_at,
       -- Clients keep their device keypair (browser localStorage, desktop
       -- keychain), so a re-login after a revoke lands on this conflict path
       -- and reuses the same row. Leaving revoked_at set handed the client
       -- valid tokens for a device authMiddleware then 403s forever
       -- (AUTH_DEVICE_REVOKED) — signed in, but every authed call dead.
       -- Re-registration already costs a fresh setup token plus a device
       -- challenge signature, i.e. proven account ownership, so un-revoking
       -- here grants nothing a new keypair would not.
       revoked_at = NULL
     RETURNING id`
  )
    .bind(
      candidateDeviceId,
      userId,
      sanitizedName,
      sanitizedPlatform,
      formFactor ?? null,
      osVersion ?? null,
      appVersion,
      authPublicKey,
      sanitizedVaultId,
      now,
      now,
      userId,
      c.get('setupIssuedAt') ?? 0,
      legacyMobile ? 1 : 0,
      userId,
      resetAware ? 1 : 0,
      userId,
      authPublicKey,
      userId,
      MAX_DEVICES_PER_USER
    )
    .all<{ id: string }>()

  const device = results[0]
  if (!device) {
    if (
      !resetAware &&
      (await c.env.DB.prepare(
        `SELECT 1 FROM users WHERE id = ? AND (
           (? = 1 AND sync_reset_at IS NOT NULL) OR EXISTS (
             SELECT 1 FROM encrypted_data_resets WHERE user_id = users.id AND completed_at IS NULL
           )
         )`
      )
        .bind(userId, legacyMobile ? 1 : 0)
        .first())
    ) {
      throw new AppError(
        ErrorCodes.CLIENT_UPGRADE_REQUIRED,
        'Update MemryNote to recover access during or after a cloud reset.',
        426
      )
    }
    const reset = await c.env.DB.prepare(
      `SELECT 1 FROM users WHERE id = ? AND (sync_reset_at >= ? OR EXISTS (
         SELECT 1 FROM encrypted_data_resets WHERE user_id = users.id
         AND started_at IS NOT NULL AND completed_at IS NULL
       ))`
    )
      .bind(userId, c.get('setupIssuedAt') ?? 0)
      .first()
    if (reset) {
      throw new AppError(
        ErrorCodes.AUTH_TOKEN_EXPIRED,
        'Sign in again after cloud reset finishes',
        401
      )
    }
    throw new AppError(
      ErrorCodes.AUTH_DEVICE_LIMIT_REACHED,
      'Maximum device limit reached. Revoke an existing device first.',
      409
    )
  }

  const deviceId = device.id
  const { accessToken, refreshToken } = await issueTokens(
    c.env.DB,
    userId,
    deviceId,
    c.env.JWT_PRIVATE_KEY
  )

  safeWaitUntil(
    c,
    captureBusinessEvent(c.env, 'device_registered', userId, {
      platform: sanitizedPlatform,
      app_version: appVersion
    })
  )

  return c.json({
    success: true,
    deviceId,
    accessToken,
    refreshToken
  })
}
