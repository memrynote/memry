import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { SimulatedServer } from '../src/simulated-server.js'
import { SimulatedDevice } from '../src/simulated-device.js'
import { createTestDevice } from '../src/test-auth.js'
import * as Y from 'yjs'
import {
  decryptCrdtPacked,
  encryptCrdtPacked,
  generateVaultKey,
  initCrypto
} from '../src/crypto.js'
import { issueTokens } from '../../../apps/sync-server/src/services/auth'
import { openVolume } from '../../../apps/sync-server/src/standalone/volume'
import { installation, origin, start, type Installation } from './standalone-host'

// #2409: the real Worker on Miniflare D1. A device deletes a journal day and a
// tag, then re-creates both inside retention. The re-create is seeded from the
// tombstone clock, so the server accepts it through the ordinary §5.8 rule (no
// purged-marker allowance: nothing is purged yet) and the peer converges on it.

const server = new SimulatedServer()

async function identities(volume?: Installation) {
  const userId = crypto.randomUUID()
  const vaultKey = generateVaultKey()
  await using resources = new AsyncDisposableStack()
  const local = volume && (await openVolume(volume.dir, origin, volume.migrations, resources))
  const fixture = local
    ? {
        getD1: async () => local.DB,
        async createAccessToken(owner: string, device: string) {
          return (await issueTokens(local.DB, owner, device, local.JWT_PRIVATE_KEY, local.identity))
            .accessToken
        }
      }
    : server
  const opts = { userId, vaultKey, account: local ? ('self-hosted' as const) : undefined }
  return {
    identityA: await createTestDevice(fixture, { ...opts, deviceName: 'device-a' }),
    identityB: await createTestDevice(fixture, { ...opts, deviceName: 'device-b' })
  }
}

async function createPair() {
  const { identityA, identityB } = await identities()
  const fetchFn = (input: RequestInfo | URL, init?: RequestInit) => server.fetch(input, init)
  const deviceA = new SimulatedDevice(identityA, fetchFn)
  const deviceB = new SimulatedDevice(identityB, fetchFn)
  deviceA.registerPeerDevice(identityB.deviceId, identityB.signingPublicKey)
  deviceB.registerPeerDevice(identityA.deviceId, identityA.signingPublicKey)
  return { deviceA, deviceB, tokenA: identityA.accessToken }
}

const postBody = (token: string, path: string, body: unknown) =>
  server.fetch(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  })

