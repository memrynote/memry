import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import fs, { type FileHandle } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const INDEX = '.index-v1'
const OBJECT = /^v1-[a-f0-9]{64}$/
const STAGE = /^\.stage-v1-[a-f0-9-]{36}$/
const READ = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

function missing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

async function privateFile(path: string) {
  const file = await fs.open(path, READ)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink > 1 || stat.mode & 0o077) {
      throw new Error('Expected a private regular object file')
    }
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}

export class Directory {
  private readonly path: string
  private pending = Promise.resolve()

  constructor(
    private readonly root: string,
    private readonly handle: FileHandle
  ) {
    // Linux keeps every lookup relative to this directory even if the mount path changes.
    this.path = process.platform === 'linux' ? `/proc/self/fd/${handle.fd}` : root
  }

  async [Symbol.asyncDispose]() {
    await this.handle.close()
  }

  private async checkRoot() {
    const [opened, current, canonical] = await Promise.all([
      this.handle.stat(),
      fs.lstat(this.root),
      fs.realpath(this.root)
    ])
    if (
      canonical !== this.root ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino ||
      !opened.isDirectory() ||
      opened.mode & 0o077
    )
      throw new Error('Expected a private object directory')
  }

  async *names() {
    await this.checkRoot()
    for await (const entry of await fs.opendir(this.path)) {
      if (OBJECT.test(entry.name)) yield entry.name
    }
  }

  async read(name: string) {
    await this.checkRoot()
    try {
      return await privateFile(join(this.path, name))
    } catch (error) {
      if (missing(error)) return null
      throw error
    }
  }

  // Only the condition check and publication share state. Readers and incoming streams never queue.
  private async commit<T>(action: () => Promise<T>): Promise<T> {
    const previous = this.pending
    const { promise, resolve: release } = Promise.withResolvers<void>()
    this.pending = promise
    await previous
    try {
      await this.checkRoot()
      return await action()
    } finally {
      release()
    }
  }

  async stage<T>(
    name: string,
    write: (file: FileHandle) => Promise<T>,
    publish: () => Promise<boolean>
  ) {
    await this.checkRoot()
    const path = join(this.path, '.stage-v1-' + randomUUID())
    const file = await fs.open(path, 'wx', 0o600)
    let renamed = false
    try {
      let result: T
      try {
        result = await write(file)
        await file.sync()
      } finally {
        await file.close()
      }
      return await this.commit(async () => {
        if (!(await publish())) return null
        const staged = await fs.lstat(path)
        if (!staged.isFile() || staged.nlink !== 1) throw new Error('Invalid staged object')
        await fs.rename(path, join(this.path, name))
        renamed = true
        await this.handle.sync()
        return result
      })
    } finally {
      if (!renamed) {
        await this.checkRoot()
        await fs.unlink(path)
      }
    }
  }

  async remove(names: string[]) {
    await this.commit(async () => {
      for (const name of names) {
        await using file = await this.read(name)
        if (file) await fs.unlink(join(this.path, name))
      }
      await this.handle.sync()
    })
  }

  // The host holds its instance lock before recovery. Only staging files are disposable.
  async recover(requireIndex: boolean) {
    await this.checkRoot()
    let populated = false
    for await (const entry of await fs.opendir(this.path)) {
      if (!entry.isFile()) throw new Error('Unexpected object directory entry')
      if (STAGE.test(entry.name)) await fs.unlink(join(this.path, entry.name))
      else if (OBJECT.test(entry.name)) populated = true
      else if (entry.name !== INDEX) throw new Error('Unknown object storage format')
    }
    await using index = await this.read(INDEX)
    if (index) {
      if ((await index.stat()).size !== 64) throw new Error('Invalid object index key')
      const data = await index.readFile()
      const key = data.subarray(0, 32)
      if (!createHash('sha256').update(key).digest().equals(data.subarray(32))) {
        throw new Error('Corrupted object index key')
      }
      return key
    }
    if (requireIndex || populated) throw new Error('Missing object index key')
    const key = randomBytes(32)
    await this.stage(
      INDEX,
      async (file) => {
        await file.writeFile(Buffer.concat([key, createHash('sha256').update(key).digest()]))
      },
      async () => {
        await using existing = await this.read(INDEX)
        if (existing) throw new Error('Concurrent object store initialization')
        return true
      }
    )
    return key
  }
}

export async function openDirectory(root: string, requireIndex: boolean) {
  if (resolve(root) !== root) throw new TypeError('Expected an absolute canonical directory')
  const directory = new Directory(root, await fs.open(root, READ | constants.O_DIRECTORY))
  try {
    return { directory, secret: await directory.recover(requireIndex) }
  } catch (error) {
    await directory[Symbol.asyncDispose]()
    throw error
  }
}
