import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { UploadInitResponseSchema } from '@memry/contracts/blob-api'
import {
  PushResponseSchema,
  RecordChangesResponseSchema,
  RecordPullResponseSchema,
  type PushItem
} from '@memry/contracts/sync-api'
import {
  parseSyncSocketFrame,
  SYNC_SOCKET_CLOSE,
  SYNC_SOCKET_PING,
  syncSocketAuthFrame
} from '@memry/contracts/sync-socket'
import sodium from 'libsodium-wrappers-sumo'
import { expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { encodeSignaturePayload } from '../../../apps/sync-server/src/lib/cbor'
import { createStandaloneServer } from '../../../apps/sync-server/src/standalone'
import { localRateLimits } from '../../../apps/sync-server/src/standalone/limits'
import { openVolume } from '../../../apps/sync-server/src/standalone/volume'
import { encryptCrdtPacked, encryptItemForPush } from '../src/crypto'
import { createRecoveryKey, recoverVaultKey } from '../src/private-recovery'
import { epoch, fixture } from './private-proxy'
import { listen } from './standalone-host'

async function enrolled(resources: AsyncDisposableStack) {
  const host = await fixture(resources)
  const { driver, credential } = host
  const first = await driver.exchangeOperatorCredential(credential())
  const owner = await driver.registerDevice(first)
  const { key, phrase } = createRecoveryKey()
  await driver.configureKey(owner.accessToken, key)
  const recover = async () => {
    const login = await driver.exchangeOperatorCredential(credential())
    return {
      ...(await driver.recoverDevice(login, phrase)),
      signingSecretKey: login.signingSecretKey
    }
  }
  return {
    ...host,
    recover,
    userId: first.grant.userId,
    phrase,
    vault: crypto.randomUUID(),
    owner: {
      ...owner,
      signingSecretKey: first.signingSecretKey,
      vaultKey: recoverVaultKey(phrase, key)
    }
  }
}

type Host = Awaited<ReturnType<typeof enrolled>>
type Device = Host['owner']
const pushPath = '/sync/records/push'

async function connect(
  resources: AsyncDisposableStack,
  host: Host,
  device: Device,
  vault = host.vault,
  items = true
) {
  const socket = new WebSocket(host.origin.replace('https:', 'wss:') + '/sync/ws', {
    headers: {
      Authorization: 'Bearer ' + device.accessToken,
      'X-App-Version': '1.0.0',
      'X-Memry-Vault-Id': vault,
      ...(items ? { 'X-Memry-Sync-Types': 'note,task,note_body', 'X-Memry-Socket-Items': '1' } : {})
    },
    handshakeTimeout: 5000
  })
  resources.defer(() => socket.terminate())
  const frames: ReturnType<typeof parseSyncSocketFrame>[] = []
  socket.on('message', (bytes) => {
    if (!Buffer.isBuffer(bytes)) throw new Error('Expected a text frame')
    frames.push(parseSyncSocketFrame(bytes.toString()))
  })
  const closed = new Promise<number>((resolve) => socket.once('close', resolve))
  await once(socket, 'open')
  // A pong fences preceding frames, including assertions that nothing arrived.
  async function drain() {
    socket.send(SYNC_SOCKET_PING)
    await expect.poll(() => frames.at(-1)?.kind).toBe('ignored')
    expect(frames.pop()).toEqual({ kind: 'ignored', type: 'pong' })
    return frames.splice(0)
  }
  return { socket, closed, drain, frames }
}

async function send(
  host: Host,
  token: string,
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST'
) {
  return fetch(host.origin + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      'X-Memry-Vault-Id': host.vault,
      'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'
    },
    ...(body === undefined
      ? {}
      : { body: Buffer.isBuffer(body) ? Uint8Array.from(body) : JSON.stringify(body) }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  })
}

async function request(host: Host, token: string, path: string, body?: unknown, status = 200) {
  const response = await send(host, token, path, body)
  expect(response.status, path).toBe(status)
  const data: unknown = await response.json()
  return data
}

function record(device: Device, size = 32) {
  return encryptItemForPush({
    id: crypto.randomUUID(),
    type: 'note',
    operation: 'create',
    content: Buffer.from(JSON.stringify({ title: randomBytes(size).toString('base64') })),
    vaultKey: device.vaultKey,
    signingSecretKey: device.signingSecretKey,
    signerDeviceId: device.deviceId,
    clock: { [device.deviceId]: 1 }
  }).pushItem
}

