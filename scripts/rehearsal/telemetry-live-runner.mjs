// Live sandboxed Tauri binary runner for `--binary <path>` mode of `rehearse-telemetry.mjs` (#7981).
//
// Only a development E2E binary with the pre-service isolation guard is eligible.
// Each launch has its own control file, mock Electron store and file-backed credentials.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'

import { createClient } from '../../apps/desktop/scripts/lib/webdriver-client.mjs'
import { evaluateReleaseDecision } from '../analytics/release-decision.mjs'
import { controlFilePath } from '../launch-bench-e2e.mjs'
import { runtimeConfig } from './rehearse-first-launch.mjs'
import {
  buildReleaseDecisionSnapshot,
  hashInstallId,
  startTelemetryCaptureServer
} from './telemetry-capture.mjs'

const ISOLATION = 'memry-isolated-e2e-telemetry-v1'

const NO_UPDATE_CHECK = { autoCheck: false, autoDownload: false }
const HEX_64_PATTERN = /^[0-9a-f]{64}$/

function readLogs(dir) {
  if (!existsSync(dir)) return ''
  return readdirSync(dir, { recursive: true })
    .map((name) => path.join(dir, String(name)))
    .filter((file) => lstatSync(file).isFile())
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n')
}

async function spawnSandboxedApp(binary, env) {
  const socket = createServer()
  await new Promise((resolve, reject) =>
    socket.once('error', reject).listen(0, '127.0.0.1', resolve)
  )
  const port = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  const file = controlFilePath(env.TMPDIR, port)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(
    file,
    JSON.stringify({
      appDataDir: env.MEMRY_APP_DATA_DIR,
      logDir: env.MEMRY_TEST_LOG_DIR,
      device: env.MEMRY_DEVICE,
      syncServerUrl: env.SYNC_SERVER_URL
    }),
    { flag: 'wx', mode: 0o600 }
  )
  const child = spawn(binary, [], {
    env: { ...env, TAURI_WEBDRIVER_PORT: String(port) },
    stdio: 'ignore'
  })
  const exited = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve()
    child.once('exit', resolve)
    child.once('error', resolve)
  })
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000)
    await exited
    clearTimeout(timer)
  }
  return {
    port,
    baseUrl: env.SYNC_SERVER_URL,
    exited: () => child.exitCode !== null || child.signalCode !== null,
    stop
  }
}

async function waitForSafeOfflineConfig(logDir, app, timeoutSeconds) {
  const deadline = Date.now() + timeoutSeconds * 1000
  for (;;) {
    const config = runtimeConfig(readLogs(logDir))
    if (config) {
      if (config.env !== 'development' || config.syncServer !== app.baseUrl)
        throw new Error('Runtime isolation mismatch')
      return config
    }
    if (app.exited() || Date.now() > deadline) {
      throw new Error('Sandboxed binary exited or timed out before writing runtime config log line')
    }
    await sleep(200)
  }
}

export function buildLiveEnv({ appData, profile, logs, telemetryEndpoint, telemetryEnabled }) {
  const env = {
    PATH: process.env.PATH,
    HOME: appData,
    TMPDIR: appData,
    TEMP: appData,
    TMP: appData,
    MEMRY_E2E: '1',
    MEMRY_TELEMETRY_REHEARSAL: ISOLATION,
    MEMRY_DEVICE: `rehearsal-${randomUUID()}`,
    MEMRY_TEST_ELECTRON_SAFE_STORAGE: randomUUID(),
    MEMRY_APP_DATA_DIR: appData,
    MEMRY_ELECTRON_PROFILE_DIR: profile,
    MEMRY_TEST_LOG_DIR: logs,
    SYNC_SERVER_URL: new URL(telemetryEndpoint).origin,
    TELEMETRY_ENDPOINT: telemetryEndpoint
  }
  if (!/^http:\/\/127\.0\.0\.1:\d+\/telemetry\/batch$/.test(telemetryEndpoint))
    throw new Error('Expected loopback capture endpoint')
  if (telemetryEnabled !== undefined) {
    env.MEMRY_TELEMETRY_ENABLED = telemetryEnabled ? 'true' : 'false'
  } else {
    delete env.MEMRY_TELEMETRY_ENABLED
  }
  return env
}

