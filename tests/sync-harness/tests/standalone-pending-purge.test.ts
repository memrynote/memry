import { expect, it } from 'vitest'
import * as Y from 'yjs'
import { decryptCrdtPacked, encryptCrdtPacked } from '../src/crypto'
import { createRecoveryKey, recoverVaultKey } from '../src/private-recovery'
import { SimulatedDevice } from '../src/simulated-device'
import type { DeviceIdentity } from '../src/types'
import { clock, epoch, fixture } from './private-proxy'
import { start } from './standalone-host'

const note = 'empty-note'
const journal = 'j2026-08-03'
const ids = [note, journal]
const updates = '/sync/crdt/updates'
const batch = `${updates}/push-batch`
const snapshot = '/sync/crdt/snapshot'

function document(owner: DeviceIdentity, noteId: string, text: string) {
  const doc = new Y.Doc()
  doc.getText('body').insert(0, text)
  const data = encryptCrdtPacked(
    Y.encodeStateAsUpdate(doc),
    owner.vaultKey,
    noteId,
    owner.signingSecretKey
  )
  return { noteId, updates: [Buffer.from(data).toString('base64')] }
}

function client(origin: string, vault: string, identity: DeviceIdentity) {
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
  async function request(path: string, body?: unknown, status = 200): Promise<unknown> {
    const response = await send(path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    expect(response.status, path).toBe(status)
    return response.json()
  }
  const device = new SimulatedDevice(identity, send)
  const create = () =>
    Promise.all([device.createItem('note', note, {}), device.createItem('journal', journal, {})])
  return { device, request, create }
}

// #8583: a delete can commit without its floor, including for an empty note.
const interrupt = `import { StatementSync } from 'node:sqlite'
  const run = StatementSync.prototype.run
  StatementSync.prototype.run = function (...args) {
    const result = run.apply(this, args)
    if (/INSERT INTO crdt_sequence_floors/i.test(this.sourceSQL)) throw new Error('interrupted purge')
    return result
  }`
const timer = `import { mock } from 'node:test'
  import { Server } from 'node:http'
  mock.timers.enable({ apis: ['Date', 'setInterval'], now: ${(epoch + 1) * 1000} })
  const emit = Server.prototype.emit
  Server.prototype.emit = function(event, request, ...args) {
    if (event === 'request' && request.url === '/health') mock.timers.tick(60000)
    return emit.call(this, event, request, ...args)
  }`

it('never acknowledges replacement edits that the next five-vault pass would retire', async () => {
  await using resources = new AsyncDisposableStack()
  const { driver, credential, origin, volume, proxy, stop } = await fixture(resources)
  const { key, phrase } = createRecoveryKey()
  async function enroll(first = false): Promise<DeviceIdentity> {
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
  async function launch(options: string) {
    const host = await start(volume, { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: options })
    proxy.forwardTo(host.port)
    return host
  }
  const owner = await enroll(true)
  await stop()
  const old = document(owner, journal, 'deleted')
  const nextNote = document(owner, note, 'replacement')
  const nextJournal = document(owner, journal, 'replacement')
  const bytes =
    Buffer.byteLength(nextNote.updates[0], 'base64') +
    Buffer.byteLength(nextJournal.updates[0], 'base64')
  const writers = Array.from({ length: 6 }, (_, i) => client(origin, `vault${i + 1}`, owner))
  const [control, pending] = writers.slice(4)
  const broken = await launch(
    clock(0) + ' --import=data:text/javascript,' + encodeURIComponent(interrupt)
  )
  for (const writer of writers) {
    expect((await writer.device.push(await writer.create())).accepted).toEqual(ids)
    expect(await writer.request(updates, old)).toEqual({ sequences: [1] })
    const deletions = await Promise.all(ids.map((id) => writer.device.deleteItem(id)))
    for (const deletion of deletions) deletion.deletedAt = epoch * 1000
    expect((await writer.device.push(deletions)).accepted).toEqual(ids)
  }
  await broken.stop()

  const timed = await launch('--import=data:text/javascript,' + encodeURIComponent(timer))
  const { request } = pending
  const records = await pending.create()
  const noteBatch = { items: [nextNote] }
  const before = await request('/sync/storage')
  expect(before).toMatchObject({ breakdown: { crdt: Buffer.byteLength(old.updates[0], 'base64') } })
  expect(await request(updates, old)).toEqual({ sequences: [1] })
  expect(await request(batch, noteBatch, 500)).toMatchObject({ error: { code: 'INTERNAL_ERROR' } })
  expect(await request(updates, nextJournal, 500)).toMatchObject({
    error: { code: 'INTERNAL_ERROR' }
  })
  expect((await pending.device.push(records)).rejected).toEqual(
    ids.map((id) => ({ id, reason: 'INTERNAL_ERROR' }))
  )
  const mixed = { noteId: journal, updates: [...old.updates, ...nextJournal.updates] }
  const sibling = document(owner, 'sibling', 'live')
  await request(batch, { items: [sibling, mixed] }, 500)
  expect(await request(`${updates}?note_id=sibling&since=0`)).toMatchObject({ updates: [] })
  const snapshots = [nextNote, nextJournal].map((item) => ({
    noteId: item.noteId,
    snapshot: item.updates[0]
  }))
  expect(await request(snapshot, snapshots[0], 409)).toMatchObject({
    error: { code: 'CRDT_SNAPSHOT_NOT_COVERED' }
  })
  expect(await request(snapshot + '/batch', { snapshots })).toMatchObject({
    results: ids.map((noteId) => ({ noteId, accepted: false, reason: 'CRDT_SNAPSHOT_NOT_COVERED' }))
  })
  expect(await request('/sync/storage')).toEqual(before)

  async function replace(writer: typeof pending) {
    expect(await writer.request(batch, noteBatch)).toMatchObject({
      results: [{ noteId: note, accepted: true, sequences: [1] }]
    })
    expect(await writer.request(updates, nextJournal)).toEqual({ sequences: [2] })
  }
  await replace(control)
  await request('/health')
  expect(await request('/sync/storage')).toMatchObject({ used: bytes, breakdown: { crdt: bytes } })
  expect((await pending.device.push(records)).accepted).toEqual(ids)
  expect((await control.device.push(await control.create())).accepted).toEqual(ids)
  const baseline = await request('/sync/storage')
  if (
    !baseline ||
    typeof baseline !== 'object' ||
    !('used' in baseline) ||
    typeof baseline.used !== 'number'
  )
    throw new Error('Missing storage usage')
  await replace(pending)
  expect(await request(updates, mixed)).toEqual({ sequences: [1, 2] })
  await replace(pending)
  await request('/health')
  await timed.stop()

  const restarted = await launch(clock(122))
  const peer = await enroll()
  for (const vault of ['vault5', 'vault6']) {
    const reader = client(origin, vault, peer)
    reader.device.registerPeerDevice(owner.deviceId, owner.signingPublicKey)
    await reader.device.pull()
    await reader.device.pullBodies(ids)
    for (const [id, floor] of [
      [note, 0],
      [journal, 1]
    ] as const) {
      expect(reader.device.getItem(id)).toMatchObject({ id, operation: 'create' })
      expect(await reader.request(`${updates}?note_id=${id}&since=0`)).toMatchObject({
        floor,
        updates: [{ sequenceNum: floor + 1 }]
      })
      const doc = new Y.Doc()
      for (const part of reader.device.getBodyParts(id)) {
        Y.applyUpdate(
          doc,
          decryptCrdtPacked(Buffer.from(part, 'base64'), peer.vaultKey, id, owner.signingPublicKey)
        )
      }
      expect(doc.getText('body').toString()).toBe('replacement')
    }
  }
  expect(await request('/sync/storage')).toMatchObject({
    used: baseline.used + bytes,
    breakdown: { crdt: 2 * bytes }
  })
  await restarted.stop()
})
