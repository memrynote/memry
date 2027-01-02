import { Hono } from 'hono'
import { exportPKCS8, exportSPKI, generateKeyPair } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RecoveryDataResponseSchema, VerifyOtpResponseSchema } from '@memry/contracts/auth-api'

import { finishReset } from '../__tests__/finish-reset'
import { createMemoryR2, createSqliteD1, type SqliteD1 } from '../__tests__/d1-sqlite'
import { errorHandler } from '../lib/errors'
import { auth } from '../routes/auth'
import { issueTokens, signSetupToken } from './auth'
import { upsertSyncEntitlement } from './entitlements'
import { getUserById } from './user'
import {
  SYNCED_CLOUD_DATA_TABLES,
  hasAnySyncedCloudData,
  resolveEncryptionKeyState,
  setupUserEncryptionKey
} from './user-encryption'
import type { AppContext } from '../types'

const USER_ID = 'user-encryption-1'
const OTHER_USER_ID = 'user-encryption-2'
const DEVICE_ID = 'device-encryption-1'

type SyncedCloudTable = (typeof SYNCED_CLOUD_DATA_TABLES)[number]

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

const makeEnv = (overrides: Record<string, unknown> = {}) => ({
  DB: harness.db,
  JWT_PUBLIC_KEY: publicPem,
  JWT_PRIVATE_KEY: privatePem,
  RATE_LIMITER: rateLimiter,
  ENVIRONMENT: 'staging',
  OTP_HMAC_KEY: 'test-otp-hmac-key',
  STAGING_TEST_OTP_EMAIL: 'alice@example.com',
  STAGING_TEST_OTP_CODE: '654321',
  ...overrides
})

const insertUser = (
  userId: string,
  email: string,
  options: {
    kdfSalt?: string | null
    keyVerifier?: string | null
    keyConfirmedAt?: number | null
  } = {}
) => {
  harness.raw
    .prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, kdf_salt, key_verifier, key_confirmed_at, created_at, updated_at)
       VALUES (?, ?, 1, 'otp', ?, ?, ?, 1, 1)`
    )
    .run(
      userId,
      email,
      options.kdfSalt ?? null,
      options.keyVerifier ?? null,
      options.keyConfirmedAt ?? null
    )
}

const insertDevice = (deviceId: string, userId: string, publicKey = `pk-${deviceId}`) => {
  harness.raw
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
       VALUES (?, ?, 'Desktop', 'macos', '1.0.0', ?, 1, 1)`
    )
    .run(deviceId, userId, publicKey)
}

