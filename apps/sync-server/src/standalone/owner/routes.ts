import type { Hono } from 'hono'
import { decodeJwt } from 'jose'
import { RefreshTokenRequestSchema, RenewSetupTokenRequestSchema } from '@memry/contracts/auth-api'
import { SelfHostedLoginRequestSchema } from '@memry/contracts/self-hosted'
import { AppError, ErrorCodes } from '../../lib/errors'
import { getPublicKey } from '../../lib/jwt-keys'
import { authMiddleware } from '../../middleware/auth'
import { createRateLimiter } from '../../middleware/rate-limit'
import { setupAuthMiddleware } from '../../middleware/setup-auth'
import { prepareRegistration, verifyDeviceChallenge } from '../../routes/device-registration'
import { issueTokens, signSetupToken, verifyRenewableSetupToken } from '../../services/auth'
import { listDeviceSigningKeys } from '../../services/device'
import { ownerAccess } from '../access'
import type { PrivateSessions } from './sessions'
import type { AppContext } from '../../types'
import { transaction } from '../sqlite/statements'
import { claimOwner, confirmKey, readKey, register, retireGrant, setup } from './store'

const limit = (keyPrefix: string) =>
  createRateLimiter({ keyPrefix, maxRequests: 15, windowSeconds: 60 })

export function ownerRoutes(router: Hono<AppContext>, sessions: PrivateSessions) {
  const { db, identity } = sessions
  router.post(
    '/auth/refresh',
    createRateLimiter({ keyPrefix: 'refresh', maxRequests: 30, windowSeconds: 60 }),
    async (c) => {
      const input = RefreshTokenRequestSchema.safeParse(await c.req.json().catch(() => null))
      if (!input.success)
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
      return c.json(await sessions.refresh(c, input.data.refreshToken))
    }
  )
  for (const [path, kind] of [
    ['/auth/logout', 'logout'],
    ['/auth/logout-all', 'all']
  ] as const) {
    router.post(path, authMiddleware, async (c) => {
      await ownerAccess(c.env.DB, c.get('userId')!)
      sessions.end(c, { kind })
      return c.json({ success: true })
    })
  }
  router.get('/auth/devices', authMiddleware, limit('signers'), async (c) => {
    const userId = c.get('userId')!
    await ownerAccess(c.env.DB, userId)
    const rows = await listDeviceSigningKeys(c.env.DB, userId)
    return c.json({
      devices: rows.map((d) => ({
        id: d.id,
        name: d.name,
        platform: d.platform,
        signingPublicKey: d.auth_public_key,
        revokedAt: d.revoked_at
      }))
    })
  })
  router.post('/auth/operator', limit('operator'), async (c) => {
    const input = SelfHostedLoginRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
    const { credential, sessionNonce, devicePublicKey } = input.data
    const { userId, encryptionKeyState } = claimOwner(db, identity, credential)
    const setupToken = await signSetupToken(userId, c.env.JWT_PRIVATE_KEY, sessionNonce, {
      identity,
      devicePublicKey,
      setupEpoch: sessions.epoch(devicePublicKey),
      encryptionKeyState
    })
    return c.json({ userId, setupToken, encryptionKeyState })
  })
  router.post('/auth/setup-token/renew', limit('setup-renew'), async (c) => {
    const input = RenewSetupTokenRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
    const { setupToken, challengeNonce, challengeSignature } = input.data
    const claims = await verifyRenewableSetupToken(
      setupToken,
      await getPublicKey(c.env.JWT_PUBLIC_KEY),
      identity
    )
    const { userId, jti, devicePublicKey, sessionNonce, renewableUntil, encryptionKeyState } =
      claims
    if (
      !encryptionKeyState ||
      !sessionNonce ||
      !(await verifyDeviceChallenge(
        devicePublicKey,
        `${challengeNonce}:${jti}`,
        challengeSignature
      ))
    ) {
      throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Invalid device proof', 401)
    }
    if (claims.setupEpoch !== sessions.epoch(devicePublicKey))
      throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Setup grant revoked', 401)
    transaction(db, () => retireGrant(db, userId, jti, encryptionKeyState))
    const renewed = await signSetupToken(userId, c.env.JWT_PRIVATE_KEY, sessionNonce, {
      identity,
      devicePublicKey,
      encryptionKeyState,
      renewableUntil,
      setupEpoch: claims.setupEpoch
    })
    sessions.links.renew(jti, decodeJwt(renewed).jti!)
    return c.json({ success: true, setupToken: renewed })
  })
  // The exclusive SQLite connection lives as long as this signer. A crash drops
  // its reservations, not the durable record that a setup grant was consumed.
  db.exec('CREATE TEMP TABLE signing_registrations (jti TEXT PRIMARY KEY NOT NULL)')
  const release = db.prepare('DELETE FROM temp.signing_registrations WHERE jti = ?')
  router.post('/auth/devices', limit('register'), setupAuthMiddleware, async (c) => {
    const registration = await prepareRegistration(
      c,
      await c.req.json().catch(() => null),
      c.get('setupDeviceKey')
    )
    const { jti } = sessions.setup(c)
    const { deviceId, replaced } = register(db, jti, c.get('setupKeyState')!, registration)
    try {
      sessions.links.registered(jti)
      if (replaced) sessions.retired(registration.userId, deviceId)
      const tokens = await issueTokens(
        c.env.DB,
        registration.userId,
        deviceId,
        c.env.JWT_PRIVATE_KEY,
        identity,
        jti
      )
      return c.json({ success: true, deviceId, ...tokens })
    } finally {
      release.run(jti)
    }
  })
  router.post('/auth/setup', authMiddleware, async (c) => {
    const input = setup.safeParse(await c.req.json().catch(() => null))
    if (!input.success)
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Confirm a valid recovery key', 400)
    const registration = c.get('registrationId')
    if (!registration)
      throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Missing registration', 401)
    const userId = c.get('userId')!
    const retired = confirmKey(db, userId, c.get('deviceId')!, registration, input.data)
    for (const deviceId of retired) sessions.retired(userId, deviceId)
    return c.json({ success: true })
  })
  router.get('/auth/recovery-info', setupAuthMiddleware, (c) => {
    if (c.get('setupKeyState') !== 'configured')
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Recovery unavailable for initial setup', 409)
    sessions.setup(c)
    return c.json(readKey(db, c.get('userId')!))
  })
  router.get('/auth/key-verifier', authMiddleware, (c) => c.json(readKey(db, c.get('userId')!)))
}
