import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { issueTokens } from '../../../apps/sync-server/src/services/auth'
import { openVolume } from '../../../apps/sync-server/src/standalone/volume'
import { SimulatedDevice } from '../src/simulated-device'
import { createTestDevice } from '../src/test-auth'
import { installation, origin, start, type Installation } from './standalone-host'

const single = '/sync/crdt/updates'
const batch = `${single}/push-batch`
const history = 19
const data = Buffer.alloc(77, 1).toString('base64')
const other = Buffer.alloc(43, 2).toString('base64')
const item = { noteId: 'note', updates: [data] }

async function setup(limit = 0) {
  const volume = installation()
  await using resources = new AsyncDisposableStack()
  const local = await openVolume(volume.dir, origin, volume.migrations, resources)
  const fixture = {
    getD1: async () => local.DB,
    async createAccessToken(user: string, device: string) {
      return (await issueTokens(local.DB, user, device, local.JWT_PRIVATE_KEY, local.identity))
        .accessToken
    }
  }
  const writer = await createTestDevice(fixture, { account: 'self-hosted' })
  const reader = await createTestDevice(fixture, {
    userId: writer.userId,
    vaultKey: writer.vaultKey
  })
  await local.DB.prepare('UPDATE users SET storage_used = ?, storage_limit = ?')
    .bind(history, limit)
    .run()
  function client(send: typeof fetch) {
    function post(path: string, body: unknown) {
      return send(path, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${writer.accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      })
    }
    async function read(path: string): Promise<unknown> {
      const response = await send(path, {
        headers: { Authorization: `Bearer ${reader.accessToken}` }
      })
      expect(response.status).toBe(200)
      return response.json()
    }
    return { post, read }
  }
  return { volume, writer, client }
}

function ledger(volume: Installation) {
  using db = new DatabaseSync(volume.file)
  return db
    .prepare(`SELECT storage_used AS used,
    (SELECT COUNT(*) FROM crdt_updates) AS rows,
    (SELECT current_cursor FROM server_cursor_sequence) AS cursor FROM users`)
    .get()
}

// #8716: kill the real server before the insert, with uncommitted rows, or before the reply.
function interrupt(at: string) {
  const preload = `
    import { writeFileSync } from 'node:fs'
    import { DatabaseSync } from 'node:sqlite'
    const { prepare, exec } = DatabaseSync.prototype
    const at = ${JSON.stringify(at)}
    function crash() {
      writeFileSync('interrupted', at)
      process.kill(process.pid, 'SIGKILL')
    }
    let writing = false
    DatabaseSync.prototype.prepare = function (sql) {
      if (sql.includes('INSERT OR IGNORE INTO crdt_updates')) {
        if (at === 'before') crash()
        writing = true
      }
      return prepare.call(this, sql)
    }
    DatabaseSync.prototype.exec = function (sql) {
      if (!writing || sql !== 'COMMIT') return exec.call(this, sql)
      if (at === 'inside') crash()
      exec.call(this, sql)
      crash()
    }`
  return { NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(preload) }
}

for (const path of [single, batch]) {
  it.each(['before', 'inside', 'after'])(`charges ${path} once across a crash (%s)`, async (at) => {
    const { volume, client } = await setup()
    const isBatch = path === batch
    const sibling = { noteId: 'sibling', updates: [other] }
    const body = isBatch ? { items: [item, sibling] } : item
    const committed = {
      used: history + (isBatch ? 120 : 77),
      rows: isBatch ? 2 : 1,
      cursor: isBatch ? 2 : 1
    }
    const service = await start(volume, interrupt(at))
    await expect(client(service.send).post(path, body)).rejects.toThrow('fetch failed')
    await service.stop(true)
    expect(readFileSync(join(volume.dir, 'interrupted'), 'utf8')).toBe(at)
    expect
      .soft(ledger(volume))
      .toEqual(at === 'after' ? committed : { used: history, rows: 0, cursor: 0 })

    const reopened = await start(volume)
    const { post, read } = client(reopened.send)
    for (const attempt of [1, 2]) {
      const response = await post(path, body)
      expect(response.status, `attempt ${attempt}`).toBe(200)
      expect(await response.json()).toEqual(
        isBatch
          ? {
              results: [item, sibling].map(({ noteId }, index) => ({
                noteId,
                accepted: true,
                sequences: [1],
                ...(at !== 'after' && attempt === 1 ? { cursor: index + 1 } : {})
              }))
            }
          : { sequences: [1] }
      )
    }
    for (const { noteId, updates } of isBatch ? [item, sibling] : [item]) {
      expect(await read(`${single}?note_id=${noteId}&since=0`)).toMatchObject({
        updates: [{ sequenceNum: 1, data: updates[0] }],
        hasMore: false
      })
    }
    await reopened.stop()
    expect(ledger(volume)).toEqual(committed)
  })
}

it('admits only one concurrent single or batch writer into the last 77 bytes', async () => {
  const { volume, client } = await setup(history + 77)
  const service = await start(volume)
  const { post, read } = client(service.send)
  const writes = Array.from({ length: 8 }, (_, i) => {
    const note = { ...item, noteId: `note-${i}` }
    return () => (i % 2 ? post(single, note) : post(batch, { items: [note] }))
  })
  const responses = await Promise.all(writes.map((write) => write()))
  const refused = responses.filter((response) => response.status !== 200)
  expect(refused).toHaveLength(7)
  for (const response of refused) {
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ error: { code: 'STORAGE_QUOTA_EXCEEDED' } })
  }
  const winner = responses.findIndex((response) => response.status === 200)
  expect((await writes[winner]()).status).toBe(200)
  expect(await read(`${single}?note_id=note-${winner}&since=0`)).toMatchObject({
    updates: [{ sequenceNum: 1, data }]
  })
  await service.stop()
  expect(ledger(volume)).toEqual({ used: history + 77, rows: 1, cursor: 1 })
})

it('charges only new bytes in a mixed batch with a purged body and a live sibling', async () => {
  const { volume, client, writer } = await setup()
  const service = await start(volume)
  const device = new SimulatedDevice(writer, service.send)
  const { post, read } = client(service.send)
  const create = async () => {
    const note = await device.createItem('note', item.noteId, {})
    expect((await device.push([note])).accepted).toEqual([item.noteId])
  }
  await create()
  const sibling = { noteId: 'sibling', updates: [data] }
  expect((await post(batch, { items: [item, sibling] })).status).toBe(200)
  expect((await device.push([await device.deleteItem(item.noteId)])).accepted).toEqual([
    item.noteId
  ])
  await create()
  expect(await read('/sync/storage')).toMatchObject({ breakdown: { crdt: 77 } })
  await service.stop()
  const before = ledger(volume)
  const reopened = await start(volume)
  const peer = client(reopened.send)
  const mixed = { items: [{ noteId: item.noteId, updates: [data, other, other] }, sibling] }
  expect(await (await peer.post(batch, mixed)).json()).toEqual({
    results: [
      {
        noteId: item.noteId,
        accepted: true,
        sequences: [1, 2, 2],
        cursor: Number(before?.cursor) + 2
      },
      { noteId: sibling.noteId, accepted: true, sequences: [1] }
    ]
  })
  expect(await peer.read(`${single}?note_id=note&since=0`)).toMatchObject({
    floor: 1,
    updates: [{ sequenceNum: 2, data: other }]
  })
  expect(await peer.read('/sync/storage')).toMatchObject({
    used: Number(before?.used) + 43,
    breakdown: { crdt: 120 }
  })
})
