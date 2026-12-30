import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  PushResponseSchema,
  RecordChangesResponseSchema,
  RecordSyncManifestSchema,
  type PushItem
} from '@memry/contracts/sync-api'
import sodium from 'libsodium-wrappers-sumo'
import { expect, it } from 'vitest'
import { encryptItemForPush } from '../src/crypto'
import { PrivateProtocolDriver, readPrivateIdentity } from '../src/private-protocol'
import { createRecoveryKey, recoverVaultKey } from '../src/private-recovery'
import { SimulatedDevice } from '../src/simulated-device'
import { SimulatedServer } from '../src/simulated-server'
import { createTestDevice } from '../src/test-auth'
import type { DeviceIdentity, SyncItem } from '../src/types'
import { privateProxy } from './private-proxy'
import { installation, marker, start, type Installation } from './standalone-host'

const floor = `INSERT INTO client_policies (platform, min_write_version, updated_at)
  VALUES ('ios', '1.1.0', 1)`

async function worker(resources: AsyncDisposableStack) {
  const server = new SimulatedServer()
  resources.defer(() => server.stop())
  await server.start()
  await (await server.getD1()).prepare(floor).run()
  const a = await createTestDevice(server)
  const b = await createTestDevice(server, { userId: a.userId, vaultKey: a.vaultKey })
  return { origin: (await server.getDirectUrl()).origin, a, b }
}

function credential(volume: Installation) {
  const args =
    process.platform === 'darwin'
      ? ['-q', '/dev/null', 'bin/memry-sync', 'login']
      : ['-qec', 'bin/memry-sync login', '/dev/null']
  const { status, stdout } = spawnSync('script', args, {
    cwd: volume.root,
    env: { PATH: process.env.PATH, MEMRY_SYNC_DATA_DIR: volume.dir },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 10_000
  })
  const codes = stdout?.match(/[a-f0-9]{64}/g)
  if (status !== 0 || codes?.length !== 1) throw new Error('Operator login failed')
  return codes[0]
}

// #8579: stop the child at the next SQLite transaction after the first object is published.
const interrupt = `
  import { DatabaseSync } from 'node:sqlite'
  import { readdirSync } from 'node:fs'
  const exec = DatabaseSync.prototype.exec
  DatabaseSync.prototype.exec = function (sql) {
    if (sql.startsWith('BEGIN') && readdirSync('objects').some(name => name.startsWith('v1-'))) {
      process.kill(process.pid, 'SIGKILL')
    }
    return exec.call(this, sql)
  }`

async function standalone(resources: AsyncDisposableStack, crashOnWrite = true) {
  const volume = installation()
  const proxy = await privateProxy(volume.root, resources)
  const { origin } = proxy
  async function launch(options?: Record<string, string>) {
    const service = await start(volume, { MEMRY_SYNC_ORIGIN: origin, ...options })
    proxy.forwardTo(service.port)
    return service
  }
  let service = await launch()
  const driver = new PrivateProtocolDriver(await readPrivateIdentity(origin))
  const { key, phrase } = createRecoveryKey()
  async function enroll(first: boolean): Promise<DeviceIdentity> {
    const login = await driver.exchangeOperatorCredential(credential(volume))
    const session = first
      ? { ...(await driver.registerDevice(login)), vaultKey: recoverVaultKey(phrase, key) }
      : await driver.recoverDevice(login, phrase)
    if (first) await driver.configureKey(session.accessToken, key)
    return {
      ...session,
      userId: login.grant.userId,
      signingSecretKey: login.signingSecretKey,
      signingPublicKey: Buffer.from(login.devicePublicKey, 'base64'),
      authPublicKeyBase64: login.devicePublicKey
    }
  }
  const a = await enroll(true)
  const b = await enroll(false)
  await service.stop()
  {
    using db = new DatabaseSync(volume.file)
    db.exec(floor)
  }
  service = await launch(
    crashOnWrite
      ? { NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(interrupt) }
      : {}
  )
  return {
    origin,
    a,
    b,
    volume,
    async restart(crashed = false, limit?: number) {
      await service.stop(crashed)
      if (limit !== undefined) {
        using db = new DatabaseSync(volume.file)
        db.prepare('UPDATE users SET storage_limit = ?').run(limit)
      }
      if (crashed) {
        expect(
          readdirSync(join(volume.dir, 'objects')).filter((name) => name.startsWith('v1-'))
        ).toHaveLength(1)
        using db = new DatabaseSync(volume.file)
        expect(db.prepare('SELECT count(*) AS n FROM sync_items').get()?.n).toBe(0)
        expect(
          db.prepare('SELECT current_cursor FROM server_cursor_sequence').get()?.current_cursor ?? 0
        ).toBe(0)
      }
      service = await launch()
      expect((await driver.access(b.accessToken)).userId === a.userId).toBe(true)
    }
  }
}

