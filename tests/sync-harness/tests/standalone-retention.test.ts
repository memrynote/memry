import { deepStrictEqual } from 'node:assert'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import sodium from 'libsodium-wrappers-sumo'
import { expect, it, vi } from 'vitest'
import { UploadInitResponseSchema } from '@memry/contracts/blob-api'
import { encodeSignaturePayload } from '../../../apps/sync-server/src/lib/cbor'
import {
  generateAttachmentChunkKey,
  generateCrdtSnapshotKey,
  generateItemBlobKey
} from '../../../apps/sync-server/src/services/blob'
import { openObjectStore } from '../../../apps/sync-server/src/standalone/objects'
import { decryptCrdtPacked, encryptCrdtPacked } from '../src/crypto'
import { readPrivateIdentity } from '../src/private-protocol'
import { createRecoveryKey, recoverVaultKey } from '../src/private-recovery'
import { SimulatedDevice } from '../src/simulated-device'
import type { DeviceIdentity } from '../src/types'
import { clock, epoch, fixture, result } from './private-proxy'
import { boot, start, type Installation } from './standalone-host'

const day = 86_400

async function setup(resources: AsyncDisposableStack) {
  const host = await fixture(resources)
  const { driver, credential, origin } = host
  const { key, phrase } = createRecoveryKey()
  async function enroll(first = false) {
    const login = await driver.exchangeOperatorCredential(credential())
    const session = first
      ? { ...(await driver.registerDevice(login)), vaultKey: recoverVaultKey(phrase, key) }
      : await driver.recoverDevice(login, phrase)
    if (first) await driver.configureKey(session.accessToken, key)
    return {
      ...session,
      userId: login.grant.userId,
      authPublicKeyBase64: login.devicePublicKey,
      signingPublicKey: Buffer.from(login.devicePublicKey, 'base64'),
      signingSecretKey: login.signingSecretKey
    }
  }
  const owner = await enroll(true)
  const peer = await enroll()
  function client(identity: DeviceIdentity, vault = 'left') {
    const send: typeof fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, origin)
      const headers = new Headers(init?.headers)
      headers.set('Authorization', 'Bearer ' + identity.accessToken)
      headers.set('X-Memry-Vault-Id', vault)
      return fetch(origin + url.pathname + url.search, {
        ...init,
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000)
      })
    }
    const device = new SimulatedDevice(identity, send)
    for (const signer of [owner, peer])
      device.registerPeerDevice(signer.deviceId, signer.signingPublicKey)
    async function request(
      path: string,
      body?: unknown,
      method = body ? 'POST' : 'GET',
      status = 200
    ) {
      const response = await send(path, {
        method,
        headers: {
          'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'
        },
        body: Buffer.isBuffer(body) ? Uint8Array.from(body) : JSON.stringify(body)
      })
      expect(response.status, path).toBe(status)
      return response
    }
    async function json(path: string, body?: unknown, method?: string): Promise<unknown> {
      return (await request(path, body, method)).json()
    }
    async function usage() {
      const data = await json('/sync/storage')
      if (!data || typeof data !== 'object' || !('used' in data) || typeof data.used !== 'number')
        throw new Error('Missing usage')
      return data.used
    }
    return { device, request, json, usage }
  }
  async function launch(offset: number, injection = '') {
    const server = await start(host.volume, {
      MEMRY_SYNC_ORIGIN: origin,
      NODE_OPTIONS: clock(offset) + injection
    })
    host.proxy.forwardTo(server.port)
    return server
  }
  return { ...host, owner, peer, client, enroll, launch }
}

type Client = ReturnType<Awaited<ReturnType<typeof setup>>['client']>

function seal(value: Uint8Array, key: Uint8Array) {
  const nonce = randomBytes(24)
  const bytes = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(value, null, null, nonce, key)
  return { bytes: Buffer.from(bytes), nonce }
}

function open(bytes: Buffer, nonce: Buffer, key: Uint8Array) {
  return Buffer.from(
    sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, bytes, null, nonce, key)
  )
}

