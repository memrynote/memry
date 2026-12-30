import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { exportSPKI, generateKeyPair, SignJWT } from 'jose'
import { expect, it, onTestFinished, vi } from 'vitest'
import { RecordChangesResponseSchema } from '@memry/contracts/sync-api'
import { createMemoryR2 } from '../../../apps/sync-server/src/__tests__/d1-sqlite'
import { reserveCursors } from '../../../apps/sync-server/src/services/cursor'
import { getChanges } from '../../../apps/sync-server/src/services/sync'
import { createStandaloneServer } from '../../../apps/sync-server/src/standalone'
import { openSqliteStore } from '../../../apps/sync-server/src/standalone/sqlite'
import { sqlite } from '../scripts/portable/sqlite'
import { SimulatedDevice } from '../src/simulated-device'
import { SimulatedServer } from '../src/simulated-server'
import { createTestDevice } from '../src/test-auth'
import type { DeviceIdentity } from '../src/types'

const serverRoot = resolve(import.meta.dirname, '../../../apps/sync-server')
const migrationsDir = join(serverRoot, 'migrations')

function volume() {
  const dir = mkdtempSync(join(tmpdir(), 'memry-sqlite-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return { file: join(dir, 'sync.sqlite'), migrationsDir }
}

const serverIdentity = {
  origin: 'https://sync.example.test',
  instanceId: crypto.randomUUID(),
  generation: crypto.randomUUID()
}
async function signer() {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
  return {
    JWT_PUBLIC_KEY: await exportSPKI(publicKey),
    createAccessToken(userId: string, deviceId: string) {
      return new SignJWT({
        sub: userId,
        device_id: deviceId,
        type: 'access',
        instance_id: serverIdentity.instanceId,
        generation: serverIdentity.generation
      })
        .setProtectedHeader({ alg: 'EdDSA' })
        .setIssuer('memry-sync')
        .setAudience('memry-client')
        .setExpirationTime('5m')
        .sign(privateKey)
    }
  }
}

type Store = ReturnType<typeof openSqliteStore>

async function listen(store: Store, JWT_PUBLIC_KEY: string) {
  const origin = 'https://sync.example.test'
  const server = await createStandaloneServer(origin, {
    identity: serverIdentity,
    DB: store.db,
    STORAGE: createMemoryR2(),
    JWT_PUBLIC_KEY,
    consumeRateLimit: async () => ({ count: 1, windowStart: Math.floor(Date.now() / 1000) })
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening', { signal: AbortSignal.timeout(60_000) })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a loopback port')
    const send: typeof fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      return fetch('http://127.0.0.1:' + address.port + url.pathname + url.search, {
        ...init,
        signal: AbortSignal.timeout(10_000),
        redirect: 'error'
      })
    }
    return { send, close: () => server[Symbol.asyncDispose]() }
  } catch (error) {
    server.close()
    throw error
  }
}

function client(identity: DeviceIdentity, send: typeof fetch) {
  async function request(path: string, body?: unknown): Promise<unknown> {
    const response = await send('http://localhost' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + identity.accessToken,
        'Content-Type': 'application/json',
        'X-Memry-Sync-Types': 'task,note_body'
      },
      body: JSON.stringify(body)
    })
    expect(response.status, path).toBe(200)
    return response.json()
  }
  return {
    device: new SimulatedDevice(identity, send),
    request,
    async page(cursor: number, limit = 1) {
      return RecordChangesResponseSchema.parse(
        await request(`/sync/changes?cursor=${cursor}&limit=${limit}`)
      )
    }
  }
}

