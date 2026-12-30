import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import sodium from 'libsodium-wrappers-sumo'
import { expect, it, vi } from 'vitest'
import { UploadInitResponseSchema } from '@memry/contracts/blob-api'
import { encodeSignaturePayload } from '../../../apps/sync-server/src/lib/cbor'
import { issueTokens } from '../../../apps/sync-server/src/services/auth'
import { createStandaloneServer } from '../../../apps/sync-server/src/standalone'
import { localRateLimits } from '../../../apps/sync-server/src/standalone/limits'
import { openVolume } from '../../../apps/sync-server/src/standalone/volume'
import { createTestDevice } from '../src/test-auth'
import { installation, listen, localClient, origin } from './standalone-host'

// #8581: exercise the standalone listener, its SQLite database, and its object directory.
async function fixture(resources: AsyncDisposableStack) {
  const { dir, migrations } = installation()
  const volume = await openVolume(dir, origin, migrations, resources)
  const { DB, sqlite, identity, JWT_PRIVATE_KEY } = volume
  const device = await createTestDevice(
    {
      getD1: async () => DB,
      async createAccessToken(userId, deviceId) {
        return (await issueTokens(DB, userId, deviceId, JWT_PRIVATE_KEY, identity)).accessToken
      }
    },
    { account: 'self-hosted' }
  )
  const server = await createStandaloneServer(origin, {
    ...volume,
    consumeRateLimit: localRateLimits(DB)
  })
  resources.defer(() => server.shutdown())
  const request = localClient(await listen(server))
  const send = (method: string, path: string, body?: unknown, vault = 'default') =>
    request(`/sync/attachments/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${device.accessToken}`,
        'X-Memry-Vault-Id': vault,
        'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'
      },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body)
    })
  const bytes = randomBytes(4 * 1024 * 1024)
  const hash = createHash('sha256').update(bytes).digest('hex')
  const init = {
    attachmentId: crypto.randomUUID(),
    filename: 'attachment',
    totalSize: bytes.length - 40,
    encryptedSize: bytes.length,
    chunkCount: 1,
    chunkHashes: [hash]
  }
  async function open(attachmentId: string = crypto.randomUUID()) {
    const response = await send('POST', 'upload/initiate', { ...init, attachmentId })
    expect(response.status).toBe(201)
    const data: unknown = await response.json()
    expect(data).not.toHaveProperty('chunkUrls')
    return `upload/${UploadInitResponseSchema.parse(data).sessionId}`
  }
  const usage = () => sqlite.prepare('SELECT storage_used FROM users').get()?.storage_used
  const signed = {
    encryptedManifest: randomBytes(160).toString('base64'),
    manifestNonce: randomBytes(24).toString('base64'),
    encryptedFileKey: randomBytes(48).toString('base64'),
    keyNonce: randomBytes(24).toString('base64')
  }
  const signature = sodium.crypto_sign_detached(
    encodeSignaturePayload(signed, 'ATTACHMENT_MANIFEST'),
    device.signingSecretKey
  )
  const envelope = {
    ...signed,
    signerDeviceId: device.deviceId,
    manifestSignature: Buffer.from(signature).toString('base64')
  }
  return { send, open, sqlite, usage, bytes, hash, init, envelope, dir }
}

it('rejects clear names before reserving space, refuses presigning and checks vault, digest and signer', async () => {
  await using resources = new AsyncDisposableStack()
  const { send, open, sqlite, usage, bytes, init, envelope } = await fixture(resources)
  const refused = await send('POST', 'upload/initiate', { ...init, filename: 'confidential.pdf' })
  expect(refused.status).toBe(400)
  expect(await refused.text()).not.toContain('confidential.pdf')
  expect(usage()).toBe(0)
  expect(sqlite.prepare('SELECT 1 FROM upload_sessions').get()).toBeUndefined()
  const presign = await send('POST', 'presign-batch', { chunkHashes: init.chunkHashes })
  expect(presign.status).toBe(501)
  expect(await presign.json()).toMatchObject({ error: { code: 'STORAGE_PRESIGN_UNAVAILABLE' } })
  const session = await open()
  expect((await send('GET', session, undefined, 'other')).status).toBe(404)
  const put = `${session}/chunk/0`
  expect((await send('PUT', put, Buffer.alloc(bytes.length + 1))).status).toBe(413)
  const mismatch = await send('PUT', put, Buffer.alloc(bytes.length))
  expect(await mismatch.json()).toMatchObject({ error: { code: 'STORAGE_HASH_MISMATCH' } })
  expect((await send('PUT', put, bytes)).status).toBe(200)
  expect((await send('PUT', put, bytes)).status).toBe(409)
  const tampered = { ...envelope, keyNonce: randomBytes(24).toString('base64') }
  expect((await send('POST', `${session}/complete`, tampered)).status).toBe(403)
  expect((await send('PUT', `${init.attachmentId}/manifest`, tampered)).status).toBe(403)
  expect(usage()).toBe(bytes.length)
  expect((await send('POST', `${session}/complete`, envelope)).status).toBe(200)
})

it('charges shared ciphertext once and never dereferences a pending upload', async () => {
  await using resources = new AsyncDisposableStack()
  const { send, open, usage, bytes, hash, envelope } = await fixture(resources)
  const release = async () => (await send('POST', 'dereference', { chunkHashes: [hash] })).json()
  const first = await open()
  const second = await open()
  const put = `${first}/chunk/0`
  const attempts = await Promise.all([send('PUT', put, bytes), send('PUT', put, bytes)])
  expect(attempts.map((response) => response.status).toSorted((a, b) => a - b)).toEqual([200, 409])
  expect((await send('PUT', `${second}/chunk/0`, bytes)).status).toBe(200)
  expect(await release()).toEqual({ dereferenced: 0 })
  expect((await send('POST', `${first}/complete`, envelope)).status).toBe(200)
  const manifestSize = Number(usage()) - 2 * bytes.length
  expect((await send('POST', `${second}/complete`, envelope)).status).toBe(200)
  expect(usage()).toBe(bytes.length + 2 * manifestSize)
  expect(await release()).toEqual({ dereferenced: 1 })
  expect(usage()).toBe(bytes.length + 2 * manifestSize)
  expect(await release()).toEqual({ dereferenced: 1 })
  expect(usage()).toBe(2 * manifestSize)
})

