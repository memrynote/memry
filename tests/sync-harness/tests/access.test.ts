import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtempDisposable, readFile, realpath } from 'node:fs/promises'
import { request, type Server } from 'node:http'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { promisify } from 'node:util'
import { decodeJwt } from 'jose'
import sodium from 'libsodium-wrappers-sumo'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { issueTokens } from '../../../apps/sync-server/src/services/auth'
import { assertFileSizeAllowed } from '../../../apps/sync-server/src/services/entitlements'
import { standaloneDatabase } from '../../../apps/sync-server/src/standalone/access'
import { createStandaloneServer } from '../../../apps/sync-server/src/standalone'
import { localRateLimits } from '../../../apps/sync-server/src/standalone/limits'
import { openVolume } from '../../../apps/sync-server/src/standalone/volume'
import { PrivateProtocolDriver } from '../src/private-protocol'
import { SimulatedServer } from '../src/simulated-server'
import { createTestDevice } from '../src/test-auth'

const host = '127.0.0.1'
const vault = { vaultUuid: 'personal', encryptedName: 'sealed', nameNonce: 'nonce' }
const icon = { encryptedIcon: null, iconNonce: null, iconUpdatedAt: 1 }
const update = { noteId: 'note', updates: [Buffer.alloc(24).toString('base64')] }
const upload = { attachmentId: 'id', filename: 'attachment', totalSize: 1, chunkCount: 1 }
const shared = [
  ['POST', '/sync/vaults', vault],
  ['PUT', '/sync/vaults/personal/icon', icon],
  ['GET', '/sync/status'],
  ['GET', '/sync/storage'],
  ['GET', '/sync/records/changes'],
  ['POST', '/sync/pull', { itemIds: ['missing'] }],
  ['POST', '/sync/crdt/updates', update],
  ['POST', '/auth/linking/initiate', { ephemeralPublicKey: Buffer.alloc(32).toString('base64') }]
] as const
const cloud = [
  ['POST', '/sync/attachments/upload/initiate', upload],
  ['GET', '/sync/attachments/chunks/missing'],
  ['POST', '/sync/bootstrap', {}]
] as const

