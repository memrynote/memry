/**
 * Electron's side of the sync-pass budget (#3558, `perf/budgets.json` `sync-pass-vs-electron`):
 * a fresh device's first sync of the `pnpm seed1k` bench vault against the real Worker on
 * miniflare, the server `crates/memry-desktop/tests/perf_sync.rs` `perf_sync_first_sync` syncs
 * against. Compared at service level (Kaan, 13 Dec, #3558 Q1), as the attachment-chunking row is
 * (`attachments-upload-perf.integration.test.ts`). A measurement that asserts no time, skipped
 * unless invoked by scripts/perf/run-sync-pass.mjs --side electron.
 *
 * Each of the three runs takes a fresh server and account. Device A opens a copy of the bench
 * vault through the real vault open, which indexes it, and pushes it through the real sync
 * runtime. Device B opens an empty vault, adopts A's vault id, and is timed over the span
 * SYNC_PASS_SHAPE in `scripts/perf/compare.mjs` defines: from `startSyncRuntime()` to the engine
 * idle and caught up with every note of the vault present with its body. Only process-level
 * edges are stubbed: Electron itself (HTTP goes through Node's `fetch`), the OS keychain (an
 * in-memory store), the billing, account-binding and account-key checks that need a signed-in
 * account, and the CRDT store's child-process preflight. The bench builds both worker bundles before starting sync.
 */
import { once } from 'node:events'
import { Worker as ProbeWorker } from 'worker_threads'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import sodium from 'libsodium-wrappers-sumo'

const bench = vi.hoisted(() => ({ root: '', elevated: false, ready: new Set<string>() }))

vi.mock('worker_threads', async (importOriginal) => {
  const actual = await importOriginal<typeof Threads>()
  class Worker extends actual.Worker {
    constructor(filename: string | URL, options?: Threads.WorkerOptions) {
      super(filename, options)
      if (
        typeof filename !== 'string' ||
        path.dirname(filename) !== path.join(bench.root, 'workers')
      )
        return
      const session = bench.ready
      let ready = false
      this.on('message', (message: unknown) => {
        if (
          message &&
          typeof message === 'object' &&
          'type' in message &&
          message.type === 'ready'
        ) {
          ready = true
          if (path.basename(filename) === 'sync-worker.js') session.add('sync-worker.js')
        }
      })
      // The converter survives vault switches. Count only a job dispatched
      // by this device on a thread that completed its own handshake.
      if (path.basename(filename) === 'converter-worker.js') {
        const send = this.postMessage.bind(this)
        this.postMessage = (message: unknown, transfer) => {
          send(message, transfer)
          if (
            ready &&
            message &&
            typeof message === 'object' &&
            'type' in message &&
            message.type === 'job'
          ) {
            bench.ready.add('converter-worker.js')
          }
        }
      }
    }
  }
  return { ...actual, Worker }
})

// Both real bridges join their entry name to __dirname. Redirect only
// those two joins, including the converter's existence check.
vi.mock('path', async (importOriginal) => {
  const actual = await importOriginal<typeof path>()
  return {
    ...actual,
    join: (...parts: string[]) => {
      if (
        parts.length === 2 &&
        parts[0] === __dirname &&
        (parts[1] === 'sync-worker.js' || parts[1] === 'converter-worker.js')
      ) {
        return actual.join(bench.root, 'workers', parts[1])
      }
      return actual.join(...parts)
    }
  }
})

vi.mock('./bootstrap-session', async (importOriginal) => {
  const actual = await importOriginal<typeof Bootstrap>()
  return {
    ...actual,
    openBootstrapSession: async (...args: Parameters<typeof actual.openBootstrapSession>) => {
      const result = await actual.openBootstrapSession(...args)
      bench.elevated = result !== null && result !== 'ineligible'
      return result
    }
  }
})

