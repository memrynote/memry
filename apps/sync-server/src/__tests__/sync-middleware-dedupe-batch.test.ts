import { SignJWT, exportSPKI, generateKeyPair } from 'jose'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createMemoryR2, createSqliteD1, type SqliteD1 } from './d1-sqlite'
import { app } from '../index'
import { ErrorCodes } from '../lib/errors'

/**
 * Regression suite for Candidate #6:
 * - Overlapping `/sync`, `/sync` (`blob`), and `/sync/bootstrap` mounts must
 *   execute auth, client-gate, and paid-sync middleware once per request.
 * - Independent read-only middleware D1 lookups batch into one `db.batch()`.
 * - Every auth / revocation / client-gate / vault / entitlement rejection keeps
 *   its exact HTTP status, error code, and precedence across all `/sync/*`
 *   routers.
 */

const USER_ID = 'user-c6'
const DEVICE_ID = 'dev-c6'
const VAULT_ID = 'vault-c6'
const CHUNK_HASH = 'a'.repeat(64)
const BOOTSTRAP_SECRET = 'test-bootstrap-secret-c6'

interface DbProbe {
  db: D1Database
  trips: number
  sqlCounts: Map<string, number>
  reset: () => void
}

const normalizeSql = (sql: string): string => sql.replace(/\s+/g, ' ').trim()

const instrumentDb = (inner: D1Database): DbProbe => {
  let trips = 0
  const sqlCounts = new Map<string, number>()

  const bumpSql = (sql: string): void => {
    const key = normalizeSql(sql)
    sqlCounts.set(key, (sqlCounts.get(key) ?? 0) + 1)
  }

  const sqlByStmt = new WeakMap<D1PreparedStatement, string>()
  const wrapped = new WeakSet<D1PreparedStatement>()

  const wrapStmt = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement => {
    sqlByStmt.set(stmt, sql)
    if (wrapped.has(stmt)) return stmt
    wrapped.add(stmt)

    const bind = stmt.bind.bind(stmt)
    const first = stmt.first.bind(stmt)
    const all = stmt.all.bind(stmt)
    const run = stmt.run.bind(stmt)
    const raw = stmt.raw.bind(stmt)

    return Object.assign(stmt, {
      bind: (...values: unknown[]) => wrapStmt(bind(...values), sql),
      first: (...args: Parameters<D1PreparedStatement['first']>) => {
        trips++
        bumpSql(sql)
        return first(...args)
      },
      all: () => {
        trips++
        bumpSql(sql)
        return all()
      },
      run: () => {
        trips++
        bumpSql(sql)
        return run()
      },
      raw: (...args: Parameters<D1PreparedStatement['raw']>) => {
        trips++
        bumpSql(sql)
        return raw(...args)
      }
    })
  }

  const db = Object.assign(Object.create(inner) as D1Database, {
    prepare: (sql: string) => wrapStmt(inner.prepare(sql), sql),
    batch: (statements: D1PreparedStatement[]) => {
      trips++
      for (const stmt of statements) {
        const sql = sqlByStmt.get(stmt)
        if (sql) bumpSql(sql)
      }
      return inner.batch(statements)
    }
  })

  return {
    db,
    get trips() {
      return trips
    },
    sqlCounts,
    reset: () => {
      trips = 0
      sqlCounts.clear()
    }
  }
}

const countMatchingSql = (probe: DbProbe, fragment: string): number => {
  let total = 0
  for (const [sql, count] of probe.sqlCounts.entries()) {
    if (sql.includes(fragment)) total += count
  }
  return total
}

const rateLimiter = {
  idFromName: (name: string) => name,
  get: () => ({
    fetch: async () => Response.json({ count: 1, windowStart: Math.floor(Date.now() / 1000) })
  })
}

let harness: SqliteD1
let probe: DbProbe
let storage: R2Bucket
let publicKeyPem: string
let privateKey: CryptoKey
let accessToken: string
let background: Array<Promise<unknown>>

