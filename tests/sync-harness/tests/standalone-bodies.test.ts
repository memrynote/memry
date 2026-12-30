import { chmodSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  CrdtManifestResponseSchema,
  CrdtSnapshotBatchPullResponseSchema,
  CrdtSnapshotEntrySchema,
  NoteBodyChangeSchema,
  RecordChangesResponseSchema,
  RecordSyncManifestSchema
} from '@memry/contracts/sync-api'
import { expect, it } from 'vitest'
import * as Y from 'yjs'
import { issueTokens } from '../../../apps/sync-server/src/services/auth'
import { createStandaloneServer } from '../../../apps/sync-server/src/standalone'
import { localRateLimits } from '../../../apps/sync-server/src/standalone/limits'
import { openVolume } from '../../../apps/sync-server/src/standalone/volume'
import { CoreDevice } from '../src/core-device'
import { decryptCrdtPacked, deriveVaultKey, encryptCrdtPacked, initCrypto } from '../src/crypto'
import { SimulatedDevice } from '../src/simulated-device'
import { SimulatedServer } from '../src/simulated-server'
import { createTestDevice } from '../src/test-auth'
import type { DeviceIdentity } from '../src/types'
import {
  installation,
  listen,
  localClient,
  marker,
  origin,
  start,
  type Installation
} from './standalone-host'

const note = 'note-8580'
const journal = 'j2026-04-17'
const ids = [note, journal]
const bodyPage = RecordChangesResponseSchema.extend({ noteBodies: NoteBodyChangeSchema.array() })

async function devices(vaultKey: Uint8Array, worker?: SimulatedServer) {
  await using resources = new AsyncDisposableStack()
  const volume = worker ? undefined : installation()
  const local = volume && (await openVolume(volume.dir, origin, volume.migrations, resources))
  const fixture = local
    ? {
        getD1: async () => local.DB,
        async createAccessToken(user: string, device: string) {
          return (await issueTokens(local.DB, user, device, local.JWT_PRIVATE_KEY, local.identity))
            .accessToken
        }
      }
    : worker
  if (!fixture) throw new Error('Expected a server')
  const options = {
    userId: crypto.randomUUID(),
    vaultKey,
    account: local ? ('self-hosted' as const) : undefined
  }
  const a = await createTestDevice(fixture, options)
  const b = await createTestDevice(fixture, options)
  const fresh = await createTestDevice(fixture, options)
  return { a, b, fresh, volume }
}

async function setup(resources: AsyncDisposableStack, mode: 'Worker' | 'private' = 'private') {
  await initCrypto()
  const master = crypto.getRandomValues(new Uint8Array(32))
  const worker = mode === 'Worker' ? new SimulatedServer() : undefined
  if (worker) {
    resources.defer(() => worker.stop())
    await worker.start()
  }
  const { a, b, fresh, volume } = await devices(deriveVaultKey(master), worker)
  let host = volume && (await start(volume))
  const send: typeof fetch = (input, init) => {
    if (host) return host.send(input, init)
    if (worker) return worker.fetch(input, init)
    throw new Error('Server stopped')
  }
  const clients = [a, b, fresh].map((identity) => client(identity, send, [a, b]))
  return {
    master,
    worker,
    volume,
    clients,
    async restart() {
      if (!volume || !host) throw new Error('Expected a private volume')
      await host.stop(true)
      host = await start(volume)
    }
  }
}

