import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempDisposableSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SelfHostedLoginResponseSchema } from '@memry/contracts/self-hosted'
import { decodeJwt, exportJWK, exportSPKI, generateKeyPair, SignJWT } from 'jose'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'

import { createMemoryR2, createSqliteD1 } from '../__tests__/d1-sqlite'
import worker from '../index'
import { encodeSignaturePayload } from '../lib/cbor'
import { createStandaloneServer } from './index'
import { localRateLimits } from './limits'
import { issueCredential } from './owner/store'
import { openVolume } from './volume'

const origin = 'https://sync.example.test'
const identity = { origin, instanceId: crypto.randomUUID(), generation: crypto.randomUUID() }

async function listen(server: Awaited<ReturnType<typeof createStandaloneServer>>) {
  onTestFinished(async () => {
    const closed = once(server, 'close')
    server.close()
    await closed
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a loopback port')
  return 'http://127.0.0.1:' + address.port
}

const count = async () => ({ count: 1, windowStart: Math.floor(Date.now() / 1000) })
const b64 = (size: number) => Buffer.alloc(size, 1).toString('base64')

async function fixture() {
  const sql = createSqliteD1()
  sql.raw.exec('ALTER TABLE devices ADD COLUMN registration_id TEXT')
  const signing = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
  const device = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
  const key = await exportJWK(device.publicKey)
  sql.raw.exec(`
    INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
      VALUES ('owner', 'owner@example.test', 1, 'otp', 0, 0, 1, 1);
    UPDATE users SET kdf_salt = 'salt', key_verifier = 'verifier', key_confirmed_at = 1;
  `)
  sql.raw
    .prepare(`INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
    VALUES ('sender', 'owner', 'Sender', 'desktop', '1.0.0', ?, 1, 1)`)
    .run(Buffer.from(z.string().parse(key.x), 'base64url').toString('base64'))
  const token = await new SignJWT({
    type: 'access',
    device_id: 'sender',
    instance_id: identity.instanceId,
    generation: identity.generation
  })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setSubject('owner')
    .setIssuer('memry-sync')
    .setAudience('memry-client')
    .setExpirationTime('5m')
    .sign(signing.privateKey)
  return {
    sql,
    token,
    device,
    storage: {
      DB: sql.db,
      STORAGE: createMemoryR2(),
      JWT_PUBLIC_KEY: await exportSPKI(signing.publicKey)
    }
  }
}

async function standaloneSetup() {
  const resources = new AsyncDisposableStack()
  onTestFinished(() => resources.disposeAsync())
  const dir = resources.use(mkdtempDisposableSync(join(tmpdir(), 'memry-commit-')))
  const volume = await openVolume(
    realpathSync(dir.path),
    origin,
    join(import.meta.dirname, '../../migrations'),
    resources
  )
  const base = await listen(
    await createStandaloneServer(origin, {
      ...volume,
      consumeRateLimit: localRateLimits(volume.DB)
    })
  )
  const send = (path: string, init: RequestInit) => fetch(base + path, init)
  const login = async () => {
    const device = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
    const key = await exportJWK(device.publicKey)
    const devicePublicKey = Buffer.from(z.string().parse(key.x), 'base64url').toString('base64')
    const sessionNonce = crypto.randomUUID()
    const response = await send('/auth/operator', {
      method: 'POST',
      body: JSON.stringify({
        credential: issueCredential(volume.sqlite, volume.identity),
        sessionNonce,
        devicePublicKey
      })
    })
    expect(response.status).toBe(200)
    const { setupToken } = SelfHostedLoginResponseSchema.parse(await response.json())
    return { device, devicePublicKey, sessionNonce, setupToken }
  }
  const { device, devicePublicKey, sessionNonce, setupToken } = await login()
  const challengeNonce = crypto.randomUUID()
  const challenge = new TextEncoder().encode(`${challengeNonce}:${decodeJwt(setupToken).jti}`)
  const signature = await crypto.subtle.sign('Ed25519', device.privateKey, challenge)
  const registered = await send('/auth/devices', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + setupToken },
    body: JSON.stringify({
      name: 'Sender',
      platform: 'linux',
      appVersion: '1.0.0',
      authPublicKey: devicePublicKey,
      sessionNonce,
      challengeNonce,
      challengeSignature: Buffer.from(signature).toString('base64')
    })
  })
  expect(registered.status).toBe(200)
  const { deviceId, accessToken: token } = z
    .object({ deviceId: z.string(), accessToken: z.string() })
    .parse(await registered.json())
  const configured = await send('/auth/setup', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
    body: JSON.stringify({ kdfSalt: b64(16), keyVerifier: b64(32), confirmed: true })
  })
  expect(configured.status).toBe(200)
  return { send, token, device, deviceId, login }
}