const signToken = (claims: Record<string, unknown>, exp: string | number = '1h') =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuedAt()
    .setIssuer('memry-sync')
    .setAudience('memry-client')
    .setExpirationTime(exp)
    .sign(privateKey)

const makeEnv = () => ({
  DB: probe.db,
  STORAGE: storage,
  RATE_LIMITER: rateLimiter,
  ENVIRONMENT: 'development',
  JWT_PUBLIC_KEY: publicKeyPem,
  JWT_PRIVATE_KEY: 'test-private-key',
  RESEND_API_KEY: 'test-resend',
  OTP_HMAC_KEY: 'test-otp',
  RECOVERY_DUMMY_SECRET: 'test-recovery',
  WEBHOOK_HMAC_KEY: 'test-webhook',
  PADDLE_WEBHOOK_SECRET: 'test-paddle-wh',
  PADDLE_CHECKOUT_TOKEN_SECRET: 'test-paddle-co',
  PADDLE_API_KEY: 'test-paddle-api',
  TELEMETRY_HMAC_KEY: 'test-telemetry',
  POSTHOG_KEY: 'test-posthog',
  BOOTSTRAP_SESSION_HMAC_KEY: BOOTSTRAP_SECRET,
  R2_ACCESS_KEY_ID: 'test-r2-id',
  R2_SECRET_ACCESS_KEY: 'test-r2-secret',
  R2_S3_ENDPOINT: 'https://r2.invalid',
  R2_S3_BUCKET: 'test-bucket'
})

const send = async (
  path: string,
  opts: {
    method?: string
    headers?: Record<string, string | undefined>
    body?: unknown
    token?: string | null
  } = {}
) => {
  const headers: Record<string, string> = {
    'X-Memry-Client': 'desktop/1.0.0',
    'X-Memry-Vault-Id': VAULT_ID
  }
  if (opts.token !== null) {
    headers.Authorization = `Bearer ${opts.token ?? accessToken}`
  }
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  if (opts.headers) {
    for (const [k, v] of Object.entries(opts.headers)) {
      if (v === undefined) {
        delete headers[k]
      } else {
        headers[k] = v
      }
    }
  }

  probe.reset()
  const res = await app.request(
    path,
    {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
    },
    makeEnv(),
    {
      waitUntil: (p: Promise<unknown>) => background.push(p),
      passThroughOnException: () => undefined,
      props: {}
    }
  )
  return res
}

const now = () => Math.floor(Date.now() / 1000)

beforeEach(async () => {
  background = []
  harness = createSqliteD1()
  probe = instrumentDb(harness.db)
  storage = createMemoryR2()
  const rawGet = storage.get.bind(storage)
  storage.get = async (key: string) => {
    const obj = await rawGet(key)
    if (!obj) return null
    return Object.assign(obj, {
      text: async () => new TextDecoder().decode(await obj.arrayBuffer())
    })
  }

  const ts = now()
  harness.raw
    .prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
       VALUES (?, 'c6@example.com', 1, 'otp', 0, 0, ?, ?)`
    )
    .run(USER_ID, ts, ts)
  harness.raw
    .prepare(
      `INSERT INTO sync_entitlements (user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, updated_at)
       VALUES (?, 'pro', 'active', 'paddle', ?, ?, 10, 365, ?)`
    )
    .run(USER_ID, 10 * 1024 * 1024 * 1024, 200 * 1024 * 1024, ts)
  harness.raw
    .prepare(
      `INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at)
       VALUES ('sv-c6', ?, ?, ?, ?)`
    )
    .run(USER_ID, VAULT_ID, ts, ts)
  harness.raw
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, vault_id, created_at, updated_at)
       VALUES (?, ?, 'Mac', 'macos', '1.0.0', 'pk-c6', ?, ?, ?)`
    )
    .run(DEVICE_ID, USER_ID, VAULT_ID, ts, ts)
  harness.raw
    .prepare(
      `INSERT INTO client_policies (platform, min_write_version, writes_enabled, updated_at)
       VALUES ('desktop', '0.5.0', 1, ?)`
    )
    .run(ts)

  const chunkKey = `${USER_ID}/vaults/${VAULT_ID}/attachments/chunks/${CHUNK_HASH}`
  harness.raw
    .prepare(
      `INSERT INTO blob_chunks (id, hash, user_id, vault_id, r2_key, size_bytes, ref_count, created_at)
       VALUES ('bc-1', ?, ?, ?, ?, 16, 1, ?)`
    )
    .run(CHUNK_HASH, USER_ID, VAULT_ID, chunkKey, ts)
  await storage.put(chunkKey, new TextEncoder().encode('0123456789abcdef'))
  await storage.put(
    `${USER_ID}/vaults/${VAULT_ID}/attachments/att-1/manifest`,
    new TextEncoder().encode(JSON.stringify({ encryptedManifest: 'abc', chunks: [CHUNK_HASH] }))
  )

  const pair = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
  privateKey = pair.privateKey
  publicKeyPem = await exportSPKI(pair.publicKey)
  accessToken = await signToken({ sub: USER_ID, device_id: DEVICE_ID, type: 'access' })
})

