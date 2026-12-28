import { Hono } from 'hono'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const realCrypto = crypto

import { AppError, ErrorCodes, errorHandler } from '../lib/errors'
import type * as OtpService from '../services/otp'
import type * as UserService from '../services/user'
import type { AppContext } from '../types'

// ============================================================================
// Module mocks (must be before imports that use them)
// ============================================================================

vi.mock('../services/otp', async (importOriginal) => {
  const actual = await importOriginal<typeof OtpService>()
  return {
    ...actual,
    generateOtp: vi.fn().mockReturnValue('123456'),
    storeOtp: vi.fn().mockResolvedValue(undefined),
    verifyOtp: vi.fn().mockResolvedValue(undefined),
    checkEmailRateLimit: vi.fn().mockResolvedValue(undefined)
  }
})

vi.mock('../services/user', async (importOriginal) => {
  const actual = await importOriginal<typeof UserService>()
  return {
    ...actual,
    getOrCreateUserByEmail: vi.fn().mockResolvedValue({
      user: { id: 'user-1', kdf_salt: null },
      isNewUser: true
    }),
    getUserByEmail: vi.fn().mockResolvedValue(null),
    getUserById: vi.fn().mockResolvedValue({ id: 'user-1', kdf_salt: null }),
    updateUser: vi.fn().mockResolvedValue(undefined),
    updateUserEmail: vi.fn().mockResolvedValue(undefined)
  }
})

vi.mock('../services/auth', () => ({
  issueTokens: vi.fn().mockResolvedValue({
    accessToken: 'mock-access-token',
    refreshToken: 'mock-refresh-token'
  }),
  revokeDeviceTokens: vi.fn().mockResolvedValue(undefined),
  rotateRefreshToken: vi.fn().mockResolvedValue({
    accessToken: 'new-access-token',
    refreshToken: 'new-refresh-token'
  }),
  signSetupToken: vi.fn().mockResolvedValue('mock-setup-token'),
  // Renewal is covered for real in setup-token-renewal.real-jose.test.ts; this
  // stub only keeps the module's export surface complete for this suite.
  verifyRenewableSetupToken: vi.fn(),
  SETUP_TOKEN_RENEWAL_WINDOW_SECONDS: 24 * 60 * 60
}))

vi.mock('../services/device', () => ({
  isActiveDeviceKey: vi.fn().mockResolvedValue(false),
  listDeviceSigningKeys: vi.fn().mockResolvedValue([
    {
      id: 'device-1',
      name: 'Mac',
      platform: 'macos',
      auth_public_key: 'public-key-1',
      revoked_at: null
    },
    {
      id: 'device-old',
      name: 'Old Mac',
      platform: 'macos',
      auth_public_key: 'public-key-old',
      revoked_at: 1790508405
    }
  ])
}))

vi.mock('../services/email', () => ({
  sendEmail: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../services/analytics', () => ({
  captureBusinessEvent: vi.fn().mockResolvedValue(undefined),
  captureServerError: vi.fn().mockResolvedValue(undefined),
  safeWaitUntil: vi.fn(),
  waitUntilCaptured: vi.fn()
}))

vi.mock('../emails/otp-template', () => ({
  buildOtpEmailHtml: vi.fn().mockReturnValue('<html>OTP</html>')
}))

vi.mock('../middleware/rate-limit', () => ({
  createRateLimiter: () => async (_c: unknown, next: () => Promise<void>) => next()
}))

vi.mock('../middleware/auth', () => ({
  authMiddleware: async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', 'user-1')
    c.set('deviceId', 'device-1')
    await next()
  }
}))

vi.mock('../services/account-deletion', () => ({
  deleteUserData: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../middleware/setup-auth', () => ({
  setupAuthMiddleware: async (
    c: { set: (k: string, v: string) => void },
    next: () => Promise<void>
  ) => {
    c.set('userId', 'user-1')
    c.set('tokenJti', 'setup-jti-1')
    await next()
  }
}))

vi.mock('../lib/jwt-keys', () => ({
  getPrivateKey: vi.fn().mockResolvedValue({ type: 'private' }),
  getPublicKey: vi.fn().mockResolvedValue({ type: 'public' })
}))

vi.mock('jose', () => ({
  jwtVerify: vi.fn().mockResolvedValue({
    payload: {
      type: 'oauth_state',
      email: 'test@example.com',
      email_verified: true,
      sub: 'google-sub-123',
      name: 'Test User'
    }
  }),
  createRemoteJWKSet: vi.fn().mockReturnValue('mock-jwks'),
  SignJWT: class {
    setProtectedHeader() {
      return this
    }
    setIssuedAt() {
      return this
    }
    setIssuer() {
      return this
    }
    setAudience() {
      return this
    }
    setExpirationTime() {
      return this
    }
    async sign() {
      return 'mock-oauth-state'
    }
  }
}))

import { auth } from './auth'
import { captureServerError, safeWaitUntil } from '../services/analytics'
import { IOS_BETA_SEGMENT_ID } from '../services/ios-beta'
import { checkEmailRateLimit, storeOtp, verifyOtp } from '../services/otp'
import { sendEmail } from '../services/email'
import { getUserByEmail, getUserById, updateUserEmail } from '../services/user'
import { revokeDeviceTokens } from '../services/auth'
import { SYNC_PLAN_LIMITS } from '../services/entitlements'
import { deleteUserData } from '../services/account-deletion'
import { jwtVerify } from 'jose'

// ============================================================================
// Test app with error handler
// ============================================================================

const createApp = () => {
  const app = new Hono<AppContext>()
  app.onError(errorHandler)
  app.route('/auth', auth)
  return app
}

const createD1Statement = (allResults: unknown[] = [{ id: 'device-uuid-1' }]) => {
  const statement = {
    bind: vi.fn(),
    first: vi.fn().mockResolvedValue(null),
    run: vi.fn().mockResolvedValue({ success: true, meta: { changes: 1 } }),
    all: vi.fn().mockResolvedValue({ results: allResults })
  }
  statement.bind.mockReturnValue(statement)
  return statement
}

const DEFAULT_FREE_ENTITLEMENT_ROW = {
  user_id: 'user-1',
  storage_used: 0,
  plan: 'free',
  cadence: null,
  status: 'inactive',
  source: 'none',
  storage_limit: 0,
  max_file_size: 0,
  max_vaults: 0,
  version_history_days: 0,
  paddle_customer_id: null,
  paddle_subscription_id: null,
  paddle_transaction_id: null,
  expires_at: null,
  will_renew: null
}

const createEnv = (options?: {
  firstRows?: unknown[]
  allResults?: unknown[]
  paddleFetch?: typeof fetch
  paddleApiKey?: string
  environment?: string
  localAdminSyncEmails?: string
  stagingTestOtpEmail?: string
  stagingTestOtpCode?: string
}) => {
  const firstRows = [...(options?.firstRows ?? [])]
  return {
    DB: {
      prepare: vi.fn().mockImplementation((sql: string) => {
        const statement = createD1Statement(options?.allResults)
        statement.first.mockImplementation(() => {
          if (firstRows.length > 0) return Promise.resolve(firstRows.shift() ?? null)
          if (sql.includes('FROM users u') && sql.includes('LEFT JOIN sync_entitlements')) {
            return Promise.resolve(DEFAULT_FREE_ENTITLEMENT_ROW)
          }
          return Promise.resolve(null)
        })
        return statement
      }),
      batch: vi.fn().mockResolvedValue([])
    } as unknown as D1Database,
    STORAGE: {} as R2Bucket,
    USER_SYNC_STATE: {} as DurableObjectNamespace,
    LINKING_SESSION: {} as DurableObjectNamespace,
    ENVIRONMENT: options?.environment ?? 'development',
    LOCAL_ADMIN_SYNC_EMAILS: options?.localAdminSyncEmails ?? 'kaan@memrynote.com',
    STAGING_TEST_OTP_EMAIL: options?.stagingTestOtpEmail,
    STAGING_TEST_OTP_CODE: options?.stagingTestOtpCode,
    JWT_PUBLIC_KEY: 'mock-public-key',
    JWT_PRIVATE_KEY: 'mock-private-key',
    RESEND_API_KEY: 'mock-resend-key',
    OTP_HMAC_KEY: 'mock-otp-hmac-key',
    GOOGLE_CLIENT_ID: 'mock-google-client-id',
    GOOGLE_CLIENT_SECRET: 'mock-google-client-secret',
    GOOGLE_REDIRECT_URI: 'http://localhost/callback',
    RECOVERY_DUMMY_SECRET: 'mock-dummy-recovery-secret',
    PADDLE_CHECKOUT_TOKEN_SECRET: 'mock-checkout-token-secret',
    PADDLE_API_KEY: options?.paddleApiKey ?? 'pdl_sandbox_key',
    PADDLE_ENVIRONMENT: 'sandbox',
    fetch: options?.paddleFetch
  }
}

const jsonPost = (path: string, body: Record<string, unknown>) => ({
  method: 'POST' as const,
  body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json' }
})

const getAuthed = () => ({ method: 'GET' as const })

function readCheckoutTokenPayload(token: string): Record<string, unknown> {
  const [encodedPayload] = token.split('.')
  const base64 = encodedPayload.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
  return JSON.parse(atob(padded)) as Record<string, unknown>
}