/**
 * Builds the sandboxed env for the live corrupt `telemetry.json` check.
 * Sets `MEMRY_TELEMETRY_ENABLED=true` so a non-production (`development`) build would emit
 * telemetry if corrupt `telemetry.json` failed open (`stored == None`); 0 requests therefore
 * proves corrupt `telemetry.json` genuinely failed closed (`Some(false)`).
 */
export function buildCorruptProfileLiveEnv({ appData, profile, logs, telemetryEndpoint }) {
  return buildLiveEnv({
    appData,
    profile,
    logs,
    telemetryEndpoint,
    telemetryEnabled: true
  })
}

function seedSyntheticElectronProfile({
  profileDir,
  vaultDir,
  telemetryJsonContent,
  priorVersion,
  canaryNoteTitle
}) {
  mkdirSync(profileDir, { recursive: true })
  const vaultUuid = randomUUID()
  const metadata = path.join(vaultDir, '.memry')
  mkdirSync(metadata, { recursive: true })
  // A loose Markdown folder is not an Electron installation. Replay the shipped fixture schema.
  for (const kind of ['data', 'index']) {
    const schema = path.resolve(
      import.meta.dirname,
      '../../crates/memry-desktop/tests/fixtures/electron-schema',
      `drizzle-${kind}`
    )
    const { entries } = JSON.parse(readFileSync(path.join(schema, 'meta/_journal.json'), 'utf8'))
    const db = new DatabaseSync(path.join(metadata, `${kind}.db`))
    try {
      db.exec(
        'CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text, created_at numeric)'
      )
      const record = db.prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
      for (const { tag, when } of entries) {
        db.exec(readFileSync(path.join(schema, `${tag}.sql`), 'utf8'))
        record.run(tag, when)
      }
      if (kind === 'data') {
        db.prepare(
          'INSERT INTO vault_metadata (id, vault_uuid, created_at, updated_at) VALUES (?, ?, ?, ?)'
        ).run('singleton', vaultUuid, 1, 1)
      }
    } finally {
      db.close()
    }
  }
  mkdirSync(path.join(vaultDir, 'notes'), { recursive: true })
  writeFileSync(
    path.join(vaultDir, 'notes', 'welcome.md'),
    `---\ntitle: ${canaryNoteTitle}\n---\nSynthetic rehearsal note body.\n`
  )
  writeFileSync(
    path.join(profileDir, 'memry-config.json'),
    JSON.stringify(
      {
        currentVault: vaultDir,
        vaults: [{ path: vaultDir, name: 'RehearsalVault', vaultUuid }],
        updater: NO_UPDATE_CHECK
      },
      null,
      2
    )
  )
  writeFileSync(
    path.join(profileDir, 'telemetry.json'),
    typeof telemetryJsonContent === 'string'
      ? telemetryJsonContent
      : JSON.stringify(
          {
            enabled: true,
            installId: randomUUID(),
            lastRunVersion: priorVersion,
            ...telemetryJsonContent
          },
          null,
          2
        )
  )
}

function makeCheckRecorder() {
  const checks = []
  return {
    checks,
    check: (name, ok) => checks.push({ name, ok: Boolean(ok) }),
    passed: () => checks.every((c) => c.ok)
  }
}

/**
 * Evaluates captured live telemetry from isolated clean-install and Electron-upgrade runs,
 * verifying distinguishable `runtime`, `launch_kind`, `migration_mode`, and `install_hash`.
 */