type Target = Awaited<ReturnType<typeof worker>>

function client({ origin, a, b }: Target, identity: DeviceIdentity, vault: string) {
  const pages: number[] = []
  const device = new SimulatedDevice(identity, async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const headers = new Headers(init?.headers)
    headers.set('X-Memry-Vault-Id', vault)
    const changes = url.pathname === '/sync/changes'
    if (changes) url.searchParams.set('limit', '2')
    const response = await fetch(origin + url.pathname + url.search, {
      ...init,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    })
    if (changes)
      pages.push(RecordChangesResponseSchema.parse(await response.clone().json()).nextCursor)
    return response
  })
  const peer = identity === a ? b : a
  device.registerPeerDevice(peer.deviceId, peer.signingPublicKey)
  async function request(
    path: string,
    body?: unknown,
    method = body ? 'POST' : 'GET',
    status = 200,
    version = '1.1.0'
  ) {
    const response = await fetch(origin + '/sync/' + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Memry-Vault-Id': vault,
        Authorization: `Bearer ${identity.accessToken}`,
        'X-Memry-Client': `ios/${version}+7`
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    })
    expect(response.status, path).toBe(status)
    return response
  }
  async function json(path: string, body?: unknown, method?: string): Promise<unknown> {
    return (await request(path, body, method)).json()
  }
  function seal(item: SyncItem) {
    return encryptItemForPush({
      ...item,
      content: Buffer.from(JSON.stringify(item.content)),
      vaultKey: identity.vaultKey,
      signingSecretKey: identity.signingSecretKey,
      signerDeviceId: identity.deviceId
    }).pushItem
  }
  async function push(...items: PushItem[]) {
    return PushResponseSchema.parse(await json('records/push', { items }))
  }
  async function manifest() {
    const items = []
    let cursor = 0
    for (;;) {
      const page = RecordSyncManifestSchema.parse(
        await json(`records/manifest?limit=2&cursor=${cursor}`)
      )
      items.push(...page.items)
      if (page.nextCursor === undefined) return items
      expect(page.nextCursor).toBeGreaterThan(cursor)
      cursor = page.nextCursor
    }
  }
  return { device, pages, request, json, seal, push, manifest }
}

function encrypted(value: string, key: Uint8Array) {
  const nonce = sodium.randombytes_buf(24)
  const bytes = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(value, null, null, nonce, key)
  return [Buffer.from(bytes).toString('base64'), Buffer.from(nonce).toString('base64')]
}

function checkVolume(volume: Installation, key: Uint8Array, count: number) {
  const files = readdirSync(volume.dir, { recursive: true, encoding: 'utf8' })
  expect(files.filter((file) => file.startsWith('objects/v1-'))).toHaveLength(count)
  expect(files).toContain('sync.sqlite')
  for (const file of files) {
    const path = join(volume.dir, file)
    if (!statSync(path).isFile()) continue
    const bytes = readFileSync(path)
    expect(file.includes(marker) || bytes.includes(marker) || bytes.includes(key)).toBe(false)
  }
}

async function interruptFirstPush(
  target: Awaited<ReturnType<typeof standalone>>,
  writer: ReturnType<typeof client>,
  reader: ReturnType<typeof client>,
  first: PushItem
) {
  await expect(writer.push(first)).rejects.toThrow(/fetch failed/)
  await target.restart(true)
  checkVolume(target.volume, target.a.vaultKey, 1)
  expect(await reader.manifest()).toEqual([])
  expect(await reader.json('storage')).toMatchObject({ used: 0 })
}