async function publish(writer: Client, status = 200) {
  const { identity } = writer.device
  const plaintext = randomBytes(1300)
  const key = randomBytes(32)
  const data = seal(plaintext, key)
  const bytes = Buffer.concat([data.nonce, data.bytes])
  const hash = createHash('sha256').update(bytes).digest('hex')
  const attachmentId = crypto.randomUUID()
  const base = '/sync/attachments/'
  async function upload(id = crypto.randomUUID()) {
    const init = await writer.request(
      base + 'upload/initiate',
      {
        attachmentId: id,
        filename: 'attachment',
        totalSize: plaintext.length,
        encryptedSize: bytes.length,
        chunkCount: 1,
        chunkHashes: [hash]
      },
      'POST',
      201
    )
    const session = base + 'upload/' + UploadInitResponseSchema.parse(await init.json()).sessionId
    await writer.request(session + '/chunk/0', bytes, 'PUT')
    return session
  }
  const session = await upload(attachmentId)
  const manifest = seal(Buffer.from(hash), key)
  const wrapped = seal(key, identity.vaultKey)
  const signed = {
    encryptedManifest: manifest.bytes.toString('base64'),
    manifestNonce: manifest.nonce.toString('base64'),
    encryptedFileKey: wrapped.bytes.toString('base64'),
    keyNonce: wrapped.nonce.toString('base64')
  }
  const signature = sodium.crypto_sign_detached(
    encodeSignaturePayload(signed, 'ATTACHMENT_MANIFEST'),
    identity.signingSecretKey
  )
  const envelope = {
    ...signed,
    signerDeviceId: identity.deviceId,
    manifestSignature: Buffer.from(signature).toString('base64')
  }
  await writer.request(session + '/complete', envelope, 'POST', status)
  async function read(reader: Client) {
    const actual = await reader.json(base + attachmentId + '/manifest')
    deepStrictEqual(actual, envelope)
    const fileKey = open(
      Buffer.from(actual.encryptedFileKey, 'base64'),
      Buffer.from(actual.keyNonce, 'base64'),
      reader.device.identity.vaultKey
    )
    const chunk = open(
      Buffer.from(actual.encryptedManifest, 'base64'),
      Buffer.from(actual.manifestNonce, 'base64'),
      fileKey
    )
    const response = await reader.request(base + 'chunks/' + chunk.toString())
    const body = Buffer.from(await response.arrayBuffer())
    expect(open(body.subarray(24), body.subarray(0, 24), fileKey).equals(plaintext)).toBe(true)
  }
  return { upload, read, hash, size: bytes.length }
}

function objects(volume: Installation) {
  return readdirSync(join(volume.dir, 'objects')).filter((name) => name.startsWith('v1-'))
}

// #8583: kill the scheduled pass after the session DELETE but before its refund commits.
it('restarts interrupted expiry without a second refund or a lost shared chunk', async () => {
  await using resources = new AsyncDisposableStack()
  const { client, owner, peer, driver, volume, origin, restart, stop, proxy } =
    await setup(resources)
  const writer = client(owner)
  const file = await publish(writer)
  const charged = await writer.usage()
  await file.upload()
  const holderId = randomBytes(32).toString('hex')
  const chunkHashes = [file.hash]
  expect(
    await writer.json('/sync/attachments/holds', { holds: [{ holderId, chunkHashes }] })
  ).toEqual({ missing: [] })
  await restart(day)
  Object.assign(owner, await driver.refresh(owner.refreshToken))
  expect(await writer.usage()).toBe(charged + file.size)
  await stop()
  const interrupt = `
    import { StatementSync } from 'node:sqlite'
    const run = StatementSync.prototype.run
    StatementSync.prototype.run = function (...args) {
      const result = run.apply(this, args)
      if (result.changes && /DELETE FROM upload_sessions/i.test(this.sourceSQL)) process.kill(process.pid, 'SIGKILL')
      return result
    }`
  const options = { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: clock(day + 301) }
  const crash = spawnSync(process.execPath, [volume.entry], {
    cwd: volume.dir,
    timeout: 5000,
    env: {
      ...options,
      MEMRY_SYNC_DATA_DIR: volume.dir,
      NODE_OPTIONS: options.NODE_OPTIONS + preload(interrupt)
    }
  })
  expect(crash.error).toBeUndefined()
  expect(crash.signal).toBe('SIGKILL')
  {
    using db = new DatabaseSync(volume.file)
    expect(db.prepare('SELECT ref_count FROM blob_chunks').get()?.ref_count).toBe(2)
    expect(db.prepare('SELECT storage_used FROM users').get()?.storage_used).toBe(
      charged + file.size
    )
  }
  const recovered = await start(volume, options)
  proxy.forwardTo(recovered.port)
  expect(await writer.usage()).toBe(charged)
  Object.assign(peer, await driver.refresh(peer.refreshToken))
  await file.read(client(peer))
  await recovered.stop()
  const repeated = await start(volume, options)
  proxy.forwardTo(repeated.port)
  expect(await writer.usage()).toBe(charged)
  expect(await writer.json('/sync/attachments/dereference', { chunkHashes })).toEqual({
    dereferenced: 1
  })
  expect(await writer.usage()).toBe(charged)
  await file.read(client(peer))
  await writer.json('/sync/attachments/holds/release', { holderIds: [holderId] })
  expect(await writer.usage()).toBe(charged - file.size)
  await repeated.stop()
  await (await start(volume, options)).stop()
  expect(objects(volume)).toHaveLength(1)
  using db = new DatabaseSync(volume.file, { readOnly: true })
  for (const table of [
    'blob_chunks',
    'upload_sessions',
    'operator_credentials',
    'consumed_setup_tokens'
  ])
    expect(db.prepare(`SELECT 1 FROM ${table}`).get(), table).toBeUndefined()
})

