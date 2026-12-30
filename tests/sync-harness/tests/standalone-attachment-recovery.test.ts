import { deepStrictEqual } from 'node:assert'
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
import type { DeviceIdentity } from '../src/types'
import { installation, listen, localClient, origin } from './standalone-host'

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const plain = Buffer.alloc(1600, 73)

function seal(bytes: Uint8Array, key: Uint8Array) {
  const nonce = randomBytes(24)
  const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    bytes,
    null,
    null,
    nonce,
    key
  )
  return { nonce, ciphertext: Buffer.from(ciphertext) }
}

function attachment(device: DeviceIdentity, id: string = crypto.randomUUID()) {
  const key = randomBytes(32)
  const chunk = seal(plain, key)
  const bytes = Buffer.concat([chunk.nonce, chunk.ciphertext])
  const hash = digest(bytes)
  const manifest = {
    id,
    filename: 'private.txt',
    mimeType: 'text/plain',
    size: plain.length,
    checksum: digest(plain),
    chunkSize: 8388608,
    createdAt: Date.now(),
    chunks: [{ index: 0, hash: digest(plain), encryptedHash: hash, size: plain.length }]
  }
  const body = seal(Buffer.from(JSON.stringify(manifest)), key)
  const wrapped = seal(key, device.vaultKey)
  const fields = {
    encryptedManifest: body.ciphertext.toString('base64'),
    manifestNonce: body.nonce.toString('base64'),
    encryptedFileKey: wrapped.ciphertext.toString('base64'),
    keyNonce: wrapped.nonce.toString('base64')
  }
  const signature = sodium.crypto_sign_detached(
    encodeSignaturePayload(fields, 'ATTACHMENT_MANIFEST'),
    device.signingSecretKey
  )
  const envelope = {
    ...fields,
    manifestSignature: Buffer.from(signature).toString('base64'),
    signerDeviceId: device.deviceId
  }
  return { id, bytes, hash, envelope, manifest }
}

type File = ReturnType<typeof attachment>

async function fixture(resources: AsyncDisposableStack) {
  const { dir, migrations } = installation()
  async function start() {
    const run = new AsyncDisposableStack()
    resources.defer(() => run.disposeAsync())
    const volume = await openVolume(dir, origin, migrations, run)
    const server = await createStandaloneServer(origin, {
      ...volume,
      consumeRateLimit: localRateLimits(volume.DB)
    })
    run.defer(() => server.shutdown())
    const request = localClient(await listen(server))
    return { ...volume, request, run }
  }
  let host = await start()
  const auth = {
    getD1: async () => host.DB,
    async createAccessToken(userId: string, deviceId: string) {
      return (await issueTokens(host.DB, userId, deviceId, host.JWT_PRIVATE_KEY, host.identity))
        .accessToken
    }
  }
  const a = await createTestDevice(auth, { account: 'self-hosted' })
  const b = await createTestDevice(auth, { userId: a.userId, vaultKey: a.vaultKey })
  async function reopen() {
    await host.run.disposeAsync()
    host = await start()
  }
  const send = (method: string, path: string, body?: unknown, device = a, vault = 'default') =>
    host.request('/sync/attachments/' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + device.accessToken,
        'X-Memry-Vault-Id': vault,
        'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'
      },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body)
    })
  async function begin(file: File, vault = 'default') {
    const response = await send(
      'POST',
      'upload/initiate',
      {
        attachmentId: file.id,
        filename: 'attachment',
        totalSize: plain.length,
        encryptedSize: file.bytes.length,
        chunkCount: 1,
        chunkHashes: [file.hash]
      },
      a,
      vault
    )
    expect(response.status).toBe(201)
    return UploadInitResponseSchema.parse(await response.json()).sessionId
  }
  async function upload(file: File, split = true) {
    const session = await begin(file)
    expect((await send('PUT', 'upload/' + session + '/chunk/0', file.bytes)).status).toBe(200)
    if (split)
      expect(
        (await send('POST', 'upload/' + session + '/complete', { sessionId: session })).status
      ).toBe(200)
    return session
  }
  const publish = (file: File, sessionId?: string, mode = 'split') =>
    mode === 'inline'
      ? send('POST', 'upload/' + sessionId + '/complete', file.envelope)
      : send('PUT', file.id + '/manifest', { ...file.envelope, sessionId })
  async function read(file: File, vault = 'default') {
    const response = await send('GET', file.id + '/manifest', undefined, b, vault)
    expect(response.status).toBe(200)
    const envelope: unknown = await response.json()
    deepStrictEqual(envelope, file.envelope)
    const { manifestSignature, signerDeviceId, ...fields } = envelope
    expect(signerDeviceId).toBe(a.deviceId)
    expect(
      sodium.crypto_sign_verify_detached(
        Buffer.from(manifestSignature, 'base64'),
        encodeSignaturePayload(fields, 'ATTACHMENT_MANIFEST'),
        a.signingPublicKey
      )
    ).toBe(true)
    const decrypt = (bytes: Uint8Array, nonce: Uint8Array, key: Uint8Array) =>
      Buffer.from(sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, bytes, null, nonce, key))
    const key = decrypt(
      Buffer.from(fields.encryptedFileKey, 'base64'),
      Buffer.from(fields.keyNonce, 'base64'),
      b.vaultKey
    )
    const data = decrypt(
      Buffer.from(fields.encryptedManifest, 'base64'),
      Buffer.from(fields.manifestNonce, 'base64'),
      key
    )
    const manifest: unknown = JSON.parse(data.toString())
    deepStrictEqual(manifest, file.manifest)
    const chunk = await send(
      'GET',
      'chunks/' + manifest.chunks[0].encryptedHash,
      undefined,
      b,
      vault
    )
    expect(chunk.status).toBe(200)
    const bytes = Buffer.from(await chunk.arrayBuffer())
    expect(decrypt(bytes.subarray(24), bytes.subarray(0, 24), key)).toEqual(plain)
  }
  const sql = (query: string) => host.sqlite.exec(query)
  const usage = () =>
    Number(host.sqlite.prepare('SELECT storage_used FROM users').get()?.storage_used)
  const refs = () =>
    host.sqlite
      .prepare('SELECT ref_count FROM blob_chunks')
      .all()
      .map((row) => row.ref_count)
  async function cancel(session: string) {
    expect((await send('DELETE', 'upload/' + session)).status).toBe(204)
  }
  async function sweep() {
    await cancel(await begin(attachment(a)))
  }
  return { a, dir, send, begin, upload, publish, read, reopen, sql, usage, refs, sweep, cancel }
}