// #8579: two overlapping requests must not both charge the same newly created row.
it('charges a racing duplicate once and accepts only the items that fit after restart', async () => {
  await using resources = new AsyncDisposableStack()
  const target = await standalone(resources, false)
  const writer = client(target, target.a, 'left')
  const create = async () =>
    writer.seal(await writer.device.createItem('task', crypto.randomUUID(), { title: marker }))
  const first = await create()
  const race = await Promise.all([writer.push(first), writer.push(first)])
  expect(race.flatMap((result) => result.accepted)).toEqual([first.id])
  expect(race.flatMap((result) => result.rejected)).toEqual([
    { id: first.id, reason: 'SYNC_REPLAY_DETECTED' }
  ])
  const [row] = await writer.manifest()
  expect(await writer.json('storage')).toMatchObject({ used: row.size })
  await target.restart(false, row.size * 2)
  const next = await create()
  const extra = await create()
  expect(await writer.push(next, extra)).toMatchObject({
    accepted: [next.id],
    rejected: [{ id: extra.id, reason: 'STORAGE_QUOTA_EXCEEDED' }],
    maxCursor: 2
  })
  expect(await writer.json('storage')).toMatchObject({ used: row.size * 2 })
  checkVolume(target.volume, target.a.vaultKey, 2)
})

