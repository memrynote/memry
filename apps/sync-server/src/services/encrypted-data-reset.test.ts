import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { executeDueReset } from './execute-encrypted-data-reset'
import { createMemoryR2, createSqliteD1, type SqliteD1 } from '../__tests__/d1-sqlite'
import { sendEmail } from './email'
import { cancelReset, requestResetCode, scheduleReset } from './encrypted-data-reset'

vi.mock('./email', () => ({ sendEmail: vi.fn() }))

describe('encrypted cloud data reset', () => {
  let harness: SqliteD1
  const env = () => ({
    DB: harness.db,
    RESEND_API_KEY: 'test-resend-key',
    OTP_HMAC_KEY: 'test-only'
  })

  beforeEach(() => {
    harness = createSqliteD1()
    harness.raw
      .exec(`INSERT INTO users (id, email, email_verified, auth_method, kdf_salt, created_at, updated_at)
      VALUES ('one', 'one@example.com', 1, 'email', 'salt', 1, 1),
             ('two', 'two@example.com', 1, 'email', 'salt', 1, 1)`)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_800_000_000_000)
  })

  afterEach(() => {
    harness.close()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  async function challenge() {
    const { challengeId } = await requestResetCode(env(), 'one')
    const html = vi.mocked(sendEmail).mock.lastCall?.[2]
    const code = html?.match(/\b\d{6}\b/)?.[0]
    if (!code) throw new Error('No reset code delivered')
    return { challengeId, code }
  }

  it('schedules once for 24 hours, allows only the owner to cancel and consumes the code', async () => {
    const { challengeId, code } = await challenge()
    const submit = () => scheduleReset(env(), 'one', challengeId, code)
    await expect(scheduleReset(env(), 'two', challengeId, code)).rejects.toThrow(
      'Invalid or expired reset code'
    )
    const { requestId, deleteAt } = await submit()
    expect(deleteAt).toBe(1_800_086_400)
    await expect(cancelReset(harness.db, 'two', requestId)).rejects.toThrow('no longer be canceled')
    vi.setSystemTime((deleteAt - 1) * 1000)
    await cancelReset(harness.db, 'one', requestId)
    await expect(submit()).rejects.toThrow('Invalid or expired reset code')
  })

  it('rejects a superseded code and enforces the attempt limit', async () => {
    const old = await challenge()
    const { challengeId, code } = await challenge()
    await expect(scheduleReset(env(), 'one', old.challengeId, old.code)).rejects.toThrow(
      'Invalid or expired reset code'
    )
    const wrong = code === '000000' ? '999999' : '000000'
    for (let i = 0; i < 5; i++) {
      await expect(scheduleReset(env(), 'one', challengeId, wrong)).rejects.toThrow(
        'Invalid or expired reset code'
      )
    }
    await expect(scheduleReset(env(), 'one', challengeId, code)).rejects.toThrow(
      'Invalid or expired reset code'
    )
  })

  it('resumes failed deletion without losing billing or touching another account or later uploads', async () => {
    const { challengeId, code } = await challenge()
    const { deleteAt } = await scheduleReset(env(), 'one', challengeId, code)
    const storage = createMemoryR2()
    const worker = {
      DB: harness.db,
      STORAGE: storage,
      USER_SYNC_STATE: {
        idFromName: vi.fn(),
        get: () => ({ fetch: async () => new Response() })
      } as unknown as DurableObjectNamespace
    }
    harness.raw.exec(`
      INSERT INTO sync_entitlements (user_id, plan, status, updated_at) VALUES ('one', 'plus', 'active', 1);
      INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
        VALUES ('d', 'one', 'Phone', 'ios', '1', 'test', 1, 1);
      INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at) VALUES ('v', 'one', 'main', 1, 1)
    `)
    await storage.put('one/old', new ArrayBuffer(2))
    await storage.put('two/keep', new ArrayBuffer(2))
    expect(await executeDueReset(worker)).toBe(false)
    vi.setSystemTime(deleteAt * 1000)
    vi.spyOn(storage, 'delete').mockRejectedValueOnce(new Error('offline'))
    await expect(executeDueReset(worker)).rejects.toThrow('offline')
    expect(harness.raw.prepare('SELECT id FROM devices').all()).toEqual([])
    expect(await executeDueReset(worker)).toBe(false)
    vi.setSystemTime(Date.now() + 20 * 60_000)
    expect(await executeDueReset(worker)).toBe(true)
    expect(await storage.head('one/old')).toBeNull()
    expect(await storage.head('two/keep')).not.toBeNull()
    expect(harness.raw.prepare('SELECT id FROM devices').all()).toEqual([])
    expect(harness.raw.prepare('SELECT id FROM sync_vaults').all()).toEqual([])
    expect(harness.raw.prepare('SELECT id, kdf_salt FROM users ORDER BY id').all()).toEqual([
      { id: 'one', kdf_salt: null },
      { id: 'two', kdf_salt: 'salt' }
    ])
    expect(harness.raw.prepare('SELECT plan, status FROM sync_entitlements').get()).toEqual({
      plan: 'plus',
      status: 'active'
    })
    await storage.put('one/fresh', new ArrayBuffer(2))
    expect(await executeDueReset(worker)).toBe(false)
    expect(await storage.head('one/fresh')).not.toBeNull()
  })

  it('sweeps late direct uploads before reopening setup', async () => {
    const { challengeId, code } = await challenge()
    const { deleteAt } = await scheduleReset(env(), 'one', challengeId, code)
    const storage = createMemoryR2()
    const worker = {
      DB: harness.db,
      STORAGE: storage,
      USER_SYNC_STATE: {
        idFromName: vi.fn(),
        get: () => ({ fetch: async () => new Response() })
      } as unknown as DurableObjectNamespace
    }
    vi.setSystemTime(deleteAt * 1000)
    await executeDueReset(worker)
    expect(harness.raw.prepare("SELECT kdf_salt FROM users WHERE id = 'one'").get()).toEqual({
      kdf_salt: 'salt'
    })
    await storage.put('one/late', new ArrayBuffer(4))
    vi.setSystemTime((deleteAt + 301) * 1000)
    expect(await executeDueReset(worker)).toBe(true)
    expect(await storage.head('one/late')).toBeNull()
    expect(harness.raw.prepare("SELECT kdf_salt FROM users WHERE id = 'one'").get()).toEqual({
      kdf_salt: null
    })
  })

  // #8722: a PUT accepted before URL expiry can finish after the final empty listing.
  it('reclaims a late chunk after reset without touching a fresh vault or a different user', async () => {
    const { challengeId, code } = await challenge()
    const { deleteAt } = await scheduleReset(env(), 'one', challengeId, code)
    const storage = createMemoryR2()
    const worker = {
      DB: harness.db,
      STORAGE: storage,
      USER_SYNC_STATE: {
        idFromName: vi.fn(),
        get: () => ({ fetch: async () => new Response() })
      } as unknown as DurableObjectNamespace
    }
    vi.setSystemTime(deleteAt * 1000)
    await executeDueReset(worker)
    vi.setSystemTime((deleteAt + 301) * 1000)
    await executeDueReset(worker)
    harness.raw.exec(
      "INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at) VALUES ('v', 'one', 'fresh', 1, 1)"
    )
    const late = 'one/vaults/old/chunks/hash'
    const fresh = 'one/vaults/fresh/chunks/hash'
    const other = 'two/vaults/old/chunks/hash'
    for (const key of [late, fresh, other]) await storage.put(key, new ArrayBuffer(4))
    await executeDueReset(worker)
    expect(await storage.head(late)).toBeNull()
    expect(await storage.head(fresh)).not.toBeNull()
    expect(await storage.head(other)).not.toBeNull()
  })

  it('rejects an expired code and cancellation at the deletion deadline', async () => {
    const old = await challenge()
    vi.setSystemTime(Date.now() + 600_000)
    await expect(scheduleReset(env(), 'one', old.challengeId, old.code)).rejects.toThrow(
      'Invalid or expired reset code'
    )
    const { challengeId, code } = await challenge()
    const { requestId, deleteAt } = await scheduleReset(env(), 'one', challengeId, code)
    vi.setSystemTime(deleteAt * 1000)
    await expect(cancelReset(harness.db, 'one', requestId)).rejects.toThrow('no longer be canceled')
  })
})