async function diskFull(send: () => Promise<Response>) {
  const fault = vi
    .spyOn(fs, 'rename')
    .mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }))
  try {
    return await send()
  } finally {
    fault.mockRestore()
  }
}

const stopClose =
  "CREATE TEMP TRIGGER stop_close BEFORE DELETE ON upload_sessions BEGIN SELECT RAISE(ABORT, 'interrupted'); END"
const expire = 'UPDATE upload_sessions SET expires_at = 0'

it('keeps the split retry that actually published after a same-second disk failure', async () => {
  await using resources = new AsyncDisposableStack()
  const { a, upload, publish, send, read, reopen, sql, usage, refs, sweep } =
    await fixture(resources)
  const first = attachment(a)
  const old = await upload(first)
  expect((await diskFull(() => publish(first, old))).status).toBe(507)
  expect(usage()).toBe(first.bytes.length)
  expect(await (await send('POST', 'dereference', { chunkHashes: [first.hash] })).json()).toEqual({
    dereferenced: 0
  })
  const retry = attachment(a, first.id)
  const current = await upload(retry)
  sql('UPDATE upload_sessions SET created_at = 100')
  expect((await publish(retry, current)).status).toBe(200)
  expect((await send('GET', 'upload/' + current)).status).toBe(404)
  expect((await send('GET', 'upload/' + old)).status).toBe(200)
  const charged = usage()
  expect((await publish(first, old)).status).toBe(409)
  await read(retry)
  await reopen()
  sql(expire)
  await sweep()
  expect(usage()).toBe(charged - first.bytes.length)
  expect(refs()).toEqual([1])
  expect((await send('GET', 'chunks/' + first.hash)).status).toBe(404)
  await read(retry)
})

it('never guesses which of two unfinished split requests owns an envelope', async () => {
  await using resources = new AsyncDisposableStack()
  const { a, upload, publish, send, read, usage } = await fixture(resources)
  const first = attachment(a)
  const second = attachment(a, first.id)
  const abandoned = await upload(first)
  const current = await upload(second)
  expect((await publish(second)).status).toBe(409)
  expect((await send('GET', second.id + '/manifest')).status).toBe(404)
  expect(usage()).toBe(first.bytes.length + second.bytes.length)
  expect((await send('DELETE', 'upload/' + abandoned)).status).toBe(204)
  expect((await publish(second)).status).toBe(409)
  expect((await publish(second, current)).status).toBe(200)
  await read(second)
})

