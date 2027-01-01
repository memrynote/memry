import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DeviceListResponseSchema } from '@memry/contracts/auth-api'
import { UploadInitResponseSchema } from '@memry/contracts/blob-api'
import { expect, it } from 'vitest'
import { openObjectStore } from '../../../apps/sync-server/src/standalone/objects'
import { encryptCrdtPacked } from '../src/crypto'
import { PrivateProtocolDriver, readPrivateIdentity } from '../src/private-protocol'
import { createRecoveryKey, recoverVaultKey } from '../src/private-recovery'
import { SimulatedDevice } from '../src/simulated-device'
import { clock, fixture, result, terminal } from './private-proxy'
import { boot, installation, start, type Installation } from './standalone-host'

function command(volume: Installation, origin: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync('bin/memry-sync', args, {
    cwd: volume.root,
    env: { PATH: process.env.PATH, MEMRY_SYNC_ORIGIN: origin, MEMRY_SYNC_DATA_DIR: volume.dir },
    encoding: 'utf8',
    timeout: 10_000
  })
  expect(/PRIVATE KEY|eyJ[A-Za-z0-9_-]+\./.test(stdout + stderr)).toBe(false)
  if (status === 1 && stderr.includes('Operation failed')) return null
  expect(status).toBe(0)
  return stdout.trim()
}

async function setup(resources: AsyncDisposableStack) {
  const host = await fixture(resources)
  const { driver, credential, origin } = host
  const login = await driver.exchangeOperatorCredential(credential())
  const owner = await driver.registerDevice(login)
  const { key, phrase } = createRecoveryKey()
  await driver.configureKey(owner.accessToken, key)
  const device = new SimulatedDevice(
    {
      ...owner,
      userId: login.grant.userId,
      signingSecretKey: login.signingSecretKey,
      signingPublicKey: Buffer.from(login.devicePublicKey, 'base64'),
      authPublicKeyBase64: login.devicePublicKey,
      vaultKey: recoverVaultKey(phrase, key)
    },
    (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      return fetch(origin + url.pathname + url.search, { ...init, redirect: 'error' })
    }
  )
  const id = crypto.randomUUID()
  await device.createItem('note', id, { title: 'Cold archive synthetic title' })
  expect((await device.push()).accepted).toEqual([id])
  return { ...host, owner, phrase, id, device, archive: join(host.volume.root, 'snapshot') }
}

it('refuses a live writer, verifies before staging and requires intact data and explicit activation', async () => {
  await using resources = new AsyncDisposableStack()
  const { volume, origin, stop, archive } = await setup(resources)
  const target = installation()
  const run = (...args: string[]) => command(target, origin, ...args)
  expect(command(volume, origin, 'backup', archive)).toBeNull()
  expect(existsSync(archive)).toBe(false)
  await stop()
  const checksum = command(volume, origin, 'backup', archive)
  if (!checksum) throw new Error('Stopped backup failed')
  expect(run('verify', archive, checksum)).toBeTruthy()
  expect(command(volume, origin, 'backup', archive)).toBeNull()
  expect(command(volume, origin, 'restore', archive, checksum)).toBeNull()
  expect(command(target, 'https://other.example.test', 'verify', archive, checksum)).toBeNull()
  expect(run('restore', archive, randomBytes(32).toString('hex'))).toBeNull()
  const object = readdirSync(join(archive, 'objects')).find((name) => name.startsWith('v1-'))
  if (!object) throw new Error('Missing captured note')
  const inventory = join(archive, 'backup-v1.json')
  const originalInventory = readFileSync(inventory, 'utf8')
  writeFileSync(inventory, originalInventory.replace('"version":1', '"version":2'))
  expect(run('restore', archive, checksum)).toBeNull()
  writeFileSync(inventory, originalInventory)
  chmodSync(inventory, 0o644)
  expect(run('restore', archive, checksum)).toBeNull()
  chmodSync(inventory, 0o600)
  const names = ['server.json', 'objects/.index-v1', 'sync.sqlite', 'objects/' + object]
  for (const name of names) {
    const path = join(archive, name)
    const bytes = readFileSync(path)
    expect(bytes.includes('Cold archive synthetic title')).toBe(false)
    writeFileSync(path, bytes.subarray(1))
    expect(run('restore', archive, checksum)).toBeNull()
    expect(readdirSync(target.dir)).toEqual([])
    writeFileSync(path, bytes)
  }
  const original = join(volume.dir, 'objects', object)
  const outside = join(volume.root, 'outside')
  renameSync(original, outside)
  expect(command(volume, origin, 'backup', archive + '-incomplete')).toBeNull()
  renameSync(outside, original)
  expect(run('restore', archive, checksum)).toBeTruthy()
  expect(run('restore', archive, checksum)).toBeNull()
  const options = { MEMRY_SYNC_ORIGIN: origin }
  expect((await boot(target, options)).ready).toBe(false)
  const activate = () => run('activate', checksum, '--old-writer-fenced')
  expect(run('activate', checksum)).toBeNull()
  for (const name of names) {
    const path = join(target.dir, name)
    renameSync(path, outside)
    expect(activate()).toBeNull()
    expect((await boot(target, options)).ready).toBe(false)
    renameSync(outside, path)
  }
  // #8594: reject non-writable storage before consuming the staged activation.
  for (const [path, mode] of [
    [join(target.dir, 'objects'), 0o700],
    [target.file, 0o600]
  ] as const) {
    chmodSync(path, mode & ~0o200)
    try {
      expect(activate()).toBeNull()
      expect((await boot(target, options)).ready).toBe(false)
    } finally {
      chmodSync(path, mode)
    }
  }
  expect(activate()).toBeTruthy()
  expect(activate()).toBeNull()
  const server = await start(target, options)
  expect((await boot(target, options)).ready).toBe(false)
  await server.stop()
})

