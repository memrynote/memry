import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundlePortableHost, seedPortableVolume } from '../scripts/portable/fixture.js'
import { deriveVaultKey, initCrypto } from './crypto.js'
import type { DeviceIdentity } from './types.js'

export interface Standalone {
  origin: URL
  sender: DeviceIdentity
  receiver: DeviceIdentity
  masterKey: Uint8Array
}

/** The #8569 prototype, not a private-auth server. No Worker or R2 in this path. */
export async function withStandalone<T>(
  run: (target: Standalone) => Promise<T>,
  options: { userId?: string } = {}
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'memry-standalone-'))
  try {
    const host = join(root, 'host.mjs')
    const volume = join(root, 'data')
    await bundlePortableHost(host)
    await initCrypto()
    const masterKey = crypto.getRandomValues(new Uint8Array(32))
    const devices = await seedPortableVolume(volume, {
      ...options,
      vaultKey: deriveVaultKey(masterKey)
    })
    const child = fork(host, [volume], {
      cwd: root,
      env: {},
      execArgv: [],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    })
    // Wait for the process, not `close`: a manually disconnected IPC channel
    // is not counted as closed by Node's ChildProcess.
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', resolve)
      child.once('error', () => resolve(null))
    })
    try {
      const port: unknown = await Promise.race([
        once(child, 'message', { signal: AbortSignal.timeout(60_000) }).then(
          ([message]) => message
        ),
        exited.then((code) => {
          throw new Error(`Portable host exited before listening (${code})`)
        })
      ])
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Portable host did not report a TCP port')
      }
      const origin = new URL(`http://127.0.0.1:${port}`)
      return await run({ origin, masterKey, ...devices })
    } finally {
      if (child.connected) child.disconnect()
      const kill = setTimeout(() => child.kill('SIGKILL'), 5_000)
      try {
        await exited
      } finally {
        clearTimeout(kill)
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
