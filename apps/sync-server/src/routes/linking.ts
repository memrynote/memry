import { Hono, type Context } from 'hono'
import { z } from 'zod'

import { AppError, ErrorCodes } from '../lib/errors'
import { authMiddleware, optionalAuthMiddleware } from '../middleware/auth'
import { createRateLimiter } from '../middleware/rate-limit'
import {
  createLinkingSession,
  getSession,
  transitionToScanned,
  transitionToApproved,
  transitionToCompleted
} from '../services/linking'
import { mirrorSession, notifyApproval, notifyScan } from './notifications'
import { assertSyncAccess, ensureLocalAdminPaidSyncAccessForUser } from '../services/entitlements'
import { isStandalone, requireReadyOwner } from '../standalone/access'
import type { AppContext } from '../types'

// Key linking buckets by the request's sessionId so concurrent devices and
// repeated attempts get independent budgets. These routes are unauthenticated;
// keying by IP would collapse every local profile (and devices behind one NAT)
// into one shared bucket. Falls back to userId/IP when the body has no sessionId.
const sessionIdentifier = async (c: Context<AppContext>): Promise<string | null> => {
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- untyped JSON body from the request or upstream response; a runtime parser would change which inputs are accepted
    const body = (await c.req.json()) as { sessionId?: unknown }
    return typeof body?.sessionId === 'string' ? `session:${body.sessionId}` : null
  } catch {
    return null
  }
}

const linkingRateLimit = createRateLimiter({
  maxRequests: 5,
  windowSeconds: 300,
  keyPrefix: 'linking',
  identifier: sessionIdentifier
})

// Polled by the new device every few seconds while it waits for approval, so
// the budget must comfortably exceed that cadence for a single session.
const linkingCompleteRateLimit = createRateLimiter({
  maxRequests: 30,
  windowSeconds: 60,
  keyPrefix: 'linking_complete',
  identifier: sessionIdentifier
})

const InitiateLinkingSchema = z.object({
  ephemeralPublicKey: z.string().min(1)
})

const ScanLinkingSchema = z.object({
  // oxlint-disable-next-line typescript/no-deprecated -- zod 4 top-level validators accept different inputs than the shipped string validators
  sessionId: z.string().uuid(),
  newDevicePublicKey: z.string().min(1),
  newDeviceConfirm: z.string().min(1),
  linkingSecret: z.string().min(1),
  scanConfirm: z.string().min(1),
  scanProof: z.string().min(1),
  deviceName: z.string().min(1).max(100),
  devicePlatform: z.string().min(1).max(50)
})

const ApproveLinkingSchema = z.object({
  // oxlint-disable-next-line typescript/no-deprecated -- zod 4 top-level validators accept different inputs than the shipped string validators
  sessionId: z.string().uuid(),
  encryptedMasterKey: z.string().min(1),
  encryptedKeyNonce: z.string().min(1),
  keyConfirm: z.string().min(1),
  encryptedProviderAuth: z.string().min(1).optional(),
  encryptedProviderAuthNonce: z.string().min(1).optional(),
  providerAuthConfirm: z.string().min(1).optional(),
  providerAuthVersion: z.literal(1).optional(),
  encryptedVaultTransfer: z.string().min(1).optional(),
  encryptedVaultTransferNonce: z.string().min(1).optional(),
  vaultTransferConfirm: z.string().min(1).optional(),
  vaultTransferVersion: z.literal(1).optional()
})

const CompleteLinkingSchema = z.object({
  // oxlint-disable-next-line typescript/no-deprecated -- zod 4 top-level validators accept different inputs than the shipped string validators
  sessionId: z.string().uuid()
})

const linking = new Hono<AppContext>()

async function requirePrivateLinkAccess(c: Context<AppContext>) {
  if (!isStandalone(c.env.DB)) return undefined
  if (
    !c.get('userId') ||
    !c.env.privateSessions ||
    (c.get('tokenJti') && c.get('setupKeyState') !== 'configured')
  )
    throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Private session required', 401)
  await requireReadyOwner(c.env.DB, c.get('userId')!)
  return c.env.privateSessions.links
}

linking.post('/initiate', authMiddleware, linkingRateLimit, async (c) => {
  const body: unknown = await c.req.json()
  const parsed = InitiateLinkingSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }

  const userId = c.get('userId')!
  const deviceId = c.get('deviceId')!

  const local = await requirePrivateLinkAccess(c)
  if (local) return c.json(await local.initiate(c, parsed.data.ephemeralPublicKey))

  // Linking without sync access would open an empty vault on the new device.
  await ensureLocalAdminPaidSyncAccessForUser(
    c.env.DB,
    c.env.ENVIRONMENT,
    userId,
    c.env.LOCAL_ADMIN_SYNC_EMAILS
  )
  await assertSyncAccess(c.env.DB, userId)

  const { sessionId, expiresAt, linkingSecret } = await createLinkingSession(
    c.env.DB,
    userId,
    deviceId,
    parsed.data.ephemeralPublicKey
  )

  await mirrorSession(c, {
    status: 'create',
    sessionId,
    userId,
    initiatorDeviceId: deviceId,
    expiresAt
  })

  return c.json({ sessionId, expiresAt, linkingSecret })
})

