import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { build } from 'esbuild'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { SelfHostedIdentitySchema } from '@memry/contracts/self-hosted'
import { issueTokens } from '../../../apps/sync-server/src/services/auth'
import { openVolume } from '../../../apps/sync-server/src/standalone/volume'
import { encryptCrdtPacked } from '../src/crypto'
import { SimulatedDevice } from '../src/simulated-device'
import { createTestDevice } from '../src/test-auth'

const source = resolve(import.meta.dirname, '../../../apps/sync-server')
const origin = 'https://sync.example.test'
const host = '127.0.0.1'
const marker = 'private-marker-' + crypto.randomUUID()
let bundle: string

beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), 'memry-boot-'))
  bundle = join(root, 'standalone.mjs')
  try {
    await build({
      entryPoints: [join(source, 'src/standalone/index.ts')],
      platform: 'node',
      target: 'node24',
      format: 'esm',
      bundle: true,
      outfile: bundle
    })
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
  return () => rmSync(root, { recursive: true, force: true })
})

function installation() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'memry-instance-')))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'data')
  const migrations = join(root, 'migrations')
  const entry = join(root, 'dist/standalone.mjs')
  mkdirSync(dir, { mode: 0o700 })
  cpSync(bundle, entry)
  cpSync(join(source, 'migrations'), migrations, { recursive: true })
  return {
    dir,
    migrations,
    entry,
    file: join(dir, 'sync.sqlite'),
    instance: join(dir, 'instance.json')
  }
}

type Installation = ReturnType<typeof installation>

async function listen(server: Server) {
  server.listen(0, host)
  await once(server, 'listening', { signal: AbortSignal.timeout(10_000) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected loopback port')
  return address.port
}

function localClient(port: number): typeof fetch {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, origin)
    return fetch(`http://${host}:${port}${url.pathname}${url.search}`, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    })
  }
}

async function boot({ dir, entry }: Installation, options: Record<string, string> = {}) {
  const reservation = createServer()
  const port = await listen(reservation)
  await reservation[Symbol.asyncDispose]()
  const child = spawn(process.execPath, [entry], {
    cwd: dir,
    env: { PORT: String(port), MEMRY_SYNC_ORIGIN: origin, MEMRY_SYNC_DATA_DIR: dir, ...options },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let logs = ''
  const started = Promise.withResolvers<boolean>()
  child.stdout.on('data', (data: Buffer) => {
    logs += data.toString()
    if (logs.includes('Standalone sync ready')) started.resolve(true)
  })
  child.stderr.on('data', (data: Buffer) => {
    logs += data.toString()
  })
  const exited = once(child, 'close').then(([code]) => {
    started.resolve(false)
    return code
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), 20_000)
  onTestFinished(async () => {
    if (child.exitCode === null) child.kill('SIGKILL')
    await exited
    clearTimeout(timer)
    expect(/PRIVATE KEY|eyJ[A-Za-z0-9_-]+\./.test(logs) || logs.includes(marker)).toBe(false)
  })
  const ready = await started.promise
  if (!ready && (await exited) !== 1) throw new Error('Unexpected process exit')
  return {
    ready,
    send: localClient(port),
    port,
    logs: () => logs,
    async stop() {
      child.kill('SIGTERM')
      expect(await exited).toBe(0)
      clearTimeout(timer)
    }
  }
}

async function start(volume: Installation, options?: Record<string, string>) {
  const service = await boot(volume, options)
  expect(service.ready).toBe(true)
  const response = await service.send('/ready')
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ status: 'ready' })
  return service
}

async function identity(send: typeof fetch) {
  const response = await send('/auth/instance', {
    headers: { 'x-forwarded-host': 'other.example.test' }
  })
  expect(response.headers.get('cache-control')).toBe('no-store')
  const json: unknown = await response.json()
  const parsed = SelfHostedIdentitySchema.strict().parse(json)
  expect(parsed.origin).toBe(origin)
  expect(parsed.generation === parsed.instanceId).toBe(false)
  return parsed
}

it('admits one writer on first boot, preserves identity and refuses incomplete or mismatched state', async () => {
  const volume = installation()
  const contenders = await Promise.all([boot(volume), boot(volume)])
  const winner = contenders.find((service) => service.ready)
  if (!winner || contenders.every((service) => service.ready))
    throw new Error('Expected one writer')
  const original = await identity(winner.send)
  const material = readFileSync(volume.instance)
  expect(statSync(volume.instance).mode & 0o777).toBe(0o600)
  expect((await boot(volume)).ready).toBe(false)
  await winner.stop()
  expect((await boot(volume, { MEMRY_SYNC_ORIGIN: 'https://other.example.test' })).ready).toBe(
    false
  )
  const restarted = await start(volume)
  expect(await identity(restarted.send)).toEqual(original)
  await restarted.stop()
  expect(readFileSync(volume.instance).equals(material)).toBe(true)
  for (const file of [volume.instance, volume.file, join(volume.dir, 'objects/.index-v1')]) {
    renameSync(file, file + '.saved')
    expect((await boot(volume)).ready).toBe(false)
    expect(existsSync(file)).toBe(false)
    renameSync(file + '.saved', file)
  }
  writeFileSync(volume.instance, '{}')
  expect((await boot(volume)).ready).toBe(false)
  expect(readFileSync(volume.instance).equals(Buffer.from('{}'))).toBe(true)
})

