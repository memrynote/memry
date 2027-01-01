import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID } from 'node:crypto'
import {
  accessSync,
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

import { SelfHostedIdentitySchema } from '@memry/contracts/self-hosted'
import { openObjectStore } from './objects'
import { openSqliteStore } from './sqlite'

const instanceSchema = z.object({
  version: z.literal(1),
  identity: SelfHostedIdentitySchema,
  privateKey: z.string(),
  publicKey: z.string()
})

export function checkPrivate(path: string, directory: boolean, readOnly = false) {
  const stat = lstatSync(path)
  if (
    (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077 ||
    (!readOnly && !(stat.mode & 0o200))
  ) {
    throw new Error('Expected private writable storage')
  }
  accessSync(path, readOnly ? constants.R_OK : constants.R_OK | constants.W_OK)
}

export function readInstance(path: string, origin: string, readOnly = false) {
  checkPrivate(path, false, readOnly)
  const instance = instanceSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
  const key = createPrivateKey(instance.privateKey)
  if (
    instance.identity.origin !== origin ||
    instance.identity.instanceId === instance.identity.generation ||
    key.asymmetricKeyType !== 'ed25519' ||
    createPublicKey(key).export({ type: 'spki', format: 'pem' }) !== instance.publicKey
  ) {
    throw new Error('Invalid instance or configured origin')
  }
  return instance
}

function initialize(root: string, path: string, origin: string) {
  const keys = generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
  const instance = {
    version: 1,
    identity: { origin, instanceId: randomUUID(), generation: randomUUID() },
    ...keys
  }
  writeFileSync(path, JSON.stringify(instance), { mode: 0o600, flag: 'wx', flush: true })
  const dir = openSync(root, constants.O_DIRECTORY)
  try {
    fsyncSync(dir)
  } finally {
    closeSync(dir)
  }
  return instance
}

export async function openVolume(
  root: string,
  origin: string,
  migrationsDir: string,
  resources: AsyncDisposableStack,
  purpose: 'serve' | 'backup' = 'serve'
) {
  if (realpathSync(root) !== root) throw new Error('Expected canonical data directory')
  checkPrivate(root, true)
  const file = join(root, 'sync.sqlite')
  const objects = join(root, 'objects')
  const path = join(root, 'instance.json')
  const mode = purpose === 'serve' && readdirSync(root).length === 0 ? 'create' : 'open'
  const existing = mode === 'open' ? readInstance(path, origin) : undefined
  if (existing) {
    checkPrivate(file, false)
    for (const suffix of ['-journal', '-wal', '-shm']) {
      if (lstatSync(file + suffix, { throwIfNoEntry: false })) checkPrivate(file + suffix, false)
    }
    checkPrivate(objects, true)
  }

  // SQLite exclusively creates the first file and holds the writer lock through object recovery.
  // Publish identity last. A partially initialized volume must never become a new instance.
  const sql = openSqliteStore({ file, mode: purpose === 'backup' ? 'cold' : mode, migrationsDir })
  resources.defer(sql.close)
  if (!existing) mkdirSync(objects, { mode: 0o700 })
  const STORAGE = resources.use(await openObjectStore(objects, mode))
  const instance = existing ?? initialize(root, path, origin)
  return {
    identity: instance.identity,
    JWT_PUBLIC_KEY: instance.publicKey,
    JWT_PRIVATE_KEY: instance.privateKey,
    DB: sql.db,
    sqlite: sql.sqlite,
    STORAGE
  }
}
