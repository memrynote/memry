import { execFile, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { readFile } from 'node:fs/promises'
import { request } from 'node:http'
import { createServer } from 'node:https'
import { join } from 'node:path'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { promisify } from 'node:util'
import { expect } from 'vitest'
import {
  PrivateProtocolDriver,
  PrivateProtocolError,
  readPrivateIdentity
} from '../src/private-protocol'
import { host, listen, installation, start, type Installation } from './standalone-host'

export async function privateProxy(root: string, resources: AsyncDisposableStack) {
  let port = 0
  let drop: string | undefined
  let hold: { path: string; arrived: () => void; resume: Promise<void> } | undefined
  type Tunnel = { resume: () => void; drop: () => void }
  let pauseNext: ((tunnel: Tunnel) => void) | undefined
  const key = join(root, 'key.pem')
  const certPath = join(root, 'cert.pem')
  await promisify(execFile)(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=' + crypto.randomUUID(),
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      key,
      '-out',
      certPath
    ],
    { timeout: 10_000 }
  )
  const cert = await readFile(certPath)
  const proxy = resources.use(createServer({ cert, key: await readFile(key) }))
  const origin = `https://${host}:${await listen(proxy)}`
  proxy.on('request', (req, res) => {
    const upstream = request(
      { host, port, path: req.url, method: req.method, headers: req.headers },
      (response) => {
        if (drop && req.url === drop && response.statusCode === 200) {
          drop = undefined
          response.resume()
          res.destroy()
          return
        }
        const forward = () => {
          res.writeHead(response.statusCode ?? 502, response.headers)
          response.pipe(res)
        }
        if (hold && req.url === hold.path) {
          hold.arrived()
          void hold.resume.then(forward)
          hold = undefined
        } else forward()
      }
    )
    upstream.on('error', () => res.destroy())
    req.pipe(upstream)
  })
  let blocked = false
  proxy.on('upgrade', (req, client, head) => {
    client.on('error', () => client.destroy())
    if (blocked) {
      client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
      return
    }
    const upstream = request({ host, port, path: req.url, headers: req.headers })
    upstream.once('response', (res) => {
      res.resume()
      client.end(`HTTP/1.1 ${res.statusCode} ${res.statusMessage}\r\nConnection: close\r\n\r\n`)
    })
    upstream.once('error', () => client.destroy())
    upstream.once('upgrade', (res, server, rest) => {
      server.on('error', () => client.destroy())
      client.once('close', () => server.destroy())
      server.once('close', () => client.end())
      client.write('HTTP/1.1 101 Switching Protocols\r\n')
      for (let i = 0; i < res.rawHeaders.length; i += 2) {
        client.write(`${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}\r\n`)
      }
      client.write('\r\n')
      if (rest.length) client.write(rest)
      if (head.length) server.write(head)
      client.pipe(server)
      if (pauseNext) {
        pauseNext({ resume: () => server.pipe(client), drop: () => server.destroy() })
        pauseNext = undefined
      } else server.pipe(client)
    })
    upstream.end()
  })
  const previous = getCACertificates()
  resources.defer(() => setDefaultCACertificates(previous))
  setDefaultCACertificates([...previous, cert])
  return {
    origin,
    pauseNextSocket() {
      return new Promise<Tunnel>((resolve) => {
        pauseNext = resolve
      })
    },
    holdNextReply(path: string) {
      const arrived = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      resources.defer(resume.resolve)
      hold = { path, arrived: arrived.resolve, resume: resume.promise }
      return { arrived: arrived.promise, resume: resume.resolve }
    },
    blockUpgrades(value: boolean) {
      blocked = value
    },
    loseNextExchange(path = '/auth/operator') {
      drop = path
    },
    forwardTo(next: number) {
      port = next
    }
  }
}

export function terminal(volume: Installation, interactive = true) {
  const args =
    process.platform === 'darwin'
      ? ['-q', '/dev/null', 'bin/memry-sync', 'login']
      : ['-qec', 'bin/memry-sync login', '/dev/null']
  return spawnSync(interactive ? 'script' : 'bin/memry-sync', interactive ? args : ['login'], {
    cwd: volume.root,
    env: { PATH: process.env.PATH, MEMRY_SYNC_DATA_DIR: volume.dir },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 10_000
  })
}

export const epoch = 1800000000

export function clock(offset: number) {
  return (
    '--import=data:text/javascript,' +
    encodeURIComponent(
      `import {mock} from 'node:test';mock.timers.enable({apis:['Date'],now:${(epoch + offset) * 1000}})`
    )
  )
}

export async function fixture(resources: AsyncDisposableStack) {
  const volume = installation()
  const proxy = await privateProxy(volume.root, resources)
  const { origin } = proxy
  const launch = async (offset: number) => {
    const service = await start(volume, { MEMRY_SYNC_ORIGIN: origin, NODE_OPTIONS: clock(offset) })
    proxy.forwardTo(service.port)
    return service
  }
  let server = await launch(0)
  const identity = await readPrivateIdentity(origin)
  const driver = new PrivateProtocolDriver(identity)
  return {
    driver,
    volume,
    proxy,
    origin,
    async restart(offset = 0, restore?: (db: DatabaseSync) => void) {
      await server.stop(true)
      if (restore) {
        using db = new DatabaseSync(volume.file)
        restore(db)
      }
      server = await launch(offset)
    },
    async stop() {
      await server.stop()
    },
    credential() {
      const { status, stdout, stderr } = terminal(volume)
      if (status !== 0)
        throw new Error(
          stdout.includes('Run memry-sync')
            ? 'Login refused'
            : stderr.startsWith('script:')
              ? 'PTY failed'
              : 'Command failed'
        )
      expect(stdout.includes(origin) && stdout.includes(identity.instanceId)).toBe(true)
      const codes = stdout.match(/[a-f0-9]{64}/g)
      if (codes?.length !== 1) throw new Error('Expected one operator credential')
      return codes[0]
    }
  }
}

export async function result(action: Promise<unknown>) {
  try {
    await action
    return 'success'
  } catch (error) {
    if (error instanceof PrivateProtocolError) return `${error.status} ${error.code}`
    throw error
  }
}