it('rejects invalid configuration before creating state and does not echo input', async () => {
  const volume = installation()
  for (const options of [
    { MEMRY_SYNC_ORIGIN: `https://${marker}@example.test` },
    { MEMRY_SYNC_TRUSTED_PROXY: '*' },
    { PORT: '65536' }
  ]) {
    const child = await boot(volume, options)
    expect(child.ready).toBe(false)
    expect(child.logs().includes('configuration')).toBe(true)
  }
  chmodSync(volume.dir, 0o500)
  expect((await boot(volume)).ready).toBe(false)
  chmodSync(volume.dir, 0o700)
  expect(readdirSync(volume.dir)).toEqual([])
})

it('rolls back a failed migration before listening and retries forward on the same volume', async () => {
  const volume = installation()
  const initial = await start(volume)
  const original = await identity(initial.send)
  await initial.stop()
  const db = new DatabaseSync(volume.file)
  try {
    db.exec('ALTER TABLE paddle_grants DROP COLUMN last_event_at_us; PRAGMA user_version = 35')
  } finally {
    db.close()
  }
  const last = '0035_paddle_event_order.sql'
  const file = join(volume.migrations, last)
  appendFileSync(file, '\nSELECT * FROM missing_table;')
  const before = readFileSync(volume.file)
  expect((await boot(volume)).ready).toBe(false)
  expect(readFileSync(volume.file).equals(before)).toBe(true)
  cpSync(join(source, 'migrations', last), file)
  const repaired = await start(volume)
  expect(await identity(repaired.send)).toEqual(original)
  await repaired.stop()
})

async function seed(volume: Installation) {
  await using resources = new AsyncDisposableStack()
  const { DB, JWT_PRIVATE_KEY } = await openVolume(volume.dir, origin, volume.migrations, resources)
  return await createTestDevice(
    {
      getD1: async () => DB,
      async createAccessToken(userId, deviceId) {
        return (await issueTokens(DB, userId, deviceId, JWT_PRIVATE_KEY)).accessToken
      }
    },
    { account: 'self-hosted' }
  )
}

it.each(['delete', 'wal'])(
  'persists ciphertext through both production adapters in %s mode',
  async (mode) => {
    const volume = installation()
    await (await start(volume)).stop()
    const device = await seed(volume)
    const db = new DatabaseSync(volume.file)
    try {
      db.exec(`PRAGMA journal_mode = ${mode}`)
    } finally {
      db.close()
    }
    const service = await start(volume)
    const writer = new SimulatedDevice(device, service.send)
    const id = crypto.randomUUID()
    await writer.createItem('note', id, { title: marker, filename: marker })
    expect((await writer.push()).accepted).toEqual([id])
    const update = encryptCrdtPacked(
      Buffer.from(marker),
      device.vaultKey,
      id,
      device.signingSecretKey
    )
    const headers = { Authorization: 'Bearer ' + device.accessToken }
    const response = await service.send('/sync/crdt/updates', {
      method: 'POST',
      headers,
      body: JSON.stringify({ noteId: id, updates: [Buffer.from(update).toString('base64')] })
    })
    expect(response.status).toBe(200)
    await response.body?.cancel()
    expect(statSync(volume.file + (mode === 'wal' ? '-wal' : '-journal')).size).toBeGreaterThan(0)
    const files = readdirSync(volume.dir, { recursive: true, encoding: 'utf8' })
    expect(files.some((file) => file.startsWith('objects/v1-'))).toBe(true)
    for (const file of files) {
      const path = join(volume.dir, file)
      if (!statSync(path).isFile()) continue
      const data = readFileSync(path)
      expect(file.includes(marker) || data.includes(marker) || data.includes(device.vaultKey)).toBe(
        false
      )
    }
    await service.stop()
    expect(service.logs().includes(id) || service.logs().includes(device.accessToken)).toBe(false)
    const restarted = await start(volume)
    const reader = new SimulatedDevice(device, restarted.send)
    expect((await reader.pull()).applied).toBe(1)
    expect(reader.getItem(id)?.content.title === marker).toBe(true)
    await restarted.stop()
    const committed = new DatabaseSync(volume.file, { readOnly: true })
    try {
      const row = committed
        .prepare('SELECT update_data FROM crdt_updates WHERE note_id = ?')
        .get(id)
      expect(
        row?.update_data instanceof Uint8Array && Buffer.from(update).equals(row.update_data)
      ).toBe(true)
      expect(readFileSync(volume.file).includes(marker)).toBe(false)
    } finally {
      committed.close()
    }
  }
)