vi.mock('electron', () => {
  const noop = (): void => {}
  const emitter = { on: noop, once: noop, removeListener: noop, off: noop }
  const electron = {
    app: {
      ...emitter,
      getPath: (name: string) => path.join(bench.root, 'electron', name),
      getVersion: () => '0.1.0',
      getName: () => 'memry-perf',
      getLocale: () => 'en',
      isPackaged: false,
      isReady: () => true,
      whenReady: async () => {}
    },
    net: {
      online: true,
      fetch: (input: RequestInfo, init?: RequestInit) => {
        const url = new URL(typeof input === 'string' ? input : input.url)
        if (
          url.origin !== process.env.SYNC_SERVER_URL ||
          !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
        ) {
          throw new Error('sync bench only permits the local harness')
        }
        return fetch(input, { ...init, redirect: 'error' })
      }
    },
    powerMonitor: emitter,
    BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
    ipcMain: { ...emitter, handle: noop, removeHandler: noop },
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    shell: { openExternal: async () => {}, showItemInFolder: noop },
    // Embedding, OCR and image work run in utility processes in the app, off the sync path.
    utilityProcess: {
      fork: () => {
        throw new Error('no utility processes in the sync bench')
      }
    },
    safeStorage: { isEncryptionAvailable: () => false },
    nativeTheme: { ...emitter, shouldUseDarkColors: false },
    screen: { getAllDisplays: () => [] },
    session: { defaultSession: {} }
  }
  return { ...electron, default: electron }
})
vi.mock('../lib/main-i18n', () => ({
  getMainI18n: () => ({ getFixedT: () => (key: string) => key })
}))
vi.mock('../secrets/secret-storage', () => {
  const secrets = new Map<string, string>()
  const key = (service: string, account: string): string => `${service}\u0000${account}`
  return {
    KeychainUnavailableError: class extends Error {},
    onKeychainRecovered: () => () => {},
    isSafeStorageAvailable: () => false,
    probeSecretStoreIdentity: () => 'ok',
    resetSecretStorageForTests: () => secrets.clear(),
    getSecret: async (service: string, account: string) =>
      secrets.get(key(service, account)) ?? null,
    setSecret: async (service: string, account: string, value: string) => {
      secrets.set(key(service, account), value)
    },
    deleteSecret: async (service: string, account: string) => {
      secrets.delete(key(service, account))
    },
    readLegacySecret: async () => null,
    writeLegacySecret: async () => {},
    deleteLegacySecret: async () => false,
    finalizeKeytarMigration: async () => {}
  }
})
vi.mock('../billing/paddle-billing', () => ({
  resolveEntitlementForSyncStart: async () => ({ isPaid: true })
}))
vi.mock('./vault-account-binding', async (importOriginal) => ({
  ...(await importOriginal<typeof Binding>()),
  applyOpenVaultBinding: async () => 'start' as const
}))
vi.mock('./key-verification', async (importOriginal) => ({
  ...(await importOriginal<typeof Verification>()),
  checkLocalKeyAgainstAccount: async () => 'match' as const
}))
// Its Electron deps come from `require('electron')`, which vi.mock does not reach.
vi.mock('./network', async (importOriginal) => {
  const actual = await importOriginal<typeof Network>()
  const noop = (): void => {}
  const online = {
    getIsOnline: () => true,
    onResume: noop,
    onSuspend: noop,
    offResume: noop,
    offSuspend: noop
  }
  class NetworkMonitor extends actual.NetworkMonitor {
    constructor(debounceMs?: number) {
      super(debounceMs, online)
    }
  }
  return { ...actual, NetworkMonitor }
})
// The preflight forks the built `crdt-preflight-child.js`; the store itself is the real one.
vi.mock('./crdt-preflight', async (importOriginal) => ({
  ...(await importOriginal<typeof Preflight>()),
  runCrdtPreflight: async () => ({ ok: true })
}))