function client(identity: DeviceIdentity, send: typeof fetch, writers: DeviceIdentity[]) {
  const device = new SimulatedDevice(identity, send)
  for (const writer of writers) device.registerPeerDevice(writer.deviceId, writer.signingPublicKey)
  async function request(path: string, body?: unknown, status = 200): Promise<unknown> {
    const response = await send('http://localhost/sync/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + identity.accessToken,
        'Content-Type': 'application/json',
        'X-Memry-Sync-Types': 'note,journal,task,note_body'
      },
      body: JSON.stringify(body)
    })
    expect(response.status, path).toBe(status)
    return response.json()
  }
  async function page(cursor: number, limit = 100) {
    return bodyPage.parse(await request(`changes?cursor=${cursor}&limit=${limit}`))
  }
  function seal(id: string, data: Uint8Array) {
    return Buffer.from(
      encryptCrdtPacked(data, identity.vaultKey, id, identity.signingSecretKey)
    ).toString('base64')
  }
  async function push(noteId: string, data: string, sequence: number) {
    const item = { noteId, updates: [data] }
    const sequences = [sequence]
    if (noteId === journal) {
      expect(await request('crdt/updates', item)).toEqual({ sequences })
    } else {
      expect(await request('crdt/updates/push-batch', { items: [item] })).toMatchObject({
        results: [{ noteId, accepted: true, sequences }]
      })
    }
  }
  async function merge(cursor: number, docs: Map<string, Y.Doc>) {
    const changes = await page(cursor)
    expect(changes.hasMore).toBe(false)
    for (const row of changes.noteBodies) {
      const signer = writers.find((writer) => writer.deviceId === row.signerDeviceId)
      const doc = docs.get(row.noteId)
      if (!signer || !doc) throw new Error('Unexpected signer or document')
      let data: string | undefined
      if (row.op === 'snapshot') {
        const snapshot = CrdtSnapshotEntrySchema.parse(await request(`crdt/snapshot/${row.noteId}`))
        expect(snapshot.revision).toBe(row.revision)
        data = snapshot.snapshot
      } else data = row.data
      if (!data) throw new Error('Expected an inline edit')
      Y.applyUpdate(
        doc,
        decryptCrdtPacked(
          Buffer.from(data, 'base64'),
          identity.vaultKey,
          row.noteId,
          signer.signingPublicKey
        )
      )
    }
    return changes
  }
  return { device, page, request, seal, push, merge }
}

type Client = ReturnType<typeof client>

async function createDocuments({ device }: Client) {
  const items = [
    await device.createItem('note', note, { title: marker }),
    await device.createItem('journal', journal, { date: journal.slice(1) })
  ]
  for (const item of items) item.content.clock = item.clock
  expect((await device.push(items)).accepted).toEqual(ids)
}

function document(text = '') {
  const doc = new Y.Doc()
  if (text) doc.getText('body').insert(0, text)
  return doc
}

function checkVolume(volume: Installation, key: Uint8Array, envelopes: string[]) {
  const files = readdirSync(volume.dir, { recursive: true, encoding: 'utf8' })
  const bytes = files
    .map((file) => join(volume.dir, file))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path))
  expect(files).toContain('sync.sqlite')
  expect(bytes.some((file) => file.includes(marker) || file.includes(Buffer.from(key)))).toBe(false)
  for (const data of envelopes)
    expect(bytes.some((file) => file.includes(Buffer.from(data, 'base64')))).toBe(true)
}

async function recoverBodies(target: Awaited<ReturnType<typeof setup>>, fresh: Client) {
  const docs = new Map(ids.map((id) => [id, document()]))
  if (!target.worker) {
    const { items } = await fresh.device.pull()
    await fresh.merge(0, docs)
    return { docs, records: items.map((item) => item.id) }
  }
  const core = new CoreDevice(target.worker, fresh.device.identity, target.master)
  try {
    await core.start()
    const interrupted = await core.bootstrap({
      killAt: { path: '/sync/crdt/snapshots/batch', n: 1 }
    })
    expect(interrupted.killed).toBe(true)
    expect(new Set((await core.oracleState()).owed)).toEqual(new Set(ids))
    const resumed = await core.bootstrap({ resume: true })
    expect(resumed.marks).toContainEqual(
      expect.objectContaining({ mark: 'firstSync', recordPackEntries: 0 })
    )
    const state = await core.oracleState()
    expect(state.owed).toEqual([])
    for (const [id, doc] of docs) Y.applyUpdate(doc, Buffer.from(state.bodyStates[id], 'hex'))
    return { docs, records: Object.keys(state.payloads) }
  } finally {
    await core.stop()
  }
}