// #8572: lose the notification after committing, not the one-use HTTP response.
async function setup(host: string) {
  if (host === 'standalone') return standaloneSetup()
  const { sql, storage, token, device } = await fixture()
  onTestFinished(() => sql.close())
  sql.raw.exec(`
    INSERT INTO sync_entitlements (user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, updated_at)
      VALUES ('owner', 'plus', 'active', 'paddle', 10000000, 1000000, NULL, 30, 1);
  `)
  const tasks: Promise<unknown>[] = []
  const env = {
    ...storage,
    ENVIRONMENT: 'development',
    RATE_LIMITER: {
      idFromName: String,
      get: () => ({ fetch: async () => Response.json(await count()) })
    },
    USER_SYNC_STATE: {
      idFromName: () => {
        throw new Error('listener unavailable')
      }
    },
    LINKING_SESSION: {
      idFromName: String,
      get: () => ({
        fetch: async () => {
          throw new Error('mirror unavailable')
        }
      })
    }
  }
  onTestFinished(async () => {
    await Promise.all(tasks)
  })
  const send = (path: string, init: RequestInit) =>
    worker.fetch(new Request('http://localhost' + path, init), env, {
      waitUntil: (task) => {
        tasks.push(task)
      },
      passThroughOnException: () => undefined,
      props: {}
    })
  return { send, token, device, deviceId: 'sender' }
}

describe.each(['standalone', 'worker with failed notifications'])('%s', (host) => {
  it('returns linked material exactly once', async () => {
    const session = await setup(host)
    const { send, token } = session
    const scanner = 'login' in session ? (await session.login()).setupToken : token
    const post = (path: string, body: unknown, bearer = token) =>
      send('/auth/linking/' + path, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + bearer },
        body: JSON.stringify(body)
      })
    const ephemeralPublicKey = b64(32)
    const started = await post('initiate', { ephemeralPublicKey })
    expect(started.status).toBe(200)
    const { sessionId, linkingSecret } = z
      .object({ sessionId: z.string(), linkingSecret: z.string() })
      .parse(await started.json())
    const devicePublicKey = b64(32)
    const mac = (data: Uint8Array) =>
      createHmac('sha256', Buffer.from(linkingSecret, 'base64')).update(data).digest('base64')
    const scanBody = {
      sessionId,
      linkingSecret,
      newDevicePublicKey: devicePublicKey,
      newDeviceConfirm: b64(32),
      deviceName: 'Receiver',
      devicePlatform: 'ios',
      scanProof: mac(encodeSignaturePayload({ sessionId, devicePublicKey }, 'LINKING_PROOF')),
      scanConfirm: mac(
        encodeSignaturePayload(
          { sessionId, initiatorPublicKey: ephemeralPublicKey, devicePublicKey },
          'SCAN_CONFIRM'
        )
      )
    }
    const senderAttempts: number[] = []
    if (host === 'standalone') senderAttempts.push((await post('scan', scanBody)).status)
    const scan = await post('scan', scanBody, scanner)
    expect(scan.status).toBe(200)
    const transfer = {
      encryptedMasterKey: b64(48),
      encryptedKeyNonce: b64(24),
      keyConfirm: b64(32)
    }
    expect((await post('approve', { sessionId, ...transfer })).status).toBe(200)
    if (host === 'standalone') senderAttempts.push((await post('complete', { sessionId })).status)
    expect(senderAttempts).toEqual(host === 'standalone' ? [401, 401] : [])
    const result = await post('complete', { sessionId }, scanner)
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ success: true, ...transfer })
    expect((await post('complete', { sessionId }, scanner)).status).toBe(409)
  })

  it('acknowledges committed records and bodies', async () => {
    const { send, token, device, deviceId } = await setup(host)
    const request = (path: string, body?: unknown) =>
      send('/sync/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer ' + token },
        body: JSON.stringify(body)
      })
    const item = {
      id: crypto.randomUUID(),
      type: 'task',
      operation: 'update',
      encryptedKey: b64(48),
      keyNonce: b64(24),
      encryptedData: b64(64),
      dataNonce: b64(24)
    }
    const clock = { [deviceId]: 1 }
    const payload = encodeSignaturePayload({ ...item, cryptoVersion: 1, metadata: { clock } })
    const signature = Buffer.from(
      await crypto.subtle.sign('Ed25519', device.privateKey, payload)
    ).toString('base64')
    const push = await request('push', {
      items: [{ ...item, clock, signature, signerDeviceId: deviceId }]
    })
    expect(push.status).toBe(200)
    expect(await push.json()).toMatchObject({ accepted: [item.id] })
    const pull = await request('pull', { itemIds: [item.id] })
    expect(await pull.json()).toMatchObject({
      items: [{ id: item.id, blob: { encryptedData: item.encryptedData } }]
    })
    const body = await request('crdt/updates', { noteId: 'note', updates: [b64(24)] })
    expect(body.status).toBe(200)
    expect(await (await request('crdt/updates?note_id=note')).json()).toMatchObject({
      updates: [{ data: b64(24) }]
    })
  })
})

