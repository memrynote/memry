import { Miniflare } from 'miniflare'
import { SignJWT, exportPKCS8, exportSPKI, generateKeyPair } from 'jose'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { buildWorker } from '../scripts/build-worker.js'
import { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, createGoogleStub } from './google-stub.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../../..')
// Canonical schema = the ordered D1 migrations wrangler applies on deploy.
const MIGRATIONS_DIR = path.resolve(__dirname, '../../../apps/sync-server/migrations')
const BACKFILL_QUEUE = 'memry-pack-backfill-dev'
/** Past the backfill's 10 s hop delay (`pack-backfill.ts`), so a chain's next message runs. */
const BACKFILL_RETICK_MS = 12_000
const BACKFILL_SETTLE_DEADLINE_MS = 120_000
/**
 * The backfill's limits, copied because Playwright loads this file as CJS and
 * cannot import the Worker's ESM sources. `tests/backfill-limits.test.ts`
 * holds each equal to its source.
 */
export const BACKFILL_LIMITS = {
  /** `PACK_MIN_FILL_ROWS` (`pack-sizing.ts`). */
  minFillRows: 256,
  /** `PACK_SETTLE_SECONDS` (`pack-sizing.ts`). */
  settleSeconds: 24 * 60 * 60,
  /** `PACK_LIST_MAX_PACKS_PER_VAULT` (`@memry/contracts/sync-api`). */
  maxPacksPerVault: 999,
  /** `REWRITE_PENDING` (`pack-replaced-objects.ts`). */
  rewritePending: 'rewrite'
} as const

/**
 * Each packed kind's rows, sort column and write-time column, as the
 * backfill's backlog query reads them (`findBacklogVaults`, `pack-backfill.ts`).
 */
const BACKLOG_SOURCES = [
  { kind: 'record', table: 'sync_items', sort: 'server_cursor', time: 'updated_at' },
  { kind: 'crdt_snapshot', table: 'crdt_snapshots', sort: 'created_at', time: 'created_at' },
  { kind: 'crdt_update', table: 'crdt_updates', sort: 'server_cursor', time: 'created_at' }
] as const

export interface ServerKeys {
  publicKeyPem: string
  privateKeyPem: string
  privateKey: CryptoKey
}

export class SimulatedServer {
  private mf: Miniflare | null = null
  private keys: ServerKeys | null = null

  /** `bindings` add to or override the Worker's, such as R2 presign credentials. */
  async start(options: { bindings?: Record<string, string> } = {}): Promise<void> {
    const workerPath = process.env.MEMRY_HARNESS_WORKER ?? (await buildWorker())

    this.keys = await this.generateJwtKeys()

    this.mf = new Miniflare({
      rootPath: ROOT,
      modulesRoot: ROOT,
      modules: true,
      scriptPath: workerPath,
      compatibilityDate: '2025-01-01',

      // Ephemeral port. Miniflare defaults to 8787, which collides as soon as
      // two harness instances run side by side (Playwright workers > 1, or a
      // local `dev:sync-server`). Consumers read the real URL from getDirectUrl().
      port: 0,

      // Google's token and certs endpoints for a browser sign-in; everything else passes.
      outboundService: await createGoogleStub(),

      d1Databases: { DB: 'test-db' },
      r2Buckets: { STORAGE: 'test-bucket' },

      // The cron's pack backfill (#5278) enqueues here and this Worker's queue
      // handler consumes, as in wrangler.toml. Push nudges (PACK_QUEUE) stay
      // unbound, so packs are built only when a test runs the cron.
      queueProducers: { PACK_BACKFILL_QUEUE: { queueName: BACKFILL_QUEUE } },
      queueConsumers: { [BACKFILL_QUEUE]: { maxBatchSize: 1, maxBatchTimeout: 0, maxRetries: 3 } },

      durableObjects: {
        USER_SYNC_STATE: 'UserSyncState',
        LINKING_SESSION: 'LinkingSession',
        // Rate limiting moved off D1 onto this DO (#1838) and the middleware
        // has no fail-open path: an absent binding throws and blocks every
        // rate-limited route. Miniflare must bind it or the whole E2E sync
        // surface answers 500.
        RATE_LIMITER: 'RateLimiter'
      },

      bindings: {
        ENVIRONMENT: 'development',
        JWT_PUBLIC_KEY: this.keys.publicKeyPem,
        JWT_PRIVATE_KEY: this.keys.privateKeyPem,
        RESEND_API_KEY: 'test-resend-key',
        OTP_HMAC_KEY: 'test-otp-hmac-key',
        RECOVERY_DUMMY_SECRET: 'test-recovery-secret',
        // Electron E2E launches out/main/index.js with no package.json beside
        // it, so app.getVersion() falls back to the executable's version: the
        // bundle version on macOS, "0.0" on Linux CI. A 0.1.0 floor refused
        // every Linux E2E socket with 426 and the realtime path went untested.
        MIN_APP_VERSION: '0.0.0',
        ALLOWED_ORIGIN: 'http://localhost:3000',
        GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET,
        ...options.bindings
      }
    })

    await this.runD1Migrations()
  }

