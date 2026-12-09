/**
 * A desktop with no sync socket learns that its linking QR was scanned.
 *
 * A Mac whose open vault was held by its account binding never started the
 * sync engine, so the server's `linking_request` push had no socket to reach.
 * The phone scanned the QR and showed its code, and the Mac kept showing the
 * QR. This drives the real linking service against the real Worker with no
 * socket at all: the scan must still reach the renderer, naming the device.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import sodium from 'libsodium-wrappers-sumo'

const { send, accessToken } = vi.hoisted(() => ({
  send: vi.fn(),
  accessToken: { value: '' }
}))

vi.mock('electron', () => ({
  // Real HTTP against the miniflare listener.
  net: { fetch: (input: RequestInfo, init?: RequestInit) => fetch(input, init) },
  app: { getPath: () => os.tmpdir(), getVersion: () => '99.0.0', isPackaged: false },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send } }] }
}))
vi.mock('../lib/main-i18n', () => ({
  getMainI18n: () => ({ getFixedT: () => (key: string) => key, t: (key: string) => key })
}))
// The keychain is the only thing standing in: the session poll reads the
// signed-in device's access token from it.
vi.mock('./token-manager', () => ({ getValidAccessToken: async () => accessToken.value }))

import { EVENT_CHANNELS } from '@memry/contracts/ipc-events'
import { initiateDeviceLinking, linkViaQr } from './linking-service'
import { stopLinkingScanWatch } from './linking-scan-watch'

type Harness = {
  start(): Promise<void>
  stop(): Promise<void>
  getD1(): Promise<D1Database>
  getDirectUrl(): Promise<URL>
  createAccessToken(userId: string, deviceId: string): Promise<string>
  createSetupToken(userId: string): Promise<string>
}

let server: Harness
const savedUrl = process.env.SYNC_SERVER_URL

beforeAll(async () => {
  // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
  await sodium.ready
  const mod = await import('@memry/sync-harness/simulated-server')
  server = new mod.SimulatedServer()
  await server.start()
  process.env.SYNC_SERVER_URL = (await server.getDirectUrl()).origin
}, 180_000)

afterAll(async () => {
  stopLinkingScanWatch()
  process.env.SYNC_SERVER_URL = savedUrl
  await server?.stop()
})

async function seedPaidAccount(): Promise<{ userId: string; token: string }> {
  const db = await server.getD1()
  const userId = randomUUID()
  const deviceId = randomUUID()
  const now = Math.floor(Date.now() / 1000)
  await db
    .prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
       VALUES (?, ?, 1, 'otp', 0, 5368709120, ?, ?)`
    )
    .bind(userId, `${userId}@example.test`, now, now)
    .run()
  await db
    .prepare(
      `INSERT INTO sync_entitlements (
         user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, updated_at
       ) VALUES (?, 'believer', 'active', 'test_seed', 53687091200, 209715200, NULL, 365, ?)`
    )
    .bind(userId, now)
    .run()
  await db
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, vault_id, created_at, updated_at)
       VALUES (?, ?, 'desktop', 'macos', '99.0.0', 'unused', 'default', ?, ?)`
    )
    .bind(deviceId, userId, now, now)
    .run()
  return { userId, token: await server.createAccessToken(userId, deviceId) }
}

describe('device linking on a desktop with no sync socket', () => {
  it('announces the scan to the renderer, naming the scanning device', async () => {
    const account = await seedPaidAccount()
    accessToken.value = account.token

    const qr = await initiateDeviceLinking(accessToken.value)
    const scanned = await linkViaQr(qr.qrData, await server.createSetupToken(account.userId))
    expect(scanned.success).toBe(true)

    await vi.waitFor(
      () =>
        expect(send).toHaveBeenCalledWith(EVENT_CHANNELS.LINKING_REQUEST, {
          sessionId: qr.sessionId,
          newDeviceName: os.hostname(),
          newDevicePlatform:
            { darwin: 'macos', win32: 'windows' }[process.platform as string] ?? 'linux'
        }),
      { timeout: 10_000, interval: 250 }
    )
  }, 30_000)

  // #6319: a desktop signed in to another account is refused at the scan,
  // before the approver sees it, and the session stays open for the right one.
  it('refuses a scan from a desktop signed in to another account', async () => {
    const account = await seedPaidAccount()
    const other = await seedPaidAccount()
    accessToken.value = account.token

    const qr = await initiateDeviceLinking(accessToken.value)
    const refused = await linkViaQr(qr.qrData, await server.createSetupToken(other.userId))

    expect(refused).toEqual({ success: false, error: 'errors:auth.linkAccountMismatch' })
    const scanned = await linkViaQr(qr.qrData, await server.createSetupToken(account.userId))
    expect(scanned.success).toBe(true)
  }, 30_000)
})