it('keeps a shared chunk through cancellation, expiration, a slow read and the final hold', async () => {
  await using resources = new AsyncDisposableStack()
  const { send, open, sqlite, usage, bytes, hash, envelope } = await fixture(resources)
  const first = await open()
  expect((await send('PUT', `${first}/chunk/0`, bytes)).status).toBe(200)
  expect((await send('POST', `${first}/complete`, envelope)).status).toBe(200)
  const charged = Number(usage())
  const second = await open()
  expect((await send('PUT', `${second}/chunk/0`, bytes)).status).toBe(200)
  expect((await send('DELETE', second)).status).toBe(204)
  expect(usage()).toBe(charged)
  const expired = await open()
  expect((await send('PUT', `${expired}/chunk/0`, bytes)).status).toBe(200)
  sqlite.exec('UPDATE upload_sessions SET expires_at = 0')
  expect((await send('GET', expired)).status).toBe(410)
  const next = await open()
  expect((await send('DELETE', next)).status).toBe(204)
  expect(usage()).toBe(charged)
  const holderId = randomBytes(32).toString('hex')
  const chunkHashes = [hash]
  const slow = await send('GET', `chunks/${hash}`)
  expect(slow.status).toBe(200)
  for (let pass = 0; pass < 2; pass++) {
    const held = await send('POST', 'holds', { holds: [{ holderId, chunkHashes }] })
    expect(await held.json()).toEqual({ missing: [] })
  }
  const freed = await send('POST', 'dereference', { chunkHashes })
  expect(await freed.json()).toEqual({ dereferenced: 1 })
  expect(usage()).toBe(charged)
  const current = await send('GET', `chunks/${hash}`)
  expect(bytes.equals(Buffer.from(await current.arrayBuffer()))).toBe(true)
  for (const released of [1, 0]) {
    const release = await send('POST', 'holds/release', { holderIds: [holderId] })
    expect(await release.json()).toEqual({ released })
    expect(usage()).toBe(charged - bytes.length)
  }
  expect(bytes.equals(Buffer.from(await slow.arrayBuffer()))).toBe(true)
})

async function storedChunk(dir: string) {
  const objects = join(dir, 'objects')
  const files = (await fs.readdir(objects)).filter((name) => name.startsWith('v1-'))
  expect(files).toHaveLength(1)
  return join(objects, files[0])
}

it('checks the chunk again when a client publishes the manifest in a separate PUT', async () => {
  await using resources = new AsyncDisposableStack()
  const { send, open, init, dir, bytes, envelope } = await fixture(resources)
  const manifest = `${init.attachmentId}/manifest`
  const session = await open(init.attachmentId)
  expect((await send('PUT', `${session}/chunk/0`, bytes)).status).toBe(200)
  const complete = { sessionId: session.split('/')[1] }
  const bound = { ...envelope, ...complete }
  expect((await send('POST', `${session}/complete`, complete)).status).toBe(200)
  const path = await storedChunk(dir)
  const backup = join(dir, 'offline')
  await fs.rename(path, backup)
  expect((await send('PUT', manifest, bound)).status).toBe(409)
  expect((await send('GET', manifest)).status).toBe(404)
  await fs.rename(backup, path)
  expect((await send('PUT', manifest, bound)).status).toBe(200)
  expect((await send('PUT', manifest, envelope)).status).toBe(200)
  expect(await (await send('GET', manifest)).json()).toEqual(envelope)
  expect((await send('GET', session)).status).toBe(404)
})

it.each(['missing', 'damaged'])('does not publish a manifest over a %s chunk', async (fault) => {
  await using resources = new AsyncDisposableStack()
  const { send, open, init, bytes, envelope, dir } = await fixture(resources)
  const session = await open(init.attachmentId)
  expect((await send('PUT', `${session}/chunk/0`, bytes)).status).toBe(200)
  const path = await storedChunk(dir)
  if (fault === 'missing') await fs.unlink(path)
  else await fs.truncate(path, 20)
  expect((await send('POST', `${session}/complete`, envelope)).status).toBe(409)
  expect((await send('GET', `${init.attachmentId}/manifest`)).status).toBe(404)
  expect((await send('DELETE', session)).status).toBe(204)
})

it('returns a retryable storage failure on disk full and lets the same session continue', async () => {
  await using resources = new AsyncDisposableStack()
  const { send, open, usage, bytes, envelope } = await fixture(resources)
  const session = await open()
  const put = `${session}/chunk/0`
  const fault = vi
    .spyOn(fs, 'rename')
    .mockRejectedValue(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
  try {
    const response = await send('PUT', put, bytes)
    expect(response.status).toBe(507)
    expect(await response.json()).toMatchObject({ error: { code: 'STORAGE_UPLOAD_FAILED' } })
  } finally {
    fault.mockRestore()
  }
  expect(usage()).toBe(bytes.length)
  expect(await (await send('GET', session)).json()).toMatchObject({ uploadedChunks: [] })
  expect((await send('PUT', put, bytes)).status).toBe(200)
  expect((await send('POST', `${session}/complete`, envelope)).status).toBe(200)
})