afterEach(async () => {
  await Promise.allSettled(background)
  harness.close()
})

describe('sync middleware deduplication & D1 batching', () => {
  it('runs middleware once and hits 2 D1 trips on POST /sync/bootstrap/close', async () => {
    const opened = await send('/sync/bootstrap', { method: 'POST' })
    expect(opened.status).toBe(200)
    const { session } = await opened.json<{ session: { token: string } }>()

    const res = await send('/sync/bootstrap/close', {
      method: 'POST',
      headers: { 'X-Memry-Bootstrap-Token': session.token }
    })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true })
    expect(probe.trips).toBe(2)
    expect(countMatchingSql(probe, 'FROM devices WHERE id = ? AND user_id = ?')).toBe(1)
    expect(countMatchingSql(probe, 'FROM client_policies WHERE platform = ?')).toBe(1)
    expect(countMatchingSql(probe, 'LEFT JOIN sync_entitlements')).toBe(1)
    expect(countMatchingSql(probe, 'FROM sync_vaults WHERE user_id = ? AND vault_id = ?')).toBe(1)
  })

  it('runs middleware once and hits 6 D1 trips (5 response-path + 1 waitUntil coverage batch) on POST /sync/bootstrap', async () => {
    const res = await send('/sync/bootstrap', { method: 'POST' })

    expect(res.status).toBe(200)
    const body = await res.json<{
      session: { token: string }
      manifest: { items: unknown[] }
    }>()
    expect(body.session.token).toBeTruthy()
    expect(Array.isArray(body.manifest.items)).toBe(true)
    // 5 response-path D1 trips (1 middleware batch + 2 openBootstrapSession +
    // 1 manifest/tail/chunks batch + 1 listPacks batch) plus 1 background
    // waitUntil coverage batch initiated before the response returns (was 20).
    expect(probe.trips).toBe(6)
    expect(countMatchingSql(probe, 'FROM devices WHERE id = ? AND user_id = ?')).toBe(1)
    expect(countMatchingSql(probe, 'FROM client_policies WHERE platform = ?')).toBe(1)
    expect(countMatchingSql(probe, 'LEFT JOIN sync_entitlements')).toBe(1)
    expect(countMatchingSql(probe, 'FROM sync_vaults WHERE user_id = ? AND vault_id = ?')).toBe(1)
  })

  it('runs middleware once and hits 2 D1 trips on GET /sync/attachments/chunks/:hash', async () => {
    const res = await send(`/sync/attachments/chunks/${CHUNK_HASH}`)

    expect(res.status).toBe(200)
    expect((await res.arrayBuffer()).byteLength).toBe(16)
    expect(probe.trips).toBe(2)
    expect(countMatchingSql(probe, 'FROM devices WHERE id = ? AND user_id = ?')).toBe(1)
    expect(countMatchingSql(probe, 'FROM client_policies')).toBe(0)
    expect(countMatchingSql(probe, 'LEFT JOIN sync_entitlements')).toBe(1)
    expect(countMatchingSql(probe, 'FROM sync_vaults WHERE user_id = ? AND vault_id = ?')).toBe(1)
  })

  it('runs middleware once and hits 1 D1 trip on POST /sync/attachments/manifests/batch', async () => {
    const res = await send('/sync/attachments/manifests/batch', {
      method: 'POST',
      body: { attachmentIds: ['att-1'] }
    })

    expect(res.status).toBe(200)
    expect(probe.trips).toBe(1)
    expect(countMatchingSql(probe, 'FROM devices WHERE id = ? AND user_id = ?')).toBe(1)
    expect(countMatchingSql(probe, 'FROM client_policies')).toBe(0)
    expect(countMatchingSql(probe, 'LEFT JOIN sync_entitlements')).toBe(1)
    expect(countMatchingSql(probe, 'FROM sync_vaults WHERE user_id = ? AND vault_id = ?')).toBe(1)
  })

  it('runs middleware once and hits 2 D1 trips on GET /sync/status (including clientPolicy)', async () => {
    const res = await send('/sync/status')

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      connected: true,
      pendingItems: 0,
      serverTime: expect.any(Number),
      clientPolicy: { platform: 'desktop', writesEnabled: true, minWriteVersion: '0.5.0' }
    })
    expect(probe.trips).toBe(2)
    expect(countMatchingSql(probe, 'FROM devices WHERE id = ? AND user_id = ?')).toBe(1)
    expect(countMatchingSql(probe, 'FROM client_policies WHERE platform = ?')).toBe(1)
    expect(countMatchingSql(probe, 'LEFT JOIN sync_entitlements')).toBe(1)
    expect(countMatchingSql(probe, 'FROM sync_vaults WHERE user_id = ? AND vault_id = ?')).toBe(1)
  })

  it('omits clientPolicy on GET /sync/status when X-Memry-Client is absent and never queries client_policies', async () => {
    const res = await send('/sync/status', { headers: { 'X-Memry-Client': undefined } })

    expect(res.status).toBe(200)
    const body = await res.json<Record<string, unknown>>()
    expect(body).not.toHaveProperty('clientPolicy')
    expect(probe.trips).toBe(2)
    expect(countMatchingSql(probe, 'FROM client_policies')).toBe(0)
  })

  it('runs middleware once in 1 batch on GET /sync/changes (3 D1 trips total on empty tail)', async () => {
    const res = await send('/sync/changes?cursor=0&limit=100')

    expect(res.status).toBe(200)
    expect(probe.trips).toBe(3)
    expect(countMatchingSql(probe, 'FROM devices WHERE id = ? AND user_id = ?')).toBe(1)
    expect(countMatchingSql(probe, 'FROM client_policies')).toBe(0)
    expect(countMatchingSql(probe, 'LEFT JOIN sync_entitlements')).toBe(1)
    expect(countMatchingSql(probe, 'FROM sync_vaults WHERE user_id = ? AND vault_id = ?')).toBe(1)
  })

  it('resolves header-less single-vault read in 1 middleware D1 trip without creating a vault', async () => {
    const res = await send('/sync/status', { headers: { 'X-Memry-Vault-Id': undefined } })

    expect(res.status).toBe(200)
    expect(probe.trips).toBe(2)
    expect(countMatchingSql(probe, 'MAX(CASE WHEN vault_id = ?')).toBe(1)
    expect(countMatchingSql(probe, 'INSERT INTO sync_vaults')).toBe(0)
  })
})