const seedSyncedCloudTableRow = (table: SyncedCloudTable, userId: string, deviceId: string) => {
  switch (table) {
    case 'sync_vaults':
      harness.raw
        .prepare(
          `INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at)
           VALUES (?, ?, 'default', 1, 1)`
        )
        .run(`vault-${userId}`, userId)
      return
    case 'sync_items':
      harness.raw
        .prepare(
          `INSERT INTO sync_items
             (id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash,
              signature, server_cursor, created_at, updated_at)
           VALUES (?, ?, 'default', 'note', 'note-1', 'blob-1', 16, 'hash-1', 'sig-1', 1, 1, 1)`
        )
        .run(`item-${userId}`, userId)
      return
    case 'crdt_updates':
      harness.raw
        .prepare(
          `INSERT INTO crdt_updates
             (id, user_id, vault_id, note_id, update_data, sequence_num, signer_device_id, created_at)
           VALUES (?, ?, 'default', 'note-1', X'0102', 1, ?, 1)`
        )
        .run(`upd-${userId}`, userId, deviceId)
      return
    case 'crdt_snapshots':
      harness.raw
        .prepare(
          `INSERT INTO crdt_snapshots
             (id, user_id, vault_id, note_id, blob_key, sequence_num, size_bytes, signer_device_id, created_at)
           VALUES (?, ?, 'default', 'note-1', 'snap-1', 1, 32, ?, 1)`
        )
        .run(`snap-${userId}`, userId, deviceId)
      return
    case 'crdt_sequence_floors':
      harness.raw
        .prepare(
          `INSERT INTO crdt_sequence_floors (user_id, vault_id, note_id, floor, purge_cursor)
           VALUES (?, 'default', 'note-deleted', 5, 10)`
        )
        .run(userId)
      return
    case 'blob_chunks':
      harness.raw
        .prepare(
          `INSERT INTO blob_chunks
             (id, hash, user_id, vault_id, r2_key, size_bytes, created_at)
           VALUES (?, 'chunk-hash-1', ?, 'default', 'r2-key-1', 64, 1)`
        )
        .run(`chunk-${userId}`, userId)
      return
    case 'attachment_chunk_holds':
      harness.raw
        .prepare(
          `INSERT INTO attachment_chunk_holds (user_id, vault_id, holder_id, chunk_hash, created_at)
           VALUES (?, 'default', 'holder-1', 'chunk-hash-1', 1)`
        )
        .run(userId)
      return
    case 'upload_sessions':
      harness.raw
        .prepare(
          `INSERT INTO upload_sessions
             (id, user_id, vault_id, attachment_id, filename, total_size, chunk_count, expires_at, created_at)
           VALUES (?, ?, 'default', 'att-1', 'file.bin', 128, 1, 9999999999, 1)`
        )
        .run(`upload-${userId}`, userId)
      return
    case 'pack_index':
      harness.raw
        .prepare(
          `INSERT INTO pack_index
             (id, user_id, vault_id, pack_key, item_kind, min_cursor, max_cursor, item_count, byte_size, created_at)
           VALUES (?, ?, 'default', 'pack-1', 'record', 1, 1, 1, 128, 1)`
        )
        .run(`pack-${userId}`, userId)
      return
    case 'pack_watermarks':
      harness.raw
        .prepare(
          `INSERT INTO pack_watermarks
             (user_id, vault_id, item_kind, last_sort_value, last_sort_tiebreak, updated_at)
           VALUES (?, 'default', 'record', 1, '', 1)`
        )
        .run(userId)
      return
    case 'server_cursor_sequence':
      harness.raw
        .prepare(`INSERT INTO server_cursor_sequence (user_id, current_cursor) VALUES (?, 1)`)
        .run(userId)
      return
    case 'device_sync_state':
      harness.raw
        .prepare(
          `INSERT INTO device_sync_state (device_id, user_id, vault_id, last_cursor_seen, updated_at)
           VALUES (?, ?, 'default', 1, 1)`
        )
        .run(deviceId, userId)
      return
    default: {
      const _exhaustive: never = table
      throw new Error(`Unhandled table: ${String(_exhaustive)}`)
    }
  }
}

const sendAuthed = (path: string, accessToken: string, body?: Record<string, unknown>) =>
  app.request(
    path,
    {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    },
    makeEnv(),
    { waitUntil: () => {}, passThroughOnException: () => {}, props: {} }
  )

beforeEach(async () => {
  harness = createSqliteD1()
  insertUser(USER_ID, 'alice@example.com')
  insertDevice(DEVICE_ID, USER_ID)
  insertUser(OTHER_USER_ID, 'bob@example.com')
  insertDevice('device-other', OTHER_USER_ID)
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', {
    crv: 'Ed25519',
    extractable: true
  })
  privatePem = await exportPKCS8(privateKey)
  publicPem = await exportSPKI(publicKey)
})

afterEach(() => {
  harness.close()
})

describe('hasAnySyncedCloudData & resolveEncryptionKeyState', () => {
  it('returns false when the user has no cloud rows, even if another user has rows in all synced cloud tables', async () => {
    for (const table of SYNCED_CLOUD_DATA_TABLES) {
      seedSyncedCloudTableRow(table, OTHER_USER_ID, 'device-other')
    }

    await expect(hasAnySyncedCloudData(harness.db, USER_ID)).resolves.toBe(false)
    await expect(hasAnySyncedCloudData(harness.db, OTHER_USER_ID)).resolves.toBe(true)
  })

  it.each(SYNCED_CLOUD_DATA_TABLES)(
    'detects synced cloud data when a row exists in %s',
    async (table) => {
      seedSyncedCloudTableRow(table, USER_ID, DEVICE_ID)

      await expect(hasAnySyncedCloudData(harness.db, USER_ID)).resolves.toBe(true)
      await expect(
        resolveEncryptionKeyState(harness.db, {
          id: USER_ID,
          kdf_salt: 'legacy-salt',
          key_confirmed_at: null
        })
      ).resolves.toBe('configured')
    }
  )

  it('resolves unconfigured when kdf_salt is null even if cloud data exists', async () => {
    seedSyncedCloudTableRow('sync_vaults', USER_ID, DEVICE_ID)

    await expect(
      resolveEncryptionKeyState(harness.db, {
        id: USER_ID,
        kdf_salt: null,
        key_confirmed_at: null
      })
    ).resolves.toBe('unconfigured')
  })

  it('resolves configured when key_confirmed_at is set with zero cloud data', async () => {
    await expect(
      resolveEncryptionKeyState(harness.db, {
        id: USER_ID,
        kdf_salt: 'salt-1',
        key_confirmed_at: 1_700_000_000
      })
    ).resolves.toBe('configured')
  })
})