function client(origin: string, token?: string) {
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    'Content-Type': 'application/json',
    'X-Memry-Vault-Id': 'personal',
    'X-Memry-Self-Hosted': 'true'
  }
  return async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${origin}${path}?selfHosted=true`, {
      method,
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    })
    const data: unknown = await response.json().catch(() => null)
    return { status: response.status, data }
  }
}

async function denied(
  origin: string,
  token: string | undefined,
  status: number,
  code: string,
  local: boolean
) {
  const send = client(origin, token)
  const sessionId = crypto.randomUUID()
  const privateRoutes = [
    ['GET', '/auth/access'],
    ['GET', '/devices'],
    ['POST', '/auth/linking/complete', { sessionId }],
    [
      'POST',
      '/auth/linking/scan',
      {
        sessionId,
        newDevicePublicKey: 'key',
        newDeviceConfirm: 'confirm',
        linkingSecret: 'secret',
        scanConfirm: 'confirm',
        scanProof: 'proof',
        deviceName: 'test',
        devicePlatform: 'ios'
      }
    ]
  ] as const
  const routes = [...shared, ...(local ? privateRoutes : cloud)]
  for (const [method, path, body] of routes) {
    const result = await send(method, path, body)
    expect(result.status, path).toBe(status)
    const error =
      status === 402 && path.startsWith('/sync/vaults')
        ? 'Active sync subscription required'
        : { code }
    expect(result.data, path).toMatchObject({ error })
  }
}

function upgrade(origin: string, token?: string) {
  return new Promise<number | undefined>((done, reject) => {
    const req = request(`${origin}/sync/ws?selfHosted=true`, {
      signal: AbortSignal.timeout(10_000),
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-Memry-Self-Hosted': 'true',
        'X-Memry-Vault-Id': 'personal',
        'X-App-Version': '1.0.0',
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': Buffer.alloc(16).toString('base64')
      }
    })
    req.once('error', reject)
    req.once('response', (res) => {
      res.resume()
      done(res.statusCode)
    })
    req.once('upgrade', (res, socket) => {
      socket.destroy()
      done(res.statusCode)
    })
    req.end()
  })
}

async function listen(server: Server) {
  server.listen(0, host)
  await once(server, 'listening', { signal: AbortSignal.timeout(10_000) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected loopback port')
  return address.port
}

const server = new SimulatedServer()
let workerOrigin: string

beforeAll(async () => {
  await server.start({ bindings: { BOOTSTRAP_SESSION_HMAC_KEY: crypto.randomUUID() } })
  workerOrigin = (await server.getDirectUrl()).origin
}, 60_000)

afterAll(() => server.stop())

it('requires a live device for Worker sync even with private preferences', async () => {
  await denied(workerOrigin, undefined, 401, 'AUTH_INVALID_TOKEN', false)
  expect(await upgrade(workerOrigin)).toBe(401)
  const { deviceId, accessToken } = await createTestDevice(server)
  const db = await server.getD1()
  await db.prepare('UPDATE devices SET revoked_at = 1 WHERE id = ?').bind(deviceId).run()
  await denied(workerOrigin, accessToken, 403, 'AUTH_DEVICE_REVOKED', false)
  expect(await upgrade(workerOrigin, accessToken)).toBe(403)
})

async function register(state: 'free' | 'expired' | 'active') {
  const device = await createTestDevice(server, state === 'free' ? { account: 'free' } : {})
  const { userId, accessToken } = device
  const send = client(workerOrigin, accessToken)
  if (state === 'expired') {
    const db = await server.getD1()
    await db
      .prepare('UPDATE sync_entitlements SET expires_at = 1 WHERE user_id = ?')
      .bind(userId)
      .run()
  }
  expect((await send('GET', '/auth/access')).status).toBe(404)
  expect(await send('GET', '/auth/billing')).toMatchObject({
    status: 200,
    data: {
      plan: state === 'free' ? 'free' : 'pro',
      expiresAt: state === 'expired' ? 1 : null,
      encryptionKeyState: 'unconfigured'
    }
  })
  const key = { kdfSalt: 'salt', keyVerifier: 'verifier', confirmed: true }
  expect((await send('POST', '/auth/setup', key)).status).toBe(200)
  const grant = await server.createSetupToken(userId)
  const setup = client(workerOrigin, grant)
  for (const read of [
    await setup('GET', '/auth/recovery-info'),
    await send('GET', '/auth/key-verifier')
  ]) {
    expect(read.status).toBe(200)
    expect(read.data).toMatchObject({ encryptionKeyState: 'configured' })
  }
  const challengeNonce = crypto.randomUUID()
  const signature = sodium.crypto_sign_detached(
    `${challengeNonce}:${decodeJwt(grant).jti}`,
    device.signingSecretKey
  )
  expect(
    (
      await setup('POST', '/auth/devices', {
        name: 'Desktop',
        platform: 'linux',
        appVersion: '1.0.0',
        authPublicKey: device.authPublicKeyBase64,
        challengeNonce,
        challengeSignature: Buffer.from(signature).toString('base64')
      })
    ).status
  ).toBe(200)

  return { send, accessToken }
}

it.each(['free', 'expired'] as const)(
  'lets %s Cloud users set up keys but not sync',
  async (state) => {
    const { send, accessToken } = await register(state)
    await denied(workerOrigin, accessToken, 402, 'SYNC_PAYMENT_REQUIRED', false)
    expect(await upgrade(workerOrigin, accessToken)).toBe(402)
    expect(await send('GET', '/sync/vaults')).toEqual({ status: 200, data: { vaults: [] } })
  }
)

it('lets active Cloud users sync within plan limits and upgrade the socket', async () => {
  const { send, accessToken } = await register('active')
  for (const [method, path, body] of shared)
    expect((await send(method, path, body)).status, path).toBe(200)
  expect((await send(...cloud[2])).status).toBe(200)
  expect((await send(...cloud[0])).status).toBe(201)
  expect(
    await send('POST', cloud[0][1], { ...upload, totalSize: 201 * 1024 * 1024 })
  ).toMatchObject({
    status: 413,
    data: { error: { code: 'STORAGE_FILE_TOO_LARGE' } }
  })
  expect(await send(...cloud[1])).toMatchObject({
    status: 404,
    data: { error: { code: 'STORAGE_BLOB_NOT_FOUND' } }
  })
  expect(await upgrade(workerOrigin, accessToken)).toBe(101)
})

it('reads private access over HTTPS, gates sync on key confirmation and charges only local bytes', async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), 'memry-access-'))
  const key = join(root.path, 'key.pem')
  const certPath = join(root.path, 'cert.pem')
  await promisify(execFile)(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      key,
      '-out',
      certPath
    ],
    { timeout: 10_000 }
  )
  const cert = await readFile(certPath)
  await using proxy = createServer({ cert, key: await readFile(key) })
  const origin = `https://${host}:${await listen(proxy)}`
  const dir = join(await realpath(root.path), 'data')
  await mkdir(dir, { mode: 0o700 })
  await using resources = new AsyncDisposableStack()
  const volume = await openVolume(
    dir,
    origin,
    resolve(import.meta.dirname, '../../../apps/sync-server/migrations'),
    resources
  )
  const { DB, JWT_PRIVATE_KEY, identity } = volume
  const device = await createTestDevice(
    {
      getD1: async () => DB,
      async createAccessToken(userId, deviceId) {
        return (await issueTokens(DB, userId, deviceId, JWT_PRIVATE_KEY)).accessToken
      }
    },
    { account: 'self-hosted' }
  )
  const { userId, accessToken } = device
  await DB.prepare('UPDATE users SET key_confirmed_at = NULL, storage_limit = 24').run()
  const local = await createStandaloneServer(origin, {
    ...volume,
    consumeRateLimit: localRateLimits(DB)
  })
  resources.defer(() => local.shutdown())
  const port = await listen(local)
  proxy.on('request', (req, res) => {
    const upstream = request(
      { host, port, path: req.url, method: req.method, headers: req.headers },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers)
        response.pipe(res)
      }
    )
    upstream.on('error', () => res.destroy())
    req.pipe(upstream)
  })
  const previous = getCACertificates()
  resources.defer(() => setDefaultCACertificates(previous))
  setDefaultCACertificates([cert])
  const driver = new PrivateProtocolDriver(identity)
  const send = client(origin, accessToken)
  await denied(origin, undefined, 401, 'AUTH_INVALID_TOKEN', true)
  expect(await driver.access(accessToken)).toEqual({
    access: 'self-hosted',
    userId,
    encryptionKeyState: 'unconfigured'
  })
  for (const [method, path, body] of [...shared, ['GET', '/sync/vaults'] as const]) {
    expect((await send(method, path, body)).status, path).toBe(409)
  }
  await DB.prepare('UPDATE users SET key_confirmed_at = 1').run()
  expect(await driver.access(accessToken)).toEqual({
    access: 'self-hosted',
    userId,
    encryptionKeyState: 'configured'
  })
  const cloudToken = await server.createAccessToken(userId, device.deviceId)
  for (const response of [
    await client(workerOrigin, accessToken)('GET', '/sync/status'),
    await client(origin, cloudToken)('GET', '/auth/access')
  ]) {
    expect(response).toMatchObject({ status: 401, data: { error: { code: 'AUTH_INVALID_TOKEN' } } })
  }
  expect((await send('GET', '/auth/billing')).status).toBe(404)
  expect((await send('GET', '/devices')).status).toBe(200)
  for (const [method, path, body] of cloud)
    expect((await send(method, path, body)).status, path).toBe(404)
  expect(await upgrade(`http://${host}:${port}`, accessToken)).toBe(404)
  const db = standaloneDatabase(DB)
  const limit = 500 * 1024 * 1024
  await assertFileSizeAllowed(db, userId, limit)
  await expect(assertFileSizeAllowed(db, userId, limit + 1)).rejects.toMatchObject({
    statusCode: 413,
    code: 'STORAGE_FILE_TOO_LARGE'
  })
  expect(await send('GET', '/sync/vaults')).toEqual({ status: 200, data: { vaults: [] } })
  for (const [method, path, body] of shared)
    expect((await send(method, path, body)).status, path).toBe(200)
  expect(await send('POST', '/sync/crdt/updates', { ...update, noteId: 'another' })).toMatchObject({
    status: 413,
    data: { error: { code: 'STORAGE_QUOTA_EXCEEDED' } }
  })
  expect(await send('GET', '/sync/storage')).toMatchObject({
    status: 200,
    data: { used: 24, limit: 24 }
  })
  expect(await DB.prepare('SELECT 1 FROM sync_entitlements').first()).toBeNull()
  await DB.prepare(`INSERT INTO users (id, email, auth_method, created_at, updated_at)
    VALUES ('other', 'other@example.test', 'otp', 1, 1)`).run()
  for (const path of ['/auth/access', '/devices', '/sync/status'])
    expect((await send('GET', path)).status, path).toBe(401)
  await DB.prepare("DELETE FROM users WHERE id = 'other'").run()
  await DB.prepare('UPDATE devices SET revoked_at = 1').run()
  await denied(origin, accessToken, 403, 'AUTH_DEVICE_REVOKED', true)
})