it.each(['Worker', 'standalone'])(
  '%s converges without packs after offline edits and repeated record writes',
  async (mode) => {
    await using resources = new AsyncDisposableStack()
    const target = mode === 'Worker' ? await worker(resources) : await standalone(resources)
    const { a, b } = target
    const left = client(target, a, 'left')
    const reader = client(target, b, 'left')
    const right = client(target, b, 'right')
    const other = client(target, a, 'right')
    const [note, task, project, settings, separate] = Array.from({ length: 5 }, () =>
      crypto.randomUUID()
    )
    const [encryptedName, nameNonce] = encrypted(marker, a.vaultKey)
    const [encryptedIcon, iconNonce] = encrypted(marker, a.vaultKey)
    const name = { vaultUuid: 'left', encryptedName, nameNonce }
    const icon = { encryptedIcon, iconNonce, iconUpdatedAt: Date.now() }
    const missing = await left.request('vaults/left/icon', icon, 'PUT', 404)
    expect(await missing.json()).toMatchObject({ error: { code: 'SYNC_VAULT_NOT_FOUND' } })
    expect(await left.json('vaults', name)).toEqual({ success: true })
    expect(await left.json('vaults/left/icon', icon, 'PUT')).toMatchObject({ applied: true })
    const second = { ...name, vaultUuid: 'right' }
    expect(await right.json('vaults', second)).toEqual({ success: true })
    const first = left.seal(await left.device.createItem('note', note, { title: marker }))
    const outdated = await left.request('records/push', { items: [first] }, 'POST', 426, '1.0.0')
    expect(await outdated.json()).toMatchObject({ error: { code: 'CLIENT_UPGRADE_REQUIRED' } })
    if ('restart' in target) await interruptFirstPush(target, left, reader, first)
    expect(await left.push(first)).toMatchObject({ accepted: [note], maxCursor: 1 })
    const initial = [
      await left.device.createItem('task', task, { title: 'initial' }),
      await left.device.createItem('project', project, { title: 'project' }),
      await left.device.createItem('settings', settings, { compact: true })
    ]
    expect(await left.device.push(initial)).toMatchObject({
      accepted: [task, project, settings],
      maxCursor: 4
    })
    await right.device.createItem('note', note, { title: 'other' })
    await right.device.createItem('task', separate, { title: 'separate' })
    expect(await right.device.push()).toMatchObject({ accepted: [note, separate], maxCursor: 6 })
    expect(await reader.json('records/status')).toMatchObject({ pendingItems: 4 })
    expect(await reader.json('vaults')).toEqual({
      vaults: [
        expect.objectContaining({ ...name, ...icon, itemCount: 4 }),
        expect.objectContaining({ ...second, itemCount: 2 })
      ]
    })
    await Promise.all([
      reader.device.pull(),
      other.device.pull(),
      left.device.pull(),
      right.device.pull()
    ])
    expect(reader.pages).toEqual([2, 4])
    expect(other.pages).toEqual([6])
    expect(reader.device.getItem(note)?.content.title === marker).toBe(true)
    expect(other.device.getItem(note)?.content.title).toBe('other')
    expect(await reader.json('records/pull', { itemIds: [separate] })).toEqual({ items: [] })
    const denied = await reader.request('records/items/' + separate, undefined, 'GET', 404)
    expect(await denied.json()).toMatchObject({ error: { code: 'SYNC_ITEM_NOT_FOUND' } })
    expect(await reader.json('records/items/' + note)).toMatchObject({
      itemId: note,
      serverCursor: 1
    })

    const fieldClocks = { title: { [b.deviceId]: 1 } }
    const edit = await reader.device.updateItem(project, { title: 'offline', fieldClocks })
    const change = await left.device.updateItem(task, { title: 'edited' })
    expect((await reader.device.push([edit])).maxCursor).toBe(7)
    expect((await left.device.push([change])).maxCursor).toBe(8)
    const lost = left.seal(await left.device.updateItem(note, { title: 'revised' }))
    const response = await left.request('records/push', { items: [lost] })
    await response.body?.cancel()
    const charged = await reader.json('storage')
    if ('restart' in target) await target.restart()
    expect(await left.push(lost)).toMatchObject({
      accepted: [],
      rejected: [{ id: note, reason: 'SYNC_REPLAY_DETECTED' }]
    })
    expect(await reader.json('storage')).toEqual(charged)
    const concurrent = reader.seal(await reader.device.updateItem(task, { title: 'offline edit' }))
    const deletion = await left.device.deleteItem(task)
    expect((await left.device.push([deletion])).maxCursor).toBe(10)
    expect((await reader.push(concurrent)).rejected).toEqual([
      { id: task, reason: 'SYNC_DELETE_WINS' }
    ])
    const accepted = reader.seal(
      await reader.device.updateItem(project, {
        title: 'revised project',
        fieldClocks: { title: { [b.deviceId]: 2 } }
      })
    )
    const invalid = { ...lost, id: crypto.randomUUID() }
    expect(await reader.push(invalid, accepted)).toMatchObject({
      accepted: [project],
      rejected: [{ id: invalid.id, reason: 'SYNC_INVALID_SIGNATURE' }],
      maxCursor: 11
    })
    await reader.device.pull()
    expect(reader.pages).toEqual([2, 4, 10, 11])
    expect(reader.device.getItem(task)).toBeUndefined()
    expect((await reader.manifest()).map((item) => item.serverCursor)).toEqual([4, 9, 11])
    const restored = await reader.device.createItem('task', task, { title: 'restored' })
    expect((await reader.device.push([restored])).maxCursor).toBe(12)
    if ('restart' in target) {
      checkVolume(target.volume, a.vaultKey, 6)
      await target.restart()
    }
    for (const current of [reader, left, client(target, a, 'left')]) {
      await current.device.pull()
      expect(current.device.getLastCursor()).toBe(12)
      expect(current.device.getAllItems().size).toBe(4)
      expect(current.device.getItem(note)?.content.title).toBe('revised')
      expect(current.device.getItem(task)).toEqual(restored)
      expect(current.device.getItem(project)?.content).toEqual({
        title: 'revised project',
        fieldClocks: { title: { [b.deviceId]: 2 } }
      })
      expect(current.device.getItem(settings)?.content).toEqual({ compact: true })
    }
    const rows = await reader.manifest()
    expect(rows.map((row) => [row.id, row.serverCursor])).toEqual([
      [settings, 4],
      [note, 9],
      [project, 11],
      [task, 12]
    ])
    const rightRows = await other.manifest()
    expect(rightRows.map((row) => [row.id, row.serverCursor])).toEqual([
      [note, 5],
      [separate, 6]
    ])
    const used = rows.reduce((sum, row) => sum + row.size, 0)
    expect(await left.json('storage')).toMatchObject({
      used: rightRows.reduce((sum, row) => sum + row.size, used)
    })
    expect(await right.json('vaults/right', undefined, 'DELETE')).toEqual({ success: true })
    expect(await left.json('storage')).toMatchObject({ used })
    expect(await left.json('vaults')).toEqual({
      vaults: [expect.objectContaining({ ...name, itemCount: 4 })]
    })
    expect(await right.json('vaults', second)).toEqual({ success: true })
    expect(await right.manifest()).toEqual([])
    expect((await other.device.push()).accepted).toEqual([note, separate])
    const rejoined = client(target, b, 'right')
    await rejoined.device.pull()
    expect(rejoined.device.getItem(note)?.content.title).toBe('other')
    expect(rejoined.device.getItem(separate)?.content.title).toBe('separate')
    expect(rejoined.device.getLastCursor()).toBe(14)
    expect(await reader.manifest()).toEqual(rows)
  },
  60_000
)
