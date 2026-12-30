import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile
} from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { z } from 'zod'
import { SelfHostedIdentitySchema, type SelfHostedIdentity } from '@memry/contracts/self-hosted'
import { openVolume } from '../volume'

const retired = z.strictObject({ removed: SelfHostedIdentitySchema })

async function confirm({ origin, instanceId }: SelfHostedIdentity) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const reply = await terminal.question(
      `Server: ${origin}\nInstance: ${instanceId}\nPermanently erase the owner, all vaults and all credentials. This cannot be undone.\nType DELETE ${instanceId} to confirm: `
    )
    if (reply !== `DELETE ${instanceId}`) throw new Error('Not confirmed')
  } finally {
    terminal.close()
  }
}

async function checkPrivate(path: string, directory: boolean) {
  const stat = await lstat(path)
  if (
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077 ||
    (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
  )
    throw new Error('Expected private storage')
}

export async function removeOwner(root: string, origin: string, migrations: string) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || (await realpath(root)) !== root)
    throw new Error('Interactive terminal and canonical volume required')
  const path = join(root, 'instance.json')
  await checkPrivate(root, true)
  await checkPrivate(path, false)
  await using dir = await open(root, constants.O_DIRECTORY | constants.O_NOFOLLOW)
  const receipt = retired.safeParse(JSON.parse(await readFile(path, 'utf8')))
  if (receipt.success) {
    if (receipt.data.removed.origin !== origin) throw new Error('Wrong origin')
    await confirm(receipt.data.removed)
  } else {
    await using resources = new AsyncDisposableStack()
    const { identity, sqlite } = await openVolume(root, origin, migrations, resources)
    const owners = sqlite.prepare('SELECT auth_method FROM users LIMIT 2').all()
    const authority = sqlite.prepare('SELECT instance_id, generation FROM private_authority').get()
    if (
      owners.length !== 1 ||
      owners[0].auth_method !== 'operator' ||
      authority?.instance_id !== identity.instanceId ||
      authority.generation !== identity.generation
    )
      throw new Error('Invalid owner or instance')
    await confirm(identity)
    // Publish the terminal state under the exclusive writer lock. Old and new servers
    // both refuse this identity, including after a crash partway through erasure.
    const temp = join(root, '.retire-' + randomUUID())
    await writeFile(temp, JSON.stringify({ removed: identity }), {
      flag: 'wx',
      mode: 0o600,
      flush: true
    })
    await rename(temp, path)
    await dir.sync()
  }
  const objects = join(root, 'objects')
  if ((await readdir(root)).includes('objects')) {
    await checkPrivate(objects, true)
    for (const name of await readdir(objects)) {
      if (!/^(?:v1-[a-f0-9]{64}|\.index-v1|\.stage-v1-[a-f0-9-]{36})$/.test(name))
        throw new Error('Unknown object')
      await unlink(join(objects, name))
    }
    await rmdir(objects)
  }
  for (const file of [
    'sync.sqlite-journal',
    'sync.sqlite-wal',
    'sync.sqlite-shm',
    'sync.sqlite',
    'operator.sock'
  ])
    await rm(join(root, file), { force: true })
  await dir.sync()
  process.stdout.write('Owner data removed. This volume cannot be reused for sign-in.\n')
}