linking.post('/scan', optionalAuthMiddleware, linkingRateLimit, async (c) => {
  const body: unknown = await c.req.json()
  const parsed = ScanLinkingSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }

  const { sessionId, newDevicePublicKey, newDeviceConfirm, linkingSecret, scanConfirm, scanProof } =
    parsed.data
  const local = await requirePrivateLinkAccess(c)
  const scannerIp = c.req.header('cf-connecting-ip') || null

  const { userId, initiatorDeviceId } = local
    ? await local.scan(c, parsed.data)
    : await transitionToScanned(
        c.env.DB,
        sessionId,
        newDevicePublicKey,
        newDeviceConfirm,
        linkingSecret,
        scanConfirm,
        scanProof,
        scannerIp,
        { name: parsed.data.deviceName, platform: parsed.data.devicePlatform },
        c.get('userId'),
        c.get('compareSecrets')
      )

  await mirrorSession(c, { status: 'scan', sessionId })
  notifyScan(c, userId, initiatorDeviceId, {
    sessionId,
    newDeviceName: parsed.data.deviceName,
    newDevicePlatform: parsed.data.devicePlatform
  })

  return c.json({ success: true, status: 'scanned' })
})

linking.get('/session/:sessionId', authMiddleware, async (c) => {
  const sessionId = c.req.param('sessionId')
  const userId = c.get('userId')!

  const local = await requirePrivateLinkAccess(c)
  if (local) return c.json(local.poll(c, sessionId))
  const session = await getSession(c.env.DB, sessionId)
  if (!session || session.user_id !== userId) {
    throw new AppError(ErrorCodes.LINKING_SESSION_NOT_FOUND, 'Linking session not found', 404)
  }

  return c.json({
    sessionId: session.id,
    status: session.status,
    newDevicePublicKey: session.new_device_public_key,
    newDeviceConfirm: session.new_device_confirm,
    newDeviceName: session.new_device_name,
    newDevicePlatform: session.new_device_platform,
    expiresAt: session.expires_at
  })
})

linking.post('/approve', authMiddleware, linkingRateLimit, async (c) => {
  const body: unknown = await c.req.json()
  const parsed = ApproveLinkingSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
  }

  const userId = c.get('userId')!
  const {
    sessionId,
    encryptedMasterKey,
    encryptedKeyNonce,
    keyConfirm,
    encryptedProviderAuth,
    encryptedProviderAuthNonce,
    providerAuthConfirm,
    providerAuthVersion,
    encryptedVaultTransfer,
    encryptedVaultTransferNonce,
    vaultTransferConfirm,
    vaultTransferVersion
  } = parsed.data

  const local = await requirePrivateLinkAccess(c)
  if (local) local.approve(c, parsed.data)
  else
    await transitionToApproved(
      c.env.DB,
      sessionId,
      userId,
      encryptedMasterKey,
      encryptedKeyNonce,
      keyConfirm,
      encryptedProviderAuth &&
        encryptedProviderAuthNonce &&
        providerAuthConfirm &&
        providerAuthVersion
        ? {
            encryptedProviderAuth,
            encryptedProviderAuthNonce,
            providerAuthConfirm,
            providerAuthVersion
          }
        : undefined,
      encryptedVaultTransfer &&
        encryptedVaultTransferNonce &&
        vaultTransferConfirm &&
        vaultTransferVersion
        ? {
            encryptedVaultTransfer,
            encryptedVaultTransferNonce,
            vaultTransferConfirm,
            vaultTransferVersion
          }
        : undefined
    )

  await mirrorSession(c, { status: 'approve', sessionId })
  await notifyApproval(c, userId, sessionId)

  return c.json({ success: true, status: 'approved' })
})

linking.post(
  '/complete',
  linkingCompleteRateLimit,
  (c, next) => (isStandalone(c.env.DB) ? optionalAuthMiddleware(c, next) : next()),
  async (c) => {
    const body: unknown = await c.req.json()
    const parsed = CompleteLinkingSchema.safeParse(body)
    if (!parsed.success) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid request body', 400)
    }

    const { sessionId } = parsed.data

    const local = await requirePrivateLinkAccess(c)
    if (local) return c.json({ success: true, ...local.complete(c, sessionId) })
    const keyData = await transitionToCompleted(c.env.DB, sessionId)

    await mirrorSession(c, { status: 'complete', sessionId })

    return c.json({
      success: true,
      encryptedMasterKey: keyData.encryptedMasterKey,
      encryptedKeyNonce: keyData.encryptedKeyNonce,
      keyConfirm: keyData.keyConfirm,
      encryptedProviderAuth: keyData.encryptedProviderAuth,
      encryptedProviderAuthNonce: keyData.encryptedProviderAuthNonce,
      providerAuthConfirm: keyData.providerAuthConfirm,
      providerAuthVersion: keyData.providerAuthVersion,
      encryptedVaultTransfer: keyData.encryptedVaultTransfer,
      encryptedVaultTransferNonce: keyData.encryptedVaultTransferNonce,
      vaultTransferConfirm: keyData.vaultTransferConfirm,
      vaultTransferVersion: keyData.vaultTransferVersion
    })
  }
)

export { linking }