// #8581: a rejected or delayed request must not adopt a different upload after restart.
it.each([
  ['507', 'cancel'],
  ['507', 'expire'],
  ['ambiguous', 'cancel'],
  ['ambiguous', 'expire']
])('rejects the old PUT after %s and %s with a live replacement', async (failure, release) => {
  await using resources = new AsyncDisposableStack()
  const { a, upload, publish, send, read, reopen, sql, usage, refs, sweep, cancel } =
    await fixture(resources)
  const first = attachment(a)
  const second = attachment(a, first.id)
  const old = await upload(first)
  const late = () => publish(first, failure === '507' ? old : undefined)
  const failed = failure === '507' ? await diskFull(late) : null
  const current = await upload(second)
  expect((failed ?? (await late())).status).toBe(failure === '507' ? 507 : 409)
  if (release === 'cancel') {
    await cancel(old)
  } else {
    sql(`UPDATE upload_sessions SET expires_at = 0 WHERE id = '${old}'`)
    await sweep()
  }
  expect((await send('GET', 'upload/' + old)).status).toBe(404)
  await reopen()
  for (let i = 0; i < 2; i++) expect((await late()).status).toBe(409)
  expect((await send('GET', 'upload/' + current)).status).toBe(200)
  expect((await send('GET', second.id + '/manifest')).status).toBe(404)
  expect((await send('GET', 'chunks/' + first.hash)).status).toBe(404)
  expect(usage()).toBe(second.bytes.length)
  expect((await publish(second, current)).status).toBe(200)
  const charged = usage()
  await reopen()
  await sweep()
  expect((await send('GET', 'upload/' + current)).status).toBe(404)
  expect((await late()).status).toBe(409)
  expect(usage()).toBe(charged)
  expect(refs()).toEqual([1])
  await read(second)
})

it.each(['missing', 'damaged'])(
  'checks backing bytes before acknowledging a %s identical PUT retry',
  async (fault) => {
    await using resources = new AsyncDisposableStack()
    const { a, dir, upload, publish, read, reopen, usage } = await fixture(resources)
    const file = attachment(a)
    const session = await upload(file)
    const objects = join(dir, 'objects')
    const chunk = (await fs.readdir(objects)).find((name) => name.startsWith('v1-'))
    if (!chunk) throw new Error('Missing fixture chunk')
    const path = join(objects, chunk)
    const copy = await fs.readFile(path)
    expect((await publish(file, session)).status).toBe(200)
    const charged = usage()
    await reopen()
    if (fault === 'missing') await fs.unlink(path)
    else await fs.truncate(path, 10)
    expect((await publish(file)).status).toBe(409)
    await fs.writeFile(path, copy, { mode: 0o600 })
    expect((await publish(file)).status).toBe(200)
    expect(usage()).toBe(charged)
    await read(file)
  }
)

// #8581: a matching manifest rename alone cannot complete a journaled publication.
it.each([
  ['split', 'missing'],
  ['split', 'damaged'],
  ['inline', 'missing'],
  ['inline', 'damaged']
])('keeps the %s journal hidden on restart with a %s chunk', async (mode, fault) => {
  await using resources = new AsyncDisposableStack()
  const { a, dir, upload, publish, read, reopen, sql, usage, refs, send } = await fixture(resources)
  const file = attachment(a)
  const session = await upload(file, mode === 'split')
  const objects = join(dir, 'objects')
  const chunk = (await fs.readdir(objects)).find((name) => name.startsWith('v1-'))
  if (!chunk) throw new Error('Missing fixture chunk')
  const path = join(objects, chunk)
  const copy = await fs.readFile(path)
  sql(stopClose)
  expect((await publish(file, session, mode)).status).toBe(500)
  const charged = usage()
  if (fault === 'missing') await fs.unlink(path)
  else await fs.writeFile(path, Buffer.concat([Buffer.from([copy[0] ^ 1]), copy.subarray(1)]))
  await reopen()
  const holderId = randomBytes(32).toString('hex')
  const hold = () => send('POST', 'holds', { holds: [{ holderId, chunkHashes: [file.hash] }] })
  const failed = await hold()
  await reopen()
  expect((await send('GET', file.id + '/manifest')).status).toBe(404)
  expect(
    await (await send('POST', 'manifests/batch', { attachmentIds: [file.id] })).json()
  ).toEqual({ manifests: {} })
  expect(failed.status).toBe(409)
  expect((await send('GET', 'upload/' + session)).status).toBe(200)
  expect(usage()).toBe(charged)
  expect(refs()).toEqual([1])
  await fs.writeFile(path, copy, { mode: 0o600 })
  expect(await (await hold()).json()).toEqual({ missing: [] })
  expect((await publish(file, session)).status).toBe(200)
  await reopen()
  expect((await send('GET', 'upload/' + session)).status).toBe(404)
  expect(usage()).toBe(charged)
  expect(refs()).toEqual([1])
  await read(file)
})

