import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CreatePropertyDefinitionSchema } from '@memry/contracts/notes-api'
import { PushItemSchema } from '@memry/contracts/sync-api'
import { createSqliteD1 } from '../../../apps/sync-server/src/__tests__/d1-sqlite'
import {
  deleteByPrefix,
  generateAttachmentChunkKey,
  generateAttachmentManifestKey,
  generateCrdtSnapshotKey,
  generateItemBlobKey,
  getBlob,
  putBlob
} from '../../../apps/sync-server/src/services/blob'
import { processPushItem, pullItems } from '../../../apps/sync-server/src/services/sync'
import { standaloneDatabase } from '../../../apps/sync-server/src/standalone/access'
import { openObjectStore } from '../../../apps/sync-server/src/standalone/objects'
import {
  encryptCrdtPacked,
  encryptItemForPush,
  generateSigningKeypair,
  generateVaultKey,
  initCrypto
} from '../src/crypto.js'
import { createTestDevice } from '../src/test-auth.js'

async function volume() {
  return fs.mkdtempDisposable(join(await fs.realpath(tmpdir()), 'memry-objects-'))
}

const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const key = generateAttachmentManifestKey('owner', 'file', 'vault')

it('round trips encrypted records, snapshots, manifests and chunks without exposing names or content', async () => {
  await initCrypto()
  await using dir = await volume()
  const markers = ['synthetic-title-8574', 'synthetic-body-8574', 'synthetic-attachment-8574.txt']
  const logs: string[] = []
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => logs.push(JSON.stringify(args)))
  }
  try {
    const vaultKey = generateVaultKey()
    const { secretKey } = generateSigningKeypair()
    const { pushItem } = encryptItemForPush({
      id: 'note',
      type: 'note',
      operation: 'update',
      content: Buffer.from(markers[0]),
      vaultKey,
      signingSecretKey: secretKey,
      signerDeviceId: 'sender'
    })
    const record = Buffer.from(JSON.stringify(pushItem))
    const snapshot = encryptCrdtPacked(Buffer.from(markers[1]), vaultKey, 'note', secretKey)
    const chunk = encryptCrdtPacked(Buffer.from(markers[2]), vaultKey, 'file', secretKey)
    const objects = new Map<string, Uint8Array>([
      [generateItemBlobKey('owner', 'note', markers[0], 'vault', digest(record)), record],
      [generateCrdtSnapshotKey('owner', 'note', 'vault', 'revision'), snapshot],
      [generateAttachmentChunkKey('owner', 'vault', digest(chunk)), chunk],
      [key, Buffer.from(JSON.stringify({ encryptedManifest: pushItem.encryptedData }))]
    ])
    {
      await using store = await openObjectStore(dir.path)
      for (const [name, bytes] of objects) {
        await putBlob(store, name, Uint8Array.from(bytes).buffer, 'owner')
      }
    }
    await using reopened = await openObjectStore(dir.path)
    for (const [name, bytes] of objects) {
      const obj = await getBlob(reopened, name, 'owner')
      if (!obj) throw new Error('Missing ciphertext')
      expect(obj.size).toBe(bytes.length)
      expect(obj.etag).toBe(digest(bytes))
      expect(obj.checksums.toJSON()).toEqual({ sha256: digest(bytes) })
      expect(Buffer.from(await obj.arrayBuffer()).equals(bytes)).toBe(true)
    }
    for (const name of await fs.readdir(dir.path)) {
      const path = join(dir.path, name)
      expect((await fs.stat(path)).mode & 0o077).toBe(0)
      const stored = await fs.readFile(path)
      for (const marker of markers) {
        expect(name.includes(marker) || stored.includes(marker)).toBe(false)
      }
    }
    expect(markers.some((marker) => logs.join('').includes(marker))).toBe(false)
  } finally {
    vi.restoreAllMocks()
  }
})