// ============================================================================
// Tests
// ============================================================================

describe('auth routes', () => {
  let app: ReturnType<typeof createApp>
  let env: ReturnType<typeof createEnv>

  beforeEach(() => {
    vi.clearAllMocks()
    app = createApp()
    env = createEnv()
  })

  // ==========================================================================
  // POST /auth/otp/request
  // ==========================================================================

  describe('POST /auth/otp/request', () => {
    it('should return 200 with success and expiresIn for valid email', async () => {
      // #given
      const body = { email: 'test@example.com' }

      // #when
      const res = await app.request('/auth/otp/request', jsonPost('/auth/otp/request', body), env)

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual({ success: true, expiresIn: 600 })
    })

    it('should return 400 for invalid email', async () => {
      // #given
      const body = { email: 'not-an-email' }

      // #when
      const res = await app.request('/auth/otp/request', jsonPost('/auth/otp/request', body), env)

      // #then
      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('should return 429 when email rate limit is exceeded', async () => {
      // #given
      vi.mocked(checkEmailRateLimit).mockRejectedValueOnce(
        new AppError(ErrorCodes.AUTH_RATE_LIMITED, 'Too many requests', 429)
      )

      // #when
      const res = await app.request(
        '/auth/otp/request',
        jsonPost('/auth/otp/request', { email: 'test@example.com' }),
        env
      )

      // #then
      expect(res.status).toBe(429)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_RATE_LIMITED)
    })

    it('skips rate limit, storage, and email delivery for the staging test OTP account in staging', async () => {
      env = createEnv({
        environment: 'staging',
        stagingTestOtpEmail: 'kaan@memrynote.com',
        stagingTestOtpCode: '482910'
      })

      for (const path of ['/auth/otp/request', '/auth/otp/resend']) {
        const res = await app.request(path, jsonPost(path, { email: 'Kaan@memrynote.com' }), env)
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ success: true, expiresIn: 600 })
      }

      expect(checkEmailRateLimit).not.toHaveBeenCalled()
      expect(storeOtp).not.toHaveBeenCalled()
      expect(sendEmail).not.toHaveBeenCalled()
    })

    it('never skips OTP delivery in production even when staging test OTP secrets are set', async () => {
      env = createEnv({
        environment: 'production',
        stagingTestOtpEmail: 'kaan@memrynote.com',
        stagingTestOtpCode: '482910'
      })

      const res = await app.request(
        '/auth/otp/request',
        jsonPost('/auth/otp/request', { email: 'kaan@memrynote.com' }),
        env
      )

      expect(res.status).toBe(200)
      expect(checkEmailRateLimit).toHaveBeenCalledWith(env.DB, 'kaan@memrynote.com')
      expect(storeOtp).toHaveBeenCalledTimes(1)
      expect(sendEmail).toHaveBeenCalledTimes(1)
    })
  })

  // ==========================================================================
  // POST /auth/otp/resend
  // ==========================================================================

  describe('POST /auth/otp/resend', () => {
    it('should return 200 with success for valid email', async () => {
      // #when
      const res = await app.request(
        '/auth/otp/resend',
        jsonPost('/auth/otp/resend', { email: 'test@example.com' }),
        env
      )

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual({ success: true, expiresIn: 600 })
    })

    it('should return 400 for invalid resend email', async () => {
      const res = await app.request(
        '/auth/otp/resend',
        jsonPost('/auth/otp/resend', { email: 'bad' }),
        env
      )

      expect(res.status).toBe(400)
    })

    // #2940: resend used to answer success without sending once the pending
    // code had expired, so "Send a new code" on a stale code screen did nothing.
    it('stores and emails a fresh code whatever the state of the previous one', async () => {
      const res = await app.request(
        '/auth/otp/resend',
        jsonPost('/auth/otp/resend', { email: 'test@example.com' }),
        env
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true, expiresIn: 600 })
      expect(checkEmailRateLimit).toHaveBeenCalledWith(env.DB, 'test@example.com')
      expect(storeOtp).toHaveBeenCalledWith(env.DB, 'test@example.com', '123456', env.OTP_HMAC_KEY)
      expect(sendEmail).toHaveBeenCalledTimes(1)
      expect(vi.mocked(sendEmail).mock.calls[0]?.[0]).toBe('test@example.com')
    })

    it('keeps the per-address email rate limit', async () => {
      vi.mocked(checkEmailRateLimit).mockRejectedValueOnce(
        new AppError(ErrorCodes.AUTH_RATE_LIMITED, 'Too many requests', 429)
      )

      const res = await app.request(
        '/auth/otp/resend',
        jsonPost('/auth/otp/resend', { email: 'test@example.com' }),
        env
      )

      expect(res.status).toBe(429)
      expect(sendEmail).not.toHaveBeenCalled()
    })
  })

  describe('billing routes', () => {
    it('returns free billing status when no paid entitlement exists', async () => {
      env = createEnv({
        firstRows: [
          { email: 'test@example.com' },
          {
            user_id: 'user-1',
            storage_used: 0,
            plan: 'free',
            status: 'inactive',
            source: 'none',
            storage_limit: 0,
            max_file_size: 0,
            max_vaults: 0,
            version_history_days: 0,
            paddle_customer_id: null,
            paddle_subscription_id: null,
            paddle_transaction_id: null,
            expires_at: null
          }
        ]
      })

      const res = await app.request('/auth/billing', { method: 'GET' }, env)

      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toMatchObject({
        plan: 'free',
        status: 'inactive',
        limits: { storageLimit: 0 },
        usage: { storageUsed: 0 },
        canManageBilling: false
      })
    })

    it('returns Kaan as a local dev paid sync account without a checkout', async () => {
      env = createEnv({
        firstRows: [
          { email: 'kaan@memrynote.com' },
          {
            user_id: 'user-1',
            storage_used: 0,
            plan: 'believer',
            status: 'active',
            source: 'dev_seed',
            storage_limit: SYNC_PLAN_LIMITS.believer.storageLimit,
            max_file_size: SYNC_PLAN_LIMITS.believer.maxFileSize,
            max_vaults: SYNC_PLAN_LIMITS.believer.maxVaults,
            version_history_days: SYNC_PLAN_LIMITS.believer.versionHistoryDays,
            paddle_customer_id: null,
            paddle_subscription_id: null,
            paddle_transaction_id: null,
            expires_at: null
          }
        ]
      })

      const res = await app.request('/auth/billing', { method: 'GET' }, env)

      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toMatchObject({
        plan: 'believer',
        status: 'active',
        source: 'dev_seed',
        limits: { storageLimit: SYNC_PLAN_LIMITS.believer.storageLimit },
        canManageBilling: false
      })
      const prepareMock = env.DB.prepare as unknown as ReturnType<typeof vi.fn>
      expect(
        prepareMock.mock.calls.some(([sql]) =>
          String(sql).includes('INSERT INTO sync_entitlements')
        )
      ).toBe(true)
    })

    it('reconciles a completed Paddle transaction for the authenticated user', async () => {
      const paddleFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: {
              id: 'txn_1',
              status: 'completed',
              customer_id: 'ctm_1',
              subscription_id: 'sub_1',
              billing_period: { ends_at: '2026-06-01T00:00:00Z' },
              custom_data: {
                app: 'memry',
                entitlement: 'sync',
                plan: 'pro',
                userId: 'user-1'
              }
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      env = createEnv({
        paddleFetch,
        // recomputeEntitlement: no App Store grants.
        allResults: [],
        firstRows: [
          // recomputeEntitlement: current sync_entitlements row, then paddle_grants row.
          null,
          null,
          { email: 'test@example.com' },
          {
            user_id: 'user-1',
            storage_used: 128,
            plan: 'pro',
            status: 'active',
            source: 'paddle',
            storage_limit: 10,
            max_file_size: 5,
            max_vaults: 10,
            version_history_days: 365,
            paddle_customer_id: 'ctm_1',
            paddle_subscription_id: 'sub_1',
            paddle_transaction_id: 'txn_1',
            expires_at: 1_780_272_000
          }
        ]
      })

      const res = await app.request(
        '/auth/billing/reconcile',
        jsonPost('/auth/billing/reconcile', { transactionId: 'txn_1' }),
        env
      )

      expect(res.status).toBe(200)
      expect(paddleFetch).toHaveBeenCalledWith(
        'https://sandbox-api.paddle.com/transactions/txn_1',
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer pdl_sandbox_key' })
        })
      )
      await expect(res.json()).resolves.toMatchObject({
        plan: 'pro',
        status: 'active',
        canManageBilling: true
      })
    })

    it('rejects reconcile when transaction custom data belongs to another user', async () => {
      const paddleFetch = vi.fn().mockResolvedValue(
        Response.json({
          data: {
            id: 'txn_1',
            status: 'completed',
            customer_id: 'ctm_1',
            custom_data: {
              app: 'memry',
              entitlement: 'sync',
              plan: 'pro',
              userId: 'user-2'
            }
          }
        })
      )
      env = createEnv({ paddleFetch })

      const res = await app.request(
        '/auth/billing/reconcile',
        jsonPost('/auth/billing/reconcile', { transactionId: 'txn_1' }),
        env
      )

      expect(res.status).toBe(403)
    })

    it('rejects reconcile when transaction is not completed', async () => {
      const paddleFetch = vi.fn().mockResolvedValue(
        Response.json({
          data: {
            id: 'txn_1',
            status: 'paid',
            customer_id: 'ctm_1',
            custom_data: {
              app: 'memry',
              entitlement: 'sync',
              plan: 'pro',
              userId: 'user-1'
            }
          }
        })
      )
      env = createEnv({ paddleFetch })

      const res = await app.request(
        '/auth/billing/reconcile',
        jsonPost('/auth/billing/reconcile', { transactionId: 'txn_1' }),
        env
      )

      expect(res.status).toBe(409)
    })

    it('creates a temporary Paddle portal session when a customer exists', async () => {
      const paddleFetch = vi.fn().mockResolvedValue(
        Response.json(
          {
            data: {
              urls: {
                general: {
                  overview: 'https://customer-portal.paddle.com/cpl_1?action=overview&token=tmp'
                }
              }
            }
          },
          { status: 201 }
        )
      )
      env = createEnv({
        paddleFetch,
        firstRows: [{ paddle_customer_id: 'ctm_1', paddle_subscription_id: 'sub_1' }]
      })

      const res = await app.request(
        '/auth/billing/portal-session',
        { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } },
        env
      )

      expect(res.status).toBe(200)
      expect(paddleFetch).toHaveBeenCalledWith(
        'https://sandbox-api.paddle.com/customers/ctm_1/portal-sessions',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ subscription_ids: ['sub_1'] })
        })
      )
      await expect(res.json()).resolves.toEqual({
        portalUrl: 'https://customer-portal.paddle.com/cpl_1?action=overview&token=tmp'
      })
    })

    it('retries the portal session without a stale subscription id', async () => {
      const paddleFetch = vi
        .fn()
        .mockResolvedValueOnce(Response.json({ error: { code: 'bad_request' } }, { status: 400 }))
        .mockResolvedValueOnce(
          Response.json(
            {
              data: { urls: { general: { overview: 'https://customer-portal.paddle.com/cpl_1' } } }
            },
            { status: 201 }
          )
        )
      env = createEnv({
        paddleFetch,
        firstRows: [{ paddle_customer_id: 'ctm_1', paddle_subscription_id: 'sub_stale' }]
      })

      const res = await app.request(
        '/auth/billing/portal-session',
        { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } },
        env
      )

      expect(res.status).toBe(200)
      expect(paddleFetch).toHaveBeenLastCalledWith(
        'https://sandbox-api.paddle.com/customers/ctm_1/portal-sessions',
        expect.objectContaining({ method: 'POST', body: '{}' })
      )
      await expect(res.json()).resolves.toEqual({
        portalUrl: 'https://customer-portal.paddle.com/cpl_1'
      })
    })

    it('returns 409 for portal sessions before Paddle customer creation', async () => {
      env = createEnv({ firstRows: [{ paddle_customer_id: null, paddle_subscription_id: null }] })

      const res = await app.request(
        '/auth/billing/portal-session',
        { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } },
        env
      )

      expect(res.status).toBe(409)
    })

    it('GET /billing/invoices returns 200 with empty invoices array', async () => {
      const paddleFetch = vi.fn().mockResolvedValue(Response.json({ data: [] }))
      env = createEnv({
        paddleFetch,
        firstRows: [{ paddle_customer_id: 'ctm_1' }]
      })

      const res = await app.request('/auth/billing/invoices', getAuthed(), env)

      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toEqual({ invoices: [] })
    })

    it('GET /billing/invoices returns [] without calling Paddle when no customer id', async () => {
      env = createEnv({ firstRows: [null] })

      const res = await app.request('/auth/billing/invoices', getAuthed(), env)

      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toEqual({ invoices: [] })
    })

    it('GET /billing/invoices/:id/pdf returns the PDF url for an owned transaction', async () => {
      const paddleFetch = vi
        .fn()
        .mockImplementation((url: string) =>
          Promise.resolve(
            url.endsWith('/invoice')
              ? Response.json({ data: { url: 'https://paddle.com/invoice/txn_1.pdf' } })
              : Response.json({ data: { id: 'txn_1', customer_id: 'ctm_1' } })
          )
        )
      env = createEnv({ paddleFetch, firstRows: [{ paddle_customer_id: 'ctm_1' }] })

      const res = await app.request('/auth/billing/invoices/txn_1/pdf', getAuthed(), env)

      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toEqual({ url: 'https://paddle.com/invoice/txn_1.pdf' })
    })

    it('GET /billing/invoices/:id/pdf rejects a transaction owned by another customer', async () => {
      const paddleFetch = vi
        .fn()
        .mockResolvedValue(Response.json({ data: { id: 'txn_1', customer_id: 'ctm_other' } }))
      env = createEnv({ paddleFetch, firstRows: [{ paddle_customer_id: 'ctm_1' }] })

      const res = await app.request('/auth/billing/invoices/txn_1/pdf', getAuthed(), env)

      expect(res.status).toBe(403)
    })
  })

  // ==========================================================================
  // POST /auth/otp/verify
  // ==========================================================================

  describe('POST /auth/otp/verify', () => {
    it('should return 200 with isNewUser, needsSetup, and setupToken', async () => {
      // #given
      const body = { email: 'test@example.com', code: '123456' }

      // #when
      const res = await app.request('/auth/otp/verify', jsonPost('/auth/otp/verify', body), env)

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual({
        success: true,
        isNewUser: true,
        needsSetup: true,
        knownDevice: false,
        isPaid: false,
        encryptionKeyState: 'unconfigured',
        setupToken: 'mock-setup-token'
      })
    })

    // #2612: a device that still holds its keys signs back in without the
    // recovery phrase, so the reply says whether the account still lists it.
    it('tells an existing account that the signing device is still listed', async () => {
      const { getOrCreateUserByEmail } = await import('../services/user')
      vi.mocked(getOrCreateUserByEmail).mockResolvedValueOnce({
        user: { id: 'user-1', kdf_salt: 'salt', key_confirmed_at: 1_700_000_000 },
        isNewUser: false
      } as never)
      const { isActiveDeviceKey } = await import('../services/device')
      vi.mocked(isActiveDeviceKey).mockResolvedValueOnce(true)

      const res = await app.request(
        '/auth/otp/verify',
        jsonPost('/auth/otp/verify', {
          email: 'test@example.com',
          code: '123456',
          devicePublicKey: 'device-key'
        }),
        env
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        success: true,
        isNewUser: false,
        needsSetup: false,
        knownDevice: true,
        isPaid: false,
        encryptionKeyState: 'configured',
        setupToken: 'mock-setup-token'
      })
      expect(isActiveDeviceKey).toHaveBeenCalledWith(env.DB, 'user-1', 'device-key')
    })

    it('checks isActiveDeviceKey concurrently with setup token signing', async () => {
      const { getOrCreateUserByEmail } = await import('../services/user')
      const { signSetupToken } = await import('../services/auth')
      const { isActiveDeviceKey } = await import('../services/device')
      vi.mocked(getOrCreateUserByEmail).mockResolvedValueOnce({
        user: { id: 'user-1', kdf_salt: 'salt', key_confirmed_at: 1_700_000_000 },
        isNewUser: false
      } as never)

      let resolveToken!: (token: string) => void
      vi.mocked(signSetupToken).mockReturnValueOnce(
        new Promise<string>((resolve) => {
          resolveToken = resolve
        })
      )
      vi.mocked(isActiveDeviceKey).mockResolvedValueOnce(true)

      const responsePromise = app.request(
        '/auth/otp/verify',
        jsonPost('/auth/otp/verify', {
          email: 'test@example.com',
          code: '123456',
          devicePublicKey: 'device-key'
        }),
        env
      )

      await vi.waitFor(() => {
        expect(signSetupToken).toHaveBeenCalledTimes(1)
      })
      expect(isActiveDeviceKey).toHaveBeenCalledTimes(1)

      resolveToken('parallel-setup-token')
      const res = await responsePromise
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({
        knownDevice: true,
        setupToken: 'parallel-setup-token'
      })
    })

    it('reports isPaid and encryptionKeyState without altering needsSetup', async () => {
      const { getOrCreateUserByEmail } = await import('../services/user')
      vi.mocked(getOrCreateUserByEmail).mockResolvedValueOnce({
        user: { id: 'user-1', kdf_salt: 'legacy-salt', key_confirmed_at: null },
        isNewUser: false
      } as never)
      env = createEnv({
        firstRows: [
          {
            ...DEFAULT_FREE_ENTITLEMENT_ROW,
            plan: 'pro',
            status: 'active',
            source: 'paddle'
          },
          null
        ]
      })

      const res = await app.request(
        '/auth/otp/verify',
        jsonPost('/auth/otp/verify', { email: 'test@example.com', code: '123456' }),
        env
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({
        success: true,
        isNewUser: false,
        needsSetup: false,
        isPaid: true,
        encryptionKeyState: 'unconfigured'
      })
    })

    it('grants Kaan a local dev paid sync entitlement', async () => {
      const res = await app.request(
        '/auth/otp/verify',
        jsonPost('/auth/otp/verify', { email: 'kaan@memrynote.com', code: '123456' }),
        env
      )

      expect(res.status).toBe(200)
      const prepareMock = env.DB.prepare as unknown as ReturnType<typeof vi.fn>
      const entitlementCallIndex = prepareMock.mock.calls.findIndex(([sql]) =>
        String(sql).includes('INSERT INTO sync_entitlements')
      )
      expect(entitlementCallIndex).toBeGreaterThanOrEqual(0)

      const entitlementStatement = prepareMock.mock.results[entitlementCallIndex]
        .value as ReturnType<typeof createD1Statement>
      const bindArgs = entitlementStatement.bind.mock.calls[0]
      expect(bindArgs.slice(0, 9)).toEqual([
        'user-1',
        'believer',
        'lifetime',
        'active',
        'dev_seed',
        SYNC_PLAN_LIMITS.believer.storageLimit,
        SYNC_PLAN_LIMITS.believer.maxFileSize,
        SYNC_PLAN_LIMITS.believer.maxVaults,
        SYNC_PLAN_LIMITS.believer.versionHistoryDays
      ])
    })

    it('does not grant local admin sync entitlement outside development', async () => {
      env = createEnv({ environment: 'production' })

      const res = await app.request(
        '/auth/otp/verify',
        jsonPost('/auth/otp/verify', { email: 'kaan@memrynote.com', code: '123456' }),
        env
      )

      expect(res.status).toBe(200)
      const prepareMock = env.DB.prepare as unknown as ReturnType<typeof vi.fn>
      expect(
        prepareMock.mock.calls.some(([sql]) =>
          String(sql).includes('INSERT INTO sync_entitlements')
        )
      ).toBe(false)
    })

    it('should return 400 for invalid body', async () => {
      // #given - code must be 6 digits
      const body = { email: 'test@example.com', code: 'abc' }

      // #when
      const res = await app.request('/auth/otp/verify', jsonPost('/auth/otp/verify', body), env)

      // #then
      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('should return error when OTP verification fails', async () => {
      // #given
      vi.mocked(verifyOtp).mockRejectedValueOnce(
        new AppError(ErrorCodes.AUTH_INVALID_OTP, 'Invalid OTP', 401)
      )

      // #when
      const res = await app.request(
        '/auth/otp/verify',
        jsonPost('/auth/otp/verify', { email: 'test@example.com', code: '999999' }),
        env
      )

      // #then
      expect(res.status).toBe(401)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_INVALID_OTP)
    })

    it('accepts the staging test OTP secret in staging without hitting D1 verifyOtp', async () => {
      env = createEnv({
        environment: 'staging',
        stagingTestOtpEmail: 'kaan@memrynote.com',
        stagingTestOtpCode: '482910'
      })

      const res = await app.request(
        '/auth/otp/verify',
        jsonPost('/auth/otp/verify', { email: 'kaan@memrynote.com', code: '482910' }),
        env
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ success: true, setupToken: 'mock-setup-token' })
      expect(verifyOtp).not.toHaveBeenCalled()
    })

    it('falls through to verifyOtp in staging when the submitted code does not match the secret', async () => {
      env = createEnv({
        environment: 'staging',
        stagingTestOtpEmail: 'kaan@memrynote.com',
        stagingTestOtpCode: '482910'
      })
      vi.mocked(verifyOtp).mockRejectedValueOnce(
        new AppError(ErrorCodes.AUTH_OTP_EXPIRED, 'OTP expired or not found', 401)
      )

      const res = await app.request(
        '/auth/otp/verify',
        jsonPost('/auth/otp/verify', { email: 'kaan@memrynote.com', code: '000000' }),
        env
      )

      expect(res.status).toBe(401)
      expect(verifyOtp).toHaveBeenCalledWith(
        env.DB,
        'kaan@memrynote.com',
        '000000',
        env.OTP_HMAC_KEY
      )
    })

    it('never bypasses verifyOtp in production even when staging test OTP secrets match', async () => {
      env = createEnv({
        environment: 'production',
        stagingTestOtpEmail: 'kaan@memrynote.com',
        stagingTestOtpCode: '482910'
      })
      vi.mocked(verifyOtp).mockRejectedValueOnce(
        new AppError(ErrorCodes.AUTH_INVALID_OTP, 'Invalid OTP', 401)
      )

      const res = await app.request(
        '/auth/otp/verify',
        jsonPost('/auth/otp/verify', { email: 'kaan@memrynote.com', code: '482910' }),
        env
      )

      expect(res.status).toBe(401)
      expect(verifyOtp).toHaveBeenCalledWith(
        env.DB,
        'kaan@memrynote.com',
        '482910',
        env.OTP_HMAC_KEY
      )
    })
  })

  // ==========================================================================
  // GET /auth/oauth/:provider
  // ==========================================================================

  describe('GET /auth/oauth/:provider', () => {
    it('should redirect to Google OAuth URL for google provider', async () => {
      // #when
      const res = await app.request('/auth/oauth/google', { method: 'GET' }, env)

      // #then
      expect(res.status).toBe(302)
      const location = res.headers.get('Location')
      expect(location).toContain('https://accounts.google.com/o/oauth2/v2/auth')
      expect(location).toContain('client_id=mock-google-client-id')
      expect(location).toContain('state=mock-oauth-state')
    })

    it('should return 400 for unsupported provider', async () => {
      // #when
      const res = await app.request('/auth/oauth/github', { method: 'GET' }, env)

      // #then
      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_INVALID_PROVIDER)
    })

    it('should reject non-loopback client redirect URIs', async () => {
      const res = await app.request(
        '/auth/oauth/google?redirect_uri=https://evil.example/callback',
        { method: 'GET' },
        env
      )

      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('should accept configured web redirect URI', async () => {
      const webRedirectUri = 'https://memrynote.com/auth/oauth/callback'
      const envWithWeb = { ...env, WEB_OAUTH_REDIRECT_URI: webRedirectUri }
      const res = await app.request(
        `/auth/oauth/google?redirect_uri=${encodeURIComponent(webRedirectUri)}`,
        { method: 'GET' },
        envWithWeb
      )

      expect(res.status).toBe(302)
      const location = res.headers.get('Location')
      expect(location).toContain('https://accounts.google.com/o/oauth2/v2/auth')
    })

    it('should reject non-loopback, non-configured redirect URIs even when WEB_OAUTH_REDIRECT_URI is set', async () => {
      const envWithWeb = {
        ...env,
        WEB_OAUTH_REDIRECT_URI: 'https://memrynote.com/auth/oauth/callback'
      }
      const res = await app.request(
        '/auth/oauth/google?redirect_uri=https://evil.example/callback',
        { method: 'GET' },
        envWithWeb
      )

      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('should use the desktop client for loopback redirects when configured', async () => {
      const envWithDesktop = {
        ...env,
        GOOGLE_DESKTOP_CLIENT_ID: 'mock-desktop-client-id',
        GOOGLE_DESKTOP_CLIENT_SECRET: 'mock-desktop-client-secret'
      }
      const res = await app.request(
        `/auth/oauth/google?redirect_uri=${encodeURIComponent('http://127.0.0.1:54321/callback')}`,
        { method: 'GET' },
        envWithDesktop
      )

      expect(res.status).toBe(302)
      const location = res.headers.get('Location') ?? ''
      expect(location).toContain('client_id=mock-desktop-client-id')
      expect(location).not.toContain('client_id=mock-google-client-id')
    })

    it('should fall back to the web client for loopback redirects when desktop client is unset', async () => {
      const res = await app.request(
        `/auth/oauth/google?redirect_uri=${encodeURIComponent('http://127.0.0.1:54321/callback')}`,
        { method: 'GET' },
        env
      )

      expect(res.status).toBe(302)
      expect(res.headers.get('Location') ?? '').toContain('client_id=mock-google-client-id')
    })

    it('should fall back to the web client for loopback when desktop secret is missing', async () => {
      const envIdOnly = { ...env, GOOGLE_DESKTOP_CLIENT_ID: 'mock-desktop-client-id' }
      const res = await app.request(
        `/auth/oauth/google?redirect_uri=${encodeURIComponent('http://127.0.0.1:54321/callback')}`,
        { method: 'GET' },
        envIdOnly
      )

      expect(res.status).toBe(302)
      expect(res.headers.get('Location') ?? '').toContain('client_id=mock-google-client-id')
    })
  })

  // ==========================================================================
  // POST /auth/oauth/:provider/native
  // ==========================================================================

  describe('POST /auth/oauth/:provider/native', () => {
    const iosEnv = () => ({ ...env, GOOGLE_IOS_CLIENT_ID: 'mock-ios-client-id' })
    const androidEnv = () => ({
      ...env,
      GOOGLE_ANDROID_SERVER_CLIENT_ID: 'mock-android-client-id'
    })
    const bothMobileEnv = () => ({
      ...env,
      GOOGLE_IOS_CLIENT_ID: 'mock-ios-client-id',
      GOOGLE_ANDROID_SERVER_CLIENT_ID: 'mock-android-client-id'
    })

    it('should reject unsupported providers', async () => {
      const res = await app.request(
        '/auth/oauth/github/native',
        jsonPost('/auth/oauth/github/native', { idToken: 'anything' }),
        iosEnv()
      )

      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_INVALID_PROVIDER)
    })

    it('should refuse rather than fall back to the web client when the iOS client is unset', async () => {
      // #given a deployment that never configured the iOS OAuth client
      // #when
      const res = await app.request(
        '/auth/oauth/google/native',
        jsonPost('/auth/oauth/google/native', { idToken: 'mock-id-token' }),
        env
      )

      // #then it fails loudly; validating against the web audience would accept
      // a token minted for a different application
      expect(res.status).toBe(501)
    })

    it('should return 400 when the ID token is missing', async () => {
      const res = await app.request(
        '/auth/oauth/google/native',
        jsonPost('/auth/oauth/google/native', { idToken: '' }),
        iosEnv()
      )

      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('should validate the ID token against the iOS client and issue a setup token', async () => {
      // #when
      const res = await app.request(
        '/auth/oauth/google/native',
        jsonPost('/auth/oauth/google/native', { idToken: 'mock-id-token' }),
        iosEnv()
      )

      // #then
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        success: true,
        isNewUser: true,
        needsSetup: true,
        isPaid: false,
        encryptionKeyState: 'unconfigured',
        setupToken: 'mock-setup-token'
      })
      // The audience is the thing that stops another app's token working here.
      const options = vi.mocked(jwtVerify).mock.calls.at(-1)?.[2] as { audience?: string }
      expect(options.audience).toBe('mock-ios-client-id')
    })

    it('should include isPaid and encryptionKeyState on native OAuth responses', async () => {
      const { getOrCreateUserByEmail } = await import('../services/user')
      vi.mocked(getOrCreateUserByEmail).mockResolvedValueOnce({
        user: { id: 'user-1', kdf_salt: 'salt', key_confirmed_at: 1_700_000_000 },
        isNewUser: false
      } as never)
      const paidEnv = {
        ...createEnv({
          firstRows: [
            {
              ...DEFAULT_FREE_ENTITLEMENT_ROW,
              plan: 'plus',
              status: 'active',
              source: 'app_store'
            }
          ]
        }),
        GOOGLE_IOS_CLIENT_ID: 'mock-ios-client-id'
      }

      const res = await app.request(
        '/auth/oauth/google/native',
        jsonPost('/auth/oauth/google/native', { idToken: 'mock-id-token' }),
        paidEnv
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({
        success: true,
        isNewUser: false,
        needsSetup: false,
        isPaid: true,
        encryptionKeyState: 'configured'
      })
    })

    it('should reject an ID token whose email Google has not verified', async () => {
      // #given
      vi.mocked(jwtVerify).mockResolvedValueOnce({
        payload: { email: 'test@example.com', email_verified: false, sub: 'google-sub-123' }
      } as never)

      // #when
      const res = await app.request(
        '/auth/oauth/google/native',
        jsonPost('/auth/oauth/google/native', { idToken: 'mock-id-token' }),
        iosEnv()
      )

      // #then
      expect(res.status).toBe(401)
    })

    it('should validate the ID token against the Android server client id when configured', async () => {
      const res = await app.request(
        '/auth/oauth/google/native',
        jsonPost('/auth/oauth/google/native', { idToken: 'mock-id-token' }),
        androidEnv()
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        success: true,
        isNewUser: true,
        needsSetup: true,
        isPaid: false,
        encryptionKeyState: 'unconfigured',
        setupToken: 'mock-setup-token'
      })
      const options = vi.mocked(jwtVerify).mock.calls.at(-1)?.[2] as {
        audience?: string | string[]
      }
      expect(options.audience).toBe('mock-android-client-id')
    })

    it('should accept both iOS and Android audiences in order when both clients are configured', async () => {
      const res = await app.request(
        '/auth/oauth/google/native',
        jsonPost('/auth/oauth/google/native', { idToken: 'mock-id-token' }),
        bothMobileEnv()
      )

      expect(res.status).toBe(200)
      const options = vi.mocked(jwtVerify).mock.calls.at(-1)?.[2] as {
        audience?: string | string[]
      }
      expect(options.audience).toEqual(['mock-ios-client-id', 'mock-android-client-id'])
    })

    it('should reject an unverified email under the Android client id', async () => {
      vi.mocked(jwtVerify).mockResolvedValueOnce({
        payload: { email: 'test@example.com', email_verified: false, sub: 'google-sub-123' }
      } as never)

      const res = await app.request(
        '/auth/oauth/google/native',
        jsonPost('/auth/oauth/google/native', { idToken: 'mock-id-token' }),
        androidEnv()
      )

      expect(res.status).toBe(401)
    })
  })

  // ==========================================================================
  // POST /auth/oauth/:provider/callback
  // ==========================================================================

  describe('POST /auth/oauth/:provider/callback', () => {
    beforeEach(() => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve({ id_token: 'mock-id-token' })
        })
      )
    })

    it('should exchange the code with the desktop client for loopback redirects', async () => {
      // #given a loopback redirect carried in the OAuth state
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ id_token: 'mock-id-token' })
      })
      vi.stubGlobal('fetch', fetchSpy)
      vi.mocked(jwtVerify).mockResolvedValueOnce({
        payload: { type: 'oauth_state', redirect_uri: 'http://127.0.0.1:5000/callback' }
      } as never)

      const envWithDesktop = {
        ...env,
        GOOGLE_DESKTOP_CLIENT_ID: 'mock-desktop-client-id',
        GOOGLE_DESKTOP_CLIENT_SECRET: 'mock-desktop-client-secret'
      }

      // #when
      const res = await app.request(
        '/auth/oauth/google/callback',
        jsonPost('/auth/oauth/google/callback', { code: 'auth-code', state: 'valid-state' }),
        envWithDesktop
      )

      // #then the token exchange uses the desktop credential, not the web one
      expect(res.status).toBe(200)
      const sentBody = (fetchSpy.mock.calls[0][1] as { body: URLSearchParams }).body
      const params = new URLSearchParams(sentBody.toString())
      expect(params.get('client_id')).toBe('mock-desktop-client-id')
      expect(params.get('client_secret')).toBe('mock-desktop-client-secret')
    })

    it('should return 200 with setupToken and isNewUser on valid callback', async () => {
      // #given
      const body = { code: 'auth-code', state: 'valid-state' }

      // #when
      const res = await app.request(
        '/auth/oauth/google/callback',
        jsonPost('/auth/oauth/google/callback', body),
        env
      )

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual({
        success: true,
        isNewUser: true,
        needsSetup: true,
        knownDevice: false,
        isPaid: false,
        encryptionKeyState: 'unconfigured',
        setupToken: 'mock-setup-token'
      })
    })

    it('should return isPaid and encryptionKeyState on OAuth callback without breaking needsSetup', async () => {
      const { getOrCreateUserByEmail } = await import('../services/user')
      vi.mocked(getOrCreateUserByEmail).mockResolvedValueOnce({
        user: { id: 'user-1', kdf_salt: 'salt', key_confirmed_at: 1_700_000_000 },
        isNewUser: false
      } as never)
      env = createEnv({
        firstRows: [
          {
            ...DEFAULT_FREE_ENTITLEMENT_ROW,
            plan: 'believer',
            status: 'active',
            source: 'paddle'
          }
        ]
      })

      const res = await app.request(
        '/auth/oauth/google/callback',
        jsonPost('/auth/oauth/google/callback', { code: 'auth-code', state: 'valid-state' }),
        env
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({
        success: true,
        isNewUser: false,
        needsSetup: false,
        isPaid: true,
        encryptionKeyState: 'configured'
      })
    })

    it('tells an existing account that the signing device is still listed (#2612)', async () => {
      const { getOrCreateUserByEmail } = await import('../services/user')
      vi.mocked(getOrCreateUserByEmail).mockResolvedValueOnce({
        user: { id: 'user-1', kdf_salt: 'salt' },
        isNewUser: false
      } as never)
      const { isActiveDeviceKey } = await import('../services/device')
      vi.mocked(isActiveDeviceKey).mockResolvedValueOnce(true)

      const res = await app.request(
        '/auth/oauth/google/callback',
        jsonPost('/auth/oauth/google/callback', {
          code: 'auth-code',
          state: 'valid-state',
          devicePublicKey: 'device-key'
        }),
        env
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ needsSetup: false, knownDevice: true })
      expect(isActiveDeviceKey).toHaveBeenCalledWith(env.DB, 'user-1', 'device-key')
    })

    it('should return 401 when state verification fails', async () => {
      // #given
      vi.mocked(jwtVerify).mockRejectedValueOnce(
        new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Invalid state', 401)
      )

      // #when
      const res = await app.request(
        '/auth/oauth/google/callback',
        jsonPost('/auth/oauth/google/callback', { code: 'auth-code', state: 'bad-state' }),
        env
      )

      // #then
      expect(res.status).toBe(401)
    })

    it('should return 400 when body is missing required fields', async () => {
      // #when
      const res = await app.request(
        '/auth/oauth/google/callback',
        jsonPost('/auth/oauth/google/callback', { code: '' }),
        env
      )

      // #then
      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('should return 401 when Google token exchange fails', async () => {
      // #given
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          json: () => Promise.resolve({ error: 'invalid_grant' })
        })
      )

      // #when
      const res = await app.request(
        '/auth/oauth/google/callback',
        jsonPost('/auth/oauth/google/callback', { code: 'bad-code', state: 'valid-state' }),
        env
      )

      // #then
      expect(res.status).toBe(401)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_INVALID_TOKEN)
    })

    it('should return 400 for unsupported OAuth callback provider', async () => {
      const res = await app.request(
        '/auth/oauth/github/callback',
        jsonPost('/auth/oauth/github/callback', { code: 'auth-code', state: 'valid-state' }),
        env
      )

      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_INVALID_PROVIDER)
    })

    it('should return 401 when token exchange omits id_token', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve({})
        })
      )

      const res = await app.request(
        '/auth/oauth/google/callback',
        jsonPost('/auth/oauth/google/callback', { code: 'auth-code', state: 'valid-state' }),
        env
      )

      expect(res.status).toBe(401)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_INVALID_TOKEN)
    })

    it('should return 401 when Google email is not verified', async () => {
      vi.mocked(jwtVerify)
        .mockResolvedValueOnce({ payload: { type: 'oauth_state' } } as never)
        .mockResolvedValueOnce({
          payload: { email: 'test@example.com', email_verified: false, sub: 'sub-1' }
        } as never)

      const res = await app.request(
        '/auth/oauth/google/callback',
        jsonPost('/auth/oauth/google/callback', { code: 'auth-code', state: 'valid-state' }),
        env
      )

      expect(res.status).toBe(401)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_INVALID_TOKEN)
    })
  })

  // ==========================================================================
  // Signup -> Resend iOS beta segment
  // ==========================================================================

  describe('new signups join the iOS beta segment', () => {
    const SIGNUP_ROUTES = [
      ['/auth/otp/verify', { email: 'new@example.com', code: '123456' }],
      ['/auth/oauth/google/callback', { code: 'auth-code', state: 'valid-state' }],
      ['/auth/oauth/google/native', { idToken: 'mock-id-token' }]
    ] as const

    let fetchedUrls: string[]

    beforeEach(() => {
      fetchedUrls = []
      vi.stubGlobal('fetch', async (url: string) => {
        fetchedUrls.push(url)
        return Response.json({ id_token: 'mock-id-token', id: 'contact-1' })
      })
    })

    const signUp = async (
      path: string,
      body: Record<string, unknown>,
      options: { environment: string; isNewUser: boolean }
    ): Promise<string[]> => {
      const { getOrCreateUserByEmail } = await import('../services/user')
      vi.mocked(getOrCreateUserByEmail).mockResolvedValueOnce({
        user: { id: 'user-1', email: 'new@example.com', kdf_salt: null },
        isNewUser: options.isNewUser
      } as never)
      const res = await app.request(path, jsonPost(path, body), {
        ...createEnv({ environment: options.environment }),
        GOOGLE_IOS_CLIENT_ID: 'mock-ios-client-id'
      })
      expect(res.status).toBe(200)
      await Promise.all(vi.mocked(safeWaitUntil).mock.calls.map(([, task]) => task))
      return fetchedUrls.filter((url) => url.startsWith('https://api.resend.com'))
    }

    it.each(SIGNUP_ROUTES)(
      '%s files a new production account into the segment',
      async (path, body) => {
        const resendUrls = await signUp(path, body, { environment: 'production', isNewUser: true })

        expect(resendUrls).toEqual([
          'https://api.resend.com/contacts',
          `https://api.resend.com/contacts/new%40example.com/segments/${IOS_BETA_SEGMENT_ID}`
        ])
      }
    )

    it.each(SIGNUP_ROUTES)('%s leaves an existing account alone', async (path, body) => {
      const resendUrls = await signUp(path, body, { environment: 'production', isNewUser: false })

      expect(resendUrls).toEqual([])
    })

    it.each(SIGNUP_ROUTES)('%s keeps staging signups off the segment', async (path, body) => {
      const resendUrls = await signUp(path, body, { environment: 'staging', isNewUser: true })

      expect(resendUrls).toEqual([])
    })

    it('signs the user in and settles the background task when Resend fails', async () => {
      vi.stubGlobal('fetch', async (url: string) => {
        fetchedUrls.push(url)
        throw new Error('network down')
      })

      // signUp asserts the 200 and awaits the scheduled task, which must not reject.
      const resendUrls = await signUp('/auth/otp/verify', SIGNUP_ROUTES[0][1], {
        environment: 'production',
        isNewUser: true
      })

      expect(resendUrls).toEqual(['https://api.resend.com/contacts'])
    })
  })

  // ==========================================================================
  // POST /auth/devices
  // ==========================================================================

  describe('POST /auth/devices', () => {
    const validDeviceBody = {
      name: 'MacBook Pro',
      platform: 'macos',
      osVersion: '14.0',
      appVersion: '1.0.0',
      authPublicKey: btoa('k'.repeat(32)),
      challengeSignature: btoa('s'.repeat(64)),
      challengeNonce: 'test-nonce'
    }

    beforeEach(() => {
      vi.stubGlobal('crypto', {
        randomUUID: () => 'device-uuid-1',
        subtle: {
          importKey: vi.fn().mockResolvedValue({ type: 'public' }),
          verify: vi.fn().mockResolvedValue(true)
        }
      })
    })

    it('should return 200 with deviceId and tokens on valid request', async () => {
      // #when
      const res = await app.request(
        '/auth/devices',
        jsonPost('/auth/devices', validDeviceBody),
        env
      )

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual({
        success: true,
        deviceId: 'device-uuid-1',
        accessToken: 'mock-access-token',
        refreshToken: 'mock-refresh-token'
      })
    })

    it('should return 401 when challenge verification fails', async () => {
      // #given
      vi.stubGlobal('crypto', {
        randomUUID: () => 'device-uuid-1',
        subtle: {
          importKey: vi.fn().mockResolvedValue({ type: 'public' }),
          verify: vi.fn().mockResolvedValue(false)
        }
      })

      // #when
      const res = await app.request(
        '/auth/devices',
        jsonPost('/auth/devices', validDeviceBody),
        env
      )

      // #then
      expect(res.status).toBe(401)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_INVALID_TOKEN)
    })

    it('should sanitize device name before persistence', async () => {
      const prepareMock = env.DB.prepare as unknown as ReturnType<typeof vi.fn>
      const statements: ReturnType<typeof createD1Statement>[] = []
      prepareMock.mockImplementation(() => {
        const statement = createD1Statement()
        statements.push(statement)
        return statement
      })

      const body = {
        ...validDeviceBody,
        name: 'My <script>alert(1)</script> Device'
      }

      const res = await app.request('/auth/devices', jsonPost('/auth/devices', body), env)

      expect(res.status).toBe(200)
      const deviceInsertIndex = prepareMock.mock.calls.findIndex(([sql]) =>
        String(sql).includes('INSERT INTO devices')
      )
      expect(deviceInsertIndex).toBeGreaterThan(-1)
      const insertBindArgs = statements[deviceInsertIndex].bind.mock.calls[0]
      expect(insertBindArgs[2]).not.toMatch(/[<>"'`&]/)
      expect(insertBindArgs[3]).toBe('macos')
    })

    it('should return 400 for invalid body', async () => {
      // #when
      const res = await app.request('/auth/devices', jsonPost('/auth/devices', { name: '' }), env)

      // #then
      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('should reject reused setup tokens', async () => {
      const consumedStmt = createD1Statement()
      consumedStmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } })
      ;(env.DB.prepare as unknown as ReturnType<typeof vi.fn>).mockReturnValueOnce(consumedStmt)

      const res = await app.request(
        '/auth/devices',
        jsonPost('/auth/devices', validDeviceBody),
        env
      )

      expect(res.status).toBe(401)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_INVALID_TOKEN)
    })

    it('should reject device metadata that becomes empty after sanitization', async () => {
      const res = await app.request(
        '/auth/devices',
        jsonPost('/auth/devices', {
          ...validDeviceBody,
          name: '<>&',
          platform: '<>&'
        }),
        env
      )

      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('should store null osVersion when the client omits it', async () => {
      const prepareMock = env.DB.prepare as unknown as ReturnType<typeof vi.fn>
      const statements: ReturnType<typeof createD1Statement>[] = []
      prepareMock.mockImplementation(() => {
        const statement = createD1Statement()
        statements.push(statement)
        return statement
      })
      const { osVersion: _osVersion, ...body } = validDeviceBody

      const res = await app.request('/auth/devices', jsonPost('/auth/devices', body), env)

      expect(res.status).toBe(200)
      const deviceInsertIndex = prepareMock.mock.calls.findIndex(([sql]) =>
        String(sql).includes('INSERT INTO devices')
      )
      expect(statements[deviceInsertIndex].bind.mock.calls[0][4]).toBeNull()
    })
  })

  describe('GET /auth/recovery-info', () => {
    it('should return configured recovery info and encryptionKeyState when key is confirmed', async () => {
      vi.mocked(getUserById).mockResolvedValueOnce({
        id: 'user-1',
        kdf_salt: 'salt-1',
        key_verifier: 'verifier-1',
        key_confirmed_at: 1_700_000_000
      } as ReturnType<typeof getUserById> extends Promise<infer T> ? T : never)

      const res = await app.request('/auth/recovery-info', { method: 'GET' }, env)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        kdfSalt: 'salt-1',
        keyVerifier: 'verifier-1',
        encryptionKeyState: 'configured'
      })
    })

    it('should report unconfigured when legacy key is unconfirmed and cloud is empty', async () => {
      vi.mocked(getUserById).mockResolvedValueOnce({
        id: 'user-1',
        kdf_salt: 'salt-1',
        key_verifier: 'verifier-1',
        key_confirmed_at: null
      } as ReturnType<typeof getUserById> extends Promise<infer T> ? T : never)

      const res = await app.request('/auth/recovery-info', { method: 'GET' }, env)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        kdfSalt: 'salt-1',
        keyVerifier: 'verifier-1',
        encryptionKeyState: 'unconfigured'
      })
    })

    it('should return 404 when recovery user is missing', async () => {
      vi.mocked(getUserById).mockResolvedValueOnce(null)

      const res = await app.request('/auth/recovery-info', { method: 'GET' }, env)

      expect(res.status).toBe(404)
    })

    it('should return 400 when encryption keys are not configured', async () => {
      vi.mocked(getUserById).mockResolvedValueOnce({
        id: 'user-1',
        kdf_salt: null
      } as ReturnType<typeof getUserById> extends Promise<infer T> ? T : never)

      const res = await app.request('/auth/recovery-info', { method: 'GET' }, env)

      expect(res.status).toBe(400)
    })
  })

  describe('GET /auth/key-verifier', () => {
    it('should return the account key verifier and configured state when key is confirmed', async () => {
      vi.mocked(getUserById).mockResolvedValueOnce({
        id: 'user-1',
        kdf_salt: 'salt-1',
        key_verifier: 'verifier-1',
        key_confirmed_at: 1_700_000_000
      } as ReturnType<typeof getUserById> extends Promise<infer T> ? T : never)

      const res = await app.request('/auth/key-verifier', { method: 'GET' }, env)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        kdfSalt: 'salt-1',
        keyVerifier: 'verifier-1',
        encryptionKeyState: 'configured'
      })
    })

    it('should report unconfigured when legacy key is unconfirmed and cloud is empty', async () => {
      vi.mocked(getUserById).mockResolvedValueOnce({
        id: 'user-1',
        kdf_salt: 'salt-1',
        key_verifier: 'verifier-1',
        key_confirmed_at: null
      } as ReturnType<typeof getUserById> extends Promise<infer T> ? T : never)

      const res = await app.request('/auth/key-verifier', { method: 'GET' }, env)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        kdfSalt: 'salt-1',
        keyVerifier: 'verifier-1',
        encryptionKeyState: 'unconfigured'
      })
    })

    it('should return 404 when the user is missing', async () => {
      vi.mocked(getUserById).mockResolvedValueOnce(null)

      const res = await app.request('/auth/key-verifier', { method: 'GET' }, env)

      expect(res.status).toBe(404)
    })

    it('should return 400 when encryption keys are not configured', async () => {
      vi.mocked(getUserById).mockResolvedValueOnce({
        id: 'user-1',
        kdf_salt: null
      } as ReturnType<typeof getUserById> extends Promise<infer T> ? T : never)

      const res = await app.request('/auth/key-verifier', { method: 'GET' }, env)

      expect(res.status).toBe(400)
    })
  })

  // ==========================================================================
  // GET /auth/recovery
  // ==========================================================================

  describe('GET /auth/recovery', () => {
    beforeEach(() => {
      vi.stubGlobal('crypto', realCrypto)
    })

    it('should derive dummy recovery data from RECOVERY_DUMMY_SECRET, not JWT_PRIVATE_KEY', async () => {
      vi.mocked(getUserByEmail).mockResolvedValueOnce(null)
      const envWithJwtA = {
        ...env,
        JWT_PRIVATE_KEY: 'jwt-key-a',
        RECOVERY_DUMMY_SECRET: 'dummy-secret'
      }
      const first = await app.request(
        '/auth/recovery?email=test@example.com',
        { method: 'GET' },
        envWithJwtA
      )
      expect(first.status).toBe(200)
      const firstJson = await first.json()

      vi.mocked(getUserByEmail).mockResolvedValueOnce(null)
      const envWithJwtB = {
        ...env,
        JWT_PRIVATE_KEY: 'jwt-key-b',
        RECOVERY_DUMMY_SECRET: 'dummy-secret'
      }
      const second = await app.request(
        '/auth/recovery?email=test@example.com',
        { method: 'GET' },
        envWithJwtB
      )
      expect(second.status).toBe(200)
      const secondJson = await second.json()

      expect(secondJson).toEqual(firstJson)

      vi.mocked(getUserByEmail).mockResolvedValueOnce(null)
      const envWithDifferentDummySecret = {
        ...env,
        JWT_PRIVATE_KEY: 'jwt-key-a',
        RECOVERY_DUMMY_SECRET: 'different-dummy-secret'
      }
      const third = await app.request(
        '/auth/recovery?email=test@example.com',
        { method: 'GET' },
        envWithDifferentDummySecret
      )
      expect(third.status).toBe(200)
      const thirdJson = await third.json()

      expect(thirdJson).not.toEqual(firstJson)
    })

    it('should return 400 for missing or invalid recovery email', async () => {
      const res = await app.request('/auth/recovery?email=bad', { method: 'GET' }, env)

      expect(res.status).toBe(400)
    })

    it('should return real recovery data when the account has keys', async () => {
      vi.mocked(getUserByEmail).mockResolvedValueOnce({
        id: 'user-1',
        kdf_salt: 'real-salt',
        key_verifier: 'real-verifier'
      } as Awaited<ReturnType<typeof getUserByEmail>>)

      const res = await app.request('/auth/recovery?email=test@example.com', { method: 'GET' }, env)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ kdfSalt: 'real-salt', keyVerifier: 'real-verifier' })
    })
  })

  // ==========================================================================
  // POST /auth/setup
  // ==========================================================================

  describe('POST /auth/setup', () => {
    it('should return 200 on valid setup request', async () => {
      // #given
      const body = { kdfSalt: 'salt-value', keyVerifier: 'verifier-value' }

      // #when
      const res = await app.request('/auth/setup', jsonPost('/auth/setup', body), env)

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual({ success: true })
    })

    it('should return 409 when setup is already completed', async () => {
      // #given
      const updateStmt = createD1Statement()
      updateStmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } })
      ;(env.DB.prepare as unknown as ReturnType<typeof vi.fn>).mockReturnValueOnce(updateStmt)

      vi.mocked(getUserById).mockResolvedValueOnce({
        id: 'user-1',
        kdf_salt: 'existing-salt'
      } as ReturnType<typeof getUserById> extends Promise<infer T> ? T : never)

      // #when
      const res = await app.request(
        '/auth/setup',
        jsonPost('/auth/setup', { kdfSalt: 'salt', keyVerifier: 'verifier' }),
        env
      )

      // #then
      expect(res.status).toBe(409)
    })

    it('should return 404 when user is not found', async () => {
      // #given
      const updateStmt = createD1Statement()
      updateStmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } })
      ;(env.DB.prepare as unknown as ReturnType<typeof vi.fn>).mockReturnValueOnce(updateStmt)

      vi.mocked(getUserById).mockResolvedValueOnce(null)

      // #when
      const res = await app.request(
        '/auth/setup',
        jsonPost('/auth/setup', { kdfSalt: 'salt', keyVerifier: 'verifier' }),
        env
      )

      // #then
      expect(res.status).toBe(404)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.NOT_FOUND)
    })

    it('should return 400 for invalid setup body', async () => {
      const res = await app.request('/auth/setup', jsonPost('/auth/setup', { kdfSalt: '' }), env)

      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })
  })

  describe('GET /auth/devices', () => {
    it('lists revoked devices too so their earlier signatures stay verifiable', async () => {
      const res = await app.request('/auth/devices', { method: 'GET' }, env)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        devices: [
          {
            id: 'device-1',
            name: 'Mac',
            platform: 'macos',
            signingPublicKey: 'public-key-1',
            revokedAt: null
          },
          {
            id: 'device-old',
            name: 'Old Mac',
            platform: 'macos',
            signingPublicKey: 'public-key-old',
            revokedAt: 1790508405
          }
        ]
      })
    })
  })

  // ==========================================================================
  // POST /auth/refresh
  // ==========================================================================

  describe('POST /auth/refresh', () => {
    it('should return 200 with new tokens on valid refresh token', async () => {
      vi.mocked(jwtVerify).mockResolvedValueOnce({
        payload: {
          type: 'refresh',
          sub: 'user-1',
          device_id: 'device-1'
        }
      } as never)

      // #when
      const res = await app.request(
        '/auth/refresh',
        jsonPost('/auth/refresh', { refreshToken: 'valid-refresh-token' }),
        env
      )

      // #then
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json).toEqual({
        accessToken: 'new-access-token',
        refreshToken: 'new-refresh-token',
        expiresIn: 900
      })
    })

    it('should return 401 when token verification fails', async () => {
      // #given
      vi.mocked(jwtVerify).mockRejectedValueOnce(new Error('Invalid token'))

      // #when
      const res = await app.request(
        '/auth/refresh',
        jsonPost('/auth/refresh', { refreshToken: 'malformed-token' }),
        env
      )

      // #then
      expect(res.status).toBe(401)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_INVALID_TOKEN)
    })

    it('should return 401 when the refresh token is expired', async () => {
      vi.mocked(jwtVerify).mockRejectedValueOnce(new Error('token expired'))

      const res = await app.request(
        '/auth/refresh',
        jsonPost('/auth/refresh', { refreshToken: 'expired-token' }),
        env
      )

      expect(res.status).toBe(401)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_TOKEN_EXPIRED)
    })

    it('should return 401 when token claims are invalid', async () => {
      // #given - missing type field
      vi.mocked(jwtVerify).mockResolvedValueOnce({
        payload: {
          sub: 'user-1',
          device_id: 'device-1'
        }
      } as never)

      // #when
      const res = await app.request(
        '/auth/refresh',
        jsonPost('/auth/refresh', { refreshToken: 'token-with-bad-claims' }),
        env
      )

      // #then
      expect(res.status).toBe(401)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_INVALID_TOKEN)
    })

    it('should return 400 for invalid refresh bodies', async () => {
      const res = await app.request('/auth/refresh', jsonPost('/auth/refresh', {}), env)

      expect(res.status).toBe(400)
    })
  })

  describe('POST /auth/checkout-token', () => {
    it('mints an account-bound identity token for the authenticated sync account', async () => {
      const res = await app.request(
        '/auth/checkout-token',
        jsonPost('/auth/checkout-token', {}),
        env
      )

      expect(res.status).toBe(200)
      const json = (await res.json()) as { checkoutToken: string; expiresAt: number }
      const payload = readCheckoutTokenPayload(json.checkoutToken)

      // The billing snapshot rides along so the landing checkout can refuse a second
      // subscription even when the user arrives from the desktop deep link with no web session.
      expect(payload).toMatchObject({
        userId: 'user-1',
        exp: json.expiresAt,
        hasSubscription: false
      })
      expect(json.checkoutToken.split('.')).toHaveLength(2)
    })
  })

  describe('POST /auth/logout', () => {
    it('should revoke device tokens and return success', async () => {
      const res = await app.request('/auth/logout', { method: 'POST' }, env)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true })
      expect(revokeDeviceTokens).toHaveBeenCalledWith(env.DB, 'device-1')
    })

    it('should still return success when token revocation logging handles an error', async () => {
      vi.mocked(revokeDeviceTokens).mockRejectedValueOnce(new Error('db unavailable'))

      const res = await app.request('/auth/logout', { method: 'POST' }, env)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true })
    })

    it('captures the revoke failure to server error telemetry', async () => {
      vi.mocked(revokeDeviceTokens).mockRejectedValueOnce(new Error('db unavailable'))

      const res = await app.request('/auth/logout', { method: 'POST' }, env)

      expect(res.status).toBe(200)
      expect(captureServerError).toHaveBeenCalledTimes(1)
      expect(captureServerError).toHaveBeenCalledWith(
        env,
        expect.objectContaining({
          source: 'auth',
          action: 'logout_revoke_tokens',
          handled: true,
          deviceId: 'device-1'
        })
      )
    })
  })

  // ==========================================================================
  // POST /auth/email/change
  // ==========================================================================

  describe('POST /auth/email/change', () => {
    it('sends OTP when new email is free', async () => {
      vi.mocked(getUserByEmail).mockResolvedValueOnce(null)

      const res = await app.request(
        '/auth/email/change',
        jsonPost('/auth/email/change', { newEmail: 'new@example.com' }),
        env
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true, expiresIn: 600 })
    })

    it('returns 409 when new email is already in use', async () => {
      vi.mocked(getUserByEmail).mockResolvedValueOnce({ id: 'user-2' } as never)

      const res = await app.request(
        '/auth/email/change',
        jsonPost('/auth/email/change', { newEmail: 'taken@example.com' }),
        env
      )

      expect(res.status).toBe(409)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })
  })

  // ==========================================================================
  // POST /auth/email/change/verify
  // ==========================================================================

  describe('POST /auth/email/change/verify', () => {
    it('verifies OTP and updates email', async () => {
      vi.mocked(getUserByEmail).mockResolvedValueOnce(null)

      const res = await app.request(
        '/auth/email/change/verify',
        jsonPost('/auth/email/change/verify', { newEmail: 'new@example.com', code: '123456' }),
        env
      )

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true })
      expect(updateUserEmail).toHaveBeenCalledWith(env.DB, 'user-1', 'new@example.com')
    })

    it('does not accept the staging test OTP secret for email change verification', async () => {
      env = createEnv({
        environment: 'staging',
        stagingTestOtpEmail: 'kaan@memrynote.com',
        stagingTestOtpCode: '482910'
      })
      vi.mocked(getUserByEmail).mockResolvedValueOnce(null)
      vi.mocked(verifyOtp).mockRejectedValueOnce(
        new AppError(ErrorCodes.AUTH_INVALID_OTP, 'Invalid OTP', 401)
      )

      const res = await app.request(
        '/auth/email/change/verify',
        jsonPost('/auth/email/change/verify', { newEmail: 'kaan@memrynote.com', code: '482910' }),
        env
      )

      expect(res.status).toBe(401)
      expect(verifyOtp).toHaveBeenCalledWith(
        env.DB,
        'kaan@memrynote.com',
        '482910',
        env.OTP_HMAC_KEY
      )
    })
  })

  // ==========================================================================
  // POST /auth/logout-all
  // ==========================================================================

  describe('POST /auth/logout-all', () => {
    it('revokes all devices and tokens and returns success', async () => {
      const res = await app.request('/auth/logout-all', { method: 'POST' }, env)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true })
    })
  })

  // ==========================================================================
  // DELETE /auth/account
  // ==========================================================================

  describe('DELETE /auth/account', () => {
    const makeDeleteAuthed = (body: Record<string, unknown>) =>
      new Request('http://localhost/auth/account', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer mock-access-token'
        },
        body: JSON.stringify(body)
      })

    const makeEnvWithStorage = () => {
      const storage: Pick<R2Bucket, 'list' | 'delete'> = {
        list: vi.fn().mockResolvedValue({ objects: [], truncated: false }),
        delete: vi.fn().mockResolvedValue(undefined)
      }
      return {
        ...env,
        STORAGE: storage as unknown as R2Bucket
      }
    }

    it('returns 200 and wipes user data when OTP is valid', async () => {
      vi.mocked(getUserById).mockResolvedValueOnce({
        id: 'user-1',
        email: 'test@example.com'
      } as never)

      const envWithStorage = makeEnvWithStorage()
      const res = await app.request(makeDeleteAuthed({ code: '123456' }), undefined, envWithStorage)

      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ success: true })
      expect(deleteUserData).toHaveBeenCalledWith(envWithStorage, 'user-1', 'test@example.com')
    })

    it('returns 400 when code is missing or invalid format', async () => {
      const envWithStorage = makeEnvWithStorage()
      const res = await app.request(makeDeleteAuthed({ code: 'bad' }), undefined, envWithStorage)

      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.VALIDATION_ERROR)
    })

    it('returns 404 when user is not found', async () => {
      vi.mocked(getUserById).mockResolvedValueOnce(null)

      const envWithStorage = makeEnvWithStorage()
      const res = await app.request(makeDeleteAuthed({ code: '123456' }), undefined, envWithStorage)

      expect(res.status).toBe(404)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.NOT_FOUND)
    })

    it('returns 401 when OTP verification fails', async () => {
      vi.mocked(getUserById).mockResolvedValueOnce({
        id: 'user-1',
        email: 'test@example.com'
      } as never)
      vi.mocked(verifyOtp).mockRejectedValueOnce(
        new AppError(ErrorCodes.AUTH_INVALID_OTP, 'Invalid OTP', 401)
      )

      const envWithStorage = makeEnvWithStorage()
      const res = await app.request(makeDeleteAuthed({ code: '000000' }), undefined, envWithStorage)

      expect(res.status).toBe(401)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe(ErrorCodes.AUTH_INVALID_OTP)
    })

    it('does not accept the staging test OTP secret for account deletion', async () => {
      env = createEnv({
        environment: 'staging',
        stagingTestOtpEmail: 'kaan@memrynote.com',
        stagingTestOtpCode: '482910'
      })
      vi.mocked(getUserById).mockResolvedValueOnce({
        id: 'user-1',
        email: 'kaan@memrynote.com'
      } as never)
      vi.mocked(verifyOtp).mockRejectedValueOnce(
        new AppError(ErrorCodes.AUTH_INVALID_OTP, 'Invalid OTP', 401)
      )

      const envWithStorage = makeEnvWithStorage()
      const res = await app.request(makeDeleteAuthed({ code: '482910' }), undefined, envWithStorage)

      expect(res.status).toBe(401)
      expect(verifyOtp).toHaveBeenCalledWith(
        envWithStorage.DB,
        'kaan@memrynote.com',
        '482910',
        envWithStorage.OTP_HMAC_KEY
      )
      expect(deleteUserData).not.toHaveBeenCalled()
    })
  })
})