import type * as Threads from 'node:worker_threads'
import type * as Bootstrap from './bootstrap-session'
import type * as Binding from './vault-account-binding'
import type * as Verification from './key-verification'
import type * as Network from './network'
import type * as Preflight from './crdt-preflight'
import { sql } from 'drizzle-orm'
import type { SimulatedServer } from '@memry/sync-harness/simulated-server'
import { KEYCHAIN_ENTRIES } from '@memry/contracts/crypto'
import { syncDevices } from '@memry/db-schema/schema/sync-devices'
import { storeKey } from '../crypto'
import { getDatabase, getIndexDatabase } from '../database/client'
import { getOrCreateVaultUuid } from '../agent/storage/vault-id'
import { resetSecretStorageForTests } from '../secrets/secret-storage'
import { closeVault, selectVault } from '../vault'
import { yDocToCanonicalMarkdown } from './blocknote-converter'
import { getCrdtProvider } from './crdt-provider'
import { startSyncRuntime } from './runtime'
import { getActiveRuntime } from './runtime-state'
import { storeToken } from './token-manager'
import { adoptVaultLocally } from './vault-adoption'

type Device = { deviceId: string; signing: { publicKey: Uint8Array; privateKey: Uint8Array } }

const RUNS = 3
const EXPECTED_NOTES = 1000
const POLL_MS = 100
// `tests/sync-harness/scripts/serve.ts` binds the same key for the Tauri bench.
const BOOTSTRAP_KEY = 'perf-sync-pass-bootstrap-key'
const PUSH_DEADLINE_MS = 30 * 60_000
const PULL_DEADLINE_MS = 30 * 60_000
const savedUrl = process.env.SYNC_SERVER_URL
// The app runs sync crypto and the BlockNote conversion of seeding and write-back in worker
// threads, bundled beside main (`electron.vite.config.ts`); the bridges find them by
// `__dirname`, which is this folder when vitest runs sources.
const WORKERS = { 'sync-worker': 'worker.ts', 'converter-worker': 'converter-worker.ts' }

afterAll(async () => {
  if (savedUrl === undefined) delete process.env.SYNC_SERVER_URL
  else process.env.SYNC_SERVER_URL = savedUrl
  if (bench.root) await rm(bench.root, { recursive: true, force: true })
})

