import { Hono, type Context } from 'hono'
import { jwtVerify, createRemoteJWKSet, SignJWT } from 'jose'

import { z } from 'zod'

import {
  RequestOtpRequestSchema,
  VerifyOtpRequestSchema,
  FirstDeviceSetupRequestSchema,
  RefreshTokenRequestSchema,
  NativeOAuthSchema,
  OAuthCallbackSchema,
  RenewSetupTokenRequestSchema,
  EmailChangeRequestSchema,
  EmailChangeVerifySchema,
  DeleteAccountRequestSchema,
  type EncryptionKeyState
} from '@memry/contracts/auth-api'
import { buildOtpEmailHtml } from '../emails/otp-template'
import { AppError, ErrorCodes } from '../lib/errors'
import { isJwtExpiredError } from '../lib/jwt-errors'
import { createLogger } from '../lib/logger'
import { getPrivateKey, getPublicKey } from '../lib/jwt-keys'
import { authMiddleware } from '../middleware/auth'
import { createRateLimiter } from '../middleware/rate-limit'
import { setupAuthMiddleware } from '../middleware/setup-auth'
import {
  revokeDeviceTokens,
  rotateRefreshToken,
  signSetupToken,
  verifyRenewableSetupToken
} from '../services/auth'
import { isActiveDeviceKey, listDeviceSigningKeys } from '../services/device'
import { sendEmail } from '../services/email'
import {
  generateOtp,
  storeOtp,
  verifyOtp,
  checkEmailRateLimit,
  hasStagingTestOtp,
  isStagingTestOtpEmail,
  matchesStagingTestOtp
} from '../services/otp'
import {
  getOrCreateUserByEmail,
  getUserByEmail,
  getUserById,
  updateUser,
  updateUserEmail,
  type User
} from '../services/user'
import { resolveEncryptionKeyState, setupUserEncryptionKey } from '../services/user-encryption'
import { signCheckoutToken } from '../services/checkout-token'
import {
  applyPlanChange,
  createPaddlePortalSession,
  getBillingStatus,
  getPaddleInvoicePdfUrl,
  listPaddleInvoices,
  previewPlanChange,
  reconcilePaddleTransaction
} from '../services/paddle-billing'
import {
  ensureLocalAdminPaidSyncAccess,
  ensureLocalAdminPaidSyncAccessForUser,
  getSyncEntitlement,
  isPaidSyncEntitlementActive
} from '../services/entitlements'
import { captureBusinessEvent, captureServerError, safeWaitUntil } from '../services/analytics'
import { addSignupToIosBetaSegment } from '../services/ios-beta'
import { deleteUserData } from '../services/account-deletion'
import type { AppContext, Bindings } from '../types'
import { registerDevice, verifyDeviceChallenge } from './device-registration'

const logger = createLogger('Auth')

const OTP_EXPIRY_MINUTES = 10
const STAGING_TEST_OTP_IP_MULTIPLIER = 10
const CHECKOUT_TOKEN_TTL_SECONDS = 10 * 60

const otpIpRateLimit = createRateLimiter({
  maxRequests: 10,
  windowSeconds: 3600,
  keyPrefix: 'otp-ip',
  // Staging/dev agents share one IP across parallel sign-ins; widen the bucket
  // only when the staging test OTP secrets are configured, never in production.
  getElevatedLimits: (c) => (hasStagingTestOtp(c.env) ? STAGING_TEST_OTP_IP_MULTIPLIER : null)
})

const refreshRateLimit = createRateLimiter({
  maxRequests: 30,
  windowSeconds: 60,
  keyPrefix: 'refresh'
})

const recoveryIpRateLimit = createRateLimiter({
  maxRequests: 3,
  windowSeconds: 600,
  keyPrefix: 'recovery-ip'
})

// A legitimate setup renews at most a handful of times while its user hunts
// for a recovery phrase; this only exists to cap signature-probing.
const setupRenewRateLimit = createRateLimiter({
  maxRequests: 10,
  windowSeconds: 600,
  keyPrefix: 'setup-renew'
})