  async stop(): Promise<void> {
    if (this.mf) {
      await this.mf.dispose()
      this.mf = null
    }
  }

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (!this.mf) throw new Error('Server not started')

    let url: string
    if (typeof input === 'string') {
      url = input.startsWith('http') ? input : `http://localhost${input}`
    } else if (input instanceof URL) {
      url = input.toString()
    } else {
      url = input.url
    }

    const res = await this.mf.dispatchFetch(url, await toMiniflareFetchInit(input, init))
    const nullBody = res.status === 204 || res.status === 205 || res.status === 304
    if (nullBody) await res.body?.cancel()
    return new Response(nullBody ? null : await res.arrayBuffer(), {
      status: res.status,
      statusText: res.statusText,
      headers: Array.from(res.headers.entries())
    })
  }

  /**
   * Run the Worker's scheduled handler. Since #5278 its pack backfill only
   * enqueues: the bound backfill queue's consumer builds the packs after this
   * returns, so a caller that needs them waits for `pack_index` to settle.
   */
  async triggerScheduled(cron = '0 */6 * * *'): Promise<void> {
    if (!this.mf) throw new Error('Server not started')
    const worker = await this.mf.getWorker()
    await worker.scheduled({ cron })
  }

  /**
   * Runs the cron until no vault holds a kind's rows the backfill would pack:
   * rows above its watermark that pass `packFillReady` (`pack-sizing.ts`) in a
   * vault below the listing cap, or a purge rewrite still pending
   * (`BACKFILL_LIMITS.rewritePending`).
   * A build lists its pack and moves the watermark in one D1 batch, so an empty
   * backlog means `pack_index` is final. Young rows below the fill stay unpacked.
   */
  async settlePackBackfill(): Promise<void> {
    const deadline = Date.now() + BACKFILL_SETTLE_DEADLINE_MS
    let retick = 0
    while (await this.packBacklog()) {
      if (Date.now() > deadline) throw new Error('the pack backfill never settled')
      if (Date.now() >= retick) {
        await this.triggerScheduled()
        retick = Date.now() + BACKFILL_RETICK_MS
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }

  private async packBacklog(): Promise<boolean> {
    const db = await this.getD1()
    const rewrite = await db
      .prepare('SELECT 1 FROM pack_replaced_objects WHERE replaced_by = ? LIMIT 1')
      .bind(BACKFILL_LIMITS.rewritePending)
      .first()
    if (rewrite) return true
    const settledBefore = Math.floor(Date.now() / 1000) - BACKFILL_LIMITS.settleSeconds
    for (const { kind, table, sort, time } of BACKLOG_SOURCES) {
      const ready = await db
        .prepare(
          `SELECT 1 FROM ${table} si
           LEFT JOIN pack_watermarks w
             ON w.user_id = si.user_id AND w.vault_id = si.vault_id AND w.item_kind = ?
           WHERE si.${sort} IS NOT NULL AND (w.user_id IS NULL OR si.${sort} > w.last_sort_value)
           GROUP BY si.user_id, si.vault_id
           HAVING (SELECT COUNT(*) FROM pack_index p
                   WHERE p.user_id = si.user_id AND p.vault_id = si.vault_id) < ?
             AND (COUNT(*) >= ? OR MIN(si.${time}) <= ?)
           LIMIT 1`
        )
        .bind(kind, BACKFILL_LIMITS.maxPacksPerVault, BACKFILL_LIMITS.minFillRows, settledBefore)
        .first()
      if (ready) return true
    }
    return false
  }

  /** Live notes whose stored snapshot covers every update, not just a body feed. */
  async snapshottedNotes(userId: string, vaultId: string): Promise<string[]> {
    const db = await this.getD1()
    const rows = await db
      .prepare(
        `SELECT i.item_id FROM sync_items i JOIN crdt_snapshots s
           ON s.user_id = i.user_id AND s.vault_id = i.vault_id AND s.note_id = i.item_id
         WHERE i.user_id = ? AND i.vault_id = ? AND i.item_type = 'note'
           AND i.deleted_at IS NULL AND s.blob_key <> '' AND s.size_bytes > 0
           AND NOT EXISTS (SELECT 1 FROM crdt_updates u
             WHERE u.user_id = s.user_id AND u.vault_id = s.vault_id
               AND u.note_id = s.note_id AND u.sequence_num > s.sequence_num)
         ORDER BY i.item_id`
      )
      .bind(userId, vaultId)
      .all<{ item_id: string }>()
    return rows.results.map((row) => row.item_id)
  }

  async getD1() {
    if (!this.mf) throw new Error('Server not started')
    return this.mf.getD1Database('DB')
  }

  async getR2Bucket() {
    if (!this.mf) throw new Error('Server not started')
    return this.mf.getR2Bucket('STORAGE')
  }

  async getDirectUrl(): Promise<URL> {
    if (!this.mf) throw new Error('Server not started')
    return this.mf.ready
  }

  getKeys(): ServerKeys {
    if (!this.keys) throw new Error('Server not started')
    return this.keys
  }

  async createAccessToken(userId: string, deviceId: string): Promise<string> {
    if (!this.keys) throw new Error('Server not started')

    return new SignJWT({
      sub: userId,
      device_id: deviceId,
      type: 'access'
    })
      .setProtectedHeader({ alg: 'EdDSA' })
      .setIssuer('memry-sync')
      .setAudience('memry-client')
      .setExpirationTime('1h')
      .sign(this.keys.privateKey)
  }

  /** A setup token as `signSetupToken` (`apps/sync-server/src/services/auth.ts:240`) mints one. */
  async createSetupToken(userId: string): Promise<string> {
    if (!this.keys) throw new Error('Server not started')

    return new SignJWT({ sub: userId, type: 'setup', jti: crypto.randomUUID() })
      .setProtectedHeader({ alg: 'EdDSA' })
      .setIssuer('memry-sync')
      .setAudience('memry-client')
      .setExpirationTime('5m')
      .sign(this.keys.privateKey)
  }

  async truncateTables(): Promise<void> {
    const db = await this.getD1()
    const tables = [
      'crdt_snapshots',
      'crdt_updates',
      'device_sync_state',
      'sync_items',
      'server_cursor_sequence',
      'refresh_tokens',
      'linking_sessions',
      'consumed_setup_tokens',
      'devices',
      'user_identities',
      'otp_codes',
      'rate_limits',
      'upload_sessions',
      'blob_chunks',
      'users'
    ]

    for (const table of tables) {
      await db.prepare(`DELETE FROM ${table}`).run()
    }
  }

  private async generateJwtKeys(): Promise<ServerKeys> {
    const { publicKey, privateKey } = await generateKeyPair('EdDSA', {
      crv: 'Ed25519',
      extractable: true
    })

    const publicKeyPem = await exportSPKI(publicKey)
    const privateKeyPem = await exportPKCS8(privateKey)

    return { publicKeyPem, privateKeyPem, privateKey }
  }

  private async runD1Migrations(): Promise<void> {
    await applyD1Migrations(await this.getD1(), MIGRATIONS_DIR)
  }
}

type MiniflareFetchInit = NonNullable<Parameters<Miniflare['dispatchFetch']>[1]>

interface NormalizedBody {
  body: string | ArrayBuffer | Uint8Array
  contentType?: string
}

async function normalizeBody(body: BodyInit): Promise<NormalizedBody> {
  if (typeof body === 'string' || body instanceof ArrayBuffer) {
    return { body }
  }
  if (ArrayBuffer.isView(body)) {
    const copy = new Uint8Array(body.byteLength)
    copy.set(new Uint8Array(body.buffer, body.byteOffset, body.byteLength))
    return { body: copy }
  }
  if (body instanceof URLSearchParams) {
    return {
      body: body.toString(),
      contentType: 'application/x-www-form-urlencoded;charset=UTF-8'
    }
  }
  if (body instanceof Blob) {
    return {
      body: new Uint8Array(await body.arrayBuffer()),
      contentType: body.type || undefined
    }
  }
  const serialized = new Response(body)
  return {
    body: new Uint8Array(await serialized.arrayBuffer()),
    contentType: serialized.headers.get('content-type') ?? undefined
  }
}

async function toMiniflareFetchInit(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<MiniflareFetchInit | undefined> {
  const req = input instanceof Request ? input : null
  if (!req && !init) return undefined

  const method = init?.method ?? req?.method
  const sourceHeaders = init?.headers ?? req?.headers

  let body: MiniflareFetchInit['body']
  let inferredContentType: string | undefined
  if (init?.body !== undefined) {
    if (init.body === null) {
      body = null
    } else {
      const normalized = await normalizeBody(init.body)
      body = normalized.body
      inferredContentType = normalized.contentType
    }
  } else if (req && req.body !== null) {
    const upperMethod = method?.toUpperCase()
    if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      body = new Uint8Array(await req.arrayBuffer())
    }
  }

  const headers = new Headers(sourceHeaders)
  if (inferredContentType && !headers.has('content-type')) {
    headers.set('content-type', inferredContentType)
  }
  const headerEntries = Array.from(headers.entries())

  const mfInit: MiniflareFetchInit = {}
  if (method !== undefined) mfInit.method = method
  if (sourceHeaders !== undefined || headerEntries.length > 0) mfInit.headers = headerEntries
  if (body !== undefined) mfInit.body = body

  const cache = init?.cache ?? req?.cache
  const credentials = init?.credentials ?? req?.credentials
  const integrity = init?.integrity ?? req?.integrity
  const keepalive = init?.keepalive ?? req?.keepalive
  const mode = init?.mode ?? req?.mode
  const redirect = init?.redirect ?? req?.redirect
  const referrer = init?.referrer ?? req?.referrer
  const referrerPolicy = init?.referrerPolicy ?? req?.referrerPolicy
  const signal = init?.signal !== undefined ? init.signal : req?.signal

  if (cache !== undefined) mfInit.cache = cache
  if (credentials !== undefined) mfInit.credentials = credentials
  if (integrity !== undefined) mfInit.integrity = integrity
  if (keepalive !== undefined) mfInit.keepalive = keepalive
  if (mode !== undefined) mfInit.mode = mode
  if (redirect !== undefined) mfInit.redirect = redirect
  if (referrer !== undefined) mfInit.referrer = referrer
  if (referrerPolicy !== undefined) mfInit.referrerPolicy = referrerPolicy
  if (signal !== undefined) mfInit.signal = signal
  if (init?.window !== undefined) mfInit.window = init.window

  return mfInit
}

/** Each statement of one migration file, with `--` comment lines dropped. */
function migrationStatements(sql: string): string[] {
  return sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/**
 * Apply every `.sql` file in `dir`, in name order, as wrangler does on deploy.
 * A failure throws an error that names the file whose statement failed.
 */
export async function applyD1Migrations(
  db: Awaited<ReturnType<Miniflare['getD1Database']>>,
  dir: string
): Promise<void> {
  const files = fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    // oxlint-disable-next-line unicorn/no-array-sort -- tsconfig target ES2022 has no Array#toSorted; the array is a fresh filter() result
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((file) => ({
      file,
      statements: migrationStatements(fs.readFileSync(path.join(dir, file), 'utf-8'))
    }))

  // One batch is one round trip to workerd. A run() per statement made about
  // a hundred, which on a busy host pushed `start()` past the 30 s beforeAll
  // timeout in whichever suite booted then.
  try {
    await db.batch(files.flatMap((f) => f.statements.map((stmt) => db.prepare(stmt))))
    return
  } catch (batchError) {
    // A D1 batch is one transaction, so the failed batch left nothing behind.
    // Replay one file per batch to find the file the error belongs to.
    for (const { file, statements } of files) {
      try {
        await db.batch(statements.map((stmt) => db.prepare(stmt)))
      } catch (err) {
        throw new Error(`D1 migration ${file} failed: ${String(err)}`, { cause: err })
      }
    }
    throw batchError
  }
}