function scan(send: typeof fetch, path = 'scan', suffix = 10) {
  const spoof = '192.0.2.' + suffix
  return send('/auth/linking/' + path, {
    method: 'POST',
    body: '{}',
    headers: { 'cf-connecting-ip': spoof, 'x-forwarded-for': spoof, forwarded: 'for=' + spoof }
  })
}

async function exhaust(send: typeof fetch) {
  const first = await Promise.all(Array.from({ length: 5 }, (_, i) => scan(send, 'scan', i + 1)))
  for (const response of first) {
    expect(response.status).toBe(400)
    expect(response.headers.get('x-ratelimit-limit')).toBe('5')
  }
  const blocked = await scan(send)
  expect(blocked.status).toBe(429)
  expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
  expect(await blocked.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } })
  const separate = await scan(send, 'complete')
  expect(separate.status).toBe(400)
  expect(separate.headers.get('x-ratelimit-limit')).toBe('30')
}

it('retains the peer budget across restart and ignores forwarded headers from untrusted peers', async () => {
  const volume = installation()
  const direct = await start(volume)
  await exhaust(direct.send)
  await direct.stop()
  const restarted = await start(volume, { MEMRY_SYNC_TRUSTED_PROXY: '192.0.2.1' })
  expect((await scan(restarted.send)).status).toBe(429)
  expect((await restarted.send('/auth/operator', { method: 'POST' })).status).toBe(404)
  await restarted.stop()
})

it('uses only the address appended by the configured single-hop reverse proxy', async () => {
  const service = await start(installation(), { MEMRY_SYNC_TRUSTED_PROXY: host })
  let client = '198.51.100.1'
  await using proxy = createServer((req, res) => {
    const upstream = request(
      {
        host,
        port: service.port,
        method: req.method,
        path: req.url,
        headers: {
          ...req.headers,
          'x-forwarded-for': `${req.headers['x-forwarded-for']}, ${client}`
        }
      },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers)
        response.pipe(res)
      }
    )
    upstream.on('error', () => res.destroy())
    req.pipe(upstream)
  })
  const send = localClient(await listen(proxy))
  await exhaust(send)
  client = '198.51.100.2'
  expect((await scan(send)).headers.get('x-ratelimit-remaining')).toBe('4')
  client = 'not-an-address'
  const invalid = await scan(send)
  expect(invalid.status).toBe(400)
  expect(invalid.headers.has('x-ratelimit-limit')).toBe(false)
  await service.stop()
})

it('charges upgrade attempts before rejecting the unavailable socket transport', async () => {
  const service = await start(installation())
  const upgrade = () =>
    new Promise<number | undefined>((resolveStatus, reject) => {
      const req = request(
        {
          host,
          port: service.port,
          path: '/sync/ws',
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': Buffer.alloc(16).toString('base64')
          }
        },
        (res) => {
          res.resume()
          resolveStatus(res.statusCode)
        }
      )
      req.once('error', reject)
      req.end()
    })
  expect(await Promise.all(Array.from({ length: 15 }, upgrade))).toEqual(Array(15).fill(404))
  expect(await upgrade()).toBe(429)
  expect((await service.send('/auth/instance')).status).toBe(200)
  await service.stop()
})

it('bounds declared and streamed bodies, recovers disconnected slots and drains an active request', async () => {
  const service = await start(installation())
  const path = '/auth/linking/scan'
  const over = Buffer.alloc(1024 * 1024 + 1)
  expect((await service.send(path, { method: 'POST', body: over })).status).toBe(413)
  const stream = request({ host, port: service.port, method: 'POST', path })
  const response = once(stream, 'response')
  stream.write(over)
  stream.end()
  const [tooLarge] = await response
  expect(tooLarge.statusCode).toBe(413)
  tooLarge.resume()
  const pending = await Promise.all(
    Array.from({ length: 16 }, async () => {
      const req = request({
        host,
        port: service.port,
        method: 'POST',
        path,
        headers: { Expect: '100-continue', 'Content-Length': '2' }
      })
      req.on('error', (error) => {
        if (!req.destroyed) throw error
      })
      req.flushHeaders()
      await once(req, 'continue')
      return req
    })
  )
  expect((await service.send('/ready')).status).toBe(503)
  const active = pending.pop()!
  for (const req of pending) req.destroy()
  await vi.waitFor(async () => expect((await service.send('/ready')).status).toBe(200))
  const drained = once(active, 'response')
  const stopping = service.stop()
  active.end('{}')
  const [result] = await drained
  expect(result.statusCode).toBe(400)
  result.resume()
  await stopping
})
