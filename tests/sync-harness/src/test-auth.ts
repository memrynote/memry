import { base64_variants, to_base64 } from 'libsodium-wrappers-sumo'
import type { DeviceIdentity } from './types.js'
import { generateSigningKeypair, generateVaultKey, initCrypto } from './crypto.js'

interface FixtureServer {
  getD1(): Promise<{
    prepare(sql: string): {
      bind(...values: (string | number)[]): {
        first(): Promise<unknown>
        run(): Promise<unknown>
      }
    }
  }>
  createAccessToken(userId: string, deviceId: string): Promise<string>
}

/**
 * Creates a user + device directly in the fixture database, bypassing OTP/email flow.
 * Returns a DeviceIdentity ready for push/pull operations.
 */
export async function createTestDevice(
  server: FixtureServer,
  opts: {
    userId?: string
    deviceName?: string
    account?: 'self-hosted' | 'free'
    vaultKey?: Uint8Array
  } = {}
): Promise<DeviceIdentity> {
  await initCrypto()

  const db = await server.getD1()
  const userId = opts.userId ?? crypto.randomUUID()
  const deviceId = crypto.randomUUID()
  const deviceName = opts.deviceName ?? `test-device-${deviceId.slice(0, 8)}`
  const vaultKey = opts.vaultKey ?? generateVaultKey()
  const { publicKey, secretKey } = generateSigningKeypair()

  const authPublicKeyBase64 = to_base64(publicKey, base64_variants.ORIGINAL)

  const now = Math.floor(Date.now() / 1000)

  const existingUser = await db.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first()

  if (!existingUser) {
    await db
      .prepare(
        `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
         VALUES (?, ?, 1, 'otp', 0, 5368709120, ?, ?)`
      )
      .bind(userId, `test-${userId.slice(0, 8)}@harness.local`, now, now)
      .run()

    await db
      .prepare(`INSERT INTO server_cursor_sequence (user_id, current_cursor) VALUES (?, 0)`)
      .bind(userId)
      .run()

    if (opts.account === 'self-hosted') {
      await db
        .prepare(
          `UPDATE users SET kdf_salt = 'salt', key_verifier = 'verifier', key_confirmed_at = ? WHERE id = ?`
        )
        .bind(now, userId)
        .run()
    } else if (opts.account !== 'free') {
      await db
        .prepare(
          `INSERT INTO sync_entitlements (user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, expires_at, updated_at)
         VALUES (?, 'pro', 'active', 'dev_seed', ?, ?, ?, ?, NULL, ?)`
        )
        .bind(userId, 10 * 1024 * 1024 * 1024, 200 * 1024 * 1024, 10, 365, now)
        .run()
    }
  }

  await db
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
       VALUES (?, ?, ?, 'test', '0.1.0', ?, ?, ?)`
    )
    .bind(deviceId, userId, deviceName, authPublicKeyBase64, now, now)
    .run()

  const accessToken = await server.createAccessToken(userId, deviceId)

  return {
    deviceId,
    userId,
    signingPublicKey: publicKey,
    signingSecretKey: secretKey,
    authPublicKeyBase64,
    vaultKey,
    accessToken
  }
}