/** Each worker as one CommonJS file, its dependencies bundled in, as the app build makes it. */
async function buildWorkers(): Promise<void> {
  const outDir = path.join(bench.root, 'workers')
  await symlink(
    path.join(process.cwd(), 'node_modules'),
    path.join(bench.root, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  const { build } = await import('vite')
  for (const [name, entry] of Object.entries(WORKERS)) {
    await build({
      configFile: false,
      logLevel: 'warn',
      ssr: { noExternal: true },
      build: {
        ssr: path.join(__dirname, entry),
        outDir,
        emptyOutDir: false,
        minify: false,
        rollupOptions: {
          external: ['electron', 'better-sqlite3', 'jsdom', 'canvas'],
          output: { format: 'cjs', entryFileNames: `${name}.js`, inlineDynamicImports: true }
        }
      }
    })
  }
}

async function seedUser(server: SimulatedServer): Promise<string> {
  const db = await server.getD1()
  const userId = randomUUID()
  const now = Math.floor(Date.now() / 1000)
  await db
    .prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
       VALUES (?, ?, 1, 'otp', 0, 5368709120, ?, ?)`
    )
    .bind(userId, `${userId}@example.test`, now, now)
    .run()
  await db
    .prepare(
      `INSERT INTO sync_entitlements (
         user_id, plan, status, source, storage_limit, max_file_size, max_vaults, version_history_days, updated_at
       ) VALUES (?, 'pro', 'active', 'dev_seed', 10737418240, 209715200, 10, 365, ?)`
    )
    .bind(userId, now)
    .run()
  await db
    .prepare('INSERT INTO server_cursor_sequence (user_id, current_cursor) VALUES (?, 0)')
    .bind(userId)
    .run()
  return userId
}

async function seedDevice(server: SimulatedServer, userId: string, name: string): Promise<Device> {
  const db = await server.getD1()
  const deviceId = randomUUID()
  const signing = sodium.crypto_sign_keypair()
  const now = Math.floor(Date.now() / 1000)
  await db
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
       VALUES (?, ?, ?, 'test', '0.1.0', ?, ?, ?)`
    )
    .bind(
      deviceId,
      userId,
      name,
      // oxlint-disable-next-line import/no-named-as-default-member -- libsodium attaches its API to the default export
      sodium.to_base64(signing.publicKey, sodium.base64_variants.ORIGINAL),
      now,
      now
    )
    .run()
  return { deviceId, signing }
}

/** Opens `vaultPath` signed out, so the open starts no sync; the caller signs in and starts it. */
async function openSignedOut(vaultPath: string): Promise<void> {
  resetSecretStorageForTests()
  const opened = await selectVault({ path: vaultPath })
  expect(opened.success, opened.error ?? '').toBe(true)
}

/** The device's keys, tokens and current-device row, as sign-in leaves them. */
async function signIn(
  server: SimulatedServer,
  userId: string,
  device: Device,
  masterKey: Uint8Array
): Promise<void> {
  await storeKey(KEYCHAIN_ENTRIES.MASTER_KEY, masterKey)
  await storeKey(KEYCHAIN_ENTRIES.DEVICE_SIGNING_KEY, device.signing.privateKey)
  await storeToken(
    KEYCHAIN_ENTRIES.ACCESS_TOKEN,
    await server.createAccessToken(userId, device.deviceId)
  )
  await storeToken(KEYCHAIN_ENTRIES.REFRESH_TOKEN, 'perf-bench-refresh-token')
  getDatabase()
    .insert(syncDevices)
    .values({
      id: device.deviceId,
      name: 'This device',
      platform: 'darwin',
      appVersion: '0.1.0',
      linkedAt: new Date(),
      isCurrentDevice: true,
      // oxlint-disable-next-line import/no-named-as-default-member -- libsodium attaches its API to the default export
      signingPublicKey: sodium.to_base64(device.signing.publicKey, sodium.base64_variants.ORIGINAL)
    })
    .run()
}

function count(query: ReturnType<typeof sql>): number {
  const row = getDatabase().get<{ n: number }>(query)
  if (!row) throw new Error('Missing sync count')
  return row.n
}

const markdownNotes = (): number =>
  getIndexDatabase().get<{ n: number }>(
    sql`SELECT COUNT(*) AS n FROM note_cache WHERE file_type = 'markdown'`
  )?.n ?? 0

async function until(what: string, deadlineMs: number, done: () => Promise<boolean> | boolean) {
  const deadline = Date.now() + deadlineMs
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error(`${what} did not happen in ${deadlineMs} ms`)
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}

// Use the same golden-only reader as the CLI, even on a direct Vitest run.
const { seedNotes }: { seedNotes: (root: string) => Map<string, Buffer> } = createRequire(
  import.meta.url
)('../../../../../scripts/perf/sync-seed.mjs')

// Local admission can defer snapshots without a sync_queue row. At dispatch the
// scheduler removes them from its pending list before the server confirms them.
function settled(): boolean {
  const runtime = getActiveRuntime()
  if (runtime?.engine.currentState !== 'idle' || !runtime.engine.isCaughtUpWithServer()) {
    return false
  }
  if (count(sql`SELECT COUNT(*) AS n FROM note_body_sync WHERE last_rejected_at IS NOT NULL`)) {
    throw new Error('Server permanently rejected a note body')
  }
  return (
    count(sql`SELECT COUNT(*) AS n FROM note_metadata WHERE file_type = 'markdown'`) ===
      EXPECTED_NOTES &&
    count(sql`SELECT COUNT(*) AS n FROM sync_queue`) === 0 &&
    count(sql`SELECT COUNT(*) AS n FROM crdt_body_debts`) === 0 &&
    count(sql`SELECT COUNT(*) AS n FROM crdt_owed_file_bodies`) === 0 &&
    runtime.snapshotScheduler.getPendingNoteIds().length === 0 &&
    getCrdtProvider().unpushedSnapshotNoteIds().length === 0 &&
    count(sql`SELECT COUNT(*) AS n FROM note_body_sync
      WHERE COALESCE(last_confirmed_at, 0) < MAX(COALESCE(last_sent_at, 0), COALESCE(last_failed_at, 0))`) ===
      0
  )
}

async function pushBenchVault(): Promise<void> {
  await until(
    'A indexing the bench vault',
    PUSH_DEADLINE_MS,
    () => markdownNotes() === EXPECTED_NOTES
  )
  await startSyncRuntime()
  await until(
    'A confirming all record and body pushes',
    PUSH_DEADLINE_MS,
    () =>
      settled() &&
      count(sql`SELECT COUNT(*) AS n FROM note_metadata m
      JOIN note_body_sync b ON b.note_id = m.id
      WHERE m.file_type = 'markdown' AND b.last_confirmed_at >= b.last_snapshot_at`) ===
        EXPECTED_NOTES
  )
}

// Never seed a missing document from the Markdown file during verification.
async function contents() {
  const notes = getDatabase().all<{ id: string; path: string }>(
    sql`SELECT id, path FROM note_metadata WHERE file_type = 'markdown' ORDER BY id`
  )
  const provider = getCrdtProvider()
  const bodies = new Map<string, { path: string; markdown: string }>()
  for (const note of notes) {
    const doc = await provider.open(note.id, undefined, { skipSeed: true })
    try {
      const markdown = await yDocToCanonicalMarkdown(doc)
      if (!markdown?.trim()) throw new Error('Missing or unreadable note body')
      bodies.set(note.id, { path: note.path, markdown })
    } finally {
      await provider.closeIfInactive(note.id)
    }
  }
  expect(bodies.size).toBe(EXPECTED_NOTES)
  expect(settled()).toBe(true)
  return bodies
}

function beginDevice(): void {
  bench.ready = new Set()
  bench.elevated = false
}

function verifyWorkers(): void {
  for (const entry of Object.keys(WORKERS)) {
    if (!bench.ready.has(`${entry}.js`)) throw new Error(`${entry} unavailable for this device`)
  }
}

it.skipIf(process.env.MEMRY_PERF_SYNC === '1')(
  'rejects stale worker evidence across devices and samples',
  async () => {
    bench.root = await mkdtemp(path.join(os.tmpdir(), 'sync-worker-test-'))
    const workers: ProbeWorker[] = []
    try {
      await mkdir(path.join(bench.root, 'workers'))
      async function start(name: string) {
        const file = path.join(bench.root, 'workers', name)
        await writeFile(
          file,
          `
        const { parentPort } = require('worker_threads')
        parentPort.on('message', msg => parentPort.postMessage(msg))
        parentPort.postMessage({ type: 'ready' })
      `
        )
        const worker = new ProbeWorker(file)
        workers.push(worker)
        await once(worker, 'message')
        return worker
      }
      async function convert(worker: ProbeWorker) {
        worker.postMessage({ type: 'job', jobId: 1 })
        await once(worker, 'message')
      }
      const converter = await start('converter-worker.js')
      for (let sample = 0; sample < 2; sample++) {
        beginDevice()
        await convert(converter)
        expect(verifyWorkers).toThrow('sync-worker unavailable')
        const crypto = await start('sync-worker.js')
        verifyWorkers()
        await crypto.terminate()
        beginDevice()
        await start('sync-worker.js')
        expect(verifyWorkers).toThrow('converter-worker unavailable')
        await convert(converter)
        verifyWorkers()
      }
    } finally {
      await Promise.all(workers.map((worker) => worker.terminate()))
      await rm(bench.root, { recursive: true, force: true })
      bench.root = ''
    }
  }
)

describe.skipIf(process.env.MEMRY_PERF_SYNC !== '1')(
  'first sync of the bench vault, Electron',
  () => {
    it('writes the median of three fresh-device first syncs', async () => {
      const benchVault = process.env.MEMRY_BENCH_VAULT
      const out = process.env.MEMRY_SYNC_PASS_OUT
      if (!benchVault || !out) throw new Error('set MEMRY_BENCH_VAULT and MEMRY_SYNC_PASS_OUT')
      const scratch = process.env.MEMRY_PERF_SYNC_DIR
      if (!scratch || benchVault !== path.join(scratch, 'seed'))
        throw new Error('run-sync-pass.mjs required')
      const expected = seedNotes(benchVault)
      expect(expected.size).toBe(EXPECTED_NOTES)
      // oxlint-disable-next-line import/no-named-as-default-member -- libsodium attaches its API to the default export
      await sodium.ready
      bench.root = await mkdtemp(path.join(os.tmpdir(), 'memry-sync-pass-'))
      await buildWorkers()
      const mod = await import('@memry/sync-harness/simulated-server')

      const runs: Array<{ passMs: number; notesPresent: number }> = []
      for (let run = 1; run <= RUNS; run += 1) {
        const server = new mod.SimulatedServer()
        // Production configures bootstrap sessions, the fresh device's wider rate ceilings.
        await server.start({ bindings: { BOOTSTRAP_SESSION_HMAC_KEY: BOOTSTRAP_KEY } })
        process.env.SYNC_SERVER_URL = (await server.getDirectUrl()).origin
        try {
          const userId = await seedUser(server)
          const masterKey = sodium.randombytes_buf(32)

          const vaultA = path.join(bench.root, `run-${run}`, 'a')
          for (const [file, bytes] of expected) {
            const dest = path.join(vaultA, file)
            await mkdir(path.dirname(dest), { recursive: true })
            await writeFile(dest, bytes, { flag: 'wx' })
          }
          await openSignedOut(vaultA)
          const vaultId = getOrCreateVaultUuid(getDatabase())
          await signIn(server, userId, await seedDevice(server, userId, 'a'), masterKey)
          beginDevice()
          await pushBenchVault()
          expect(getActiveRuntime()?.workerBridge.isRunning).toBe(true)
          verifyWorkers()
          const source = await contents()
          console.log(`A pushed and verified ${source.size} notes`)
          await closeVault()

          expect(await server.snapshottedNotes(userId, vaultId)).toEqual([...source.keys()])
          const vaultB = path.join(bench.root, `run-${run}`, 'b')
          await mkdir(vaultB, { recursive: true })
          await openSignedOut(vaultB)
          adoptVaultLocally(getDatabase(), vaultId)
          await signIn(server, userId, await seedDevice(server, userId, 'b'), masterKey)

          beginDevice()
          const started = performance.now()
          await startSyncRuntime()
          await until('B applying the bench vault and draining pushes', PULL_DEADLINE_MS, settled)
          const passMs = performance.now() - started
          expect(bench.elevated).toBe(true)
          expect(getActiveRuntime()?.workerBridge.isRunning).toBe(true)
          verifyWorkers()
          const received = await contents()
          for (const [id, body] of source) {
            const copy = received.get(id)
            if (copy?.path !== body.path || copy.markdown !== body.markdown) {
              throw new Error('Received note identity, path or body differs')
            }
          }
          for (const file of expected.keys()) {
            const text = await readFile(path.join(vaultB, file), 'utf8')
            expect(text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()).not.toBe('')
          }
          const notesPresent = received.size
          runs.push({ passMs: Math.round(passMs), notesPresent })
          console.log(
            `B's first sync, run ${run}: ${notesPresent} notes in ${passMs.toFixed(0)} ms`
          )
        } finally {
          try {
            await closeVault()
          } finally {
            await server.stop()
          }
        }
      }

      const report = {
        producer: 'sync-pass',
        side: 'electron',
        level: 'service',
        expectedNotes: EXPECTED_NOTES,
        runs
      }
      await mkdir(path.dirname(path.resolve(out)), { recursive: true })
      await writeFile(out, `${JSON.stringify(report, null, 2)}\n`)
    }, 3_480_000)
  }
)