export function evaluateLiveScenario1({ cleanState, upgradeState, expectedUpgradeInstallHash }) {
  const rec = makeCheckRecorder()
  const cleanRecords = cleanState.deduplicatedRecords ?? []
  const upgradeRecords = upgradeState.deduplicatedRecords ?? []

  const cleanHashes = new Set(
    cleanRecords.map((r) => r.properties?.install_hash).filter((h) => typeof h === 'string')
  )
  const upgradeHashes = new Set(
    upgradeRecords.map((r) => r.properties?.install_hash).filter((h) => typeof h === 'string')
  )
  const cleanHash = cleanHashes.size === 1 ? [...cleanHashes][0] : null
  const upgradeHash = upgradeHashes.size === 1 ? [...upgradeHashes][0] : null

  const totalAccepted = (cleanState.acceptedBatches ?? 0) + (upgradeState.acceptedBatches ?? 0)
  const totalRejected = (cleanState.rejectedBatches ?? 0) + (upgradeState.rejectedBatches ?? 0)
  const totalViolations =
    (cleanState.violations?.length ?? 0) + (upgradeState.violations?.length ?? 0)

  rec.check(
    'live sandboxed binary posted valid schema-conforming batches for clean and upgrade runs',
    (cleanState.acceptedBatches ?? 0) >= 1 &&
      (upgradeState.acceptedBatches ?? 0) >= 1 &&
      totalRejected === 0
  )
  rec.check(
    'zero schema or privacy invariant violations in live captured telemetry',
    totalViolations === 0
  )
  rec.check(
    'clean and upgrade runs produced distinct 64-hex HMAC install_hash identities (upgrade preserved seeded installId)',
    Boolean(
      cleanHash &&
      upgradeHash &&
      HEX_64_PATTERN.test(cleanHash) &&
      HEX_64_PATTERN.test(upgradeHash) &&
      cleanHash !== upgradeHash &&
      (!expectedUpgradeInstallHash || upgradeHash === expectedUpgradeInstallHash)
    )
  )
  rec.check(
    'clean install carries runtime=tauri, launch_kind=fresh_install, and zero migration events',
    cleanRecords.some(
      (r) =>
        r.event === 'app_started' &&
        r.properties?.runtime === 'tauri' &&
        r.properties?.launch_kind === 'fresh_install'
    ) && !cleanRecords.some((r) => r.event.startsWith('migration_'))
  )
  rec.check(
    'upgrade install carries runtime=tauri, launch_kind=upgrade, and migration_started + migration_completed (migration_mode=first)',
    upgradeRecords.some(
      (r) =>
        r.event === 'app_started' &&
        r.properties?.runtime === 'tauri' &&
        r.properties?.launch_kind === 'upgrade'
    ) &&
      upgradeRecords.some(
        (r) =>
          r.event === 'migration_started' &&
          r.properties?.runtime === 'tauri' &&
          r.properties?.migration_mode === 'first'
      ) &&
      upgradeRecords.some(
        (r) =>
          r.event === 'migration_completed' &&
          r.properties?.runtime === 'tauri' &&
          r.properties?.migration_mode === 'first'
      )
  )

  return {
    id: 'rel:telemetry-upgrade-vs-clean',
    name: 'Clean Tauri install vs Sandboxed Electron upgrade',
    mode: 'live',
    passed: rec.passed(),
    checks: rec.checks,
    evidence: {
      cleanInstallHashPrefix: cleanHash ? cleanHash.slice(0, 12) : null,
      upgradeInstallHashPrefix: upgradeHash ? upgradeHash.slice(0, 12) : null,
      acceptedBatches: totalAccepted,
      cleanEvents: cleanRecords.length,
      upgradeEvents: upgradeRecords.length,
      violations: totalViolations
    }
  }
}

async function observeFlush(app, dirs, timeoutSeconds, expectImport) {
  await waitForSafeOfflineConfig(dirs.logs, app, timeoutSeconds)
  const deadline = Date.now() + timeoutSeconds * 1000
  if (expectImport) {
    while (!existsSync(path.join(dirs.appData, 'electron-import.json'))) {
      if (app.exited() || Date.now() > deadline) throw new Error('Electron import not observed')
      await sleep(250)
    }
  }
  // The normal event timer is 30 seconds. Never accept silence from an exited app.
  await sleep(35_000)
  if (app.exited()) throw new Error('App exited before flush observation completed')
  if (expectImport && !existsSync(path.join(dirs.appData, 'e2e-secure-store.json'))) {
    throw new Error('No isolated credential store after import')
  }
}