const handleOtpRequest = async (c: Parameters<typeof otpIpRateLimit>[0]): Promise<Response> => {
  const body = await c.req.json()
  const parsed = RequestOtpRequestSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }

  const { email } = parsed.data

  if (isStagingTestOtpEmail(c.env, email)) {
    return c.json({ success: true, expiresIn: OTP_EXPIRY_MINUTES * 60 })
  }

  await checkEmailRateLimit(c.env.DB, email)

  const code = generateOtp()
  await storeOtp(c.env.DB, email, code, c.env.OTP_HMAC_KEY)

  const html = buildOtpEmailHtml(code, OTP_EXPIRY_MINUTES)
  await sendEmail(
    email,
    'Your MemryNote verification code',
    html,
    c.env.RESEND_API_KEY,
    undefined,
    c.env
  )

  return c.json({ success: true, expiresIn: OTP_EXPIRY_MINUTES * 60 })
}

const validateGoogleIdToken = async (
  idToken: string,
  expectedAudience: string | string[]
): Promise<{ email: string; sub: string; name?: string }> => {
  const JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))

  const { payload } = await jwtVerify(idToken, JWKS, {
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience: expectedAudience
  })

  if (!payload.email || payload.email_verified !== true) {
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Google account email not verified', 401)
  }

  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
    email: payload.email as string,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
    sub: payload.sub as string,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
    name: payload.name as string | undefined
  }
}

const OAUTH_STATE_EXPIRY = '5m'

export const generateOAuthState = async (
  privateKeyPem: string,
  redirectUri?: string
): Promise<string> => {
  const privateKey = await getPrivateKey(privateKeyPem)
  const claims: Record<string, unknown> = { type: 'oauth_state', nonce: crypto.randomUUID() }
  if (redirectUri) {
    claims.redirect_uri = redirectUri
  }
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuedAt()
    .setIssuer('memry-sync')
    .setAudience('memry-client')
    .setExpirationTime(OAUTH_STATE_EXPIRY)
    .sign(privateKey)
}

