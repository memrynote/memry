import type { DatabaseSync } from 'node:sqlite'
import type { Hono } from 'hono'
import { RenewSetupTokenRequestSchema } from '@memry/contracts/auth-api'
import { SelfHostedLoginRequestSchema, type SelfHostedIdentity } from '@memry/contracts/self-hosted'
import { AppError, ErrorCodes } from '../../lib/errors'
import { getPublicKey } from '../../lib/jwt-keys'
import { authMiddleware } from '../../middleware/auth'
import { createRateLimiter } from '../../middleware/rate-limit'
import { setupAuthMiddleware } from '../../middleware/setup-auth'
import { prepareRegistration, verifyDeviceChallenge } from '../../routes/device-registration'
import { issueTokens, signSetupToken, verifyRenewableSetupToken } from '../../services/auth'
import type { AppContext } from '../../types'
import { transaction } from '../sqlite/statements'
import { claimOwner, confirmKey, readKey, register, retireGrant, setup } from './store'

const limit = (keyPrefix: string) =>
  createRateLimiter({ keyPrefix, maxRequests: 15, windowSeconds: 60 })

export function ownerRoutes(
  router: Hono<AppContext>,
  db: DatabaseSync,
  identity: SelfHostedIdentity
) {
  router.post('/auth/operator', limit('operator'), async (c) => {
    const input = SelfHostedLoginRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
    const { credential, sessionNonce, devicePublicKey } = input.data
    const { userId, encryptionKeyState } = claimOwner(db, identity, credential)
    const setupToken = await signSetupToken(userId, c.env.JWT_PRIVATE_KEY, sessionNonce, {
      identity,
      devicePublicKey,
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
    transaction(db, () => retireGrant(db, userId, jti, encryptionKeyState))
    const renewed = await signSetupToken(userId, c.env.JWT_PRIVATE_KEY, sessionNonce, {
      identity,
      devicePublicKey,
      encryptionKeyState,
      renewableUntil
    })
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
    const jti = c.get('tokenJti')!
    const deviceId = register(db, jti, c.get('setupKeyState')!, registration)
    try {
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
    confirmKey(db, c.get('userId')!, c.get('deviceId')!, registration, input.data)
    return c.json({ success: true })
  })
  router.get('/auth/recovery-info', setupAuthMiddleware, (c) => {
    if (c.get('setupKeyState') !== 'configured')
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Recovery unavailable for initial setup', 409)
    return c.json(readKey(db, c.get('userId')!, c.get('tokenJti')))
  })
  router.get('/auth/key-verifier', authMiddleware, (c) => c.json(readKey(db, c.get('userId')!)))
}