it('allows same-owner pending edits after removal without deleting sibling data or reviving revoked sessions', async () => {
  await using resources = new AsyncDisposableStack()
  const { client, owner, peer, driver, restart, enroll } = await setup(resources)
  const sibling = client(owner, 'right')
  const writer = client(owner)
  const offline = client(peer)
  await sibling.device.push([await sibling.device.createItem('task', 'stay', { title: 'sibling' })])
  const charged = await sibling.usage()
  await writer.device.push([
    await writer.device.createItem('task', 'pending', { title: 'original' })
  ])
  await offline.device.pull()
  const edit = await offline.device.updateItem('pending', { title: 'offline' })
  const file = await publish(writer)
  await file.upload()
  const other = await enroll()
  await client(other).request('/auth/logout', {})
  expect(await result(driver.access(other.accessToken))).toBe('401 AUTH_INVALID_TOKEN')
  await file.read(writer)
  await writer.request('/sync/vaults/left', undefined, 'DELETE')
  await restart()
  expect(await writer.usage()).toBe(charged)
  expect(await writer.json('/sync/vaults')).toEqual({
    vaults: [expect.objectContaining({ vaultUuid: 'right' })]
  })
  expect((await offline.device.push([edit])).accepted).toEqual(['pending'])
  const fresh = client(owner)
  await fresh.device.pull()
  expect(fresh.device.getItem('pending')?.content.title).toBe('offline')
  await writer.request('/devices/' + peer.deviceId, undefined, 'DELETE')
  await restart()
  expect(await result(driver.refresh(peer.refreshToken))).toBe('403 AUTH_DEVICE_REVOKED')
  const remaining = client(owner, 'right')
  await remaining.device.pull()
  expect(remaining.device.getItem('stay')?.content.title).toBe('sibling')
})

function preload(code: string) {
  return ' --import=data:text/javascript,' + encodeURIComponent(code)
}

it('settles a renamed manifest before expiring its journaled reservation', async () => {
  await using resources = new AsyncDisposableStack()
  const { owner, peer, client, stop, volume, proxy, origin, driver } = await setup(resources)
  await stop()
  const fault = `import { StatementSync } from 'node:sqlite'
    const run = StatementSync.prototype.run
    StatementSync.prototype.run = function (...args) {
      if (/DELETE FROM upload_sessions/i.test(this.sourceSQL)) throw new Error('interrupted close')
      return run.apply(this, args)
    }`
  const host = await start(volume, {
    MEMRY_SYNC_ORIGIN: origin,
    NODE_OPTIONS: clock(0) + preload(fault)
  })
  proxy.forwardTo(host.port)
  const file = await publish(client(owner), 500)
  const charged = await client(owner).usage()
  await host.stop(true)
  const restarted = await start(volume, { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: clock(day + 1) })
  proxy.forwardTo(restarted.port)
  Object.assign(peer, await driver.refresh(peer.refreshToken))
  await file.read(client(peer))
  expect(await client(peer).usage()).toBe(charged)
  await restarted.stop()
})

