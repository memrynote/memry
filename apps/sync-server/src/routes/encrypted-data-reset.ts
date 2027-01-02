import { Hono } from 'hono'
import { z } from 'zod'
import { AppError, ErrorCodes } from '../lib/errors'
import { optionalAuthMiddleware } from '../middleware/auth'
import { createFreshVault } from '../services/entitlements'
import { createRateLimiter } from '../middleware/rate-limit'
import { cancelAndNotify, requestResetCode, scheduleReset } from '../services/encrypted-data-reset'
import type { AppContext } from '../types'

export const encryptedDataReset = new Hono<AppContext>()
const requestLimit = createRateLimiter({
  maxRequests: 10,
  windowSeconds: 3600,
  keyPrefix: 'reset-email'
})

encryptedDataReset.use('*', optionalAuthMiddleware, async (c, next) => {
  if (!c.get('userId')) throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Sign in first', 401)
  c.header('Cache-Control', 'no-store')
  await next()
})

encryptedDataReset.get('/status', async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT r.request_id, r.delete_at, u.kdf_salt IS NULL AS needs_setup,
       EXISTS (SELECT 1 FROM sync_vaults WHERE user_id = u.id) AS has_vault
       FROM users u LEFT JOIN encrypted_data_resets r ON r.user_id = u.id AND r.completed_at IS NULL
       WHERE u.id = ? AND (r.request_id IS NOT NULL OR u.sync_reset_at IS NOT NULL)`
  )
    .bind(c.get('userId')!)
    .first<{
      request_id: string | null
      delete_at: number
      needs_setup: number
      has_vault: number
    }>()
  if (!row) return c.json({ state: 'none' })
  if (!row.request_id) {
    if (row.needs_setup && !row.has_vault) return c.json({ state: 'completed' })
    return c.json({ state: row.has_vault ? 'none' : 'needsVault', newVaultOnly: true })
  }
  return c.json({
    state: row.delete_at > Math.floor(Date.now() / 1000) ? 'scheduled' : 'deleting',
    requestId: row.request_id,
    deleteAt: row.delete_at
  })
})

encryptedDataReset.post('/request', requestLimit, async (c) => {
  return c.json(await requestResetCode(c.env, c.get('userId')!))
})

encryptedDataReset.post('/new-vault', requestLimit, async (c) => {
  const deviceId = c.get('deviceId')
  if (!deviceId) throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Register a device first', 401)
  const userId = c.get('userId')!
  const body = c.req.raw.body ? await c.req.json().catch(() => null) : {}
  const parsed = z.object({ creationId: z.uuid().optional() }).safeParse(body)
  if (!parsed.success)
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid vault creation request', 400)
  return c.json({
    vaultUuid: await createFreshVault(c.env.DB, userId, deviceId, parsed.data.creationId)
  })
})

const confirmation = z.object({
  challengeId: z.uuid(),
  code: z.string().regex(/^\d{6}$/),
  confirmation: z.literal('RESET')
})

encryptedDataReset.post('/schedule', async (c) => {
  const parsed = confirmation.safeParse(await c.req.json())
  if (!parsed.success)
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Check your code and type RESET', 400)
  const { challengeId, code } = parsed.data
  return c.json({
    state: 'scheduled',
    ...(await scheduleReset(c.env, c.get('userId')!, challengeId, code))
  })
})

encryptedDataReset.post('/cancel', async (c) => {
  const parsed = z.object({ requestId: z.uuid() }).safeParse(await c.req.json())
  if (!parsed.success) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Invalid reset request', 400)
  await cancelAndNotify(c.env, c.get('userId')!, parsed.data.requestId)
  return c.json({ state: 'none' })
})
