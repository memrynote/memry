// Seed two protocol devices, then run the production standalone listener. Only the
// Rust restart test supplies a persistent scratch directory and a port to reopen.
import { Console } from 'node:console'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtempDisposable, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { base64_variants, to_base64 } from 'libsodium-wrappers-sumo'
import type { createStandaloneServer } from '../../../apps/sync-server/src/standalone/index'
import type { localRateLimits } from '../../../apps/sync-server/src/standalone/limits'
import type { openVolume } from '../../../apps/sync-server/src/standalone/volume'
import type { issueCredential } from '../../../apps/sync-server/src/standalone/owner/store'
import type { issueTokens } from '../../../apps/sync-server/src/services/auth'
import type { cleanupOrphanedBlobChunks } from '../../../apps/sync-server/src/services/cleanup'
import { createTestDevice } from '../src/test-auth.js'

const secondOwner = process.argv[4]
const origin = secondOwner ? 'https://second.example.test' : 'https://attachments.example.test'
const source = resolve(import.meta.dirname, '../../../apps/sync-server')
const reply = (data: Record<string, unknown>) => process.stdout.write(JSON.stringify(data) + '\n')

async function serve() {
  await using resources = new AsyncDisposableStack()
  const root = await realpath(
    process.argv[2] ??
      resources.use(await mkdtempDisposable(join(tmpdir(), 'memry-attachments-'))).path
  )
  const dir = join(root, 'data')
  await mkdir(dir, { mode: 0o700, recursive: true })
  const outfile = join(root, 'host.mjs')
  await build({
    stdin: {
      resolveDir: join(source, 'src'),
      contents: `
        export {createStandaloneServer} from './standalone/index'
        export {localRateLimits} from './standalone/limits'
        export {openVolume} from './standalone/volume'
        export {issueCredential} from './standalone/owner/store'
        export {issueTokens} from './services/auth'
        export {cleanupOrphanedBlobChunks} from './services/cleanup'
        export {redactStandaloneLogs} from './lib/logger'`
    },
    platform: 'node',
    format: 'esm',
    target: 'node24',
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
    },
    bundle: true,
    outfile
  })
  // tsx otherwise loads the server package as CommonJS, which cannot run its top-level await.
  const host: {
    createStandaloneServer: typeof createStandaloneServer
    localRateLimits: typeof localRateLimits
    openVolume: typeof openVolume
    issueCredential: typeof issueCredential
    issueTokens: typeof issueTokens
    cleanupOrphanedBlobChunks: typeof cleanupOrphanedBlobChunks
    redactStandaloneLogs(): void
  } = await import(pathToFileURL(outfile).href)
  const log = createWriteStream(join(root, 'server.log'), { flags: 'a', mode: 0o600 })
  globalThis.console = new Console(log)
  host.redactStandaloneLogs()
  const volume = await host.openVolume(dir, origin, join(source, 'migrations'), resources)
  const { DB, sqlite, identity, JWT_PRIVATE_KEY } = volume
  if (secondOwner) {
    // Same account ID as the first test server, but independent keys, devices and storage.
    sqlite
      .prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES (?, 'owner@localhost.invalid', 'operator', unixepoch(), unixepoch())`
      )
      .run(secondOwner)
  }
  const fixture = {
    getD1: async () => DB,
    async createAccessToken(userId: string, deviceId: string) {
      return (await host.issueTokens(DB, userId, deviceId, JWT_PRIVATE_KEY, identity)).accessToken
    }
  }
  const devices = []
  if (!process.argv[3]) {
    const userId = crypto.randomUUID()
    for (let i = 0; i < 2; i++) {
      const device = await createTestDevice(fixture, { userId, account: 'self-hosted' })
      devices.push({
        deviceId: device.deviceId,
        accessToken: device.accessToken,
        signingSecretKey: to_base64(device.signingSecretKey, base64_variants.ORIGINAL)
      })
    }
  }
  const server = await host.createStandaloneServer(origin, {
    ...volume,
    consumeRateLimit: host.localRateLimits(DB)
  })
  server.listen(Number(process.argv[3] ?? 0), '127.0.0.1')
  await once(server, 'listening', { signal: AbortSignal.timeout(10_000) })
  resources.defer(() => server.shutdown())
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected loopback TCP')
  reply({ url: `http://127.0.0.1:${address.port}`, devices, private: true, origin })
  for await (const line of createInterface({ input: process.stdin })) {
    switch (line) {
      case 'enroll':
        await writeFile(join(root, 'credential'), host.issueCredential(sqlite, identity), {
          mode: 0o600,
          flag: 'wx'
        })
        reply({ harnessInstance: identity.instanceId })
        break
      case 'attachment-usage': {
        const used = sqlite.prepare('SELECT storage_used FROM users').get()?.storage_used
        const refs = sqlite.prepare('SELECT ref_count FROM blob_chunks ORDER BY hash').all()
        const holds = sqlite.prepare('SELECT COUNT(*) AS n FROM attachment_chunk_holds').get()?.n
        reply({ harnessUsage: { used, refs: refs.map((row) => row.ref_count), holds } })
        break
      }
      case 'sessions':
        await new Promise<void>((done) => log.write('', () => done()))
        reply({ harnessSessions: sqlite.prepare('SELECT filename FROM upload_sessions').all() })
        break
      case 'purge':
        reply({ harnessMarkers: await host.cleanupOrphanedBlobChunks(DB, volume.STORAGE) })
        break
      default:
        throw new Error('Unsupported standalone attachment command')
    }
  }
  log.end()
}

await serve()