describe('Sync Harness — re-create after delete (#2409)', () => {
  beforeAll(async () => {
    await initCrypto()
    await server.start()
  })

  afterAll(async () => {
    await server.stop()
  })

  beforeEach(async () => {
    await server.truncateTables()
  })

  it('a journal day and a tag re-created inside retention reach the other device', async () => {
    const { deviceA, deviceB } = await createPair()
    const journal = await deviceA.createItem('journal', 'j2026-04-16', { date: '2026-04-16' })
    const tag = await deviceA.createItem('tag_definition', 'work', { name: 'work', color: 'red' })
    expect((await deviceA.push([journal, tag])).accepted).toEqual(['j2026-04-16', 'work'])
    await deviceB.pull()

    const deletes = [await deviceA.deleteItem('j2026-04-16'), await deviceA.deleteItem('work')]
    expect((await deviceA.push(deletes)).accepted).toEqual(['j2026-04-16', 'work'])
    await deviceB.pull()
    expect(deviceB.getItem('j2026-04-16')).toBeUndefined()

    const recreated = [
      await deviceA.createItem('journal', 'j2026-04-16', { date: '2026-04-16', mood: 'calm' }),
      await deviceA.createItem('tag_definition', 'work', { name: 'work', color: 'blue' })
    ]
    const res = await deviceA.push(recreated)

    expect(res.rejected).toEqual([])
    expect(res.accepted).toEqual(['j2026-04-16', 'work'])
    await deviceB.pull()
    expect(deviceB.getItem('j2026-04-16')?.content).toEqual({ date: '2026-04-16', mood: 'calm' })
    expect(deviceB.getItem('work')?.content).toEqual({ name: 'work', color: 'blue' })
    expect(deviceB.getItem('work')?.clock).toEqual(recreated[1].clock)
  })

  // #5367: a snapshot encoded from the deleted body, held in flight across the
  // delete and its purge, must not become the re-created day's baseline.
  it('a snapshot of the deleted body that lands after the purge is refused', async () => {
    const { deviceA, deviceB, tokenA } = await createPair()
    const id = 'j2026-04-17'
    await deviceA.push([await deviceA.createItem('journal', id, { date: '2026-04-17' })])
    const oldUpdate = Buffer.from('old body').toString('base64')
    expect(
      (await postBody(tokenA, '/sync/crdt/updates', { noteId: id, updates: [oldUpdate] })).status
    ).toBe(200)

    expect((await deviceA.push([await deviceA.deleteItem(id)])).accepted).toEqual([id])
    const late = await postBody(tokenA, '/sync/crdt/snapshot', {
      noteId: id,
      snapshot: Buffer.from('old snapshot').toString('base64')
    })
    expect(late.status).toBe(409)
    expect(await late.text()).toContain('CRDT_SNAPSHOT_NOT_COVERED')

    const revived = await deviceA.createItem('journal', id, { date: '2026-04-17', mood: 'new' })
    expect((await deviceA.push([revived])).accepted).toEqual([id])
    const newUpdate = Buffer.from('new body').toString('base64')
    await postBody(tokenA, '/sync/crdt/updates', { noteId: id, updates: [newUpdate] })

    await deviceB.pullBodies([id])
    expect(deviceB.getBodyParts(id)).toEqual([newUpdate])
  })

  // #8686: lose the acknowledgement, delete, then retry exactly the same signed bytes.
  for (const type of ['note', 'journal'] as const) {
    it.each(['control', 'before', 'after', 'restart'])(
      `${type}: a fresh reader sees only the recreated body (%s)`,
      async (timing) => {
        const volume = timing === 'restart' ? installation() : undefined
        const { identityA, identityB } = await identities(volume)
        let host = volume && (await start(volume))
        const send: typeof fetch = (input, init) =>
          host ? host.send(input, init) : server.fetch(input, init)
        const writer = new SimulatedDevice(identityA, send)
        const noteId = type === 'note' ? 'note-8686' : 'j2026-04-17'
        const batch = type === 'note'
        const pack = (text: string) => {
          const doc = new Y.Doc()
          doc.getText('body').insert(0, text)
          const bytes = encryptCrdtPacked(
            Y.encodeStateAsUpdate(doc),
            identityA.vaultKey,
            noteId,
            identityA.signingSecretKey
          )
          return Buffer.from(bytes).toString('base64')
        }
        const push = async (update: string) => {
          const item = { noteId, updates: [update] }
          const response = await send(
            'http://localhost/sync/crdt/updates' + (batch ? '/push-batch' : ''),
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + identityA.accessToken
              },
              body: JSON.stringify(batch ? { items: [item] } : item)
            }
          )
          expect(response.status).toBe(200)
          const body: unknown = await response.json()
          return body
        }
        const ack = (seq: number) =>
          batch ? { results: [{ noteId, accepted: true, sequences: [seq] }] } : { sequences: [seq] }
        try {
          const record = await writer.createItem(type, noteId, { version: 1 })
          expect((await writer.push([record])).accepted).toEqual([noteId])
          const old = pack('deleted')
          expect(await push(old)).toMatchObject(ack(1))
          expect((await writer.push([await writer.deleteItem(noteId)])).accepted).toEqual([noteId])
          if (volume && host) {
            await host.stop(true)
            host = await start(volume)
          }
          const early = timing === 'before' || timing === 'restart'
          if (early) expect.soft(await push(old)).toMatchObject(ack(1))
          expect.soft(await push(pack('fresh'))).toMatchObject(ack(2))
          const revived = await writer.createItem(type, noteId, { version: 2 })
          expect((await writer.push([revived])).accepted).toEqual([noteId])
          if (timing === 'after') expect.soft(await push(old)).toMatchObject(ack(1))

          const reader = new SimulatedDevice(identityB, send)
          reader.registerPeerDevice(identityA.deviceId, identityA.signingPublicKey)
          await reader.pull()
          expect(reader.getItem(noteId)?.content).toEqual({ version: 2 })
          await reader.pullBodies([noteId])
          const doc = new Y.Doc()
          for (const part of reader.getBodyParts(noteId)) {
            const update = decryptCrdtPacked(
              Buffer.from(part, 'base64'),
              identityB.vaultKey,
              noteId,
              identityA.signingPublicKey
            )
            Y.applyUpdate(doc, update)
          }
          expect(doc.getText('body').toString()).toBe('fresh')
        } finally {
          await host?.stop()
        }
      }
    )
  }

  it('an unseeded re-create of the same id is refused per item inside retention', async () => {
    const { deviceA } = await createPair()
    const tag = await deviceA.createItem('tag_definition', 'work', { name: 'work', color: 'red' })
    await deviceA.push([tag])
    await deviceA.push([await deviceA.deleteItem('work')])

    const res = await deviceA.push([{ ...tag, content: { name: 'work', color: 'blue' } }])

    expect(res.accepted).toEqual([])
    expect(res.rejected).toEqual([{ id: 'work', reason: 'SYNC_REPLAY_DETECTED' }])
  })
})