it.each(['crash', 'disk failure'])(
  'finishes vault removal before serving old manifests after %s',
  async (fault) => {
    await using resources = new AsyncDisposableStack()
    const { owner, peer, client, stop, volume, proxy, origin } = await setup(resources)
    const writer = client(owner)
    const file = await publish(writer)
    await file.read(client(peer))
    await stop()
    const interrupt = `import fs from 'node:fs/promises'
    fs.unlink = async () => {
      if (${fault === 'crash'}) process.kill(process.pid, 'SIGKILL')
      throw new Error('disk failure')
    }`
    const deleting = await start(volume, {
      MEMRY_SYNC_ORIGIN: origin,
      NODE_OPTIONS: clock(0) + preload(interrupt)
    })
    proxy.forwardTo(deleting.port)
    const removal = writer.request('/sync/vaults/left', undefined, 'DELETE', 500)
    const outcome = await removal.then(
      () => 'pending',
      () => 'disconnected'
    )
    expect(outcome).toBe(fault === 'crash' ? 'disconnected' : 'pending')
    if (fault === 'disk failure') {
      await writer.request('/ready', undefined, 'GET', 503)
      await writer.request('/sync/vaults', undefined, 'GET', 503)
    }
    await deleting.stop(fault === 'crash')
    expect(objects(volume).length).toBeGreaterThan(1)
    const restarted = await start(volume, { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: clock(0) })
    proxy.forwardTo(restarted.port)
    expect(await writer.usage()).toBe(0)
    expect(await writer.json('/sync/vaults')).toEqual({ vaults: [] })
    expect(objects(volume)).toEqual([])
    await restarted.stop()
  }
)

it('protects in-flight publication, reaps a crashed record past the reader grace and drains on shutdown', async () => {
  await using resources = new AsyncDisposableStack()
  const { owner, peer, volume, origin, client, stop, proxy, driver } = await setup(resources)
  await stop()
  const writer = client(owner)
  const launch = async (afterRename: string) => {
    const code = `import fs from 'node:fs/promises'
      import { mock } from 'node:test'
      mock.timers.enable({ apis: ['Date', 'setInterval'], now: ${epoch * 1000} })
      const rename = fs.rename
      fs.rename = async (...args) => {
        await rename(...args)
        ${afterRename}
      }`
    const server = await start(volume, {
      MEMRY_SYNC_ORIGIN: origin,
      NODE_OPTIONS: preload(code).trim()
    })
    proxy.forwardTo(server.port)
    return server
  }
  const crashed = await launch("process.kill(process.pid, 'SIGKILL')")
  const lost = await writer.device.createItem('task', 'lost', {})
  await expect(writer.device.push([lost])).rejects.toThrow(/fetch failed/)
  await crashed.stop(true)
  expect(objects(volume)).toHaveLength(1)
  const active = await launch('mock.timers.tick(3601000)')
  expect(objects(volume)).toHaveLength(1)
  const live = await writer.device.createItem('task', 'live', { title: 'survives' })
  expect((await writer.device.push([live])).accepted).toEqual(['live'])
  await active.stop()
  expect(objects(volume)).toHaveLength(1)
  const restarted = await start(volume, { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: clock(3601) })
  proxy.forwardTo(restarted.port)
  Object.assign(peer, await driver.refresh(peer.refreshToken))
  const reader = client(peer)
  await reader.device.pull()
  expect(reader.device.getItem('live')?.content.title).toBe('survives')
  expect(reader.device.getItem('lost')).toBeUndefined()
  await restarted.stop()
})

function sealBody(owner: DeviceIdentity, id: string, text: string) {
  return Buffer.from(
    encryptCrdtPacked(Buffer.from(text), owner.vaultKey, id, owner.signingSecretKey)
  ).toString('base64')
}