async function push(host: Host, device: Device, ...items: PushItem[]) {
  const response = await request(host, device.accessToken, pushPath, { items })
  const result = PushResponseSchema.parse(response)
  expect(result.accepted).toEqual(items.map((item) => item.id))
  return result.maxCursor
}

async function page(host: Host, device: Device, cursor: number, limit = 1) {
  return RecordChangesResponseSchema.parse(
    await request(host, device.accessToken, `/sync/records/changes?cursor=${cursor}&limit=${limit}`)
  )
}

// #8582: HTTP polling alone cannot prove either notification reached the initiator.
it('delivers the private scan and approval only to the inviting device over WSS', async () => {
  await using resources = new AsyncDisposableStack()
  const host = await enrolled(resources)
  const { driver, credential, owner, userId, phrase, vault } = host
  const listener = await connect(resources, host, owner)
  const bystander = await connect(resources, host, await host.recover())
  const invite = await driver.invite(owner.accessToken, userId)
  const joiner = await driver.exchangeOperatorCredential(credential())
  const scan = driver.scanProof(joiner, invite.payload, epoch)
  await request(host, joiner.grant.setupToken, '/auth/linking/scan', scan.body)
  const { sessionId } = invite
  expect(await listener.drain()).toEqual([
    { kind: 'linking_request', sessionId, newDeviceName: 'Joiner', newDevicePlatform: 'linux' }
  ])
  const approval = await driver.approval(owner.accessToken, invite, phrase, vault, scan.code)
  await request(host, owner.accessToken, '/auth/linking/approve', approval)
  expect(await listener.drain()).toEqual([{ kind: 'linking_approved', sessionId }])
  expect(await bystander.drain()).toEqual([])
  const peer = await driver.acceptLink(joiner, scan, await driver.complete(joiner, sessionId))
  expect(peer.vaults).toEqual([vault])
  await host.stop()
  expect(await listener.closed).toBe(1001)
}, 30_000)

it('sends only committed records and body cursors to peers in the same vault', async () => {
  await using resources = new AsyncDisposableStack()
  const host = await enrolled(resources)
  const { owner, vault } = host
  const peer = await host.recover()
  const sender = await connect(resources, host, owner)
  const reader = await connect(resources, host, peer)
  const legacy = await connect(resources, host, await host.recover(), vault, false)
  const other = await connect(resources, host, await host.recover(), crypto.randomUUID())
  const note = record(owner)
  expect(await push(host, owner, note)).toBe(1)
  const [event] = await reader.drain()
  if (event?.kind !== 'changes_available') throw new Error('Missing record wake')
  expect(event.cursor).toBe(1)
  expect(event.vaultId).toBe(vault)
  expect(event.committedAtMs).toBeGreaterThan(0)
  const pull = await request(host, peer.accessToken, '/sync/records/pull', { itemIds: [note.id] })
  expect(event.items?.map((row) => row.id)).toEqual([note.id])
  expect(isDeepStrictEqual(event.items, RecordPullResponseSchema.parse(pull).items)).toBe(true)
  const hint = { kind: 'changes_available', vaultId: vault, cursor: 1 }
  expect(await legacy.drain()).toEqual([hint])
  const update = encryptCrdtPacked(randomBytes(24), owner.vaultKey, note.id, owner.signingSecretKey)
  const body = { noteId: note.id, updates: [Buffer.from(update).toString('base64')] }
  await request(host, owner.accessToken, '/sync/crdt/updates', body)
  await request(host, owner.accessToken, '/sync/crdt/updates', body)
  expect(await request(host, owner.accessToken, pushPath, { items: [note] })).toMatchObject({
    accepted: []
  })
  expect(await push(host, owner, record(owner), record(owner, 64_000))).toBe(4)
  const wakes = [
    { kind: 'crdt_updated', vaultId: vault, noteId: note.id, cursor: 2 },
    { ...hint, cursor: 4 }
  ]
  expect(await reader.drain()).toEqual(wakes)
  expect(await legacy.drain()).toEqual(wakes)
  expect(await sender.drain()).toEqual([])
  expect(await other.drain()).toEqual([])
}, 30_000)

