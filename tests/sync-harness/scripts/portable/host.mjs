import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { errorHandler } from '../../../../apps/sync-server/src/lib/errors'
import { auth } from '../../../../apps/sync-server/src/routes/auth'
import { blob } from '../../../../apps/sync-server/src/routes/blob'
import { sync } from '../../../../apps/sync-server/src/routes/sync'
import { sqlite } from './sqlite.ts'

const volume = process.argv[2] ?? '/data'
const db = new DatabaseSync(join(volume, 'sync.sqlite'))
const objects = join(volume, 'objects')
const file = (key) => `${objects}/${createHash('sha256').update(key).digest('hex')}`

const storage = {
  head(key) {
    const stat = statSync(file(key), { throwIfNoEntry: false })
    return stat ? { size: stat.size } : null
  },
  async put(key, data) {
    const bytes = await new Response(data).bytes()
    const temp = `${objects}/${randomUUID()}.tmp`
    writeFileSync(temp, bytes, { flush: true })
    renameSync(temp, file(key))
    return { size: bytes.length }
  },
  get(key) {
    if (!this.head(key)) return null
    const data = readFileSync(file(key))
    return Object.assign(new Response(data), { size: data.length })
  }
}

const consume = db.prepare(`
  INSERT INTO rate_limits (key, count, window_start) VALUES (?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET
    count = CASE WHEN window_start < ? THEN excluded.count ELSE count + excluded.count END,
    window_start = CASE WHEN window_start < ? THEN excluded.window_start ELSE window_start END
  RETURNING count, window_start AS windowStart`)

const env = {
  DB: sqlite(db),
  STORAGE: storage,
  JWT_PUBLIC_KEY: readFileSync(join(volume, 'verify.pem'), 'utf8'),
  RATE_LIMITER: {
    idFromName: (key) => key,
    get: (key) => ({
      async fetch(request) {
        const { cost, windowSeconds } = await request.json()
        const now = Math.floor(Date.now() / 1000)
        const cutoff = now - windowSeconds
        return Response.json(consume.get(key, cost, now, cutoff, cutoff))
      }
    })
  },
  // HTTP polling only. No socket subscribers in this proof.
  USER_SYNC_STATE: {
    idFromName: (id) => id,
    get: () => ({
      async fetch(request) {
        if (new URL(request.url).pathname !== '/broadcast') throw new Error('No live sockets')
        return new Response(null, { status: 204 })
      }
    })
  }
}

const app = new Hono()
app.onError(errorHandler)
app.get('/health', (c) => c.text('ready'))
app.route('/auth', auth)
app.route('/sync', sync)
app.route('/sync', blob)

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost')
  if (
    url.pathname !== '/health' &&
    !(req.method === 'GET' && url.pathname === '/auth/devices') &&
    !/^\/sync\/(records\/|crdt\/|attachments\/|status$|changes$|push$|pull$|manifest$)/.test(
      url.pathname
    )
  ) {
    res.writeHead(404).end()
    return
  }
  const request = new Request(url, {
    method: req.method,
    headers: req.headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req,
    duplex: 'half'
  })
  const pending = []
  const response = await app.fetch(request, env, { waitUntil: (task) => pending.push(task) })
  await Promise.all(pending)
  const body = Buffer.from(await response.arrayBuffer())
  res.writeHead(response.status, Object.fromEntries(response.headers))
  res.end(body)
}

const server = createServer((req, res) => {
  handle(req, res).catch(() => {
    console.error('Portable HTTP adapter failed', req.method)
    res.writeHead(500).end()
  })
})

// The local fixture owns the IPC channel. Docker publishes its container port
// on a random host loopback port instead.
if (process.send) {
  process.once('disconnect', () => server.close(() => db.close()))
  server.listen(0, '127.0.0.1', () => process.send(server.address().port))
} else {
  server.listen(8080)
}