it('checks only the aged page against indexed v39 rows and drains the remaining orphans', async () => {
  await using resources = new AsyncDisposableStack()
  const { owner, peer, client, stop, volume, proxy, origin, driver } = await setup(resources)
  const writer = client(owner)
  const file = await publish(writer)
  const ids = Array.from({ length: 40 }, (_, i) => `note-${i}`)
  const records = await Promise.all(
    ids.map((id) => writer.device.createItem('note', id, { title: id }))
  )
  records.push(await writer.device.createItem('folder_config', 'nested/folder', { title: 'kept' }))
  expect((await writer.device.push(records)).accepted).toHaveLength(records.length)
  const snapshots = ids.map((noteId) => ({ noteId, snapshot: sealBody(owner, noteId, 'kept') }))
  await writer.json('/sync/crdt/snapshot/batch', { snapshots })
  await stop()
  const live = new Set(objects(volume))
  expect(live.size).toBe(records.length + ids.length + 2)
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(epoch * 1000)
  try {
    using db = new DatabaseSync(volume.file, { readOnly: true })
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(39)
    await using store = await openObjectStore(join(volume.dir, 'objects'), 'open')
    for (let i = 0; i < 306; i++) {
      const hash = randomBytes(32).toString('hex')
      const keys = [
        generateItemBlobKey(owner.userId, 'note', ids[0], 'left', hash),
        generateCrdtSnapshotKey(owner.userId, ids[0], 'left', crypto.randomUUID()),
        generateAttachmentChunkKey(owner.userId, 'left', hash)
      ]
      await store.put(keys[i % 3], Uint8Array.from(randomBytes(16)))
    }
  } finally {
    vi.useRealTimers()
  }
  const plan = join(volume.root, 'plan')
  const explain = preload(`import { DatabaseSync } from 'node:sqlite'
    import { appendFileSync } from 'node:fs'
    const prepare = DatabaseSync.prototype.prepare
    DatabaseSync.prototype.prepare = function (sql) {
      const statement = prepare.call(this, sql)
      if (/json_each/i.test(sql) && /blob_key|r2_key/i.test(sql)) {
        const all = statement.all.bind(statement)
        statement.all = (...args) => {
          for (const row of prepare.call(this, 'EXPLAIN QUERY PLAN ' + sql).all(...args))
            appendFileSync(${JSON.stringify(plan)}, row.detail + '\\n')
          return all(...args)
        }
      }
      return statement
    }`)
  const options = { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: clock(3601) }
  const first = await start(volume, { ...options, NODE_OPTIONS: options.NODE_OPTIONS + explain })
  await first.stop()
  const remaining = objects(volume).length - live.size
  expect(remaining).toBeGreaterThanOrEqual(6)
  expect(remaining).toBeLessThanOrEqual(6 + live.size)
  const details = readFileSync(plan, 'utf8')
  expect(details).not.toMatch(/SCAN (sync_items|crdt_snapshots|blob_chunks)|TEMP B-TREE/)
  for (const [table, key] of [
    ['sync_items', 'item_id'],
    ['crdt_snapshots', 'note_id'],
    ['blob_chunks', 'r2_key']
  ])
    expect(details).toMatch(new RegExp(`SEARCH ${table} .*${key}=`))
  const second = await start(volume, options)
  proxy.forwardTo(second.port)
  expect(new Set(objects(volume))).toEqual(live)
  Object.assign(peer, await driver.refresh(peer.refreshToken))
  const reader = client(peer)
  await file.read(reader)
  await reader.device.pull()
  expect(reader.device.getItem('nested/folder')?.content.title).toBe('kept')
  const batch = await reader.json('/sync/crdt/snapshots/batch', { noteIds: ids })
  expect(batch).toMatchObject({
    snapshots: Object.fromEntries(snapshots.map(({ noteId, snapshot }) => [noteId, { snapshot }]))
  })
  await second.stop()
})

function interruptPurge(table: 'crdt_sequence_floors' | 'crdt_update_receipts') {
  return preload(`import { StatementSync } from 'node:sqlite'
    const run = StatementSync.prototype.run
    StatementSync.prototype.run = function (...args) {
      const result = run.apply(this, args)
      if (/INSERT INTO ${table}/i.test(this.sourceSQL)) throw new Error('interrupted purge')
      return result
    }`)
}

