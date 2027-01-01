import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { constants, createReadStream } from 'node:fs'
import {
  chmod,
  copyFile,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { backup } from 'node:sqlite'
import { z } from 'zod'
import { releasePrivateUpload, type UploadSessionRow } from '../../services/attachment-publication'
import { standaloneDatabase } from '../access'
import { openObjectStore } from '../objects'
import { PrivateSessions, type SessionEvents } from '../owner/sessions'
import { openSnapshot, openSqliteStore } from '../sqlite'
import { checkPrivate, openVolume, readInstance } from '../volume'
import { verifyState } from './verify'

const archive = 'backup-v1.json'
const staged = 'restore-v1.json'
const secret = 'server.json'
const database = 'sync.sqlite'
const privateFile = { mode: 0o600, flag: 'wx', flush: true }
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const commands = z.union([
  z.tuple([z.literal('backup'), z.string().min(1)]),
  z.tuple([z.enum(['verify', 'restore']), z.string().min(1), digest]),
  z.tuple([z.literal('activate'), digest, z.literal('--old-writer-fenced')])
])

type Host = { root: string; origin: string; migrations: string }

async function sync(path: string) {
  await using file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  await file.sync()
}

async function directory(path: string, readOnly = false) {
  if ((await realpath(path)) !== path) throw new Error('Noncanonical directory')
  checkPrivate(path, true, readOnly)
}

async function objectNames(root: string, readOnly = false) {
  const objects = join(root, 'objects')
  await directory(objects, readOnly)
  const names = (await readdir(objects)).toSorted()
  if (names.shift() !== '.index-v1' || names.some((name) => !/^v1-[a-f0-9]{64}$/.test(name)))
    throw new Error('Unexpected object directory')
  return ['.index-v1', ...names].map((name) => join('objects', name))
}

async function copy(root: string, dest: string, name: string, target = name) {
  const source = join(root, name)
  const path = join(dest, target)
  checkPrivate(source, false, true)
  await copyFile(source, path, constants.COPYFILE_EXCL)
  if (target === database) await chmod(path, 0o600)
  await sync(path)
}

async function copyObjects(root: string, dest: string, names: string[]) {
  const objects = join(dest, 'objects')
  await mkdir(objects, { mode: 0o700 })
  for (const name of names) await copy(root, dest, name)
  await sync(objects)
}

// Reconstruct the inventory from a fixed layout. Never interpret an archive field as a path.
async function inspect(host: Host, root: string, marker?: string, expected?: string) {
  await directory(root, marker === archive)
  const entries = await readdir(root)
  const layout = [database, secret, 'objects', ...(marker ? [marker] : [])]
  if (entries.length !== layout.length || entries.some((name) => !layout.includes(name)))
    throw new Error('Incomplete snapshot')
  const names = await objectNames(root, marker !== staged)
  const files = []
  for (const name of [database, secret, ...names]) {
    const path = join(root, name)
    checkPrivate(path, false, marker !== staged || name !== database)
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(path)) hash.update(bytes)
    files.push([name, hash.digest('hex')])
  }
  const inventory = JSON.stringify({ version: 1, files })
  const checksum = createHash('sha256').update(inventory).digest('hex')
  if (marker) {
    const path = join(root, marker)
    checkPrivate(path, false, true)
    if (checksum !== expected || (await readFile(path, 'utf8')) !== inventory)
      throw new Error('Snapshot checksum mismatch')
  }
  const instance = readInstance(join(root, secret), host.origin, true)
  using db = openSnapshot(join(root, database), host.migrations)
  await verifyState(root, db, instance.identity)
  return { names, inventory, checksum, instance }
}

async function capture(host: Host, dest: string) {
  const { root, origin, migrations } = host
  await directory(dirname(dest))
  if (dest.startsWith(root + '/')) throw new Error('Backup must be outside the volume')
  await using resources = new AsyncDisposableStack()
  const volume = await openVolume(root, origin, migrations, resources, 'backup')
  await mkdir(dest, { mode: 0o700 })
  const file = join(dest, database)
  await writeFile(file, '', privateFile)
  await backup(volume.sqlite, file)
  await sync(file)
  await copy(root, dest, 'instance.json', secret)
  await copyObjects(root, dest, await objectNames(root))
  const { inventory, checksum } = await inspect(host, dest)
  await writeFile(join(dest, archive), inventory, privateFile)
  await sync(dest)
  await sync(dirname(dest))
  process.stdout.write(checksum + '\n')
}

async function restore(host: Host, src: string, checksum: string) {
  const { root } = host
  await directory(root)
  if ((await readdir(root)).length) throw new Error('Target not empty')
  const { names, inventory } = await inspect(host, src, archive, checksum)
  // Startup also creates this file exclusively. An interrupted restore never has instance.json.
  await copy(src, root, database)
  await copy(src, root, secret)
  await copyObjects(src, root, names)
  await writeFile(join(root, staged), inventory, privateFile)
  await sync(root)
  await inspect(host, root, staged, checksum)
  process.stdout.write('Restore verified. Fence all previous writers before activation.\n')
}

async function activate(host: Host, checksum: string) {
  const { root, migrations } = host
  const { instance } = await inspect(host, root, staged, checksum)
  const claim = join(root, '.activating')
  await rename(join(root, staged), claim)
  const pending = join(root, '.next-instance')
  instance.identity.generation = randomUUID()
  await writeFile(pending, JSON.stringify(instance), privateFile)
  await using resources = new AsyncDisposableStack()
  const sql = openSqliteStore({
    file: join(root, database),
    migrationsDir: migrations,
    mode: 'cold'
  })
  resources.defer(sql.close)
  const DB = standaloneDatabase(sql.db)
  const STORAGE = resources.use(await openObjectStore(join(root, 'objects'), 'open'))
  // Use the ordinary generation transition while the volume is still unbootable.
  const sessions = new PrivateSessions(
    sql.sqlite,
    instance.identity,
    new EventEmitter<SessionEvents>()
  )
  for (;;) {
    const session = await DB.prepare(
      'SELECT * FROM upload_sessions LIMIT 1'
    ).first<UploadSessionRow>()
    if (!session) break
    await releasePrivateUpload({ DB, STORAGE }, session)
  }
  await verifyState(root, sessions.db, sessions.identity)
  await unlink(claim)
  await unlink(join(root, secret))
  await sync(root)
  await rename(pending, join(root, 'instance.json'))
  await sync(root)
  process.stdout.write('Activated. Start this server only. Sign each device in again.\n')
}

export async function runBackup(host: Host, args: string[]) {
  const command = commands.parse(args)
  switch (command[0]) {
    case 'backup':
      return capture(host, resolve(command[1]))
    case 'verify':
      await inspect(host, resolve(command[1]), archive, command[2])
      process.stdout.write('Backup verified.\n')
      return
    case 'restore':
      return restore(host, resolve(command[1]), command[2])
    case 'activate':
      return activate(host, command[1])
  }
}
