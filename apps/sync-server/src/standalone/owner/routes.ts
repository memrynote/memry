import type { DatabaseSync } from 'node:sqlite'
import type { Hono } from 'hono'
import { z } from 'zod'
import {
  FirstDeviceSetupRequestSchema,
  RenewSetupTokenRequestSchema
} from '@memry/contracts/auth-api'
import { SelfHostedLoginRequestSchema, type SelfHostedIdentity } from '@memry/contracts/self-hosted'
import { AppError, ErrorCodes } from '../../lib/errors'
import { getPublicKey } from '../../lib/jwt-keys'
import { authMiddleware } from '../../middleware/auth'
import { createRateLimiter } from '../../middleware/rate-limit'
import { setupAuthMiddleware } from '../../middleware/setup-auth'
import { prepareRegistration, verifyDeviceChallenge } from '../../routes/device-registration'
import { issueTokens, signSetupToken, verifyRenewableSetupToken } from '../../services/auth'
import type { AppContext } from '../../types'
import { requireReadyOwner } from '../access'
import { transaction } from '../sqlite/statements'
import { claimOwner, confirmKey, register, retireGrant } from './store'

const setup = FirstDeviceSetupRequestSchema.extend({
  confirmed: z.literal(true),
  kdfSalt: z
    .base64()
    .length(24)
    .regex(/[AQgw]==$/),
  keyVerifier: z
    .base64()
    .length(44)
    .regex(/[AEIMQUYcgkosw048]=$/)
})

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
    const userId = claimOwner(db, identity, credential)
    const setupToken = await signSetupToken(userId, c.env.JWT_PRIVATE_KEY, sessionNonce, {
      identity,
      devicePublicKey
    })
    return c.json({ userId, setupToken, encryptionKeyState: 'unconfigured' })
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
    const { userId, jti, devicePublicKey, sessionNonce, renewableUntil } = claims
    if (
      !sessionNonce ||
      !(await verifyDeviceChallenge(
        devicePublicKey,
        `${challengeNonce}:${jti}`,
        challengeSignature
      ))
    ) {
      throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Invalid device proof', 401)
    }
    transaction(db, () => retireGrant(db, userId, jti))
    const renewed = await signSetupToken(userId, c.env.JWT_PRIVATE_KEY, sessionNonce, {
      identity,
      devicePublicKey,
      renewableUntil
    })
    return c.json({ success: true, setupToken: renewed })
  })
  router.post('/auth/devices', limit('register'), setupAuthMiddleware, async (c) => {
    const registration = await prepareRegistration(
      c,
      await c.req.json().catch(() => null),
      c.get('setupDeviceKey')
    )
    const jti = c.get('tokenJti')!
    const deviceId = register(db, jti, registration)
    const tokens = await issueTokens(
      c.env.DB,
      registration.userId,
      deviceId,
      c.env.JWT_PRIVATE_KEY,
      identity,
      jti
    )
    return c.json({ success: true, deviceId, ...tokens })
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
  router.get('/auth/key-verifier', authMiddleware, async (c) => {
    const userId = c.get('userId')!
    await requireReadyOwner(c.env.DB, userId)
    const key = db
      .prepare('SELECT kdf_salt AS kdfSalt, key_verifier AS keyVerifier FROM users WHERE id = ?')
      .get(userId)
    return c.json({ ...key, encryptionKeyState: 'configured' })
  })
}