it.each(['fresh', 'newer'])(
  'never restores deleted journal text past the five-vault purge budget (%s clock)',
  async (clockKind) => {
    await using resources = new AsyncDisposableStack()
    const { owner, peer, client, stop, volume, launch } = await setup(resources)
    await stop()
    const noteId = 'j2026-08-03'
    const date = noteId.slice(1)
    const old = sealBody(owner, noteId, 'deleted')
    const next = sealBody(owner, noteId, 'replacement')
    const send = (writer: Client, data: string) =>
      writer.json('/sync/crdt/updates', { noteId, updates: [data] })
    const original = client(owner, 'vault6')
    const broken = await launch(
      0,
      interruptPurge(clockKind === 'fresh' ? 'crdt_sequence_floors' : 'crdt_update_receipts')
    )
    for (let i = 1; i <= 6; i++) {
      const writer = i === 6 ? original : client(owner, `vault${i}`)
      expect(
        (await writer.device.push([await writer.device.createItem('journal', noteId, { date })]))
          .accepted
      ).toEqual([noteId])
      expect(await send(writer, old)).toEqual({ sequences: [1] })
      const deletion = await writer.device.deleteItem(noteId)
      deletion.deletedAt = epoch * 1000
      expect((await writer.device.push([deletion])).accepted).toEqual([noteId])
    }
    await broken.stop()
    const first = await launch(1)
    const writer = clockKind === 'fresh' ? client(owner, 'vault6') : original
    const create = await writer.device.createItem('journal', noteId, { date })
    const before = await writer.usage()
    expect((await writer.device.push([create])).rejected).toEqual([
      { id: noteId, reason: clockKind === 'fresh' ? 'SYNC_REPLAY_DETECTED' : 'INTERNAL_ERROR' }
    ])
    expect(await writer.usage()).toBe(before)
    await first.stop()
    {
      using db = new DatabaseSync(volume.file, { readOnly: true })
      expect(
        db
          .prepare(`SELECT
      (SELECT COUNT(*) FROM crdt_sequence_floors) AS floors,
      (SELECT COUNT(*) FROM crdt_update_receipts) AS receipts,
      (SELECT vault_id FROM crdt_updates) AS pending`)
          .get()
      ).toEqual({ floors: 5, receipts: 5, pending: 'vault6' })
    }
    const second = await launch(2)
    expect((await writer.device.push([create])).accepted).toEqual([noteId])
    const usage = await writer.usage()
    expect(await send(writer, old)).toEqual({ sequences: [1] })
    expect(await writer.usage()).toBe(usage)
    expect(await send(writer, next)).toEqual({ sequences: [2] })
    await second.stop()
    const third = await launch(3)
    const reader = client(peer, 'vault6')
    await reader.device.pullBodies([noteId])
    expect(
      reader.device
        .getBodyParts(noteId)
        .map((part) =>
          Buffer.from(
            decryptCrdtPacked(
              Buffer.from(part, 'base64'),
              peer.vaultKey,
              noteId,
              owner.signingPublicKey
            )
          ).toString()
        )
    ).toEqual(['replacement'])
    expect(await reader.json(`/sync/crdt/updates?note_id=${noteId}&since=0`)).toMatchObject({
      floor: 1,
      updates: [{ sequenceNum: 2, data: next }]
    })
    await third.stop()
    using db = new DatabaseSync(volume.file, { readOnly: true })
    expect(
      db
        .prepare(
          'SELECT COUNT(*) AS n FROM crdt_sequence_floors WHERE floor = 1 AND purge_cursor > 0'
        )
        .get()?.n
    ).toBe(6)
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM crdt_update_receipts WHERE sequence_num = 1').get()?.n
    ).toBe(6)
  }
)