// #8573: fail only after quota, the cursor reservation and the first insert.
it.each(['Worker', 'SQLite'])(
  '%s rolls back the whole HTTP push and orders concurrent retries',
  async (target) => {
    const worker = new SimulatedServer()
    const keys = await signer()
    const store = target === 'SQLite' ? openSqliteStore({ ...volume(), mode: 'create' }) : undefined
    try {
      if (!store) await worker.start()
      const db = store?.db ?? (await worker.getD1())
      const identity = await createTestDevice(
        store ? { getD1: async () => store.db, ...keys } : worker,
        store ? { account: 'self-hosted' } : {}
      )
      const host = store && (await listen(store, keys.JWT_PUBLIC_KEY))
      try {
        const { device, page, request } = client(identity, host?.send ?? worker.fetch.bind(worker))
        const items = await Promise.all(
          ['left', 'right'].map((id) => device.createItem('task', id, { title: id }))
        )
        await db
          .prepare(`CREATE TRIGGER fail_second AFTER INSERT ON sync_items
            WHEN NEW.server_cursor = 2 AND (SELECT storage_used FROM users) > 0
            BEGIN INSERT INTO server_cursor_sequence (user_id) VALUES ('missing-owner'); END`)
          .run()
        const failed = await device.push(items)
        expect(failed).toMatchObject({ accepted: [], maxCursor: 0 })
        expect(failed.rejected.map((item) => item.id)).toEqual(['left', 'right'])
        expect(
          await db
            .prepare(`SELECT storage_used, current_cursor,
              (SELECT count(*) FROM sync_items) AS records
              FROM users JOIN server_cursor_sequence ON user_id = id`)
            .first()
        ).toEqual({ storage_used: 0, current_cursor: 0, records: 0 })
        expect(await page(0)).toMatchObject({ items: [], nextCursor: 0 })
        await db.prepare('DROP TRIGGER fail_second').run()

        const replies = await Promise.all(items.map((item) => device.push([item])))
        expect(replies.map((reply) => reply.accepted)).toEqual([['left'], ['right']])
        expect(new Set(replies.map((reply) => reply.maxCursor))).toEqual(new Set([1, 2]))
        const first = await page(0)
        const second = await page(first.nextCursor)
        expect(first).toMatchObject({ nextCursor: 1, hasMore: true })
        expect(second).toMatchObject({ nextCursor: 2, hasMore: false })
        for (const reply of replies) {
          expect((reply.maxCursor === 1 ? first : second).items).toMatchObject([
            { id: reply.accepted[0], serverCursor: reply.maxCursor }
          ])
        }
        expect(
          await db
            .prepare(`SELECT storage_used > 0 AND storage_used =
              (SELECT SUM(size_bytes) FROM sync_items) AS charged FROM users`)
            .first()
        ).toEqual({ charged: 1 })
        const data = Buffer.alloc(24, 7).toString('base64')
        expect(await request('/sync/crdt/updates', { noteId: 'body', updates: [data] })).toEqual({
          sequences: [1]
        })
        await request('/sync/crdt/snapshot', { noteId: 'another', snapshot: data })
        expect(await page(2, 2)).toMatchObject({
          nextCursor: 4,
          hasMore: false,
          noteBodies: [
            { op: 'update', cursor: 3, data },
            { op: 'snapshot', cursor: 4 }
          ]
        })
      } finally {
        await host?.close()
      }
    } finally {
      store?.close()
      await worker.stop()
    }
  }
)

// #8573: queue both commits at the first yield of the real page reader.
// Only the negative control yields between the record and body SELECTs.
async function interleave(mode: 'split control' | 'transaction') {
  const store = openSqliteStore({ ...volume(), mode: 'create' })
  onTestFinished(store.close)
  const { db } = store
  const keys = await signer()
  const { userId, deviceId } = await createTestDevice(
    { getD1: async () => db, ...keys },
    { account: 'self-hosted' }
  )
  await db.prepare('UPDATE server_cursor_sequence SET current_cursor = 98').run()
  const read = (cursor: number) =>
    getChanges(db, userId, cursor, 1, 'default', { recordTypes: ['task'], noteBodies: true })
  const record = reserveCursors(db, userId, 1)
  const body = reserveCursors(db, userId, 1)
  const writeRecord = record.batch([
    db
      .prepare(`INSERT INTO sync_items
    (id, user_id, item_type, item_id, blob_key, size_bytes, content_hash, signature, server_cursor, created_at, updated_at)
    VALUES ('id', ?, 'task', 'record', 'key', 10, 'hash', 'sig', ${record.cursorSql}, 1, 1)`)
      .bind(userId, ...record.cursorBinds(0))
  ])
  const writeBody = body.batch([
    db
      .prepare(`INSERT INTO crdt_updates
    (id, user_id, note_id, update_data, sequence_num, signer_device_id, created_at, server_cursor)
    VALUES ('body', ?, 'note', ?, 1, ?, 1, ${body.cursorSql})`)
      .bind(userId, Uint8Array.of(1), deviceId, ...body.cursorBinds(0))
  ])
  if (mode === 'split control') {
    vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
      const results = []
      for (const statement of statements) results.push(await statement.all())
      return results
    })
  }
  const [inFlight] = await Promise.all([read(98), db.batch(writeRecord), db.batch(writeBody)])
  return { inFlight, read }
}

it('demonstrates that split reads skip the committed record at 99', async () => {
  const { inFlight, read } = await interleave('split control')
  expect(inFlight).toMatchObject({ items: [], nextCursor: 100, noteBodies: [{ cursor: 100 }] })
  expect(await read(inFlight.nextCursor)).toMatchObject({
    items: [],
    noteBodies: [],
    hasMore: false
  })
  expect(await read(98)).toMatchObject({ items: [{ id: 'record', serverCursor: 99 }] })
})

it('keeps the in-flight snapshot at 98 and returns 99 before 100', async () => {
  const { inFlight, read } = await interleave('transaction')
  expect(inFlight).toMatchObject({ items: [], noteBodies: [], nextCursor: 98 })
  const next = await read(inFlight.nextCursor)
  expect(next).toMatchObject({
    items: [{ id: 'record', serverCursor: 99 }],
    nextCursor: 99,
    hasMore: true
  })
  expect(await read(next.nextCursor)).toMatchObject({
    noteBodies: [{ cursor: 100 }],
    nextCursor: 100,
    hasMore: false
  })
})