describe('deferred recovery key setup over real SQLite & auth routes', () => {
  it.each([true, false])(
    'rejects setup admitted before reset (confirmed=%s) (#8722)',
    async (confirmed) => {
      const { accessToken } = await issueTokens(harness.db, USER_ID, DEVICE_ID, privatePem)
      const request = new Request('https://local/auth/setup', {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kdfSalt: 'old', keyVerifier: 'old', confirmed })
      })
      // The route reads the body after the device passed authentication.
      const read = request.text.bind(request)
      vi.spyOn(request, 'text').mockImplementationOnce(async () => {
        await finishReset(harness.db, createMemoryR2(), USER_ID)
        return read()
      })
      const stale = await app.request(request, undefined, makeEnv())
      expect(stale.status).toBe(409)
      expect((await getUserById(harness.db, USER_ID))?.kdf_salt).toBeNull()

      insertDevice('fresh', USER_ID)
      const fresh = await issueTokens(harness.db, USER_ID, 'fresh', privatePem)
      const setup = await sendAuthed('/auth/setup', fresh.accessToken, {
        kdfSalt: 'new',
        keyVerifier: 'new',
        confirmed: true
      })
      expect(setup.status).toBe(200)
      expect((await getUserById(harness.db, USER_ID))?.kdf_salt).toBe('new')
    }
  )

  it('legacy POST /auth/setup leaves key_confirmed_at NULL and billing reports unconfigured while cloud is empty', async () => {
    const { accessToken } = await issueTokens(harness.db, USER_ID, DEVICE_ID, privatePem)

    const setupRes = await sendAuthed('/auth/setup', accessToken, {
      kdfSalt: 'legacy-salt',
      keyVerifier: 'legacy-verifier'
    })
    expect(setupRes.status).toBe(200)

    const user = await getUserById(harness.db, USER_ID)
    expect(user).toMatchObject({
      kdf_salt: 'legacy-salt',
      key_verifier: 'legacy-verifier',
      key_confirmed_at: null
    })

    const billingRes = await sendAuthed('/auth/billing', accessToken)
    expect(billingRes.status).toBe(200)
    await expect(billingRes.json()).resolves.toMatchObject({
      plan: 'free',
      encryptionKeyState: 'unconfigured'
    })

    const verifierRes = await sendAuthed('/auth/key-verifier', accessToken)
    expect(verifierRes.status).toBe(200)
    expect(RecoveryDataResponseSchema.parse(await verifierRes.json())).toEqual({
      kdfSalt: 'legacy-salt',
      keyVerifier: 'legacy-verifier',
      encryptionKeyState: 'unconfigured'
    })

    // Legacy clients without confirmed=true still get 409 on a second setup call.
    const secondLegacyRes = await sendAuthed('/auth/setup', accessToken, {
      kdfSalt: 'other-salt',
      keyVerifier: 'other-verifier'
    })
    expect(secondLegacyRes.status).toBe(409)
  })

  it('confirmed POST /auth/setup replaces a legacy unconfirmed free key with 0 cloud rows, then blocks a second setup', async () => {
    const { accessToken } = await issueTokens(harness.db, USER_ID, DEVICE_ID, privatePem)

    // Seed legacy free user key (key_confirmed_at = NULL, 0 cloud rows).
    const legacyRes = await sendAuthed('/auth/setup', accessToken, {
      kdfSalt: 'legacy-salt',
      keyVerifier: 'legacy-verifier'
    })
    expect(legacyRes.status).toBe(200)

    // Paid activation calls POST /auth/setup with confirmed: true.
    const confirmedRes = await sendAuthed('/auth/setup', accessToken, {
      kdfSalt: 'paid-salt',
      keyVerifier: 'paid-verifier',
      confirmed: true
    })
    expect(confirmedRes.status).toBe(200)

    const user = await getUserById(harness.db, USER_ID)
    expect(user?.kdf_salt).toBe('paid-salt')
    expect(user?.key_verifier).toBe('paid-verifier')
    expect(typeof user?.key_confirmed_at).toBe('number')

    const billingRes = await sendAuthed('/auth/billing', accessToken)
    expect(billingRes.status).toBe(200)
    await expect(billingRes.json()).resolves.toMatchObject({
      encryptionKeyState: 'configured'
    })

    const verifierRes = await sendAuthed('/auth/key-verifier', accessToken)
    expect(verifierRes.status).toBe(200)
    expect(RecoveryDataResponseSchema.parse(await verifierRes.json())).toEqual({
      kdfSalt: 'paid-salt',
      keyVerifier: 'paid-verifier',
      encryptionKeyState: 'configured'
    })

    // A second confirmed setup immediately after (still 0 cloud rows!) must 409.
    const repeatRes = await sendAuthed('/auth/setup', accessToken, {
      kdfSalt: 'attacker-salt',
      keyVerifier: 'attacker-verifier',
      confirmed: true
    })
    expect(repeatRes.status).toBe(409)

    const unchanged = await getUserById(harness.db, USER_ID)
    expect(unchanged?.kdf_salt).toBe('paid-salt')
    expect(unchanged?.key_verifier).toBe('paid-verifier')
  })

  it('confirmed POST /auth/setup succeeds for a fresh account with NULL kdf_salt and stamps key_confirmed_at', async () => {
    const { accessToken } = await issueTokens(harness.db, USER_ID, DEVICE_ID, privatePem)

    const res = await sendAuthed('/auth/setup', accessToken, {
      kdfSalt: 'fresh-salt',
      keyVerifier: 'fresh-verifier',
      confirmed: true
    })
    expect(res.status).toBe(200)

    const user = await getUserById(harness.db, USER_ID)
    expect(user?.kdf_salt).toBe('fresh-salt')
    expect(user?.key_verifier).toBe('fresh-verifier')
    expect(typeof user?.key_confirmed_at).toBe('number')

    const second = await sendAuthed('/auth/setup', accessToken, {
      kdfSalt: 'second-salt',
      keyVerifier: 'second-verifier',
      confirmed: true
    })
    expect(second.status).toBe(409)
  })

  it.each(SYNCED_CLOUD_DATA_TABLES)(
    'legacy user with key_confirmed_at = NULL and data in %s reports configured and rejects confirmed setup with 409',
    async (table) => {
      const { accessToken } = await issueTokens(harness.db, USER_ID, DEVICE_ID, privatePem)
      expect(
        await setupUserEncryptionKey(harness.db, {
          deviceId: DEVICE_ID,
          userId: USER_ID,
          kdfSalt: 'original-salt',
          keyVerifier: 'original-verifier'
        })
      ).toBe(true)

      seedSyncedCloudTableRow(table, USER_ID, DEVICE_ID)

      const billingRes = await sendAuthed('/auth/billing', accessToken)
      expect(billingRes.status).toBe(200)
      await expect(billingRes.json()).resolves.toMatchObject({
        encryptionKeyState: 'configured'
      })

      const verifierRes = await sendAuthed('/auth/key-verifier', accessToken)
      expect(verifierRes.status).toBe(200)
      await expect(verifierRes.json()).resolves.toMatchObject({
        kdfSalt: 'original-salt',
        keyVerifier: 'original-verifier',
        encryptionKeyState: 'configured'
      })

      const setupRes = await sendAuthed('/auth/setup', accessToken, {
        kdfSalt: 'replacement-salt',
        keyVerifier: 'replacement-verifier',
        confirmed: true
      })
      expect(setupRes.status).toBe(409)

      const preserved = await getUserById(harness.db, USER_ID)
      expect(preserved).toMatchObject({
        kdf_salt: 'original-salt',
        key_verifier: 'original-verifier',
        key_confirmed_at: null
      })
    }
  )

  it('POST /auth/otp/verify returns isPaid and encryptionKeyState while preserving needsSetup', async () => {
    const verifyOtp = async () => {
      const res = await app.request(
        '/auth/otp/verify',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'alice@example.com', code: '654321' })
        },
        makeEnv(),
        { waitUntil: () => {}, passThroughOnException: () => {}, props: {} }
      )
      expect(res.status).toBe(200)
      return VerifyOtpResponseSchema.parse(await res.json())
    }

    // 1. Free user with no key: needsSetup=true, isPaid=false, encryptionKeyState='unconfigured'
    expect(await verifyOtp()).toMatchObject({
      success: true,
      isNewUser: false,
      needsSetup: true,
      isPaid: false,
      encryptionKeyState: 'unconfigured'
    })

    // 2. Legacy free key (unconfirmed, 0 cloud rows): needsSetup=false (compat!), encryptionKeyState='unconfigured'
    await setupUserEncryptionKey(harness.db, {
      deviceId: DEVICE_ID,
      userId: USER_ID,
      kdfSalt: 'legacy-salt',
      keyVerifier: 'legacy-verifier'
    })
    expect(await verifyOtp()).toMatchObject({
      needsSetup: false,
      isPaid: false,
      encryptionKeyState: 'unconfigured'
    })

    // 3. Active paid entitlement + confirmed key: needsSetup=false, isPaid=true, encryptionKeyState='configured'
    await upsertSyncEntitlement(harness.db, {
      userId: USER_ID,
      plan: 'pro',
      cadence: 'monthly',
      status: 'active',
      source: 'paddle'
    })
    await setupUserEncryptionKey(harness.db, {
      deviceId: DEVICE_ID,
      userId: USER_ID,
      kdfSalt: 'confirmed-salt',
      keyVerifier: 'confirmed-verifier',
      confirmed: true
    })
    expect(await verifyOtp()).toMatchObject({
      needsSetup: false,
      isPaid: true,
      encryptionKeyState: 'configured'
    })
  })

  it('GET /auth/recovery-info reports encryptionKeyState unconfigured for legacy empty account and configured once confirmed or synced', async () => {
    const setupToken = await signSetupToken(USER_ID, privatePem)

    // Legacy free key (key_confirmed_at = NULL, zero synced cloud rows) -> unconfigured
    await setupUserEncryptionKey(harness.db, {
      deviceId: DEVICE_ID,
      userId: USER_ID,
      kdfSalt: 'legacy-salt',
      keyVerifier: 'legacy-verifier'
    })
    const legacyRes = await sendAuthed('/auth/recovery-info', setupToken)
    expect(legacyRes.status).toBe(200)
    expect(RecoveryDataResponseSchema.parse(await legacyRes.json())).toEqual({
      kdfSalt: 'legacy-salt',
      keyVerifier: 'legacy-verifier',
      encryptionKeyState: 'unconfigured'
    })

    // Synced state surviving a purge (crdt_sequence_floors) flips legacy key to configured
    seedSyncedCloudTableRow('crdt_sequence_floors', USER_ID, DEVICE_ID)
    const syncedRes = await sendAuthed('/auth/recovery-info', setupToken)
    expect(syncedRes.status).toBe(200)
    expect(RecoveryDataResponseSchema.parse(await syncedRes.json())).toEqual({
      kdfSalt: 'legacy-salt',
      keyVerifier: 'legacy-verifier',
      encryptionKeyState: 'configured'
    })

    // Confirmed key on a separate account with zero cloud rows -> configured
    await setupUserEncryptionKey(harness.db, {
      deviceId: 'device-other',
      userId: OTHER_USER_ID,
      kdfSalt: 'confirmed-salt',
      keyVerifier: 'confirmed-verifier',
      confirmed: true
    })
    const otherSetupToken = await signSetupToken(OTHER_USER_ID, privatePem)
    const confirmedRes = await sendAuthed('/auth/recovery-info', otherSetupToken)
    expect(confirmedRes.status).toBe(200)
    expect(RecoveryDataResponseSchema.parse(await confirmedRes.json())).toEqual({
      kdfSalt: 'confirmed-salt',
      keyVerifier: 'confirmed-verifier',
      encryptionKeyState: 'configured'
    })
  })
})