// #8574: A property name is a record ID, not a path relative to the object root.
it('preserves distinct property IDs through signed creates and a pull after reopen', async () => {
  await using dir = await volume()
  const sql = createSqliteD1()
  onTestFinished(() => sql.close())
  const db = standaloneDatabase(sql.db)
  const { userId, deviceId, vaultKey, signingSecretKey } = await createTestDevice(
    { getD1: async () => db, createAccessToken: async () => '' },
    { account: 'self-hosted' }
  )
  const ids = ['domain/user', 'domain\\user', 'domain/./user']
  const records = ids.map((id) => {
    const property = CreatePropertyDefinitionSchema.parse({ name: id, type: 'text' })
    return PushItemSchema.parse(
      encryptItemForPush({
        id,
        type: 'property_definition',
        operation: 'create',
        content: Buffer.from(JSON.stringify(property)),
        vaultKey,
        signingSecretKey,
        signerDeviceId: deviceId,
        clock: { [deviceId]: 1 }
      }).pushItem
    )
  })
  {
    await using store = await openObjectStore(dir.path)
    for (const record of records) {
      const result = await processPushItem(db, store, userId, deviceId, record)
      expect.soft(result, record.id).toMatchObject({ accepted: true })
    }
  }
  await using reopened = await openObjectStore(dir.path)
  const { items } = await pullItems(db, reopened, userId, ids, 'default', ['property_definition'])
  expect(items.map((item) => item.id)).toEqual(ids)
  const names = (await reopened.list()).objects.map((object) => object.key)
  for (const record of records) {
    expect(names).toContainEqual(expect.stringContaining('/' + record.id + '/'))
    expect(
      items.find((item) => item.id === record.id)?.blob.encryptedData === record.encryptedData
    ).toBe(true)
  }
})

it('pins a streaming reader to one generation while a replacement streams in and is deleted', async () => {
  await using dir = await volume()
  await using store = await openObjectStore(dir.path)
  const before = randomBytes(300_000)
  const after = randomBytes(240_000)
  await store.put(key, before)
  const reader = (await store.get(key))?.body.getReader()
  if (!reader) throw new Error('Missing reader')
  const first = await reader.read()
  if (first.done) throw new Error('Missing first block')
  expect(first.value.byteLength).toBeLessThan(before.length)
  const upload = new TransformStream<Uint8Array, Uint8Array>()
  const writer = upload.writable.getWriter()
  const pending = store.put(key, upload.readable)
  await writer.write(after.subarray(0, 40_000))
  expect((await store.head(key))?.etag).toBe(digest(before))
  await writer.write(after.subarray(40_000))
  await writer.close()
  await pending
  expect((await store.head(key))?.etag).toBe(digest(after))
  await store.delete(key)
  const parts = [first.value]
  for (;;) {
    const next = await reader.read()
    if (next.done) break
    parts.push(next.value)
  }
  expect(Buffer.concat(parts).equals(before)).toBe(true)
  await store.delete(key)
  expect(await getBlob(store, key, 'owner')).toBeNull()
  expect(await store.head(key)).toBeNull()
})

it('returns only requested bytes and rejects invalid or unbounded offsets', async () => {
  await using dir = await volume()
  await using store = await openObjectStore(dir.path)
  const data = randomBytes(24)
  await store.put(key, data)
  for (const [range, offset, length] of [
    [{ offset: 2, length: 3 }, 2, 3],
    [{ offset: 20 }, 20, 4],
    [{ offset: 21, length: 90 }, 21, 3],
    [{ suffix: 2 }, 22, 2],
    [{ suffix: 40 }, 0, 24]
  ] as const) {
    const obj = await store.get(key, { range })
    if (!obj) throw new Error('Missing range')
    expect(obj.range).toEqual({ offset, length })
    expect(obj.size).toBe(24)
    expect(Buffer.from(await obj.bytes()).equals(data.subarray(offset, offset + length))).toBe(true)
  }
  for (const range of [
    { offset: 24 },
    { offset: -1 },
    { length: 0 },
    { suffix: Infinity },
    { offset: 1.5 }
  ]) {
    await expect(store.get(key, { range })).rejects.toThrow(RangeError)
  }
})