async function seedVersion35(databaseFile: string, keys: Awaited<ReturnType<typeof signer>>) {
  const legacy = new DatabaseSync(databaseFile)
  try {
    for (const file of readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql') && f < '0035')
      .toSorted()) {
      legacy.exec(readFileSync(join(migrationsDir, file), 'utf8'))
    }
    legacy.exec('PRAGMA application_id = 0x4d525359; PRAGMA user_version = 35')
    const device = await createTestDevice(
      { getD1: async () => sqlite(legacy), ...keys },
      { deviceName: 'sender', account: 'self-hosted' }
    )
    legacy
      .prepare(`INSERT INTO sync_vaults (id, user_id, vault_id, created_at, updated_at)
        VALUES ('id', ?, 'default', 1, 1)`)
      .run(device.userId)
    legacy.exec('UPDATE server_cursor_sequence SET current_cursor = 98')
    legacy
      .prepare(`INSERT INTO device_sync_state VALUES (?, ?, 'default', 98, 10)`)
      .run(device.deviceId, device.userId)
    return device
  } finally {
    legacy.close()
  }
}

it('recovers a killed upgrade and keeps the device, vault and cursor across two opens', async () => {
  const options = volume()
  const keys = await signer()
  const identity = await seedVersion35(options.file, keys)
  const crash = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '-e',
      `
    const { DatabaseSync } = require('node:sqlite')
    const { openSqliteStore } = require('../../apps/sync-server/src/standalone/sqlite/index.ts')
    const exec = DatabaseSync.prototype.exec
    DatabaseSync.prototype.exec = function(sql) {
      exec.call(this, sql)
      if (this.location() && this.isTransaction && sql.includes('last_event_at_us')) {
        process.kill(process.pid, 'SIGKILL')
      }
    }
    openSqliteStore({ ...JSON.parse(process.argv[1]), mode: 'open' })
  `,
      JSON.stringify(options)
    ],
    { cwd: resolve(import.meta.dirname, '..'), env: {}, timeout: 20_000 }
  )
  expect(crash.signal, crash.stderr.toString()).toBe('SIGKILL')
  expect(existsSync(options.file + '-journal')).toBe(true)
  async function reopen(run: (c: ReturnType<typeof client>) => Promise<void>) {
    const open = () => openSqliteStore({ ...options, mode: 'open' })
    const store = open()
    try {
      expect(open).toThrow(/locked/)
      expect(await store.db.prepare('PRAGMA user_version').first()).toEqual({ user_version: 39 })
      const host = await listen(store, keys.JWT_PUBLIC_KEY)
      try {
        const c = client(identity, host.send)
        expect(await c.request('/devices')).toMatchObject({
          devices: [{ id: identity.deviceId, name: 'sender' }]
        })
        expect(await c.request('/sync/vaults')).toMatchObject({
          vaults: [{ vaultUuid: 'default' }]
        })
        await run(c)
      } finally {
        await host.close()
      }
    } finally {
      store.close()
    }
  }
  await reopen(async ({ device, request }) => {
    expect(await request('/sync/status')).toMatchObject({ lastSyncAt: 10 })
    await device.createItem('task', 'new', { title: 'after upgrade' })
    expect(await device.push()).toMatchObject({ accepted: ['new'], maxCursor: 99 })
  })
  await reopen(async ({ request, page }) => {
    expect(await request('/sync/status')).toMatchObject({ pendingItems: 1 })
    expect(await page(98)).toMatchObject({ items: [{ id: 'new', serverCursor: 99 }] })
  })
})

it('never creates or replaces missing, empty, foreign, damaged or newer metadata on reopen', () => {
  const options = volume()
  const { file } = options
  const open = () => openSqliteStore({ ...options, mode: 'open' })
  expect(open).toThrow(/Missing/)
  expect(existsSync(file)).toBe(false)
  for (const data of ['', 'not a database']) {
    writeFileSync(file, data)
    expect(open).toThrow(/empty|SQLite open/)
    expect(readFileSync(file, 'utf8')).toBe(data)
  }
  const fresh = volume()
  const create = () => openSqliteStore({ ...fresh, mode: 'create' })
  create().close()
  const restart = () => openSqliteStore({ ...fresh, mode: 'open' })
  restart().close()
  for (const [sql, reason] of [
    ['PRAGMA user_version = 40', /newer/],
    ['PRAGMA user_version = 39; DROP TABLE server_cursor_sequence', /schema mismatch/],
    ['PRAGMA application_id = 0', /Unknown/]
  ] as const) {
    const db = new DatabaseSync(fresh.file)
    db.exec(sql)
    db.close()
    const before = readFileSync(fresh.file)
    expect(create).toThrow(/Existing SQLite state/)
    expect(restart).toThrow(reason)
    expect(readFileSync(fresh.file).equals(before)).toBe(true)
  }
})