// #8580: only the baseline carries the middle edit. The other writer is offline
// when it is encoded, then commits before it lands. Neither can replace the other.
for (const mode of ['Worker', 'private'] as const) {
  it.each(['AB', 'BA'])(
    `${mode} merges offline note and journal edits in %s order`,
    async (order) => {
      await using resources = new AsyncDisposableStack()
      const target = await setup(resources, mode)
      const [a, b, fresh] = target.clients
      await createDocuments(a)
      const envelopes: string[] = []
      for (const id of ids) {
        const update = a.seal(id, Y.encodeStateAsUpdate(document(`${id}:${marker}`)))
        envelopes.push(update)
        await a.push(id, update, 1)
      }
      const editors = []
      for (const writer of [a, b]) {
        const docs = new Map(ids.map((id) => [id, document()]))
        const page = await writer.merge(0, docs)
        expect(page.nextCursor).toBe(4)
        const edits = new Map<string, string>()
        for (const [id, doc] of docs) {
          const text = doc.getText('body')
          expect(text.toJSON() === `${id}:${marker}`).toBe(true)
          const before = Y.encodeStateVector(doc)
          if (writer === a) text.insert(0, 'left:')
          else text.insert(text.length, ':right')
          edits.set(id, writer.seal(id, Y.encodeStateAsUpdate(doc, before)))
        }
        editors.push({ writer, docs, edits })
      }
      const [first, second] = order === 'AB' ? editors : [editors[1], editors[0]]
      const snapshots = new Map<string, string>()
      for (const [id, edit] of first.edits) await first.writer.push(id, edit, 2)
      for (const [id, doc] of first.docs) {
        const text = doc.getText('body')
        text.insert(text.toJSON().indexOf(marker), 'snapshot:')
        snapshots.set(id, first.writer.seal(id, Y.encodeStateAsUpdate(doc)))
      }
      for (const [id, edit] of second.edits) await second.writer.push(id, edit, 3)
      expect(
        await first.writer.request('crdt/snapshot', {
          noteId: journal,
          snapshot: snapshots.get(journal)
        })
      ).toMatchObject({ sequenceNum: 0 })
      expect(
        await first.writer.request('crdt/snapshot/batch', {
          snapshots: [{ noteId: note, snapshot: snapshots.get(note), coversThrough: 6 }]
        })
      ).toMatchObject({ results: [{ noteId: note, accepted: true, sequenceNum: 0 }] })
      envelopes.push(...first.edits.values(), ...second.edits.values(), ...snapshots.values())
      for (const [id, doc] of first.docs) {
        const before = Y.encodeStateVector(doc)
        const text = doc.getText('body')
        text.insert(text.toJSON().indexOf(marker), 'tail:')
        const tail = first.writer.seal(id, Y.encodeStateAsUpdate(doc, before))
        envelopes.push(tail)
        await first.writer.push(id, tail, 4)
      }
      const records = RecordSyncManifestSchema.parse(await a.request('records/manifest'))
      const used = records.items.reduce((sum, item) => sum + item.size, 0)
      const storage = await a.request('storage')
      expect(storage).toMatchObject({
        used: envelopes.reduce((sum, data) => sum + Buffer.byteLength(data, 'base64'), used)
      })
      if (target.volume) {
        checkVolume(target.volume, a.device.identity.vaultKey, envelopes)
        await target.restart()
      }
      for (const [id, edit] of second.edits) await second.writer.push(id, edit, 3)
      expect(await a.request('storage')).toEqual(storage)
      const manifest = CrdtManifestResponseSchema.parse(await fresh.request('crdt/manifest'))
      expect(manifest.documents).toMatchObject(
        [journal, note].map((noteId) => ({
          noteId,
          floor: 0,
          snapshot: { sequenceNum: 0 },
          maxSequenceNum: 4
        }))
      )
      const verify = (doc: Y.Doc, id: string) => {
        expect(doc.getText('body').toJSON() === `left:${id}:snapshot:tail:${marker}:right`).toBe(
          true
        )
      }
      for (const { writer, docs } of editors) {
        const changes = await writer.merge(4, docs)
        expect(changes.items).toEqual([])
        expect(changes.noteBodies.map((row) => row.cursor)).toEqual([5, 6, 7, 8, 9, 10, 11, 12])
        for (const [id, doc] of docs) verify(doc, id)
      }
      const recovered = await recoverBodies(target, fresh)
      expect(new Set(recovered.records)).toEqual(new Set(ids))
      for (const [id, doc] of recovered.docs) verify(doc, id)
    },
    90_000
  )
}