it('deduplicates retries and tests the ETag at publication, not before streaming', async () => {
  await using dir = await volume()
  await using store = await openObjectStore(dir.path)
  const original = randomBytes(36)
  const etag = digest(original)
  const upload = new TransformStream<Uint8Array, Uint8Array>()
  const writer = upload.writable.getWriter()
  const slow = store.put(key, upload.readable, { onlyIf: { etagDoesNotMatch: '*' } })
  await writer.write(randomBytes(4))
  await store.put(key, original, { sha256: etag })
  await writer.close()
  expect(await slow).toBeNull()
  await store.put(key, original)
  expect((await store.list()).objects).toHaveLength(1)
  const writes = await Promise.all(
    [1, 2].map(() => store.put(key, randomBytes(64), { onlyIf: { etagMatches: etag } }))
  )
  const winner = writes.filter((result) => result !== null)
  expect(winner).toHaveLength(1)
  expect((await store.head(key))?.etag).toBe(winner[0].etag)
  const stale = await store.get(key, { onlyIf: { etagMatches: etag } })
  expect(stale && 'body' in stale).toBe(false)
})

it('keeps the previous generation on disk full, digest failure or an oversized stream', async () => {
  await using dir = await volume()
  await using store = await openObjectStore(dir.path)
  const original = randomBytes(120)
  await store.put(key, original)
  const files = await fs.readdir(dir.path)
  const fault = vi
    .spyOn(fs, 'rename')
    .mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
  try {
    await expect(store.put(key, randomBytes(60))).rejects.toMatchObject({ code: 'ENOSPC' })
  } finally {
    fault.mockRestore()
  }
  await expect(store.put(key, randomBytes(64), { sha256: digest(original) })).rejects.toThrow(
    /checksum/
  )
  const block = randomBytes(1024 * 1024)
  let cancelled = false
  let remaining = 34
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (remaining-- > 0) controller.enqueue(block)
      else controller.close()
    },
    cancel() {
      cancelled = true
    }
  })
  await expect(store.put(key, stream)).rejects.toThrow(RangeError)
  expect(cancelled).toBe(true)
  expect(new Set(await fs.readdir(dir.path))).toEqual(new Set(files))
  expect((await store.head(key))?.etag).toBe(digest(original))
})

it('reports failed file or directory sync and leaves only a whole generation after restart', async () => {
  await using dir = await volume()
  const before = randomBytes(128)
  const replacement = randomBytes(64)
  const open = fs.open
  let fail: 'file' | 'directory' | undefined
  const fault = vi.spyOn(fs, 'open').mockImplementation(async (path, ...args) => {
    const file = await open(path, ...args)
    const kind = path === dir.path ? 'directory' : 'file'
    const sync = file.sync.bind(file)
    file.sync = async () => {
      if (kind === fail) throw Object.assign(new Error('sync failed'), { code: 'EIO' })
      await sync()
    }
    return file
  })
  try {
    await using store = await openObjectStore(dir.path)
    await store.put(key, before)
    fail = 'file'
    await expect(store.put(key, replacement)).rejects.toMatchObject({ code: 'EIO' })
    expect((await store.head(key))?.etag).toBe(digest(before))
    fail = 'directory'
    await expect(store.put(key, replacement)).rejects.toMatchObject({ code: 'EIO' })
  } finally {
    fault.mockRestore()
  }
  await using recovered = await openObjectStore(dir.path)
  expect((await recovered.head(key))?.etag).toBe(digest(replacement))
  expect((await recovered.put(key, replacement))?.etag).toBe(digest(replacement))
})

it('recovers only abandoned staging files after the writer process stops mid-stream', async () => {
  await using dir = await volume()
  const original = randomBytes(256)
  {
    await using store = await openObjectStore(dir.path)
    await store.put(key, original)
  }
  const files = await fs.readdir(dir.path)
  const child = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '-e',
      `
    const { openObjectStore } = require(process.argv[1])
    openObjectStore(process.argv[2]).then(store => {
      let sent = false
      return store.put(process.argv[3], new ReadableStream({
        pull(controller) {
          if (sent) process.exit(41)
          controller.enqueue(crypto.getRandomValues(new Uint8Array(1024)))
          sent = true
        }
      }, { highWaterMark: 0 }))
    })
  `,
      join(import.meta.dirname, '../../../apps/sync-server/src/standalone/objects/index.ts'),
      dir.path,
      key
    ],
    { timeout: 15_000 }
  )
  expect(child.status).toBe(41)
  const abandoned = (await fs.readdir(dir.path)).filter((name) => !files.includes(name))
  expect(abandoned).toHaveLength(1)
  expect((await fs.stat(join(dir.path, abandoned[0]))).size).toBe(1024)
  await using recovered = await openObjectStore(dir.path)
  expect(new Set(await fs.readdir(dir.path))).toEqual(new Set(files))
  expect((await recovered.head(key))?.etag).toBe(digest(original))
})

