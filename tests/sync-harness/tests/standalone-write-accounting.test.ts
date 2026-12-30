import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { UploadInitResponseSchema } from '@memry/contracts/blob-api'
import { issueTokens } from '../../../apps/sync-server/src/services/auth'
import { openVolume } from '../../../apps/sync-server/src/standalone/volume'
import { createTestDevice } from '../src/test-auth'
import { installation, origin, start } from './standalone-host'

// #8714: interrupt the actual child, without letting catch/finally refund anything.
const faults = {
  rename: `
    import fs from 'node:fs/promises'
    const rename = fs.rename
    fs.rename = async (from, to) => {
      await rename(from, to)
      if (to.includes('/v1-')) stop()
    }`,
  insert: `
    import { StatementSync } from 'node:sqlite'
    const run = StatementSync.prototype.run
    StatementSync.prototype.run = function (...args) {
      if (/INSERT INTO upload_sessions/i.test(this.sourceSQL)) stop()
      return run.apply(this, args)
    }`,
  snapshotCommit: `
    import { DatabaseSync, StatementSync } from 'node:sqlite'
    const run = StatementSync.prototype.run
    const exec = DatabaseSync.prototype.exec
    let publishing = false
    StatementSync.prototype.run = function (...args) {
      if (/INSERT INTO crdt_snapshots/i.test(this.sourceSQL)) publishing = true
      return run.apply(this, args)
    }
    DatabaseSync.prototype.exec = function (sql) {
      exec.call(this, sql)
      if (publishing && sql === 'COMMIT') stop()
    }`,
  sessionReply: `
    import { ServerResponse } from 'node:http'
    const writeHead = ServerResponse.prototype.writeHead
    ServerResponse.prototype.writeHead = function (status, ...args) {
      if (status === 201) stop()
      return writeHead.call(this, status, ...args)
    }`
}

async function fixture(limit: number) {
  const volume = installation()
  async function seed() {
    await using resources = new AsyncDisposableStack()
    const local = await openVolume(volume.dir, origin, volume.migrations, resources)
    const device = await createTestDevice(
      {
        getD1: async () => local.DB,
        async createAccessToken(user, deviceId) {
          return (
            await issueTokens(local.DB, user, deviceId, local.JWT_PRIVATE_KEY, local.identity)
          ).accessToken
        }
      },
      { account: 'self-hosted' }
    )
    local.sqlite.prepare('UPDATE users SET storage_limit = ?').run(limit)
    return device.accessToken
  }
  const token = await seed()
  let host = await start(volume)
  async function restart(fault?: keyof typeof faults) {
    await host.stop(true)
    const script =
      fault && `function stop() { process.kill(process.pid, 'SIGKILL') }\n${faults[fault]}`
    host = await start(
      volume,
      script ? { NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(script) } : {}
    )
  }
  function send(path: string, body?: unknown, method = body ? 'POST' : 'GET') {
    return host.send('/sync/' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'
      },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body)
    })
  }
  async function interrupt(fault: keyof typeof faults, write: () => Promise<Response>) {
    await restart(fault)
    await expect(write()).rejects.toThrow('fetch failed')
    await restart()
  }
  async function usage(used: number) {
    expect(await (await send('storage')).json()).toMatchObject({ used, limit })
  }
  async function read(noteId: string, snapshot: string | null) {
    const response = await send('crdt/snapshot/' + noteId)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ snapshot })
  }
  return { send, read, restart, interrupt, usage }
}

const snapshot = (size: number) => randomBytes(size).toString('base64')
const upload = 'attachments/upload/'
const file = {
  attachmentId: 'file',
  filename: 'attachment',
  totalSize: 1300,
  encryptedSize: 1340,
  chunkCount: 1
}

it.each(['rename', 'snapshotCommit'] as const)(
  'charges only the snapshot readable after an interrupted %s and retry',
  async (fault) => {
    const { send, read, restart, interrupt, usage } = await fixture(239 + 480)
    const sibling = snapshot(239)
    const committed = fault === 'snapshotCommit'
    const original = snapshot(committed ? 480 : 292)
    const replacement = snapshot(committed ? 292 : 480)
    const put = () => send('crdt/snapshot', { noteId: 'body', snapshot: replacement })
    const snapshots = [
      { noteId: 'sibling', snapshot: sibling },
      { noteId: 'body', snapshot: original }
    ]
    expect((await send('crdt/snapshot/batch', { snapshots })).status).toBe(200)
    await interrupt(fault, put)
    await read('sibling', sibling)
    await read('body', committed ? replacement : original)
    await usage(239 + 292)
    expect((await put()).status).toBe(200)
    await restart()
    await usage(239 + Buffer.byteLength(replacement, 'base64'))
    await read('sibling', sibling)
    await read('body', replacement)
  }
)

it('keeps a live reservation but not an interrupted start, even after a lost queue reply', async () => {
  const { send, restart, interrupt, usage } = await fixture(2 * file.encryptedSize)
  const begin = () => send(upload + 'initiate', { ...file, replacePending: true })
  const sibling = await send(upload + 'initiate', { ...file, attachmentId: 'other' })
  const { sessionId } = UploadInitResponseSchema.parse(await sibling.json())
  const bytes = randomBytes(file.encryptedSize)
  expect((await send(upload + sessionId + '/chunk/0', bytes, 'PUT')).status).toBe(200)
  await interrupt('insert', () => send(upload + 'initiate', file))
  await usage(file.encryptedSize)
  await interrupt('sessionReply', begin)
  await usage(2 * file.encryptedSize)
  const retry = UploadInitResponseSchema.parse(await (await begin()).json())
  await restart()
  await usage(2 * file.encryptedSize)
  const denied = await send(upload + 'initiate', file)
  expect(denied.status).toBe(413)
  expect(await denied.json()).toMatchObject({ error: { code: 'STORAGE_QUOTA_EXCEEDED' } })
  const cancel = () => send(upload + retry.sessionId, undefined, 'DELETE')
  expect((await cancel()).status).toBe(204)
  expect((await cancel()).status).toBe(404)
  await restart()
  await usage(file.encryptedSize)
  expect(await (await send(upload + sessionId)).json()).toMatchObject({ uploadedChunks: [0] })
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')
  expect(Buffer.from(await (await send('attachments/chunks/' + hash)).arrayBuffer())).toEqual(bytes)
})

it('admits only one of a snapshot batch and an upload competing for the last bytes', async () => {
  const { send, read, restart, usage } = await fixture(file.encryptedSize)
  const snapshots = ['one', 'two'].map((noteId) => ({ noteId, snapshot: snapshot(670) }))
  const [batch, session] = await Promise.all([
    send('crdt/snapshot/batch', { snapshots }),
    send(upload + 'initiate', file)
  ])
  expect([
    [200, 413],
    [413, 201]
  ]).toContainEqual([batch.status, session.status])
  await restart()
  await usage(file.encryptedSize)
  for (const item of snapshots) await read(item.noteId, batch.ok ? item.snapshot : null)
})