// #8594: an internally intact object can still belong to a different row.
it('checks record and snapshot identities before publishing, including legacy keys', async () => {
  await using resources = new AsyncDisposableStack()
  const { volume, origin, stop, archive, device, id } = await setup(resources)
  const other = crypto.randomUUID()
  await device.createItem('note', other, { title: 'Cold archive synthetic other' })
  expect((await device.push()).accepted).toEqual([other])
  const { vaultKey, signingSecretKey, accessToken } = device.identity
  const snapshot = encryptCrdtPacked(Buffer.from('body'), vaultKey, id, signingSecretKey)
  const sent = await fetch(origin + '/sync/crdt/snapshot', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ noteId: id, snapshot: Buffer.from(snapshot).toString('base64') })
  })
  expect(sent.ok).toBe(true)
  await stop()
  const backup = (path: string) => command(volume, origin, 'backup', path)
  expect(backup(archive)).toBeTruthy()
  const pristine = join(archive, 'sync.sqlite')
  {
    using db = new DatabaseSync(pristine, { readOnly: true })
    expect(
      db
        .prepare(
          'SELECT COUNT(DISTINCT size_bytes) AS sizes, COUNT(DISTINCT content_hash) AS hashes FROM sync_items'
        )
        .get()
    ).toMatchObject({ sizes: 1, hashes: 2 })
  }
  for (const [name, sql] of Object.entries({
    record:
      'UPDATE sync_items SET blob_key = (SELECT blob_key FROM sync_items WHERE item_id <> ?1) WHERE item_id = ?1',
    type: "UPDATE sync_items SET item_type = 'task' WHERE item_id = ?1",
    scope: "UPDATE sync_items SET vault_id = 'other' WHERE item_id = ?1",
    envelope:
      'UPDATE crdt_snapshots SET (blob_key, size_bytes) = (SELECT blob_key, size_bytes FROM sync_items WHERE item_id = ?1)',
    note: "UPDATE crdt_snapshots SET note_id = 'other' WHERE note_id = ?1",
    vault: "UPDATE crdt_snapshots SET vault_id = 'other' WHERE note_id = ?1",
    revision: "UPDATE crdt_snapshots SET revision = 'other' WHERE note_id = ?1"
  })) {
    copyFileSync(pristine, volume.file)
    {
      using db = new DatabaseSync(volume.file)
      expect(db.prepare(sql).run({ '?1': id }).changes).toBe(1)
    }
    expect.soft(backup(archive + name) === null, name).toBe(true)
  }
  copyFileSync(pristine, volume.file)
  {
    using db = new DatabaseSync(volume.file)
    await using store = await openObjectStore(join(volume.dir, 'objects'), 'open')
    const prefix = device.identity.userId + '/vaults/default/'
    for (const [item, key] of [
      [id, prefix + 'items/' + id],
      [other, prefix + 'items-v2/note/' + other]
    ]) {
      const row = db.prepare('SELECT blob_key FROM sync_items WHERE item_id = ?').get(item)
      const payload = await store.get(String(row?.blob_key))
      if (!payload) throw new Error('Missing record')
      await store.put(key, await payload.arrayBuffer())
      db.prepare('UPDATE sync_items SET blob_key = ? WHERE item_id = ?').run(key, item)
    }
    const fixed = prefix + 'crdt/' + id + '/snapshot'
    await store.put(fixed, snapshot)
    db.prepare("UPDATE crdt_snapshots SET blob_key = ?, revision = ''").run(fixed)
  }
  expect(backup(archive + '-legacy')).toBeTruthy()
  {
    using db = new DatabaseSync(volume.file)
    db.prepare(
      'UPDATE sync_items SET content_hash = (SELECT content_hash FROM sync_items WHERE item_id = ?) WHERE item_id = ?'
    ).run(other, id)
  }
  expect(backup(archive + '-hash')).toBeNull()
})