it.each(['split', 'inline'])(
  'protects the %s manifest through interrupted close and expiry',
  async (mode) => {
    await using resources = new AsyncDisposableStack()
    const { a, upload, publish, read, reopen, sql, usage, refs, sweep, send } =
      await fixture(resources)
    const file = attachment(a)
    const session = await upload(file, mode === 'split')
    sql(stopClose)
    expect((await publish(file, session, mode)).status).toBe(500)
    const charged = usage()
    expect((await send('GET', file.id + '/manifest')).status).toBe(404)
    expect(
      await (await send('POST', 'manifests/batch', { attachmentIds: [file.id] })).json()
    ).toEqual({ manifests: {} })
    await reopen()
    expect((await send('GET', file.id + '/manifest')).status).toBe(404)
    sql(expire)
    await sweep()
    await read(file)
    expect(refs()).toEqual([1])
    expect(usage()).toBe(charged)
    expect((await send('GET', 'upload/' + session)).status).toBe(404)
    expect(
      await (await send('POST', 'manifests/batch', { attachmentIds: [file.id] })).json()
    ).toEqual({ manifests: { [file.id]: file.envelope } })
  }
)

// #8581: another vault's expiry pass must not release an unfinished rename.
it('uploads in a healthy vault while a different vault awaits its missing chunk', async () => {
  await using resources = new AsyncDisposableStack()
  const { a, dir, upload, publish, send, read, reopen, sql, usage, refs, begin } =
    await fixture(resources)
  const pending = attachment(a)
  const session = await upload(pending, false)
  const objects = join(dir, 'objects')
  const chunk = (await fs.readdir(objects)).find((name) => name.startsWith('v1-'))
  if (!chunk) throw new Error('Missing fixture chunk')
  const path = join(objects, chunk)
  const copy = await fs.readFile(path)
  sql(stopClose)
  expect((await publish(pending, session, 'inline')).status).toBe(500)
  const reserved = usage()
  await fs.unlink(path)
  await reopen()
  sql(expire)

  const healthy = attachment(a)
  const other = await begin(healthy, 'healthy')
  expect(
    (await send('PUT', 'upload/' + other + '/chunk/0', healthy.bytes, a, 'healthy')).status
  ).toBe(200)
  expect(
    (await send('POST', 'upload/' + other + '/complete', healthy.envelope, a, 'healthy')).status
  ).toBe(200)
  const charged = usage()
  expect(charged).toBeGreaterThan(reserved)
  await reopen()
  await read(healthy, 'healthy')
  expect((await send('GET', pending.id + '/manifest')).status).toBe(404)
  expect(refs()).toEqual([1, 1])
  await fs.writeFile(path, copy, { mode: 0o600 })
  expect((await publish(pending, session)).status).toBe(200)
  expect(usage()).toBe(charged)
  await read(pending)
  await read(healthy, 'healthy')
})

it('rolls back interrupted expiry before another pass can free a published reference', async () => {
  await using resources = new AsyncDisposableStack()
  const { a, upload, publish, read, reopen, sql, usage, refs, sweep, send } =
    await fixture(resources)
  const file = attachment(a)
  const session = await upload(file)
  expect((await publish(file, session)).status).toBe(200)
  const charged = usage()
  await upload({ ...file, id: crypto.randomUUID() }, false)
  sql(expire)
  sql(stopClose)
  expect(
    (
      await send('POST', 'upload/initiate', {
        attachmentId: crypto.randomUUID(),
        filename: 'attachment',
        totalSize: 1,
        chunkCount: 1
      })
    ).status
  ).toBe(500)
  expect(refs()).toEqual([2])
  await reopen()
  await sweep()
  await sweep()
  expect(usage()).toBe(charged)
  expect(refs()).toEqual([1])
  await read(file)
})

it('can cancel again after interrupted chunk deletion without stranding the charge', async () => {
  await using resources = new AsyncDisposableStack()
  const { a, upload, send, reopen, sql, usage, refs } = await fixture(resources)
  const file = attachment(a)
  const session = 'upload/' + (await upload(file, false))
  sql(
    "CREATE TEMP TRIGGER stop_cancel BEFORE DELETE ON blob_chunks BEGIN SELECT RAISE(ABORT, 'interrupted'); END"
  )
  expect((await send('DELETE', session)).status).toBe(500)
  await reopen()
  expect(usage()).toBe(file.bytes.length)
  const holderId = randomBytes(32).toString('hex')
  expect(
    await (await send('POST', 'holds', { holds: [{ holderId, chunkHashes: [file.hash] }] })).json()
  ).toEqual({ missing: [holderId] })
  expect((await send('DELETE', session)).status).toBe(204)
  expect((await send('DELETE', session)).status).toBe(404)
  expect(refs()).toEqual([])
  expect(usage()).toBe(0)
  expect((await send('GET', 'chunks/' + file.hash)).status).toBe(404)
})