async function exerciseWrite(app, vault, capture, retry) {
  const client = createClient(`http://127.0.0.1:${app.port}`, AbortSignal.timeout(30_000))
  const session = await client.newSession()
  const invoke = (command, args = {}) =>
    client.executeAsync(
      session,
      `
    const [cmd, args, done] = arguments
    window.__TAURI__.core.invoke(cmd, args).then(v => done({ok: true, value: v}), () => done({ok: false}))`,
      [command, args]
    )
  const status = await invoke('vault_get_status')
  if (!status.value?.isOpen || realpathSync(status.value.path) !== realpathSync(vault))
    throw new Error('Synthetic vault not open')
  if (retry) {
    const listed = await invoke('notes_list', { options: { limit: 50 } })
    const id = listed.value?.notes?.find((note) => note.path === 'notes/welcome.md')?.id
    if (!id) throw new Error('Imported note missing from the index')
    const content = 'Synthetic persisted content'
    const edited = await invoke('notes_update', { input: { id, content } })
    const reopened = await invoke('notes_get', { id })
    if (
      !edited.ok ||
      !reopened.value?.content?.includes(content) ||
      !readFileSync(path.join(vault, 'notes/welcome.md'), 'utf8').includes(content)
    ) {
      throw new Error('Edited note did not survive a reread')
    }
  }
  const input = { date: '2025-03-10', content: 'Synthetic persisted content' }
  const destination = path.join(vault, 'journal', `${input.date}.md`)
  mkdirSync(path.dirname(destination), { recursive: true })
  mkdirSync(destination)
  const failed = await invoke('journal_update_entry', { input })
  rmdirSync(destination)
  if (failed.ok) throw new Error('Blocked journal write unexpectedly succeeded')
  await invoke('telemetry_flush')
  const rows = capture.state.deduplicatedRecords
  if (
    !rows.some(
      (r) => r.event === 'note_save_failed' && r.properties.recovery_state === 'unresolved'
    )
  )
    throw new Error('Write failure was not delivered')
  const before = rows.slice()
  if (retry) {
    const saved = await invoke('journal_update_entry', { input })
    if (!saved.ok || !readFileSync(destination, 'utf8').includes(input.content))
      throw new Error('Retry did not persist')
    await invoke('telemetry_flush')
  }
  return before
}