it.each(['note', 'journal'] as const)(
  'keeps a body-first %s across the timer without trusting a previous delete',
  async (type) => {
    await using resources = new AsyncDisposableStack()
    const { owner, peer, client, stop, volume, launch, origin, proxy } = await setup(resources)
    await stop()
    const timer = preload(`import { mock } from 'node:test'
    import { Server } from 'node:http'
    mock.timers.enable({ apis: ['Date', 'setInterval'], now: ${epoch * 1000} })
    const emit = Server.prototype.emit
    Server.prototype.emit = function(event, request, ...args) {
      if (event === 'request' && request.url === '/health') mock.timers.tick(60000)
      return emit.call(this, event, request, ...args)
    }`)
    const host = await start(volume, { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: timer.trim() })
    proxy.forwardTo(host.port)
    const writer = client(owner)
    const noteId = type === 'note' ? 'body-first' : 'j2026-08-04'
    const create = () => writer.device.createItem(type, noteId, {})
    const send = (...updates: string[]) => writer.json('/sync/crdt/updates', { noteId, updates })
    const remove = async (offset: number) => {
      const deletion = await writer.device.deleteItem(noteId)
      deletion.deletedAt = (epoch + offset) * 1000
      const { accepted, maxCursor } = await writer.device.push([deletion])
      expect(accepted).toEqual([noteId])
      return maxCursor
    }
    const first = sealBody(owner, noteId, 'one')
    const second = sealBody(owner, noteId, 'two')
    const third = sealBody(owner, noteId, 'three')
    expect((await writer.device.push([await create()])).accepted).toEqual([noteId])
    expect(await send(first)).toEqual({ sequences: [1] })
    const firstDelete = await remove(0)
    expect(await send(first, second)).toEqual({ sequences: [1, 2] })
    await writer.request('/health')
    expect(await writer.usage()).toBe(Buffer.byteLength(second, 'base64'))
    await host.stop()
    const restarted = await launch(61)
    expect((await writer.device.push([await create()])).accepted).toEqual([noteId])
    const reader = client(peer)
    await reader.device.pullBodies([noteId])
    expect(reader.device.getBodyParts(noteId)).toEqual([second])
    await restarted.stop()
    const broken = await launch(61, interruptPurge('crdt_update_receipts'))
    const secondDelete = await remove(61)
    expect(secondDelete).toBeGreaterThan(firstDelete)
    expect(await send(first, second)).toEqual({ sequences: [1, 2] })
    const mixed = { noteId, updates: [first, second, third] }
    await writer.request('/sync/crdt/updates', mixed, 'POST', 500)
    const replacement = await create()
    expect((await writer.device.push([replacement])).rejected).toEqual([
      { id: noteId, reason: 'INTERNAL_ERROR' }
    ])
    await broken.stop()
    {
      using db = new DatabaseSync(volume.file, { readOnly: true })
      expect(db.prepare('SELECT floor, purge_cursor FROM crdt_sequence_floors').get()).toEqual({
        floor: 1,
        purge_cursor: firstDelete
      })
    }
    const recovered = await launch(62)
    expect(await writer.usage()).toBe(0)
    expect(await send(first, second)).toEqual({ sequences: [1, 2] })
    expect(await writer.usage()).toBe(0)
    expect(await send(third)).toEqual({ sequences: [3] })
    expect((await writer.device.push([replacement])).accepted).toEqual([noteId])
    const fresh = client(peer)
    await fresh.device.pullBodies([noteId])
    expect(fresh.device.getBodyParts(noteId)).toEqual([third])
    await recovered.stop()
    using db = new DatabaseSync(volume.file, { readOnly: true })
    expect(db.prepare('SELECT floor, purge_cursor FROM crdt_sequence_floors').get()).toEqual({
      floor: 2,
      purge_cursor: secondDelete
    })
  }
)

it('repairs a missed body purge, preserves the delete clock, exact retry receipt and live journal', async () => {
  await using resources = new AsyncDisposableStack()
  const { owner, peer, client, stop, volume, launch } = await setup(resources)
  await stop()
  const host = await launch(0, interruptPurge('crdt_sequence_floors'))
  const writer = client(owner)
  const offline = client(peer)
  const note = 'retired'
  const journal = 'j2026-08-03'
  const update = (noteId: string, data: string) =>
    writer.json('/sync/crdt/updates', { noteId, updates: [data] })
  const old = sealBody(owner, note, 'gone')
  const kept = sealBody(owner, journal, 'live')
  const first = await writer.device.createItem('note', note, { title: 'before' })
  const other = await writer.device.createItem('journal', journal, { date: journal.slice(1) })
  expect((await writer.device.push([first, other])).accepted).toEqual([note, journal])
  expect(await update(note, old)).toEqual({ sequences: [1] })
  await writer.json('/sync/crdt/snapshot', { noteId: journal, snapshot: kept })
  await offline.device.pull()
  const pending = await offline.device.updateItem(note, { title: 'concurrent' })
  const deletion = await writer.device.deleteItem(note)
  deletion.deletedAt = epoch * 1000
  expect((await writer.device.push([deletion])).accepted).toEqual([note])
  await host.stop()
  {
    using db = new DatabaseSync(volume.file, { readOnly: true })
    expect(db.prepare('SELECT COUNT(*) AS n FROM crdt_updates').get()?.n).toBe(1)
  }
  const before = await launch(0)
  expect(await writer.json(`/sync/crdt/updates?note_id=${note}&since=0`)).toMatchObject({
    floor: 1,
    updates: []
  })
  const charged = await writer.usage()
  await before.stop()
  const after = await launch(1)
  expect(await writer.usage()).toBeLessThan(charged)
  expect((await offline.device.push([pending])).rejected).toEqual([
    { id: note, reason: 'SYNC_DELETE_WINS' }
  ])
  const reader = client(peer)
  await reader.device.pullBodies([journal])
  const [packed] = reader.device.getBodyParts(journal)
  expect(
    Buffer.from(
      decryptCrdtPacked(
        Buffer.from(packed, 'base64'),
        peer.vaultKey,
        journal,
        owner.signingPublicKey
      )
    ).toString()
  ).toBe('live')
  expect(
    (await writer.device.push([await writer.device.createItem('note', note, { title: 'new' })]))
      .accepted
  ).toEqual([note])
  const usage = await writer.usage()
  expect(await update(note, old)).toEqual({ sequences: [1] })
  expect(await writer.usage()).toBe(usage)
  const next = sealBody(owner, note, 'replacement')
  expect(await update(note, next)).toEqual({ sequences: [2] })
  await reader.device.pullBodies([note])
  expect(reader.device.getBodyParts(note)).toEqual([next])
  await after.stop()
})