it('keeps the process live but blocks application traffic before boot', async () => {
  const base = await listen(await createStandaloneServer(origin))
  expect((await fetch(base + '/health')).status).toBe(200)
  expect((await fetch(base + '/ready')).status).toBe(503)
  expect((await fetch(base + '/auth/instance')).status).toBe(503)
  expect((await fetch(base + '/sync/status')).status).toBe(503)
})

it('publishes only the configured identity and shared HTTP routes on a ready instance', async () => {
  const { sql, storage } = await fixture()
  onTestFinished(() => sql.close())
  const runtime = { ...storage, identity, consumeRateLimit: count }
  await expect(createStandaloneServer('http://localhost', runtime)).rejects.toThrow(z.ZodError)
  await expect(createStandaloneServer('https://other.example.test', runtime)).rejects.toThrow(
    /origin/
  )
  await expect(
    createStandaloneServer(origin, { ...runtime, identity: { ...identity, generation: '' } })
  ).rejects.toThrow(z.ZodError)
  // #8575: an untyped host cannot fall through to a missing Worker limiter.
  for (const value of [undefined, 1]) {
    const incomplete = { ...runtime }
    if (value === undefined) Reflect.deleteProperty(incomplete, 'consumeRateLimit')
    else Reflect.set(incomplete, 'consumeRateLimit', value)
    await expect(createStandaloneServer(origin, incomplete)).rejects.toThrow(/rate limiter/i)
  }
  vi.spyOn(storage.STORAGE, 'head').mockRejectedValueOnce(new Error('storage offline'))
  await expect(createStandaloneServer(origin, runtime)).rejects.toThrow('storage offline')
  const base = await listen(await createStandaloneServer(origin, runtime))
  expect((await fetch(base + '/ready')).status).toBe(200)
  const info = await fetch(base + '/auth/instance', {
    headers: { 'x-forwarded-host': 'other.example.test' }
  })
  expect(info.headers.get('Cache-Control')).toBe('no-store')
  expect(await info.json()).toEqual(identity)
  expect((await fetch(base + '/sync/status')).status).toBe(401)
  for (const [method, path] of [
    ['GET', '/auth/billing'],
    ['POST', '/auth/checkout-token'],
    ['POST', '/auth/otp/request'],
    ['POST', '/auth/oauth/google/callback'],
    ['POST', '/webhooks/paddle'],
    ['POST', '/telemetry/batch'],
    ['GET', '/sync/ws'],
    ['POST', '/sync/unknown'],
    ['POST', '/auth/instance']
  ]) {
    expect((await fetch(base + path, { method })).status, path).toBe(404)
  }
})

it('keeps development Workers on Cloud authorization even with standalone input', async () => {
  const { sql, storage, token } = await fixture()
  onTestFinished(() => sql.close())
  const base = await listen(
    await createStandaloneServer(origin, { ...storage, identity, consumeRateLimit: count })
  )
  const headers = { Authorization: 'Bearer ' + token, 'x-memry-self-hosted': 'true' }
  expect((await fetch(base + '/sync/status', { headers })).status).toBe(200)
  const env = { ...storage, ENVIRONMENT: 'development', MEMRY_SYNC_ORIGIN: origin }
  const status = await worker.fetch(
    new Request('http://localhost/sync/status?selfHosted=true', { headers }),
    env
  )
  expect(status.status).toBe(402)
  expect(await status.json()).toMatchObject({ error: { code: 'SYNC_PAYMENT_REQUIRED' } })
  expect((await worker.fetch(new Request('http://localhost/auth/instance'), env)).status).toBe(404)
})
