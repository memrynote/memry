import { Hono } from 'hono'
import { exportPKCS8, exportSPKI, generateKeyPair } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createSqliteD1, type SqliteD1 } from './d1-sqlite'
import { ErrorCodes, errorHandler } from '../lib/errors'
import { auth } from '../routes/auth'
import { issueTokens, revokeDeviceTokens } from '../services/auth'
import { revokeDevice } from '../services/device'
import type { AppContext } from '../types'

/**
 * #8038: when a peer revokes a device whose access token has already expired
 * (or whose refresh token has also aged out), POST /auth/refresh must still
 * answer 403 AUTH_DEVICE_REVOKED so the client clears local state instead of
 * misclassifying revocation as plain session expiry.
 */

const USER_ID = 'user-revoked-refresh'
const DEVICE_ID = 'device-revoked-refresh'
const START = Date.UTC(2026, 10, 18, 7, 20, 0)

let harness: SqliteD1
let privatePem: string
let publicPem: string

const app = new Hono<AppContext>()
app.onError(errorHandler)
app.route('/auth', auth)

const rateLimiter = {
  idFromName: (name: string) => name,
  get: () => ({
    fetch: async () => Response.json({ count: 1, windowStart: Math.floor(Date.now() / 1000) })
  })
}

const postRefresh = (refreshToken: string) =>
  app.request(
    '/auth/refresh',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken })
    },
    {
      DB: harness.db,
      JWT_PUBLIC_KEY: publicPem,
      JWT_PRIVATE_KEY: privatePem,
      RATE_LIMITER: rateLimiter,
      ENVIRONMENT: 'test'
    },
    { waitUntil: () => {}, passThroughOnException: () => {}, props: {} }
  )

const advanceDays = (days: number): void => {
  vi.setSystemTime(Date.now() + days * 24 * 60 * 60 * 1000)
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  harness = createSqliteD1()
  harness.raw
    .prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, created_at, updated_at)
       VALUES (?, ?, 1, 'otp', 1, 1)`
    )
    .run(USER_ID, `${USER_ID}@example.com`)
  harness.raw
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
       VALUES (?, ?, 'iPhone', 'ios', '1.4.2', 'device-pub-key', 1, 1)`
    )
    .run(DEVICE_ID, USER_ID)

  const { privateKey, publicKey } = await generateKeyPair('EdDSA', {
    crv: 'Ed25519',
    extractable: true
  })
  privatePem = await exportPKCS8(privateKey)
  publicPem = await exportSPKI(publicKey)
})

afterEach(() => {
  harness.close()
  vi.useRealTimers()
})

describe('POST /auth/refresh for peer-revoked devices (#8038)', () => {
  it('returns 403 AUTH_DEVICE_REVOKED for an unexpired refresh token of a revoked device', async () => {
    const { refreshToken } = await issueTokens(harness.db, USER_ID, DEVICE_ID, privatePem)
    await revokeDevice(harness.db, DEVICE_ID, USER_ID)

    const res = await postRefresh(refreshToken)
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({
      error: { code: ErrorCodes.AUTH_DEVICE_REVOKED }
    })
  })

  it('returns 403 AUTH_DEVICE_REVOKED even after the refresh token expires', async () => {
    const { refreshToken } = await issueTokens(harness.db, USER_ID, DEVICE_ID, privatePem)
    await revokeDevice(harness.db, DEVICE_ID, USER_ID)
    advanceDays(8)

    const res = await postRefresh(refreshToken)
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({
      error: { code: ErrorCodes.AUTH_DEVICE_REVOKED }
    })
  })

  it('still returns 401 AUTH_TOKEN_EXPIRED when an unrevoked device refresh token expires', async () => {
    const { refreshToken } = await issueTokens(harness.db, USER_ID, DEVICE_ID, privatePem)
    advanceDays(8)

    const res = await postRefresh(refreshToken)
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({
      error: { code: ErrorCodes.AUTH_TOKEN_EXPIRED }
    })
  })

  it('rejects a forged expired refresh token with 401 AUTH_INVALID_TOKEN even if the device is revoked', async () => {
    const { privateKey: wrongPrivateKey } = await generateKeyPair('EdDSA', {
      crv: 'Ed25519',
      extractable: true
    })
    const wrongPrivatePem = await exportPKCS8(wrongPrivateKey)
    const { refreshToken } = await issueTokens(harness.db, USER_ID, DEVICE_ID, wrongPrivatePem)
    await revokeDevice(harness.db, DEVICE_ID, USER_ID)
    advanceDays(8)

    const res = await postRefresh(refreshToken)
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({
      error: { code: ErrorCodes.AUTH_INVALID_TOKEN }
    })
  })

  it('keeps voluntary logout token revocation as 401 AUTH_INVALID_TOKEN', async () => {
    const { refreshToken } = await issueTokens(harness.db, USER_ID, DEVICE_ID, privatePem)
    await revokeDeviceTokens(harness.db, DEVICE_ID)

    const res = await postRefresh(refreshToken)
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({
      error: { code: ErrorCodes.AUTH_INVALID_TOKEN }
    })
  })
})
