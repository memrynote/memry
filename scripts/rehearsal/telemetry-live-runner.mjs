// Live sandboxed Tauri binary runner for `--binary <path>` mode of `rehearse-telemetry.mjs` (#7981).
//
// Probes non-production isolation first (refusing any build whose sync server is not
// `CLOSED_PORT`), then drives isolated synthetic clean, Electron upgrade, opted-out,
// and corrupt `telemetry.json` profiles against ephemeral loopback capture servers.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { CLOSED_PORT, runtimeConfig, staysOffline } from './rehearse-first-launch.mjs'
import { hashInstallId, startTelemetryCaptureServer } from './telemetry-capture.mjs'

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

function spawnSandboxedApp(binary, env) {
  const child = spawn(binary, [], { env, stdio: 'ignore' })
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
    exited: () => child.exitCode !== null || child.signalCode !== null,
    stop
  }
}

async function waitForSafeOfflineConfig(logDir, app, timeoutSeconds) {
  const deadline = Date.now() + timeoutSeconds * 1000
  for (;;) {
    const config = runtimeConfig(readLogs(logDir))
    if (config) {
      if (!staysOffline(config)) {
        throw new Error(
          `Refusing binary: sync server is ${config.syncServer} (${config.env}); use a non-production build`
        )
      }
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
    ...process.env,
    MEMRY_APP_DATA_DIR: appData,
    MEMRY_ELECTRON_PROFILE_DIR: profile,
    MEMRY_TEST_LOG_DIR: logs,
    SYNC_SERVER_URL: CLOSED_PORT,
    TELEMETRY_ENDPOINT: telemetryEndpoint,
    MEMRY_FORCE_VAULT_PICKER: '1'
  }
  if (telemetryEnabled !== undefined) {
    env.MEMRY_TELEMETRY_ENABLED = telemetryEnabled ? 'true' : 'false'
  } else {
    delete env.MEMRY_TELEMETRY_ENABLED
  }
  delete env.MEMRY_DEVICE
  delete env.MEMRY_ENV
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
        vaults: [{ path: vaultDir, name: 'RehearsalVault', vaultUuid: randomUUID() }],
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

export async function runLiveScenarios1And2({
  binary,
  priorVersion,
  hmacKey,
  timeoutSeconds,
  canaryNoteTitle
}) {
  const resolvedBinary = path.resolve(binary)
  if (!existsSync(resolvedBinary)) {
    throw new Error(`--binary not found: ${resolvedBinary}`)
  }
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'memry-telemetry-live-'))
  try {
    const probe = {
      appData: path.join(tmpRoot, 'probe', 'data'),
      profile: path.join(tmpRoot, 'probe', 'profile'),
      logs: path.join(tmpRoot, 'probe', 'logs')
    }
    mkdirSync(probe.appData, { recursive: true })
    mkdirSync(probe.profile, { recursive: true })
    writeFileSync(
      path.join(probe.appData, 'memry-config.json'),
      JSON.stringify({ updater: NO_UPDATE_CHECK })
    )
    const probeApp = spawnSandboxedApp(
      resolvedBinary,
      buildLiveEnv({ ...probe, telemetryEndpoint: CLOSED_PORT, telemetryEnabled: false })
    )
    try {
      await waitForSafeOfflineConfig(probe.logs, probeApp, Math.min(timeoutSeconds, 60))
    } finally {
      await probeApp.stop()
    }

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
      forbiddenStrings: [canaryNoteTitle],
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

      const cleanApp = spawnSandboxedApp(
        resolvedBinary,
        buildLiveEnv({
          ...cleanDirs,
          telemetryEndpoint: cleanCapture.batchUrl,
          telemetryEnabled: true
        })
      )
      try {
        await waitForSafeOfflineConfig(cleanDirs.logs, cleanApp, Math.min(timeoutSeconds, 60))
        const waitDeadline = Date.now() + Math.min(timeoutSeconds, 20) * 1000
        while (cleanCapture.state.rawBatches.length === 0 && Date.now() < waitDeadline) {
          await sleep(300)
        }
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

      const upgradeApp = spawnSandboxedApp(
        resolvedBinary,
        buildLiveEnv({
          ...upgradeDirs,
          telemetryEndpoint: upgradeCapture.batchUrl,
          telemetryEnabled: true
        })
      )
      try {
        await waitForSafeOfflineConfig(upgradeDirs.logs, upgradeApp, Math.min(timeoutSeconds, 60))
        const waitDeadline = Date.now() + Math.min(timeoutSeconds, 30) * 1000
        const markerFile = path.join(upgradeDirs.appData, 'electron-import.json')
        while (
          (!existsSync(markerFile) || upgradeCapture.state.rawBatches.length === 0) &&
          Date.now() < waitDeadline
        ) {
          await sleep(300)
        }
      } finally {
        await upgradeApp.stop()
      }

      const scenario1 = evaluateLiveScenario1({
        cleanState: cleanCapture.state,
        upgradeState: upgradeCapture.state,
        expectedUpgradeInstallHash: hashInstallId(hmacKey, upgradeInstallId)
      })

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
        const optOutApp = spawnSandboxedApp(
          resolvedBinary,
          buildLiveEnv({
            ...optOutDirs,
            telemetryEndpoint: optOutCapture.batchUrl,
            telemetryEnabled: true
          })
        )
        try {
          await waitForSafeOfflineConfig(optOutDirs.logs, optOutApp, Math.min(timeoutSeconds, 60))
          await sleep(3000)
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
        const corruptApp = spawnSandboxedApp(
          resolvedBinary,
          buildCorruptProfileLiveEnv({
            ...corruptDirs,
            telemetryEndpoint: corruptCapture.batchUrl
          })
        )
        try {
          await waitForSafeOfflineConfig(corruptDirs.logs, corruptApp, Math.min(timeoutSeconds, 60))
          await sleep(3000)
        } finally {
          await corruptApp.stop()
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
