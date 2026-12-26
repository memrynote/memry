import { createHmac, randomUUID } from 'node:crypto'
import type { D1Database } from '@cloudflare/workers-types'
import sodium from 'libsodium-wrappers-sumo'
import { SignJWT } from 'jose'
import { ARGON2_PARAMS } from '@memry/contracts/crypto'

const KEY_VERIFIER_CONTEXT = 'memrykve'
const KEY_VERIFIER_ID = 4
const MASTER_KEY_LENGTH = 32

interface TestSyncServer {
  start(options?: { bindings?: Record<string, string> }): Promise<void>
  stop(): Promise<void>
  getD1(): Promise<D1Database>
  getDirectUrl(): Promise<URL>
  /** Runs the Worker's scheduled handler (pack backfill lives there). */
  triggerScheduled(cron?: string): Promise<void>
  /** Runs the scheduled handler until its pack backfill has nothing left to pack. */
  settlePackBackfill(): Promise<void>
  getKeys(): { privateKey: CryptoKey; privateKeyPem: string }
}

interface SyncTestDeviceBootstrap {
  email: string
  setupToken: string
  vaultId: string
  masterKeyBase64: string
  signingSecretKeyBase64: string
  kdfSalt: string
  keyVerifier: string
  skipSetup: boolean
}

export interface SharedSyncBootstrap {
  server: TestSyncServer
  serverUrl: string
  email: string
  vaultId: string
  deviceA: SyncTestDeviceBootstrap
  deviceB: SyncTestDeviceBootstrap
}

export const OTP_CODE = '123456'
const OTP_HMAC_KEY = 'test-otp-hmac-key'

// The statements of the Worker's `storeOtp` (apps/sync-server/src/services/otp.ts:51-77). Not an
// import: the sync-server package is CommonJS to the spec loader, which drops its named exports.
export async function seedOtp(syncBootstrap: SharedSyncBootstrap, email: string): Promise<void> {
  const db = await syncBootstrap.server.getD1()
  const now = Math.floor(Date.now() / 1000)
  const codeHash = createHmac('sha256', OTP_HMAC_KEY).update(OTP_CODE).digest('hex')
  await db.prepare('UPDATE otp_codes SET used = 1 WHERE email = ? AND used = 0').bind(email).run()
  await db
    .prepare(
      'INSERT INTO otp_codes (id, email, code_hash, expires_at, attempts, used, created_at) VALUES (?, ?, ?, ?, 0, 0, ?)'
    )
    .bind(randomUUID(), email, codeHash, now + 600, now)
    .run()
}

function toBase64(bytes: Uint8Array): string {
  // oxlint-disable-next-line import/no-named-as-default-member -- libsodium attaches its API to the default export only after `ready`, so named imports are not reliable
  return sodium.to_base64(bytes, sodium.base64_variants.ORIGINAL)
}

async function signSetupToken(userId: string, privateKey: CryptoKey): Promise<string> {
  return new SignJWT({
    sub: userId,
    type: 'setup',
    jti: crypto.randomUUID()
  })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuedAt()
    .setIssuer('memry-sync')
    .setAudience('memry-client')
    .setExpirationTime('5m')
    .sign(privateKey)
}

async function createSharedUser(server: TestSyncServer, email: string): Promise<string> {
  const db = await server.getD1()
  const userId = crypto.randomUUID()
  const now = Math.floor(Date.now() / 1000)

  await db
    .prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
       VALUES (?, ?, 1, 'otp', 0, 5368709120, ?, ?)`
    )
    .bind(userId, email, now, now)
    .run()

  await db
    .prepare(
      `INSERT INTO sync_entitlements (
         user_id,
         plan,
         status,
         source,
         storage_limit,
         max_file_size,
         max_vaults,
         version_history_days,
         updated_at
       )
       VALUES (?, 'believer', 'active', 'dev_seed', 53687091200, 209715200, NULL, 365, ?)`
    )
    .bind(userId, now)
    .run()

  await db
    .prepare('INSERT INTO server_cursor_sequence (user_id, current_cursor) VALUES (?, 0)')
    .bind(userId)
    .run()

  return userId
}

/** `bindings` add to the Worker's, such as the `WEBHOOK_HMAC_KEY` the calendar webhook needs. */
export async function startSharedSyncBootstrap(
  options: { bindings?: Record<string, string> } = {}
): Promise<SharedSyncBootstrap> {
  // oxlint-disable-next-line import/no-named-as-default-member -- see toBase64: API exists only on the default export
  await sodium.ready

  const { SimulatedServer } = await import('../../../../tests/sync-harness/src/simulated-server.ts')

  const server = new SimulatedServer()
  await server.start(options)

  const serverUrl = (await server.getDirectUrl()).toString().replace(/\/$/, '')
  const email = `e2e-${crypto.randomUUID()}@memry.local`
  const vaultId = crypto.randomUUID()
  const userId = await createSharedUser(server, email)
  const masterKey = sodium.randombytes_buf(MASTER_KEY_LENGTH)
  const kdfSaltBytes = sodium.randombytes_buf(ARGON2_PARAMS.SALT_LENGTH)
  const keyVerifierBytes = sodium.crypto_kdf_derive_from_key(
    MASTER_KEY_LENGTH,
    KEY_VERIFIER_ID,
    KEY_VERIFIER_CONTEXT,
    masterKey
  )
  const keyVerifier = toBase64(keyVerifierBytes)
  const kdfSalt = toBase64(kdfSaltBytes)
  const setupTokenA = await signSetupToken(userId, server.getKeys().privateKey)
  const setupTokenB = await signSetupToken(userId, server.getKeys().privateKey)
  const signingKeyPairA = sodium.crypto_sign_keypair()
  const signingKeyPairB = sodium.crypto_sign_keypair()

  return {
    server,
    serverUrl,
    email,
    vaultId,
    deviceA: {
      email,
      setupToken: setupTokenA,
      vaultId,
      masterKeyBase64: toBase64(masterKey),
      signingSecretKeyBase64: toBase64(signingKeyPairA.privateKey),
      kdfSalt,
      keyVerifier,
      skipSetup: false
    },
    deviceB: {
      email,
      setupToken: setupTokenB,
      vaultId,
      masterKeyBase64: toBase64(masterKey),
      signingSecretKeyBase64: toBase64(signingKeyPairB.privateKey),
      kdfSalt,
      keyVerifier,
      skipSetup: true
    }
  }
}