// #8580: the record cursor is already durable when a required object disappears.
it('keeps an interrupted private body pull retryable at the same revision', async () => {
  await using resources = new AsyncDisposableStack()
  const target = await setup(resources)
  const {
    volume,
    clients: [a, , reader]
  } = target
  if (!volume) throw new Error('Expected a private volume')
  await createDocuments(a)
  const snapshots = ids.map((noteId) => ({
    noteId,
    snapshot: a.seal(noteId, Y.encodeStateAsUpdate(document(marker)))
  }))
  await a.request('crdt/snapshot/batch', { snapshots })
  const read = async () =>
    CrdtSnapshotBatchPullResponseSchema.parse(
      await reader.request('crdt/snapshots/batch', { noteIds: ids })
    )
  const before = await read()
  expect(before.snapshots[journal]?.snapshot === snapshots[1].snapshot).toBe(true)
  expect((await reader.device.pull()).applied).toBe(2)
  const dir = join(volume.dir, 'objects')
  const file = readdirSync(dir).find((name) =>
    readFileSync(join(dir, name)).includes(Buffer.from(snapshots[1].snapshot, 'base64'))
  )
  if (!file) throw new Error('Snapshot was not stored')
  const path = join(dir, file)
  const held = join(volume.root, 'held')
  renameSync(path, held)
  try {
    const partial = await read()
    expect(partial.truncated).toBe(true)
    expect(Object.keys(partial.snapshots)).toEqual([note])
    await expect(reader.device.pullBodies(ids)).rejects.toThrow('503')
    const { bodies } = reader.device.oracleState()
    expect(bodies[note]?.snapshotRevision).toBe(before.snapshots[note]?.revision)
    expect(bodies[journal]).toBeUndefined()
    await target.restart()
    expect(await reader.request(`crdt/snapshot/${journal}`, undefined, 503)).toMatchObject({
      error: { code: 'STORAGE_BLOB_NOT_FOUND' }
    })
  } finally {
    renameSync(held, path)
  }
  expect(await read()).toEqual(before)
  await reader.device.pullBodies([journal])
  expect(reader.device.oracleState().bodies[journal]?.snapshotRevision).toBe(
    before.snapshots[journal]?.revision
  )
  expect(reader.device.getBodyParts(journal)).toEqual([snapshots[1].snapshot])
})

it.each(['control', 'exact retry'])(
  'recovers only recreated private bodies after restart (%s)',
  async (timing) => {
    await using resources = new AsyncDisposableStack()
    const target = await setup(resources)
    const [a, , reader] = target.clients
    await createDocuments(a)
    const retired = ids.map((id) => a.seal(id, Y.encodeStateAsUpdate(document('deleted'))))
    for (const [index, id] of ids.entries()) await a.push(id, retired[index], 1)
    expect(
      (await a.device.push(await Promise.all(ids.map((id) => a.device.deleteItem(id))))).accepted
    ).toEqual(ids)
    await target.restart()
    expect(
      await a.request('crdt/snapshot', { noteId: journal, snapshot: retired[1] }, 409)
    ).toMatchObject({ error: { code: 'CRDT_SNAPSHOT_NOT_COVERED' } })
    const manifest = CrdtManifestResponseSchema.parse(await reader.request('crdt/manifest'))
    expect(manifest.documents).toEqual(
      [journal, note].map((noteId) => ({ noteId, floor: 1, snapshot: null, maxSequenceNum: 0 }))
    )
    await createDocuments(a)
    const storage = await a.request('storage')
    if (timing === 'exact retry') {
      for (const [index, id] of ids.entries()) await a.push(id, retired[index], 1)
    }
    expect(await a.request('storage')).toEqual(storage)
    for (const id of ids) {
      const data = a.seal(id, Y.encodeStateAsUpdate(document(`new:${id}`)))
      await a.push(id, data, 2)
      expect(await reader.request(`crdt/updates?note_id=${id}&since=0`)).toMatchObject({
        floor: 1,
        updates: [{ sequenceNum: 2, data }],
        hasMore: false
      })
    }
    const docs = new Map(ids.map((id) => [id, document()]))
    const page = await reader.merge(0, docs)
    expect(page.items.map((item) => item.id)).toEqual(ids)
    for (const [id, doc] of docs) expect(doc.getText('body').toJSON()).toBe(`new:${id}`)
  }
)