it('polls behind blocked upgrades and catches up in order after a dropped wake and a crash', async () => {
  await using resources = new AsyncDisposableStack()
  const host = await enrolled(resources)
  const { owner, proxy } = host
  const peer = await host.recover()
  const first = record(owner)
  const lost = record(owner)
  const offline = record(owner)
  proxy.blockUpgrades(true)
  await expect(connect(resources, host, peer)).rejects.toThrow('Unexpected server response: 502')
  await push(host, owner, first)
  const polled = await page(host, peer, 0)
  expect(polled.items.map((item) => item.id)).toEqual([first.id])
  proxy.blockUpgrades(false)
  const pause = proxy.pauseNextSocket()
  const interrupted = await connect(resources, host, peer)
  await push(host, owner, lost)
  const tunnel = await pause
  tunnel.drop()
  expect(await interrupted.closed).toBe(1006)
  expect(interrupted.frames).toEqual([])
  const beforeCrash = await connect(resources, host, peer)
  await host.restart()
  expect(await beforeCrash.closed).toBe(1006)
  await push(host, owner, offline)
  const reader = await connect(resources, host, peer)
  const retry = await request(host, owner.accessToken, pushPath, { items: [lost] })
  expect(retry).toMatchObject({
    accepted: [],
    rejected: [{ id: lost.id, reason: 'SYNC_REPLAY_DETECTED' }]
  })
  const second = await page(host, peer, polled.nextCursor)
  const third = await page(host, peer, second.nextCursor)
  expect([second, third].map((p) => [p.nextCursor, p.items.map((item) => item.id)])).toEqual([
    [2, [lost.id]],
    [3, [offline.id]]
  ])
  expect((await page(host, peer, third.nextCursor)).items).toEqual([])
  expect(await push(host, owner, record(owner))).toBe(4)
  expect(await reader.drain()).toMatchObject([{ kind: 'changes_available', cursor: 4 }])
}, 30_000)

it('replaces the old connection and expires only the peer that did not renew in place', async () => {
  await using resources = new AsyncDisposableStack()
  const host = await enrolled(resources)
  const peer = await host.recover()
  await host.restart(898)
  const first = await connect(resources, host, peer)
  const live = await connect(resources, host, peer)
  expect(await first.closed).toBe(SYNC_SOCKET_CLOSE.replaced)
  const expiring = await connect(resources, host, host.owner)
  const renewed = await host.driver.refresh(peer.refreshToken)
  live.socket.send(syncSocketAuthFrame(renewed.accessToken))
  await expect.poll(() => live.frames[0]?.kind).toBe('auth_ok')
  expect(await expiring.closed).toBe(SYNC_SOCKET_CLOSE.tokenExpired)
  expect(await live.drain()).toEqual([{ kind: 'auth_ok', exp: epoch + 898 + 900 }])
}, 30_000)

it('drops a stalled tunnel without delaying the other reader or losing committed cursors', async () => {
  await using resources = new AsyncDisposableStack()
  const host = await enrolled(resources)
  const { owner, proxy } = host
  const healthy = await connect(resources, host, await host.recover())
  const peer = await host.recover()
  const pause = proxy.pauseNextSocket()
  const slow = await connect(resources, host, peer)
  const count = 160
  for (let i = 1; i <= count; i++) expect(await push(host, owner, record(owner, 40_000))).toBe(i)
  const frames = await healthy.drain()
  expect(
    frames.map((f) => f?.kind === 'changes_available' && f.items?.length === 1 && f.cursor)
  ).toEqual(Array.from({ length: count }, (_, i) => i + 1))
  const tunnel = await pause
  tunnel.resume()
  expect(await slow.closed).toBe(1006)
  expect(slow.frames.length).toBeLessThan(count)
  const reader = await connect(resources, host, peer)
  expect((await page(host, peer, 0, count)).items).toHaveLength(count)
  await push(host, owner, record(owner))
  expect(await reader.drain()).toMatchObject([{ kind: 'changes_available', cursor: count + 1 }])
}, 45_000)

async function attachment(host: Host) {
  const { owner } = host
  const bytes = randomBytes(2048)
  const hash = createHash('sha256').update(bytes).digest('hex')
  const attachmentId = crypto.randomUUID()
  const init = await request(
    host,
    owner.accessToken,
    '/sync/attachments/upload/initiate',
    {
      attachmentId,
      filename: 'attachment',
      totalSize: bytes.length - 40,
      encryptedSize: bytes.length,
      chunkCount: 1,
      chunkHashes: [hash]
    },
    201
  )
  const session = '/sync/attachments/upload/' + UploadInitResponseSchema.parse(init).sessionId
  const chunk = await send(host, owner.accessToken, session + '/chunk/0', bytes, 'PUT')
  expect(chunk.status).toBe(200)
  await chunk.body?.cancel()
  const fields = {
    encryptedManifest: randomBytes(160).toString('base64'),
    manifestNonce: randomBytes(24).toString('base64'),
    encryptedFileKey: randomBytes(48).toString('base64'),
    keyNonce: randomBytes(24).toString('base64')
  }
  const signature = sodium.crypto_sign_detached(
    encodeSignaturePayload(fields, 'ATTACHMENT_MANIFEST'),
    owner.signingSecretKey
  )
  await request(host, owner.accessToken, session + '/complete', {
    ...fields,
    signerDeviceId: owner.deviceId,
    manifestSignature: Buffer.from(signature).toString('base64')
  })
  return ['/sync/attachments/chunks/' + hash, `/sync/attachments/${attachmentId}/manifest`]
}