export async function runLiveScenarios({
  binary,
  priorVersion,
  hmacKey,
  timeoutSeconds,
  canaryNoteTitle
}) {
  const fd = openSync(binary, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let executable
  try {
    const file = fstatSync(fd)
    if (!file.isFile() || (process.platform !== 'win32' && !(file.mode & 0o111)))
      throw new Error('Expected a regular executable')
    if (process.platform === 'win32') {
      // Windows lacks O_NOFOLLOW. Reject links and require the opened file's identity.
      const entry = lstatSync(binary)
      if (!entry.isFile() || entry.dev !== file.dev || entry.ino !== file.ino)
        throw new Error('Expected a regular executable')
    }
    executable = readFileSync(fd)
  } finally {
    closeSync(fd)
  }
  if (
    ![ISOLATION, 'e2e-secure-store.json', 'MEMRY_TEST_ELECTRON_SAFE_STORAGE'].every((marker) =>
      executable.includes(marker)
    )
  ) {
    throw new Error('Missing development E2E isolation guard; refusing to launch')
  }
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 35)
    throw new Error('Require at least one full flush interval')
  const tmpRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'memry-telemetry-live-')))
  try {
    const resolvedBinary = path.join(tmpRoot, 'rehearsal.exe')
    writeFileSync(resolvedBinary, executable, { flag: 'wx', mode: 0o500 })
    const cleanVault = path.join(tmpRoot, 's1-clean', 'vault')
    const upgradeVault = path.join(tmpRoot, 's1-upgrade', 'vault')
    const cleanCapture = await startTelemetryCaptureServer({
      hmacKey,
      environment: 'development',
      vaultPaths: [cleanVault],
      forbiddenStrings: [canaryNoteTitle],
      requireRuntime: true
    })
    const upgradeCapture = await startTelemetryCaptureServer({
      hmacKey,
      environment: 'development',
      vaultPaths: [upgradeVault],
      forbiddenStrings: [
        canaryNoteTitle,
        'Synthetic persisted content',
        'Synthetic rehearsal note body'
      ],
      requireRuntime: true
    })
    try {
      const cleanDirs = {
        appData: path.join(tmpRoot, 's1-clean', 'data'),
        profile: path.join(tmpRoot, 's1-clean', 'profile'),
        logs: path.join(tmpRoot, 's1-clean', 'logs')
      }
      mkdirSync(cleanDirs.appData, { recursive: true })
      mkdirSync(cleanDirs.profile, { recursive: true })
      writeFileSync(
        path.join(cleanDirs.appData, 'memry-config.json'),
        JSON.stringify({ updater: NO_UPDATE_CHECK })
      )

      const cleanApp = await spawnSandboxedApp(
        resolvedBinary,
        buildLiveEnv({
          ...cleanDirs,
          telemetryEndpoint: cleanCapture.batchUrl,
          telemetryEnabled: true
        })
      )
      try {
        await observeFlush(cleanApp, cleanDirs, timeoutSeconds, false)
      } finally {
        await cleanApp.stop()
      }

      const upgradeInstallId = randomUUID()
      const upgradeDirs = {
        appData: path.join(tmpRoot, 's1-upgrade', 'data'),
        profile: path.join(tmpRoot, 's1-upgrade', 'profile'),
        logs: path.join(tmpRoot, 's1-upgrade', 'logs')
      }
      mkdirSync(upgradeDirs.appData, { recursive: true })
      seedSyntheticElectronProfile({
        profileDir: upgradeDirs.profile,
        vaultDir: upgradeVault,
        priorVersion,
        canaryNoteTitle,
        telemetryJsonContent: { enabled: true, installId: upgradeInstallId }
      })

      const upgradeApp = await spawnSandboxedApp(
        resolvedBinary,
        buildLiveEnv({
          ...upgradeDirs,
          telemetryEndpoint: upgradeCapture.batchUrl,
          telemetryEnabled: true
        })
      )
      let failures
      try {
        await observeFlush(upgradeApp, upgradeDirs, timeoutSeconds, true)
        failures = await exerciseWrite(upgradeApp, upgradeVault, upgradeCapture, true)
      } finally {
        await upgradeApp.stop()
      }

      const scenario1 = evaluateLiveScenario1({
        cleanState: cleanCapture.state,
        upgradeState: upgradeCapture.state,
        expectedUpgradeInstallHash: hashInstallId(hmacKey, upgradeInstallId)
      })

      const recovered = upgradeCapture.snapshot().reliability
      const delivered = upgradeCapture.state.deduplicatedRecords
      const verified =
        delivered.some(
          (r) =>
            r.event === 'vault_opened' &&
            r.properties.source === 'auto' &&
            r.properties.result === 'success'
        ) &&
        delivered.some((r) => r.event === 'note_updated' && r.properties.source === 'ipc_update') &&
        delivered.some(
          (r) =>
            r.event === 'note_save_outcome' &&
            r.properties.surface === 'notes' &&
            r.properties.result === 'success'
        )
      scenario1.checks.push({
        name: 'Imported vault auto-opened; edited note persisted, reopened and delivered',
        ok: verified
      })
      scenario1.passed &&= verified
      scenario1.evidence.observedVersion = delivered.find(
        (r) => r.event === 'app_started'
      )?.properties.app_version
      scenario1.evidence.validation = delivered.find(
        (r) => r.event === 'migration_completed'
      )?.properties.migration_validation

      // Damage only the disposable, stopped upgrade. Inspect both downstream records as well as the raw POST.
      // These TS modules need the resolver installed by telemetry-capture.
      const { dataDbPath, damageDatabase } =
        await import('../../apps/desktop/e2e/harness/damage.ts')
      const { exceptionEvent } =
        await import('../../apps/sync-server/src/services/posthog-transform.ts')
      const { desktopErrorRecord } =
        await import('../../apps/sync-server/src/services/posthog-logs.ts')
      damageDatabase(dataDbPath(upgradeVault))
      const reopen = await spawnSandboxedApp(
        resolvedBinary,
        buildLiveEnv({
          ...upgradeDirs,
          telemetryEndpoint: upgradeCapture.batchUrl,
          telemetryEnabled: true
        })
      )
      try {
        await observeFlush(reopen, upgradeDirs, timeoutSeconds, true)
      } finally {
        await reopen.stop()
      }
      const safeReopen =
        upgradeCapture.state.rawBatches.some((batch) =>
          batch.events.some((event) => {
            if (
              event.name !== 'app_error_seen' ||
              event.action !== 'auto_open' ||
              event.errorCode !== 'storage_corrupt'
            )
              return false
            const installHash = hashInstallId(hmacKey, batch.installId)
            const exception = exceptionEvent(batch, event, {
              installHash,
              environment: 'development'
            })
            const log = desktopErrorRecord(batch, event, installHash)
            const serialized = JSON.stringify([exception, log])
            return (
              exception?.event === '$exception' &&
              log.line.message === 'Automatic vault open failed' &&
              !serialized.includes(upgradeVault) &&
              !serialized.includes(canaryNoteTitle)
            )
          })
        ) && upgradeCapture.state.violations.length === 0
      scenario1.checks.push({
        name: 'Corrupt reopen emitted a coded exception and diagnostic log without vault content',
        ok: safeReopen
      })
      scenario1.passed &&= safeReopen
      scenario1.evidence.violations =
        cleanCapture.state.violations.length + upgradeCapture.state.violations.length
      // Three independent upgrades reach the absolute-count alert without multiplying a single event.
      for (let i = 0; i < 2; i++) {
        const root = path.join(tmpRoot, `alert-${i}`)
        const vault = path.join(root, 'vault')
        const dirs = {
          appData: path.join(root, 'data'),
          profile: path.join(root, 'profile'),
          logs: path.join(root, 'logs')
        }
        mkdirSync(dirs.appData, { recursive: true })
        seedSyntheticElectronProfile({
          profileDir: dirs.profile,
          vaultDir: vault,
          priorVersion,
          canaryNoteTitle,
          telemetryJsonContent: { enabled: true }
        })
        const capture = await startTelemetryCaptureServer({
          hmacKey,
          environment: 'development',
          vaultPaths: [vault],
          forbiddenStrings: [canaryNoteTitle]
        })
        const app = await spawnSandboxedApp(
          resolvedBinary,
          buildLiveEnv({ ...dirs, telemetryEndpoint: capture.batchUrl, telemetryEnabled: true })
        )
        try {
          await observeFlush(app, dirs, timeoutSeconds, true)
          const rows = await exerciseWrite(app, vault, capture, false)
          if (
            capture.state.violations.length ||
            !rows.some((r) => r.event === 'migration_completed')
          )
            throw new Error('Invalid upgrade capture')
          failures.push(...rows)
        } finally {
          await app.stop()
          await capture.close()
        }
      }
      const alert = evaluateReleaseDecision(buildReleaseDecisionSnapshot(failures)).alerts.find(
        (a) => a.code === 'UNRESOLVED_SAVE_FAILURE_RATE'
      )
      const rec2 = makeCheckRecorder()
      const optOutCapture = await startTelemetryCaptureServer({ hmacKey, requireRuntime: true })
      const corruptCapture = await startTelemetryCaptureServer({ hmacKey, requireRuntime: true })
      try {
        const optOutDirs = {
          appData: path.join(tmpRoot, 's2-optout', 'data'),
          profile: path.join(tmpRoot, 's2-optout', 'profile'),
          logs: path.join(tmpRoot, 's2-optout', 'logs')
        }
        mkdirSync(optOutDirs.appData, { recursive: true })
        seedSyntheticElectronProfile({
          profileDir: optOutDirs.profile,
          vaultDir: path.join(tmpRoot, 's2-optout', 'vault'),
          priorVersion,
          canaryNoteTitle,
          telemetryJsonContent: { enabled: false, installId: randomUUID() }
        })
        const optOutApp = await spawnSandboxedApp(
          resolvedBinary,
          buildLiveEnv({
            ...optOutDirs,
            telemetryEndpoint: optOutCapture.batchUrl,
            telemetryEnabled: true
          })
        )
        try {
          await observeFlush(optOutApp, optOutDirs, timeoutSeconds, true)
        } finally {
          await optOutApp.stop()
        }

        const corruptDirs = {
          appData: path.join(tmpRoot, 's2-corrupt', 'data'),
          profile: path.join(tmpRoot, 's2-corrupt', 'profile'),
          logs: path.join(tmpRoot, 's2-corrupt', 'logs')
        }
        mkdirSync(corruptDirs.appData, { recursive: true })
        seedSyntheticElectronProfile({
          profileDir: corruptDirs.profile,
          vaultDir: path.join(tmpRoot, 's2-corrupt', 'vault'),
          priorVersion,
          canaryNoteTitle,
          telemetryJsonContent: '{"enabled":false,"installId":"torn-json'
        })
        const corruptEnv = buildCorruptProfileLiveEnv({
          ...corruptDirs,
          telemetryEndpoint: corruptCapture.batchUrl
        })
        for (let launch = 0; launch < 2; launch++) {
          const corruptApp = await spawnSandboxedApp(resolvedBinary, corruptEnv)
          try {
            await observeFlush(corruptApp, corruptDirs, timeoutSeconds, true)
          } finally {
            await corruptApp.stop()
          }
        }

        rec2.check(
          'live opted-out Electron upgrade sent 0 requests and 0 bytes',
          optOutCapture.state.requests.length === 0 && optOutCapture.state.totalBytes === 0
        )
        rec2.check(
          'live corrupt telemetry.json upgrade failed closed (0 requests and 0 bytes even with MEMRY_TELEMETRY_ENABLED=true)',
          corruptCapture.state.requests.length === 0 && corruptCapture.state.totalBytes === 0
        )

        return [
          scenario1,
          {
            id: 'rel:telemetry-opt-out-upgrade',
            name: 'Opted-out Electron upgrade and corrupt telemetry.json',
            mode: 'live',
            passed: rec2.passed(),
            checks: rec2.checks,
            evidence: {
              optOutRequests: optOutCapture.state.requests.length,
              optOutBytes: optOutCapture.state.totalBytes,
              corruptRequests: corruptCapture.state.requests.length,
              corruptBytes: corruptCapture.state.totalBytes
            }
          },
          {
            id: 'rel:telemetry-save-recovery',
            name: 'Blocked journal write and persisted retry',
            mode: 'live',
            checks: [],
            passed:
              recovered?.saveRecoveredInstallations === 1 &&
              recovered.saveUnresolvedInstallations === 0,
            evidence: recovered
          },
          {
            id: 'rel:telemetry-alert-rehearsal',
            name: 'Three blocked upgrade writes before retry',
            mode: 'live',
            checks: [],
            passed: alert?.severity === 'pause_distribution' && alert.affectedInstallations === 3,
            evidence: alert
          }
        ]
      } finally {
        await optOutCapture.close()
        await corruptCapture.close()
      }
    } finally {
      await cleanCapture.close()
      await upgradeCapture.close()
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
}