// Project the HTTP-acknowledged records and device state onto the #8573 v35 ledger.
function legacyVolume(volume: Installation) {
  const file = join(volume.root, 'v35.sqlite')
  {
    using db = new DatabaseSync(file)
    chmodSync(file, 0o600)
    const migrations = readdirSync(volume.migrations).filter(
      (entry) => entry.endsWith('.sql') && entry < '0035'
    )
    // oxlint-disable-next-line unicorn/no-array-sort -- ES2022 has no toSorted. This is a fresh list.
    for (const migration of migrations.sort()) {
      db.exec(readFileSync(join(volume.migrations, migration), 'utf8'))
    }
    db.prepare('ATTACH DATABASE ? AS source').run(volume.file)
    for (const table of [
      'users',
      'devices',
      'server_cursor_sequence',
      'sync_items',
      'device_sync_state'
    ]) {
      const columns = db
        .prepare(`PRAGMA main.table_info(${table})`)
        .all()
        .map((row) => row.name)
        .join(',')
      db.exec(`INSERT INTO main.${table} SELECT ${columns} FROM source.${table}`)
    }
    db.exec('PRAGMA application_id = 0x4d525359; PRAGMA user_version = 35')
  }
  renameSync(file, volume.file)
}

it.each(['split control', 'transaction'])(
  'reads one private HTTP page during commits 99 and 100 (%s)',
  async (mode) => {
    await initCrypto()
    const { a, b, volume } = await devices(crypto.getRandomValues(new Uint8Array(32)))
    if (!volume) throw new Error('Expected a private volume')
    {
      using db = new DatabaseSync(volume.file)
      db.exec('UPDATE server_cursor_sequence SET current_cursor = 97')
    }
    const host = await start(volume)
    const writer = new SimulatedDevice(a, host.send)
    const reader = client(b, host.send, [a])
    expect(await writer.push([await writer.createItem('task', 'seen', {})])).toMatchObject({
      accepted: ['seen'],
      maxCursor: 98
    })
    expect(await reader.page(0)).toMatchObject({
      items: [{ id: 'seen', serverCursor: 98 }],
      nextCursor: 98
    })
    expect(await reader.request('status')).toMatchObject({ pendingItems: 0 })
    await host.stop()
    legacyVolume(volume)

    await using resources = new AsyncDisposableStack()
    const local = await openVolume(volume.dir, origin, volume.migrations, resources)
    const batch = local.DB.batch.bind(local.DB)
    // Run the writes at the read's first yield. Only the split control yields
    // after reading records but before reading bodies.
    let interleave: (() => Promise<void>) | undefined
    local.DB.batch = async (statements: ReturnType<typeof local.DB.prepare>[]) => {
      const commit = interleave
      if (!commit) return batch(statements)
      interleave = undefined
      if (mode === 'split control') {
        const records = await batch(statements.slice(0, 1))
        await commit()
        return records.concat(await batch(statements.slice(1)))
      }
      const result = await batch(statements)
      await commit()
      return result
    }
    const server = await createStandaloneServer(origin, {
      ...local,
      consumeRateLimit: localRateLimits(local.DB)
    })
    resources.defer(() => server.shutdown())
    const send = localClient(await listen(server))
    const current = client(b, send, [a])
    const peer = client(a, send, [a])
    interleave = async () => {
      const item = await peer.device.createItem('note', note, {})
      expect(await peer.device.push([item])).toMatchObject({ accepted: [note], maxCursor: 99 })
      expect(await current.request('status')).toMatchObject({ pendingItems: 1 })
      const snapshot = peer.seal(note, Y.encodeStateAsUpdate(document('body')))
      await peer.request('crdt/snapshot', { noteId: note, snapshot })
    }
    const inFlight = await current.page(98, 1)
    expect(inFlight.items).toEqual([])
    const split = mode === 'split control'
    expect(inFlight.nextCursor).toBe(split ? 100 : 98)
    expect(inFlight.noteBodies.map((row) => row.cursor)).toEqual(split ? [100] : [])
    const next = await current.page(split ? 98 : inFlight.nextCursor, 1)
    expect(next).toMatchObject({
      items: [{ id: note, serverCursor: 99 }],
      noteBodies: [],
      nextCursor: 99,
      hasMore: true
    })
    expect(await current.page(next.nextCursor, 1)).toMatchObject({
      items: [],
      noteBodies: [{ op: 'snapshot', cursor: 100, noteId: note }],
      nextCursor: 100,
      hasMore: false
    })
  }
)
