import { Hono } from 'hono'
import { exportPKCS8, exportSPKI, generateKeyPair } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { finishReset } from '../__tests__/finish-reset'
import { openBootstrapSession } from '../services/bootstrap-session'
import { createMemoryR2, createSqliteD1, type SqliteD1 } from '../__tests__/d1-sqlite'
import { errorHandler } from '../lib/errors'
import { issueTokens, signSetupToken } from '../services/auth'
import { sendEmail } from '../services/email'
import { transitionToCompleted } from '../services/linking'
import type { AppContext } from '../types'
import { auth } from './auth'
import { blob } from './blob'
import { sync } from './sync'
import { encryptedDataReset } from './encrypted-data-reset'

vi.mock('../services/email', () => ({ sendEmail: vi.fn() }))

const app = new Hono<AppContext>()
app.onError(errorHandler)
app.route('/auth/reset', encryptedDataReset)
app.route('/auth', auth)
app.route('/sync', sync)
app.route('/sync', blob)

describe('recovery without the old vault key', () => {
  let harness: SqliteD1
  let setup: string
  let device: string
  let publicKey: string
  let secret: string

  beforeEach(async () => {
    harness = createSqliteD1()
    harness.raw.exec(`
      INSERT INTO users (id, email, email_verified, auth_method, kdf_salt, created_at, updated_at)
        VALUES ('one', 'one@example.com', 1, 'email', 'salt', 1, 1);
      INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
        VALUES ('d', 'one', 'Phone', 'ios', '1', 'test', 1, 1)
    `)
    const keys = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true })
    secret = await exportPKCS8(keys.privateKey)
    publicKey = await exportSPKI(keys.publicKey)
    setup = await signSetupToken('one', secret)
    device = (await issueTokens(harness.db, 'one', 'd', secret)).accessToken
  })

  afterEach(() => {
    harness.close()
    vi.clearAllMocks()
  })

  function call(path: string, token: string, body?: Record<string, string>, resetAware = true) {
    return app.request(
      path.startsWith('/') ? path : '/auth/reset/' + path,
      {
        method: body ? 'POST' : 'GET',
        headers: {
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...(resetAware ? { 'X-Memry-Reset-Aware': '1' } : {}),
          'X-Memry-Vault-Id': 'old-vault',
          'Content-Type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined
      },
      environment()
    )
  }

  function environment() {
    return {
      DB: harness.db,
      JWT_PUBLIC_KEY: publicKey,
      RATE_LIMITER: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: async () => Response.json({ count: 1, windowStart: Math.floor(Date.now() / 1000) })
        })
      },
      OTP_HMAC_KEY: 'test-only',
      RESEND_API_KEY: 'test-resend-key'
    }
  }

  async function request() {
    const response = await call('request', setup, {})
    expect(response.status).toBe(200)
    const challenge: { challengeId: string } = await response.json()
    const code = vi.mocked(sendEmail).mock.lastCall?.[2].match(/\b\d{6}\b/)?.[0]
    if (!code) throw new Error('Missing verification code')
    return { challengeId: challenge.challengeId, code }
  }

  it.each(['pending', 'completed'])(
    'leaves approval unspent for a legacy scanner with a %s reset',
    async (state) => {
      if (state === 'completed') {
        await startOver()
      } else {
        harness.raw.exec(`
        INSERT INTO encrypted_data_resets(user_id, request_id, scheduled_at, delete_at)
          VALUES ('one', 'pending', 1, 4102444800)
      `)
      }
      harness.raw.exec(`
      INSERT INTO linking_sessions(id,user_id,initiator_device_id,ephemeral_public_key,linking_secret_hash,
        encrypted_master_key,encrypted_key_nonce,key_confirm,status,expires_at,created_at)
        VALUES ('link','one','${state === 'completed' ? 'fresh' : 'd'}','ephemeral','hash','sealed','nonce','confirm','approved',4102444800,1)
    `)
      await expect(transitionToCompleted(harness.db, 'link', false)).rejects.toMatchObject({
        code: 'CLIENT_UPGRADE_REQUIRED'
      })
      await expect(transitionToCompleted(harness.db, 'link', true)).resolves.toMatchObject({
        encryptedMasterKey: 'sealed'
      })
    }
  )

  it('requires sign-in, typed consent and a reset code, and lets an existing device cancel', async () => {
    expect((await call('request', '', {})).status).toBe(401)
    const challenge = await request()
    expect((await call('schedule', setup, challenge)).status).toBe(400)
    const scheduled = await call('schedule', setup, { ...challenge, confirmation: 'RESET' })
    expect(scheduled.status).toBe(200)
    const result: { state: string; requestId: string; deleteAt: number } = await scheduled.json()
    expect(result.state).toBe('scheduled')
    expect(await (await call('status', device)).json()).toEqual(result)
    for (const [path, token] of [
      ['/auth/recovery-info', setup],
      ['/auth/key-verifier', device]
    ] as const) {
      const legacy = await call(path, token, undefined, false)
      expect(legacy.status).toBe(426)
      expect(await legacy.json()).toMatchObject({ error: { code: 'CLIENT_UPGRADE_REQUIRED' } })
      expect(await (await call(path, token)).json()).toMatchObject({
        pendingResetId: result.requestId
      })
    }
    const cancel = await call('cancel', device, { requestId: result.requestId })
    expect(cancel.status).toBe(200)
    expect(vi.mocked(sendEmail).mock.lastCall?.[1]).toBe(
      'Your MemryNote cloud data reset was canceled'
    )
    expect((await call('/auth/recovery-info', setup, undefined, false)).status).toBe(200)
    expect(await (await call('/auth/recovery-info', setup)).json()).not.toHaveProperty(
      'pendingResetId'
    )
    expect(await (await call('status', setup)).json()).toEqual({ state: 'none' })
  })

  async function startOver() {
    await finishReset(harness.db, createMemoryR2(), 'one')
    harness.raw.exec(`
      UPDATE users SET kdf_salt = 'new', key_confirmed_at = 2 WHERE id = 'one';
      INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
        VALUES ('fresh', 'one', 'Phone', 'ios', '1', 'new', 2, 2);
      INSERT INTO sync_entitlements (user_id, plan, status, updated_at) VALUES ('one', 'believer', 'active', 1)
    `)
  }

  it('does not grant a new vault to an old device waiting to submit its creation (#8722)', async () => {
    const read = Request.prototype.text
    const spy = vi.spyOn(Request.prototype, 'text').mockImplementationOnce(async function (
      this: Request
    ) {
      await startOver()
      return read.call(this)
    })
    const response = await call('new-vault', device, { creationId: crypto.randomUUID() })
    spy.mockRestore()
    expect(response.status).toBe(409)
    expect(harness.raw.prepare('SELECT vault_id FROM sync_vaults').all()).toEqual([])
  })

  function resetBeforeBatch() {
    const batch = harness.db.batch.bind(harness.db)
    harness.db.batch = async <T>(statements: D1PreparedStatement[]) => {
      harness.db.batch = batch
      await startOver()
      return batch<T>(statements)
    }
  }

  it('does not grant an old bootstrap session a fresh slot (#8722)', async () => {
    resetBeforeBatch()
    await expect(
      openBootstrapSession(harness.db, 'test-only', {
        userId: 'one',
        deviceId: 'd',
        vaultId: 'old-vault'
      })
    ).rejects.toMatchObject({ statusCode: 401 })
    expect(harness.raw.prepare('SELECT jti FROM bootstrap_sessions').all()).toEqual([])
  })

  it('does not revoke fresh devices on a delayed logout-all (#8722)', async () => {
    resetBeforeBatch()
    const response = await call('/auth/logout-all', device, {})
    expect(response.status).toBe(200)
    expect(harness.raw.prepare('SELECT id, revoked_at FROM devices').all()).toEqual([
      { id: 'fresh', revoked_at: null }
    ])
  })

  it('refuses a registration that read its plan before the reset committed', async () => {
    harness.raw.exec(`
      INSERT INTO sync_entitlements (user_id, plan, status, updated_at) VALUES ('one', 'believer', 'active', 1)
    `)
    const prepare = harness.db.prepare.bind(harness.db)
    const spy = vi.spyOn(harness.db, 'prepare').mockImplementation((sql) => {
      if (sql.includes('INSERT INTO sync_vaults')) {
        harness.raw.exec(
          "UPDATE users SET sync_reset_at = 1, key_confirmed_at = 2 WHERE id = 'one'"
        )
      }
      return prepare(sql)
    })
    const response = await call('/sync/vaults', device, {
      vaultUuid: 'old-vault',
      encryptedName: 'test',
      nameNonce: 'nonce'
    })
    spy.mockRestore()
    expect(response.status).toBe(403)
    expect(await (await call('status', device)).json()).toEqual({
      state: 'needsVault',
      newVaultOnly: true
    })
  })

  it('rejects old vault registration and implicit push after reset but admits an explicitly new vault', async () => {
    harness.raw.exec(`
      UPDATE users SET sync_reset_at = 1, key_confirmed_at = 2 WHERE id = 'one';
      INSERT INTO sync_entitlements (user_id, plan, status, updated_at) VALUES ('one', 'believer', 'active', 1)
    `)
    expect(await (await call('status', device)).json()).toEqual({
      state: 'needsVault',
      newVaultOnly: true
    })
    const old = { vaultUuid: 'old-vault', encryptedName: 'test', nameNonce: 'nonce' }
    expect((await call('/sync/vaults', device, old)).status).toBe(403)
    expect((await call('/sync/push', device, {})).status).toBe(403)
    expect(harness.raw.prepare('SELECT vault_id FROM sync_vaults').all()).toEqual([])
    expect((await call('new-vault', setup, {})).status).toBe(401)
    const response = await call('new-vault', device, { vaultUuid: 'old-vault' })
    expect(response.status).toBe(200)
    const fresh: { vaultUuid: string } = await response.json()
    expect(fresh.vaultUuid).not.toBe('old-vault')
    expect(await (await call('new-vault', device, {})).json()).toEqual(fresh)
    expect(await (await call('status', device)).json()).toEqual({
      state: 'none',
      newVaultOnly: true
    })
    expect(await (await call('/sync/vaults?includeReset=1', device)).json()).toMatchObject({
      owner: 'one',
      resetAt: 1,
      vaults: [{ vaultUuid: fresh.vaultUuid, itemCount: 0 }]
    })
    expect(await (await call('/sync/vaults', device)).json()).toMatchObject({
      vaults: [{ vaultUuid: fresh.vaultUuid, itemCount: 0 }]
    })
    expect(harness.raw.prepare('SELECT vault_id FROM sync_vaults').all()).toEqual([
      { vault_id: fresh.vaultUuid }
    ])
    expect(
      (await call('/sync/vaults', device, { ...old, vaultUuid: fresh.vaultUuid })).status
    ).toBe(200)
  })

  it('requires an explicit vault for a manifest write even with just one fresh vault', async () => {
    await startOver()
    harness.raw.exec('UPDATE sync_entitlements SET storage_limit = 1000, max_file_size = 1000')
    const token = (await issueTokens(harness.db, 'one', 'fresh', secret)).accessToken
    const fresh: { vaultUuid: string } = await (await call('new-vault', token, {})).json()
    const storage = createMemoryR2()
    const put = (headers: Record<string, string>) =>
      app.request(
        '/sync/attachments/att-1/manifest',
        {
          method: 'PUT',
          headers: { Authorization: 'Bearer ' + token, ...headers },
          body: 'manifest'
        },
        { ...environment(), STORAGE: storage }
      )

    expect((await put({})).status).toBe(403)
    expect((await storage.list()).objects).toEqual([])
    expect(harness.raw.prepare('SELECT storage_used FROM users').get()).toEqual({ storage_used: 0 })
    expect((await put({ 'X-Memry-Vault-Id': fresh.vaultUuid })).status).toBe(200)
    expect((await storage.list()).objects).toHaveLength(1)
  })

  it('reserves the first desktop onboarding vault once even if the response was lost', async () => {
    await startOver()
    const token = (await issueTokens(harness.db, 'one', 'fresh', secret)).accessToken
    expect(await (await call('status', token)).json()).toEqual({
      state: 'needsVault',
      newVaultOnly: true
    })
    const action = { creationId: crypto.randomUUID() }
    const first = await call('new-vault', token, action)
    expect(first.status).toBe(200)
    const vault = await first.json()
    expect(await (await call('new-vault', token, action)).json()).toEqual(vault)
    expect(await (await call('/sync/vaults', token)).json()).toMatchObject({ vaults: [vault] })
  })

  it('admits additional new vaults once per user action within the paid plan limit', async () => {
    harness.raw.exec(`
      UPDATE users SET sync_reset_at = 1, key_confirmed_at = 2 WHERE id = 'one';
      INSERT INTO sync_entitlements (user_id, plan, status, updated_at, max_vaults)
        VALUES ('one', 'pro', 'active', 1, 2)
    `)
    const first = await (await call('new-vault', device, {})).json()
    const extra = { creationId: crypto.randomUUID() }
    const second = await (await call('new-vault', device, extra)).json()
    expect(second).not.toEqual(first)
    expect(await (await call('new-vault', device, extra)).json()).toEqual(second)
    expect((await call('new-vault', device, { creationId: crypto.randomUUID() })).status).toBe(402)
    expect(harness.raw.prepare('SELECT vault_id FROM sync_vaults').all()).toHaveLength(2)
  })

  // #8722: a terminated Worker never reaches a catch block to undo scheduling.
  it('does not arm deletion until the notice is accepted and gives a full day after that', async () => {
    const challenge = await request()
    const submit = () => call('schedule', setup, { ...challenge, confirmation: 'RESET' })
    const now = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      let duringDelivery: unknown
      vi.mocked(sendEmail).mockImplementationOnce(async () => {
        duringDelivery = await (await call('status', device)).json()
        vi.setSystemTime(now + 30_000)
      })
      const result = await submit()
      expect(duringDelivery).toEqual({ state: 'none' })
      expect(await result.json()).toMatchObject({
        state: 'scheduled',
        deleteAt: Math.floor(now / 1000) + 30 + 86400
      })
      expect((await submit()).status).toBe(409)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not leave a deletion scheduled when the notice cannot be sent', async () => {
    const challenge = await request()
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error('delivery failed'))
    const response = await call('schedule', setup, { ...challenge, confirmation: 'RESET' })
    expect(response.status).toBe(500)
    expect(await (await call('status', device)).json()).toEqual({ state: 'none' })
    expect((await call('schedule', setup, { ...challenge, confirmation: 'RESET' })).status).toBe(
      409
    )
    expect(
      (await call('schedule', setup, { ...(await request()), confirmation: 'RESET' })).status
    ).toBe(200)
  })
})