it('fails closed on payload damage, truncation and a missing index, without resetting the store', async () => {
  await using dir = await volume()
  let path: string
  {
    await using store = await openObjectStore(dir.path)
    const [index] = await fs.readdir(dir.path)
    await store.put(key, randomBytes(80))
    const file = (await fs.readdir(dir.path)).find((name) => name !== index)
    if (!file) throw new Error('Missing committed object')
    path = join(dir.path, file)
    const data = await fs.readFile(path)
    data[0] ^= 1
    await fs.writeFile(path, data)
    await expect(store.get(key, { range: { offset: 8 } })).rejects.toThrow(/checksum/)
    await expect(store.head(key)).rejects.toThrow(/checksum/)
    await fs.truncate(path, 1)
    await expect(store.get(key)).rejects.toThrow(/Incomplete/)
    await fs.unlink(join(dir.path, index))
  }
  await expect(openObjectStore(dir.path)).rejects.toThrow(/Missing object index/)
  expect((await fs.stat(path)).size).toBe(1)
})

it('refuses traversal and symlinked files and directories for reads, writes and deletion', async () => {
  await using dir = await volume()
  const root = join(dir.path, 'objects')
  const outside = join(dir.path, 'outside')
  await fs.mkdir(root, { mode: 0o700 })
  await fs.mkdir(outside, { mode: 0o700 })
  const link = join(dir.path, 'link')
  await fs.symlink(root, link)
  await expect(openObjectStore(link)).rejects.toThrow(/ELOOP|ENOTDIR/)
  await using store = await openObjectStore(root)
  const [index] = await fs.readdir(root)
  for (const invalid of ['', '../outside', '/outside', 'a/../outside', 'a\\outside', 'a\0b']) {
    await expect(store.put(invalid, randomBytes(8))).rejects.toThrow(TypeError)
  }
  await store.put(key, randomBytes(32))
  const file = (await fs.readdir(root)).find((name) => name !== index)
  if (!file) throw new Error('Missing committed object')
  const path = join(root, file)
  const sentinel = join(outside, file)
  await fs.rename(path, sentinel)
  const original = await fs.readFile(sentinel)
  await fs.symlink(sentinel, path)
  await expect(store.get(key)).rejects.toMatchObject({ code: 'ELOOP' })
  await expect(store.head(key)).rejects.toMatchObject({ code: 'ELOOP' })
  await expect(store.put(key, randomBytes(12))).rejects.toMatchObject({ code: 'ELOOP' })
  await expect(store.delete(key)).rejects.toMatchObject({ code: 'ELOOP' })
  await fs.rename(root, join(dir.path, 'moved'))
  await fs.symlink(outside, root)
  await expect(store.get(key)).rejects.toThrow(/private object directory/)
  await expect(store.put(key, randomBytes(12))).rejects.toThrow(/private object directory/)
  await expect(store.delete(key)).rejects.toThrow(/private object directory/)
  expect((await fs.readFile(sentinel)).equals(original)).toBe(true)
  expect(await fs.readdir(outside)).toEqual([file])
})

it('paginates prefix cleanup across deletes without dropping a sibling vault', async () => {
  await using dir = await volume()
  await using store = await openObjectStore(dir.path)
  const prefix = 'owner/vaults/vault/'
  const sibling = generateAttachmentManifestKey('owner', 'file', 'vault2')
  for (const name of [key, sibling, prefix + 'a', prefix + 'b', prefix + 'c'])
    await store.put(name, randomBytes(16))
  const page = await store.list({ prefix, limit: 2 })
  if (!page.truncated) throw new Error('Expected a second page')
  expect(page.objects.map((obj) => obj.key)).toEqual([prefix + 'a', key])
  await store.delete(page.objects.map((obj) => obj.key))
  const next = await store.list({ prefix, limit: 2, cursor: page.cursor })
  expect(next.objects.map((obj) => obj.key)).toEqual([prefix + 'b', prefix + 'c'])
  expect(await deleteByPrefix(store, prefix, 'owner')).toBe(2)
  expect((await store.list()).objects.map((obj) => obj.key)).toEqual([sibling])
})