it('retires captured credentials, grants, revoked devices and unfinished uploads before readiness', async () => {
  await using resources = new AsyncDisposableStack()
  const { volume, origin, owner, phrase, credential, driver, proxy, stop, archive } =
    await setup(resources)
  const prior = await readPrivateIdentity(origin)
  const peer = await driver.recoverDevice(
    await driver.exchangeOperatorCredential(credential()),
    phrase
  )
  const pending = await driver.exchangeOperatorCredential(credential())
  const oldCode = credential()
  const headers = { Authorization: 'Bearer ' + owner.accessToken, 'X-Memry-Vault-Id': 'default' }
  const upload = origin + '/sync/attachments/upload/'
  const opened = await fetch(upload + 'initiate', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      attachmentId: crypto.randomUUID(),
      filename: 'attachment',
      totalSize: 100,
      chunkCount: 1,
      encryptedSize: 140,
      chunkHashes: [randomBytes(32).toString('hex')]
    })
  })
  expect(opened.status).toBe(201)
  const { sessionId } = UploadInitResponseSchema.parse(await opened.json())
  expect((await fetch(upload + sessionId, { headers })).status).toBe(200)
  await stop()
  const checksum = command(volume, origin, 'backup', archive)
  if (!checksum) throw new Error('Backup failed')
  const options = { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: clock(0) }
  // #8594: a private read-only archive must restore into a writable installation.
  for (const name of ['sync.sqlite', 'server.json', 'objects/.index-v1']) {
    chmodSync(join(archive, name), 0o400)
  }
  expect(command(volume, origin, 'verify', archive, checksum)).toBeTruthy()
  const old = await start(volume, options)
  proxy.forwardTo(old.port)
  expect(
    (await fetch(origin + '/devices/' + peer.deviceId, { method: 'DELETE', headers })).ok
  ).toBe(true)
  expect(await result(driver.access(peer.accessToken))).toBe('403 AUTH_DEVICE_REVOKED')
  await old.stop()
  const target = installation()
  expect(command(target, origin, 'restore', archive, checksum)).toBeTruthy()
  expect(command(target, origin, 'activate', checksum, '--old-writer-fenced')).toBeTruthy()
  const restored = await start(target, options)
  proxy.forwardTo(restored.port)
  const identity = await readPrivateIdentity(origin)
  expect(identity.instanceId).toBe(prior.instanceId)
  expect(identity.generation).not.toBe(prior.generation)
  const fresh = new PrivateProtocolDriver(identity)
  for (const session of [owner, peer]) {
    expect(await result(fresh.access(session.accessToken))).toBe('409 INSTANCE_RESTORED')
    expect(await result(fresh.refresh(session.refreshToken))).toBe('409 INSTANCE_RESTORED')
  }
  expect(await result(fresh.exchangeOperatorCredential(oldCode))).toBe('409 INSTANCE_RESTORED')
  expect(
    (
      await fetch(origin + '/auth/recovery-info', {
        headers: { Authorization: 'Bearer ' + pending.grant.setupToken }
      })
    ).status
  ).toBe(409)
  const code = terminal(target).stdout.match(/[a-f0-9]{64}/)?.[0]
  if (!code) throw new Error('Login unavailable')
  const login = await fresh.exchangeOperatorCredential(code)
  expect(login.grant.userId === pending.grant.userId).toBe(true)
  const session = await fresh.recoverDevice(login, phrase)
  const authorized = { ...headers, Authorization: 'Bearer ' + session.accessToken }
  const list = await fetch(origin + '/devices', { headers: authorized })
  expect(DeviceListResponseSchema.parse(await list.json()).devices.map((row) => row.id)).toEqual([
    session.deviceId
  ])
  expect((await fetch(upload + sessionId, { headers: authorized })).status).toBe(404)
  await restored.stop()
})