// #8582: a committed reply can be in flight at removal, but an admitted HTTP request
// waiting for another writer must authenticate only once it gets its turn.
it('retains a committed reply but fences a queued write, sockets and attachments at removal', async () => {
  await using resources = new AsyncDisposableStack()
  const host = await enrolled(resources)
  const { owner, proxy, volume, origin } = host
  const removed = await host.recover()
  const unaffected = await host.recover()
  const paths = await attachment(host)
  await host.stop()
  vi.useFakeTimers({ toFake: ['Date'], now: epoch * 1000 })
  resources.defer(() => {
    vi.useRealTimers()
  })
  const store = await openVolume(volume.dir, origin, volume.migrations, resources)
  const consume = localRateLimits(store.DB)
  const busy = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let holdWriter = false
  const server = await createStandaloneServer(origin, {
    ...store,
    async consumeRateLimit(key, window, cost) {
      const result = await consume(key, window, cost)
      if (holdWriter) {
        holdWriter = false
        busy.resolve()
        await release.promise
      }
      return result
    }
  })
  resources.defer(() => server.shutdown())
  resources.defer(release.resolve)
  proxy.forwardTo(await listen(server))
  const departing = await connect(resources, host, removed)
  const reader = await connect(resources, host, unaffected)
  const reads = ['/sync/records/changes?cursor=0', ...paths]
  async function access(device: Device, status: number) {
    for (const path of reads) {
      const res = await send(host, device.accessToken, path)
      expect(res.status).toBe(status)
      if (status === 200) {
        await res.arrayBuffer()
        continue
      }
      expect(await res.json()).toMatchObject({ error: { code: 'AUTH_DEVICE_REVOKED' } })
    }
  }
  await access(removed, 200)
  const committed = record(removed)
  const delayed = proxy.holdNextReply(pushPath)
  const reply = push(host, removed, committed)
  await delayed.arrived
  expect(await reader.drain()).toMatchObject([{ kind: 'changes_available', cursor: 1 }])
  holdWriter = true
  const next = record(owner)
  const active = push(host, owner, next)
  await busy.promise
  const received = new Promise<string | undefined>((resolve) => {
    server.once('request', (req) => req.once('end', () => resolve(req.url)))
  })
  const queuedItem = record(removed)
  const queued = request(host, removed.accessToken, pushPath, { items: [queuedItem] }, 403)
  expect(await received).toBe(pushPath)
  await setImmediate()
  expect((await page(host, unaffected, 0)).items.map((row) => row.id)).toEqual([committed.id])
  const removal = await send(
    host,
    owner.accessToken,
    '/devices/' + removed.deviceId,
    undefined,
    'DELETE'
  )
  expect(await removal.json()).toEqual({ success: true })
  expect(await departing.closed).toBe(SYNC_SOCKET_CLOSE.deviceRevoked)
  delayed.resume()
  release.resolve()
  expect(await reply).toBe(1)
  expect(await active).toBe(2)
  expect(await queued).toMatchObject({ error: { code: 'AUTH_DEVICE_REVOKED' } })
  await access(removed, 403)
  expect(
    await request(host, removed.accessToken, pushPath, { items: [queuedItem] }, 403)
  ).toMatchObject({ error: { code: 'AUTH_DEVICE_REVOKED' } })
  await expect(connect(resources, host, removed)).rejects.toThrow('Unexpected server response: 403')
  await access(unaffected, 200)
  const last = record(owner)
  expect(await push(host, owner, last)).toBe(3)
  expect(await reader.drain()).toMatchObject([{ cursor: 2 }, { cursor: 3 }])
  expect(departing.frames).toMatchObject([{ kind: 'error', code: 'AUTH_DEVICE_REVOKED' }])
  expect((await page(host, unaffected, 0, 10)).items.map((item) => item.id)).toEqual([
    committed.id,
    next.id,
    last.id
  ])
  const reconnected = await connect(resources, host, unaffected)
  await push(host, owner, record(owner))
  expect(await reconnected.drain()).toMatchObject([{ cursor: 4 }])
}, 30_000)