it('requires an offline operator and exact terminal confirmation, then retires the volume permanently', async () => {
  await using resources = new AsyncDisposableStack()
  const { owner, client, volume, origin, stop } = await setup(resources)
  const { instanceId } = await readPrivateIdentity(origin)
  const writer = client(owner)
  await writer.device.push([await writer.device.createItem('note', 'live', {})])
  await writer.request('/auth/account', undefined, 'DELETE', 404)
  const confirm = `DELETE ${instanceId}`
  async function remove(answer: string, tty = true, options = '') {
    const args =
      process.platform === 'darwin'
        ? ['-q', '/dev/null', 'bin/memry-sync', 'remove-owner']
        : ['-qec', 'bin/memry-sync remove-owner', '/dev/null']
    // macOS script rejects a Node socket as stdin. Give it a pipe and answer only after the prompt.
    const pipe = ` { IFS= read -r reply && printf '%s\\n' "$reply"; } | script "$@"`
    const child = spawn(
      tty ? 'sh' : 'bin/memry-sync',
      tty ? ['-c', pipe, 'terminal', ...args] : ['remove-owner'],
      {
        cwd: volume.root,
        env: {
          PATH: process.env.PATH,
          MEMRY_SYNC_DATA_DIR: volume.dir,
          MEMRY_SYNC_ORIGIN: origin,
          NODE_OPTIONS: options
        },
        timeout: 10_000
      }
    )
    let output = ''
    let sent = false
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      output += data
      if (!sent && output.includes('to confirm:')) {
        sent = true
        child.stdin.end(answer + '\n')
      } else if (!sent && output.includes('Removal not complete')) child.stdin.end()
    })
    if (!tty) child.stdin.end(answer + '\n')
    const [status] = await once(child, 'close')
    expect(typeof status).toBe('number')
    return { status, sent }
  }
  expect(await remove(confirm)).toEqual({ status: 1, sent: false })
  await stop()
  expect(await remove(confirm, false)).toEqual({ status: 1, sent: false })
  expect(await remove('DELETE ' + crypto.randomUUID())).toEqual({ status: 1, sent: true })
  const service = await start(volume, { MEMRY_SYNC_ORIGIN: origin })
  expect(objects(volume)).toHaveLength(1)
  await service.stop()
  const fault = preload(
    `import { syncBuiltinESMExports } from 'node:module'; import fs from 'node:fs/promises'; fs.unlink = async () => { throw new Error('interrupted') }; syncBuiltinESMExports()`
  )
  expect(await remove(confirm, true, fault)).toEqual({ status: 1, sent: true })
  expect((await boot(volume, { MEMRY_SYNC_ORIGIN: origin })).ready).toBe(false)
  expect(await remove(confirm)).toEqual({ status: 0, sent: true })
  expect(readdirSync(volume.dir)).toEqual(['instance.json'])
  expect((await boot(volume, { MEMRY_SYNC_ORIGIN: origin })).ready).toBe(false)
  expect(readdirSync(volume.dir)).toEqual(['instance.json'])
})