export const verifyOAuthState = async (
  state: string,
  publicKeyPem: string
): Promise<{ redirectUri?: string }> => {
  const publicKey = await getPublicKey(publicKeyPem)
  const { payload } = await jwtVerify(state, publicKey, {
    algorithms: ['EdDSA'],
    issuer: 'memry-sync',
    audience: 'memry-client'
  })
  if (payload.type !== 'oauth_state') {
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Invalid OAuth state token type', 401)
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
  return { redirectUri: payload.redirect_uri as string | undefined }
}

const isLoopbackRedirect = (uri: string): boolean =>
  /^http:\/\/127\.0\.0\.1(:\d+)?(\/.*)?$/.test(uri)

// Google requires a "Desktop app" OAuth client for the 127.0.0.1 loopback the
// desktop app uses, and a "Web application" client for the site's https
// redirect. Same code path, different credential — pick by redirect type.
// Falls back to the web client when the desktop client isn't configured.
const resolveGoogleClient = (
  env: Bindings,
  redirectUri: string
): { clientId: string; clientSecret: string } => {
  if (
    isLoopbackRedirect(redirectUri) &&
    env.GOOGLE_DESKTOP_CLIENT_ID &&
    env.GOOGLE_DESKTOP_CLIENT_SECRET
  ) {
    return {
      clientId: env.GOOGLE_DESKTOP_CLIENT_ID,
      clientSecret: env.GOOGLE_DESKTOP_CLIENT_SECRET
    }
  }
  return { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
}

const resolveAuthAccountState = async (
  db: D1Database,
  user: Pick<User, 'id' | 'kdf_salt' | 'key_confirmed_at'>
): Promise<{ isPaid: boolean; encryptionKeyState: EncryptionKeyState }> => {
  const [entitlement, encryptionKeyState] = await Promise.all([
    getSyncEntitlement(db, user.id),
    resolveEncryptionKeyState(db, user)
  ])
  return {
    isPaid: isPaidSyncEntitlementActive(entitlement),
    encryptionKeyState
  }
}

interface CompleteSignInParams {
  user: User
  email: string
  isNewUser: boolean
  sessionNonce?: string
  devicePublicKey?: string
  includeKnownDevice: boolean
  analyticsProperties: Record<string, string>
}

const completeSignIn = async (
  c: Context<AppContext>,
  {
    user,
    email,
    isNewUser,
    sessionNonce,
    devicePublicKey,
    includeKnownDevice,
    analyticsProperties
  }: CompleteSignInParams
): Promise<Response> => {
  await ensureLocalAdminPaidSyncAccess(
    c.env.DB,
    c.env.ENVIRONMENT,
    email,
    user.id,
    c.env.LOCAL_ADMIN_SYNC_EMAILS
  )

  const [{ isPaid, encryptionKeyState }, setupToken, knownDevice] = await Promise.all([
    resolveAuthAccountState(c.env.DB, user),
    signSetupToken(user.id, c.env.JWT_PRIVATE_KEY, sessionNonce, {
      devicePublicKey
    }),
    includeKnownDevice && Boolean(user.kdf_salt)
      ? isActiveDeviceKey(c.env.DB, user.id, devicePublicKey)
      : Promise.resolve(false)
  ])

  safeWaitUntil(
    c,
    captureBusinessEvent(
      c.env,
      isNewUser ? 'user_signed_up' : 'user_logged_in',
      user.id,
      analyticsProperties
    )
  )
  if (isNewUser) safeWaitUntil(c, addSignupToIosBetaSegment(c.env, user.email))

  return c.json({
    success: true,
    isNewUser,
    needsSetup: !user.kdf_salt,
    ...(includeKnownDevice ? { knownDevice } : {}),
    isPaid,
    encryptionKeyState,
    setupToken
  })
}

export const auth = new Hono<AppContext>()

// POST /otp/request
auth.post('/otp/request', otpIpRateLimit, async (c) => {
  return handleOtpRequest(c)
})

// POST /otp/resend
// Same as /otp/request: a resend after the pending code expired must send a
// fresh one (#2940). /otp/request already answers every address alike, so
// this adds no account-enumeration signal.
auth.post('/otp/resend', otpIpRateLimit, async (c) => {
  return handleOtpRequest(c)
})

// POST /otp/verify
auth.post('/otp/verify', otpIpRateLimit, async (c) => {
  const body = await c.req.json()
  const parsed = VerifyOtpRequestSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }

  const { email, code, sessionNonce, devicePublicKey } = parsed.data

  if (!(await matchesStagingTestOtp(c.env, email, code))) {
    await verifyOtp(c.env.DB, email, code, c.env.OTP_HMAC_KEY)
  }

  const { user, isNewUser } = await getOrCreateUserByEmail(c.env.DB, email, {
    authMethod: 'otp'
  })

  await updateUser(c.env.DB, user.id, { email_verified: 1 })

  return completeSignIn(c, {
    user,
    email,
    isNewUser,
    sessionNonce,
    devicePublicKey,
    includeKnownDevice: true,
    analyticsProperties: { auth_method: 'otp' }
  })
})

// GET /oauth/:provider
auth.get('/oauth/:provider', async (c) => {
  const provider = c.req.param('provider')
  if (provider !== 'google') {
    throw new AppError(ErrorCodes.AUTH_INVALID_PROVIDER, 'Unsupported OAuth provider', 400)
  }

  const clientRedirectUri = c.req.query('redirect_uri')
  const redirectUri = clientRedirectUri ?? c.env.GOOGLE_REDIRECT_URI

  const isLoopback = clientRedirectUri != null && isLoopbackRedirect(clientRedirectUri)
  const isConfiguredWeb =
    clientRedirectUri != null && clientRedirectUri === c.env.WEB_OAUTH_REDIRECT_URI

  if (clientRedirectUri && !isLoopback && !isConfiguredWeb) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      'redirect_uri must be a 127.0.0.1 loopback address or the configured web origin',
      400
    )
  }

  const state = await generateOAuthState(c.env.JWT_PRIVATE_KEY, redirectUri)
  const { clientId } = resolveGoogleClient(c.env, redirectUri)

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    access_type: 'offline',
    state
  })

  return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`)
})

// POST /oauth/:provider/callback
auth.post('/oauth/:provider/callback', async (c) => {
  const provider = c.req.param('provider')
  if (provider !== 'google') {
    throw new AppError(ErrorCodes.AUTH_INVALID_PROVIDER, 'Unsupported OAuth provider', 400)
  }

  const body = await c.req.json()
  const parsed = OAuthCallbackSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid callback body', 400)
  }

  const { code, state, sessionNonce, devicePublicKey } = parsed.data

  const statePayload = await verifyOAuthState(state, c.env.JWT_PUBLIC_KEY)
  const redirectUri = statePayload.redirectUri ?? c.env.GOOGLE_REDIRECT_URI
  const { clientId, clientSecret } = resolveGoogleClient(c.env, redirectUri)

  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code'
    })
  })

  if (!tokenResponse.ok) {
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Failed to exchange authorization code', 401)
  }

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- untyped JSON body from the request or upstream response; a runtime parser would change which inputs are accepted
  const tokenData = (await tokenResponse.json()) as { id_token?: string }
  if (!tokenData.id_token) {
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'No ID token in response', 401)
  }

  const claims = await validateGoogleIdToken(tokenData.id_token, clientId)

  const { user, isNewUser } = await getOrCreateUserByEmail(c.env.DB, claims.email, {
    authMethod: 'oauth',
    authProvider: 'google',
    authProviderId: claims.sub
  })

  return completeSignIn(c, {
    user,
    email: claims.email,
    isNewUser,
    sessionNonce,
    devicePublicKey,
    includeKnownDevice: true,
    analyticsProperties: {
      auth_method: 'oauth',
      auth_provider: 'google'
    }
  })
})

// POST /oauth/:provider/native
//
// The mobile counterpart of the callback above. The iOS app obtains an ID
// token through an authorization-code exchange with PKCE, the Android app
// through Credential Manager; each token's audience is that platform's client,
// and either is accepted. The audience is not chosen by `x-memry-client`,
// because chapter 11 §11.3 reads a malformed header as absent and a sign-in
// must not depend on it.
auth.post('/oauth/:provider/native', async (c) => {
  const provider = c.req.param('provider')
  if (provider !== 'google') {
    throw new AppError(ErrorCodes.AUTH_INVALID_PROVIDER, 'Unsupported OAuth provider', 400)
  }

  const audiences = [c.env.GOOGLE_IOS_CLIENT_ID, c.env.GOOGLE_ANDROID_SERVER_CLIENT_ID].filter(
    (id): id is string => Boolean(id)
  )

  if (audiences.length === 0) {
    // Loud rather than falling back to the web client: validating against the
    // wrong audience would accept a token minted for a different app.
    throw new AppError(
      ErrorCodes.AUTH_INVALID_PROVIDER,
      'Native Google sign-in is not configured on this deployment',
      501
    )
  }

  const body = await c.req.json()
  const parsed = NativeOAuthSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }

  const { idToken, sessionNonce, devicePublicKey } = parsed.data
  const expectedAudience = audiences.length === 1 ? audiences[0] : audiences
  const claims = await validateGoogleIdToken(idToken, expectedAudience)

  const { user, isNewUser } = await getOrCreateUserByEmail(c.env.DB, claims.email, {
    authMethod: 'oauth',
    authProvider: 'google',
    authProviderId: claims.sub
  })

  return completeSignIn(c, {
    user,
    email: claims.email,
    isNewUser,
    sessionNonce,
    devicePublicKey,
    includeKnownDevice: false,
    analyticsProperties: {
      auth_method: 'oauth',
      auth_provider: 'google',
      surface: 'mobile'
    }
  })
})

// POST /setup-token/renew
//
// #1202: the setup token is minted at sign-in but first used minutes later,
// once the user has found their 24-word recovery phrase. It sat idle for its
// whole 5-minute life and then died, stranding the reinstall.
//
// Renewal is deliberately NOT a bearer operation. It requires a signature from
// the device key the client committed at sign-in, so a setup token lifted from
// a log or an intercepted response is worth exactly the same five minutes it
// was worth before. Presenting a grant retires it, so only one setup token is
// ever redeemable, and `renewable_until` is signed into the grant at mint time
// so the chain cannot outlive its original window.
auth.post('/setup-token/renew', setupRenewRateLimit, async (c) => {
  const body = await c.req.json()
  const parsed = RenewSetupTokenRequestSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }

  const { setupToken, challengeNonce, challengeSignature } = parsed.data

  let publicKey: CryptoKey
  try {
    publicKey = await getPublicKey(c.env.JWT_PUBLIC_KEY)
  } catch {
    throw new AppError(ErrorCodes.INTERNAL_ERROR, 'Invalid JWT verify key configuration', 500)
  }

  const claims = await verifyRenewableSetupToken(setupToken, publicKey)

  const isValid = await verifyDeviceChallenge(
    claims.devicePublicKey,
    `${challengeNonce}:${claims.jti}`,
    challengeSignature
  )
  if (!isValid) {
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Device challenge verification failed', 401)
  }

  // Same single-use ledger POST /devices writes, so a renewed-away token can
  // never also register a device. expires_at is the chain deadline rather than
  // now+5m: cleanup must not drop the row while the chain is still alive, or
  // the retired jti would become renewable a second time.
  const consumed = await c.env.DB.prepare(
    'INSERT OR IGNORE INTO consumed_setup_tokens (jti, user_id, expires_at) VALUES (?, ?, ?)'
  )
    .bind(claims.jti, claims.userId, claims.renewableUntil)
    .run()

  if ((consumed.meta.changes ?? 0) === 0) {
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Setup token already used', 401)
  }

  const renewed = await signSetupToken(claims.userId, c.env.JWT_PRIVATE_KEY, claims.sessionNonce, {
    devicePublicKey: claims.devicePublicKey,
    renewableUntil: claims.renewableUntil
  })

  logger.info('Setup token renewed for an in-progress device setup', { userId: claims.userId })

  return c.json({ success: true, setupToken: renewed })
})

auth.post('/devices', setupAuthMiddleware, registerDevice)

// GET /recovery-info
auth.get('/recovery-info', setupAuthMiddleware, async (c) => {
  const userId = c.get('userId')!

  const user = await getUserById(c.env.DB, userId)
  if (!user) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'User not found', 404)
  }

  if (!user.kdf_salt) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'No encryption keys configured', 400)
  }

  return c.json({
    kdfSalt: user.kdf_salt,
    keyVerifier: user.key_verifier,
    encryptionKeyState: await resolveEncryptionKeyState(c.env.DB, user)
  })
})

// GET /key-verifier — same payload as /recovery-info but for an ESTABLISHED
// session (access token). Desktop uses it to check whether the locally stored
// master key still matches the account (vault-key mismatch detection); setup
// tokens are long gone by then, so /recovery-info cannot serve this case.
auth.get('/key-verifier', authMiddleware, async (c) => {
  const userId = c.get('userId')!

  const user = await getUserById(c.env.DB, userId)
  if (!user) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'User not found', 404)
  }

  if (!user.kdf_salt) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'No encryption keys configured', 400)
  }

  return c.json({
    kdfSalt: user.kdf_salt,
    keyVerifier: user.key_verifier,
    encryptionKeyState: await resolveEncryptionKeyState(c.env.DB, user)
  })
})

// oxlint-disable-next-line typescript/no-deprecated -- zod 4 top-level validators accept different inputs than the shipped string validators
const RecoveryQuerySchema = z.object({ email: z.string().email() })
const BillingReconcileSchema = z.object({
  transactionId: z.string().trim().min(1).optional()
})
// `believer` is deliberately absent: it is a one-time purchase, not a recurring plan.
const BillingChangePlanSchema = z.object({
  plan: z.enum(['plus', 'pro']),
  cadence: z.enum(['monthly', 'annual'])
})

async function generateDummyRecoveryData(
  email: string,
  secret: string
): Promise<{ kdfSalt: string; keyVerifier: string }> {
  const encoder = new TextEncoder()
  const saltHash = await crypto.subtle.digest('SHA-256', encoder.encode(email + secret + 'salt'))
  const verifierHash = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(email + secret + 'verifier')
  )

  const saltBytes = new Uint8Array(saltHash).slice(0, 16)
  const verifierBytes = new Uint8Array(verifierHash)

  return {
    kdfSalt: btoa(String.fromCharCode(...saltBytes)),
    keyVerifier: btoa(String.fromCharCode(...verifierBytes))
  }
}

auth.get('/recovery', recoveryIpRateLimit, async (c) => {
  const parsed = RecoveryQuerySchema.safeParse({ email: c.req.query('email') })
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Valid email is required', 400)
  }

  // Anti-enumeration: always run BOTH the DB lookup and the dummy computation
  // regardless of whether the user exists, then select the response deterministically
  // with a single response shape. This keeps wall-clock timing and JSON serialization
  // side-channels identical between the "user exists" and "user does not exist" paths.
  const [user, dummy] = await Promise.all([
    getUserByEmail(c.env.DB, parsed.data.email),
    generateDummyRecoveryData(parsed.data.email, c.env.RECOVERY_DUMMY_SECRET)
  ])

  const hasRealRecovery = Boolean(user?.kdf_salt && user?.key_verifier)
  const response = {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
    kdfSalt: hasRealRecovery ? (user!.kdf_salt as string) : dummy.kdfSalt,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
    keyVerifier: hasRealRecovery ? (user!.key_verifier as string) : dummy.keyVerifier
  }
  return c.json(response)
})

// POST /setup — requires authenticated device (access token). Legacy clients
// only write while `kdf_salt IS NULL`. Clients sending `confirmed: true` stamp
// `key_confirmed_at` and may atomically replace a legacy unconfirmed key only
// when zero synced cloud rows exist for the user.
auth.post('/setup', authMiddleware, async (c) => {
  const body = await c.req.json()
  const parsed = FirstDeviceSetupRequestSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }

  const userId = c.get('userId')!
  const { kdfSalt, keyVerifier, confirmed } = parsed.data

  const updated = await setupUserEncryptionKey(c.env.DB, {
    userId,
    kdfSalt,
    keyVerifier,
    confirmed
  })

  if (!updated) {
    const user = await getUserById(c.env.DB, userId)
    if (!user) {
      throw new AppError(ErrorCodes.NOT_FOUND, 'User not found', 404)
    }
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Device setup already completed', 409)
  }

  return c.json({ success: true })
})

// GET /auth/devices — the signing-key directory: every device of the user,
// revoked ones included with `revokedAt` set, so items they signed before
// revocation stay verifiable. The device-management list is `GET /devices`.
const devicesRateLimit = createRateLimiter({
  maxRequests: 60,
  windowSeconds: 60,
  keyPrefix: 'devices-list'
})

auth.get('/devices', authMiddleware, devicesRateLimit, async (c) => {
  const userId = c.get('userId')!
  const devices = await listDeviceSigningKeys(c.env.DB, userId)

  return c.json({
    devices: devices.map((d) => ({
      id: d.id,
      name: d.name,
      platform: d.platform,
      signingPublicKey: d.auth_public_key,
      revokedAt: d.revoked_at
    }))
  })
})

auth.post('/checkout-token', authMiddleware, async (c) => {
  const userId = c.get('userId')!
  const expiresAt = Math.floor(Date.now() / 1000) + CHECKOUT_TOKEN_TTL_SECONDS
  // The token is the only thing the landing checkout can trust when the user arrives from the
  // desktop deep link with no web session, so it has to carry the "already subscribed" bit.
  // Without it the checkout page would happily sell a second, parallel subscription.
  // A failed lookup must not block minting: the checkout API re-checks server-side anyway, and a
  // first-time buyer losing checkout over a billing read is worse than an omitted hint.
  const entitlement = await getSyncEntitlement(c.env.DB, userId).catch(() => null)
  const checkoutToken = await signCheckoutToken(c.env.PADDLE_CHECKOUT_TOKEN_SECRET, {
    userId,
    exp: expiresAt,
    plan: entitlement?.plan,
    cadence: entitlement?.cadence ?? undefined,
    // An App Store grant counts too: buying Paddle on top of it would bill the user twice.
    hasSubscription: Boolean(
      entitlement?.status === 'active' &&
      (entitlement.paddle_subscription_id || entitlement.source === 'app_store')
    )
  })

  return c.json({ checkoutToken, expiresAt })
})

auth.get('/billing', authMiddleware, async (c) => {
  const userId = c.get('userId')!
  await ensureLocalAdminPaidSyncAccessForUser(
    c.env.DB,
    c.env.ENVIRONMENT,
    userId,
    c.env.LOCAL_ADMIN_SYNC_EMAILS
  )
  return c.json(await getBillingStatus(c.env.DB, userId))
})

auth.post('/billing/reconcile', authMiddleware, async (c) => {
  const body = await c.req.json()
  const parsed = BillingReconcileSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid billing reconcile request', 400)
  }

  const userId = c.get('userId')!
  if (parsed.data.transactionId) {
    await reconcilePaddleTransaction(c.env, userId, parsed.data.transactionId)
  }
  await ensureLocalAdminPaidSyncAccessForUser(
    c.env.DB,
    c.env.ENVIRONMENT,
    userId,
    c.env.LOCAL_ADMIN_SYNC_EMAILS
  )

  return c.json(await getBillingStatus(c.env.DB, userId))
})

auth.post('/billing/portal-session', authMiddleware, async (c) => {
  const userId = c.get('userId')!
  return c.json(await createPaddlePortalSession(c.env, userId))
})

auth.post('/billing/change-plan/preview', authMiddleware, async (c) => {
  const parsed = BillingChangePlanSchema.safeParse(await c.req.json())
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid plan change request', 400)
  }

  const userId = c.get('userId')!
  return c.json(await previewPlanChange(c.env, userId, parsed.data.plan, parsed.data.cadence))
})

auth.post('/billing/change-plan', authMiddleware, async (c) => {
  const parsed = BillingChangePlanSchema.safeParse(await c.req.json())
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid plan change request', 400)
  }

  const userId = c.get('userId')!
  await applyPlanChange(c.env, userId, parsed.data.plan, parsed.data.cadence)
  return c.json(await getBillingStatus(c.env.DB, userId))
})

auth.get('/billing/invoices', authMiddleware, async (c) => {
  const userId = c.get('userId')!
  const invoices = await listPaddleInvoices(c.env, userId)
  return c.json({ invoices })
})

auth.get('/billing/invoices/:id/pdf', authMiddleware, async (c) => {
  const userId = c.get('userId')!
  const url = await getPaddleInvoicePdfUrl(c.env, userId, c.req.param('id'))
  return c.json({ url })
})

const ExpiredRefreshClaimsSchema = z.object({
  type: z.literal('refresh'),
  sub: z.string().min(1),
  device_id: z.string().min(1)
})

const readExpiredRefreshClaims = (err: unknown): { sub: string; device_id: string } | null => {
  if (typeof err !== 'object' || err === null || !('payload' in err)) {
    return null
  }
  const parsed = ExpiredRefreshClaimsSchema.safeParse(err.payload)
  return parsed.success ? { sub: parsed.data.sub, device_id: parsed.data.device_id } : null
}

const assertDeviceNotRevoked = async (
  db: D1Database,
  userId: string,
  deviceId: string
): Promise<void> => {
  const device = await db
    .prepare('SELECT revoked_at FROM devices WHERE id = ? AND user_id = ?')
    .bind(deviceId, userId)
    .first<{ revoked_at: number | null }>()
  if (device?.revoked_at) {
    throw new AppError(ErrorCodes.AUTH_DEVICE_REVOKED, 'Device has been revoked', 403)
  }
}

// POST /refresh
auth.post('/refresh', refreshRateLimit, async (c) => {
  const body = await c.req.json()
  const parsed = RefreshTokenRequestSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }

  const { refreshToken } = parsed.data

  let claims: { sub?: string; device_id?: string; type?: string }
  try {
    const publicKey = await getPublicKey(c.env.JWT_PUBLIC_KEY)
    const result = await jwtVerify(refreshToken, publicKey, {
      algorithms: ['EdDSA'],
      issuer: 'memry-sync',
      audience: 'memry-client'
    })
    claims = result.payload
  } catch (err) {
    if (isJwtExpiredError(err)) {
      const expiredClaims = readExpiredRefreshClaims(err)
      if (expiredClaims) {
        await assertDeviceNotRevoked(c.env.DB, expiredClaims.sub, expiredClaims.device_id)
      }
      throw new AppError(ErrorCodes.AUTH_TOKEN_EXPIRED, 'Refresh token has expired', 401)
    }
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Invalid refresh token', 401)
  }

  if (claims.type !== 'refresh' || !claims.sub || !claims.device_id) {
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Invalid refresh token claims', 401)
  }

  await assertDeviceNotRevoked(c.env.DB, claims.sub, claims.device_id)

  const tokens = await rotateRefreshToken(
    c.env.DB,
    refreshToken,
    claims.sub,
    claims.device_id,
    c.env.JWT_PRIVATE_KEY
  )

  return c.json({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresIn: 900
  })
})

auth.post('/logout', authMiddleware, async (c) => {
  const deviceId = c.get('deviceId')!

  try {
    await revokeDeviceTokens(c.env.DB, deviceId)
  } catch (err) {
    // captureServerError logs + pushes to PostHog; logout still succeeds
    safeWaitUntil(
      c,
      captureServerError(c.env, {
        error: err,
        method: c.req.method,
        path: c.req.path,
        source: 'auth',
        action: 'logout_revoke_tokens',
        statusCode: 500,
        handled: true,
        userId: c.get('userId'),
        deviceId
      })
    )
  }

  return c.json({ success: true })
})

// POST /email/change — request OTP to new email address
auth.post('/email/change', authMiddleware, async (c) => {
  const body = await c.req.json()
  const parsed = EmailChangeRequestSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }
  const { newEmail } = parsed.data
  const existing = await getUserByEmail(c.env.DB, newEmail)
  if (existing) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Email already in use', 409)
  }
  // Rate-limit per target address so this endpoint can't be used to bomb an
  // arbitrary inbox with "Confirm your new MemryNote email" messages (mirrors
  // /otp/request).
  await checkEmailRateLimit(c.env.DB, newEmail)
  const code = generateOtp()
  await storeOtp(c.env.DB, newEmail, code, c.env.OTP_HMAC_KEY)
  const html = buildOtpEmailHtml(code, OTP_EXPIRY_MINUTES)
  await sendEmail(
    newEmail,
    'Confirm your new MemryNote email',
    html,
    c.env.RESEND_API_KEY,
    undefined,
    c.env
  )
  return c.json({ success: true, expiresIn: OTP_EXPIRY_MINUTES * 60 })
})

// POST /email/change/verify — verify OTP and update email
auth.post('/email/change/verify', authMiddleware, async (c) => {
  const body = await c.req.json()
  const parsed = EmailChangeVerifySchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }
  const { newEmail, code } = parsed.data
  const existing = await getUserByEmail(c.env.DB, newEmail)
  if (existing) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Email already in use', 409)
  }
  await verifyOtp(c.env.DB, newEmail, code, c.env.OTP_HMAC_KEY)
  const userId = c.get('userId')!
  await updateUserEmail(c.env.DB, userId, newEmail)
  return c.json({ success: true })
})

// POST /logout-all — revoke all devices and refresh tokens for the authenticated user
auth.post('/logout-all', authMiddleware, async (c) => {
  const userId = c.get('userId')!
  const now = Math.floor(Date.now() / 1000)
  await c.env.DB.batch([
    c.env.DB.prepare(
      'UPDATE devices SET revoked_at = ?, updated_at = ? WHERE user_id = ? AND revoked_at IS NULL'
    ).bind(now, now, userId),
    c.env.DB.prepare(
      'UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ? AND revoked = 0'
    ).bind(userId)
  ])
  return c.json({ success: true })
})

// DELETE /account — irreversibly delete the authenticated user's account after OTP verification
auth.delete('/account', authMiddleware, async (c) => {
  const body = await c.req.json()
  const parsed = DeleteAccountRequestSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }
  const userId = c.get('userId')!
  const user = await getUserById(c.env.DB, userId)
  if (!user) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'User not found', 404)
  }
  await verifyOtp(c.env.DB, user.email, parsed.data.code, c.env.OTP_HMAC_KEY)
  await deleteUserData(c.env, userId, user.email)
  return c.json({ success: true })
})