describe('rejection status codes and precedence across /sync, /sync/attachments, and /sync/bootstrap', () => {
  const ROUTES = [
    { label: 'sync read', path: '/sync/status', method: 'GET' },
    { label: 'blob read', path: `/sync/attachments/chunks/${CHUNK_HASH}`, method: 'GET' },
    { label: 'bootstrap write', path: '/sync/bootstrap', method: 'POST' }
  ]

  it.each(ROUTES)(
    '$label rejects missing Authorization with 401 AUTH_INVALID_TOKEN and 0 D1 trips',
    async (r) => {
      const res = await send(r.path, { method: r.method, token: null })

      expect(res.status).toBe(401)
      expect(await res.json()).toMatchObject({ error: { code: ErrorCodes.AUTH_INVALID_TOKEN } })
      expect(probe.trips).toBe(0)
    }
  )

  it.each(ROUTES)(
    '$label rejects expired JWT with 401 AUTH_TOKEN_EXPIRED and 0 D1 trips',
    async (r) => {
      const expired = await signToken(
        { sub: USER_ID, device_id: DEVICE_ID, type: 'access' },
        now() - 60
      )
      const res = await send(r.path, { method: r.method, token: expired })

      expect(res.status).toBe(401)
      expect(await res.json()).toMatchObject({ error: { code: ErrorCodes.AUTH_TOKEN_EXPIRED } })
      expect(probe.trips).toBe(0)
    }
  )

  it.each(ROUTES)(
    '$label rejects unknown device with 401 AUTH_DEVICE_NOT_FOUND before entitlement or client-gate',
    async (r) => {
      harness.raw.prepare('DELETE FROM devices WHERE id = ?').run(DEVICE_ID)
      harness.raw
        .prepare("UPDATE sync_entitlements SET status = 'inactive' WHERE user_id = ?")
        .run(USER_ID)
      harness.raw
        .prepare("UPDATE client_policies SET writes_enabled = 0 WHERE platform = 'desktop'")
        .run()

      const res = await send(r.path, { method: r.method })

      expect(res.status).toBe(401)
      expect(await res.json()).toMatchObject({ error: { code: ErrorCodes.AUTH_DEVICE_NOT_FOUND } })
      expect(probe.trips).toBe(1)
    }
  )

  it.each(ROUTES)(
    '$label rejects revoked device with 403 AUTH_DEVICE_REVOKED before entitlement or client-gate',
    async (r) => {
      harness.raw.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(now(), DEVICE_ID)
      harness.raw
        .prepare("UPDATE sync_entitlements SET status = 'inactive' WHERE user_id = ?")
        .run(USER_ID)
      harness.raw
        .prepare("UPDATE client_policies SET writes_enabled = 0 WHERE platform = 'desktop'")
        .run()

      const res = await send(r.path, { method: r.method })

      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({ error: { code: ErrorCodes.AUTH_DEVICE_REVOKED } })
      expect(probe.trips).toBe(1)
    }
  )

  it('enforces client-gate 403 PLATFORM_WRITES_DISABLED before paid-sync 402 on writes, while allowing reads', async () => {
    harness.raw
      .prepare("UPDATE client_policies SET writes_enabled = 0 WHERE platform = 'desktop'")
      .run()
    harness.raw
      .prepare("UPDATE sync_entitlements SET status = 'inactive' WHERE user_id = ?")
      .run(USER_ID)

    for (const writePath of ['/sync/bootstrap', '/sync/attachments/dereference', '/sync/push']) {
      const res = await send(writePath, { method: 'POST', body: {} })
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({
        error: { code: ErrorCodes.PLATFORM_WRITES_DISABLED }
      })
      expect(probe.trips).toBe(1)
    }

    // Re-enable entitlement and confirm reads stay allowed even under kill switch
    harness.raw
      .prepare("UPDATE sync_entitlements SET status = 'active' WHERE user_id = ?")
      .run(USER_ID)
    expect((await send('/sync/status')).status).toBe(200)
    expect((await send(`/sync/attachments/chunks/${CHUNK_HASH}`)).status).toBe(200)
    expect(
      (
        await send('/sync/attachments/manifests/batch', {
          method: 'POST',
          body: { attachmentIds: ['att-1'] }
        })
      ).status
    ).toBe(200)
  })

  it('enforces client-gate 426 CLIENT_UPGRADE_REQUIRED with minVersion before paid-sync 402 on writes', async () => {
    harness.raw
      .prepare("UPDATE sync_entitlements SET status = 'inactive' WHERE user_id = ?")
      .run(USER_ID)

    const res = await send('/sync/bootstrap', {
      method: 'POST',
      headers: { 'X-Memry-Client': 'desktop/0.4.0' }
    })

    expect(res.status).toBe(426)
    expect(await res.json()).toMatchObject({
      error: { code: ErrorCodes.CLIENT_UPGRADE_REQUIRED, minVersion: '0.5.0' }
    })
    expect(probe.trips).toBe(1)
  })

  it.each(ROUTES)(
    '$label rejects invalid X-Memry-Vault-Id with 400 VALIDATION_ERROR before paid-sync 402',
    async (r) => {
      harness.raw
        .prepare("UPDATE sync_entitlements SET status = 'inactive' WHERE user_id = ?")
        .run(USER_ID)

      const res = await send(r.path, {
        method: r.method,
        headers: { 'X-Memry-Vault-Id': 'invalid vault!' }
      })

      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({ error: { code: ErrorCodes.VALIDATION_ERROR } })
      expect(probe.trips).toBe(1)
    }
  )

  it.each(ROUTES)('$label rejects unpaid account with 402 SYNC_PAYMENT_REQUIRED', async (r) => {
    harness.raw
      .prepare("UPDATE sync_entitlements SET status = 'inactive' WHERE user_id = ?")
      .run(USER_ID)

    const res = await send(r.path, { method: r.method })

    expect(res.status).toBe(402)
    expect(await res.json()).toMatchObject({ error: { code: ErrorCodes.SYNC_PAYMENT_REQUIRED } })
    expect(probe.trips).toBe(1)
  })

  it.each(ROUTES)(
    '$label rejects second vault over Plus limit with 402 SYNC_VAULT_LIMIT_EXCEEDED and creates no vault',
    async (r) => {
      harness.raw
        .prepare("UPDATE sync_entitlements SET plan = 'plus', max_vaults = 1 WHERE user_id = ?")
        .run(USER_ID)

      const res = await send(r.path, {
        method: r.method,
        headers: { 'X-Memry-Vault-Id': 'vault-second' }
      })

      expect(res.status).toBe(402)
      expect(await res.json()).toMatchObject({
        error: { code: ErrorCodes.SYNC_VAULT_LIMIT_EXCEEDED }
      })
      const vaults = harness.raw
        .prepare('SELECT vault_id FROM sync_vaults WHERE user_id = ?')
        .all(USER_ID) as { vault_id: string }[]
      expect(vaults.map((v) => v.vault_id)).toEqual([VAULT_ID])
    }
  )

  it('keeps GET /sync/vaults auth-only (allows unpaid users) and GET /sync/storage paid-only without vault creation', async () => {
    harness.raw
      .prepare("UPDATE sync_entitlements SET status = 'inactive' WHERE user_id = ?")
      .run(USER_ID)

    const vaultsRes = await send('/sync/vaults', { headers: { 'X-Memry-Vault-Id': undefined } })
    expect(vaultsRes.status).toBe(200)
    expect(countMatchingSql(probe, 'LEFT JOIN sync_entitlements')).toBe(0)

    const storageRes = await send('/sync/storage', { headers: { 'X-Memry-Vault-Id': undefined } })
    expect(storageRes.status).toBe(402)
    expect(await storageRes.json()).toMatchObject({
      error: { code: ErrorCodes.SYNC_PAYMENT_REQUIRED }
    })
  })
})
