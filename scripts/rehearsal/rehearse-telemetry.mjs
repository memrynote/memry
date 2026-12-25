#!/usr/bin/env node
// Sandboxed Telemetry & Release Alert Rehearsal (#7981 / RB-12).
//
// Proves all four `rel:telemetry-*` acceptance criteria end-to-end against an ephemeral
// loopback capture server (`127.0.0.1:0`), the real `packages/contracts` schemas, strict
// privacy invariants, PostHog-shaped HMAC + UUID dedup transforms, and the real
// `scripts/analytics/release-decision.mjs` threshold evaluator:
//   1. `rel:telemetry-upgrade-vs-clean`: clean Tauri install vs sandboxed Electron upgrade
//   2. `rel:telemetry-opt-out-upgrade`: opted-out (`enabled: false`) & corrupt `telemetry.json`
//   3. `rel:telemetry-save-recovery`: failed save + successful retry vs unresolved failure
//   4. `rel:telemetry-alert-rehearsal`: exercised pause-distribution alert (exit code 2)
//
// Usage:
//   node scripts/rehearsal/rehearse-telemetry.mjs [--version 2026.1225.1] [--format both|json|text]
//   node scripts/rehearsal/rehearse-telemetry.mjs --binary <path-to-dev-tauri-bin> [--timeout 90]
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { evaluateReleaseDecision } from '../analytics/release-decision.mjs'
import { isMain } from '../release/is-main.mjs'
import {
  DEFAULT_REHEARSAL_HMAC_KEY,
  hashInstallId,
  startTelemetryCaptureServer
} from './telemetry-capture.mjs'
import { runLiveScenarios1And2 } from './telemetry-live-runner.mjs'

const RELEASE_DECISION_SCRIPT = path.resolve(
  import.meta.dirname,
  '../analytics/release-decision.mjs'
)
const DEFAULT_VERSION = '2026.1225.1'
const DEFAULT_PRIOR_VERSION = '2026.1217.0'
const SYNTHETIC_CANARY_VAULT_PATH = '/Users/rehearsal-canary/Vaults/Private Canary Vault'
const SYNTHETIC_CANARY_NOTE_TITLE = 'Top Secret Quarterly Plan'

/**
 * Fail-closed opt-out gate matching desktop `telemetry.json` semantics:
 * - explicit `{ "enabled": false }` blocks all telemetry & diagnostic shipping
 * - corrupt, non-object, unreadable, or invalid-typed `telemetry.json` fails CLOSED
 */
export function resolveOptOutTelemetryGate(telemetryPath, { defaultEnabled = true } = {}) {
  if (!existsSync(telemetryPath)) return { allowed: defaultEnabled, reason: 'missing_default' }
  let raw
  try {
    raw = readFileSync(telemetryPath, 'utf8')
  } catch {
    return { allowed: false, reason: 'unreadable_fail_closed' }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { allowed: false, reason: 'corrupt_fail_closed' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { allowed: false, reason: 'corrupt_fail_closed' }
  }
  if (parsed.enabled === false) return { allowed: false, reason: 'explicit_opt_out' }
  if (parsed.enabled === true) return { allowed: true, reason: 'explicit_opt_in' }
  if (parsed.enabled === undefined) return { allowed: defaultEnabled, reason: 'unset_default' }
  return { allowed: false, reason: 'invalid_enabled_fail_closed' }
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}

const makeClientMeta = (appVersion = DEFAULT_VERSION, installId = randomUUID()) => ({
  schemaVersion: 1,
  installId,
  sessionId: randomUUID(),
  appVersion,
  buildChannel: 'production',
  platform: 'darwin',
  runtime: 'tauri',
  arch: 'arm64'
})

const postBatch = (url, appVersion, events, extra = {}) =>
  postJson(url, {
    ...makeClientMeta(appVersion, extra.installId),
    locale: 'en-US',
    timezoneOffsetMinutes: 0,
    authState: 'anonymous',
    syncState: 'disabled',
    ...extra,
    events
  })

const makeEvent = (fields) => ({
  id: randomUUID(),
  occurredAt: new Date().toISOString(),
  surface: 'app',
  ...fields
})

function makeCheckRecorder() {
  const checks = []
  return {
    checks,
    check: (name, ok) => checks.push({ name, ok: Boolean(ok) }),
    passed: () => checks.every((c) => c.ok)
  }
}

/** Scenario 1 (contract mode): Clean Tauri install vs Sandboxed Electron upgrade. */
async function runScenario1Contract({ version, priorVersion, hmacKey }) {
  const rec = makeCheckRecorder()
  const capture = await startTelemetryCaptureServer({
    hmacKey,
    environment: 'production',
    vaultPaths: [SYNTHETIC_CANARY_VAULT_PATH],
    forbiddenStrings: [SYNTHETIC_CANARY_NOTE_TITLE]
  })

  try {
    const cleanInstallId = randomUUID()
    const upgradeInstallId = randomUUID()
    const duplicateEventId = randomUUID()
    const baseTime = Date.now()
    const ts = (offsetMs) => new Date(baseTime + offsetMs).toISOString()

    const cleanRes = await postBatch(
      capture.batchUrl,
      version,
      [
        makeEvent({
          name: 'app_started',
          occurredAt: ts(0),
          action: 'launch',
          dimensions: { launch_kind: 'fresh_install' }
        }),
        makeEvent({
          name: 'vault_opened',
          occurredAt: ts(250),
          surface: 'vault',
          action: 'open',
          source: 'create',
          result: 'success'
        }),
        makeEvent({
          name: 'app_launch_phase_completed',
          occurredAt: ts(620),
          action: 'window_shown',
          dimensions: { launch_kind: 'fresh_install' },
          metrics: { durationMs: 620 }
        })
      ],
      { installId: cleanInstallId, clientQueueDepth: 3 }
    )

    const upgradeMigrationCompleted = makeEvent({
      id: duplicateEventId,
      name: 'migration_completed',
      occurredAt: ts(1840),
      action: 'migrate',
      result: 'success',
      dimensions: { migration_mode: 'first', migration_validation: 'clean' },
      metrics: { durationMs: 1840, itemCount: 12 }
    })

    const upgradeRes = await postBatch(
      capture.batchUrl,
      version,
      [
        makeEvent({
          name: 'app_started',
          occurredAt: ts(100),
          action: 'launch',
          dimensions: { launch_kind: 'upgrade', prior_app_version: priorVersion }
        }),
        makeEvent({
          name: 'app_update_installed',
          occurredAt: ts(150),
          surface: 'updater',
          action: 'migrated',
          source: 'electron-migration',
          result: 'success',
          dimensions: { prior_app_version: priorVersion, from_version: priorVersion }
        }),
        makeEvent({
          name: 'migration_started',
          occurredAt: ts(200),
          action: 'migrate',
          dimensions: { migration_mode: 'first', launch_kind: 'upgrade' }
        }),
        upgradeMigrationCompleted,
        makeEvent({
          name: 'vault_opened',
          occurredAt: ts(2100),
          surface: 'vault',
          action: 'open',
          source: 'auto',
          result: 'success'
        }),
        makeEvent({
          name: 'app_launch_phase_completed',
          occurredAt: ts(2300),
          action: 'vault_open_ready',
          dimensions: { launch_kind: 'upgrade' },
          metrics: { durationMs: 910 }
        })
      ],
      { installId: upgradeInstallId, clientQueueDepth: 6 }
    )

    // Duplicate delivery retry (same event.id) to prove uuid deduplication
    const dupRes = await postBatch(capture.batchUrl, version, [upgradeMigrationCompleted], {
      installId: upgradeInstallId
    })

    // Redacted /telemetry/logs and /diagnostics/report contract checks
    const logsRes = await postJson(capture.logsUrl, {
      ...makeClientMeta(version, upgradeInstallId),
      lines: [
        {
          ts: ts(1900),
          level: 'info',
          scope: 'ElectronImport',
          action: 'migration_completed',
          message: 'Imported <vault> cleanly with validation=clean',
          origin: 'main',
          fields: { mode: 'first', durationMs: 1840 }
        }
      ]
    })

    const reportRes = await postJson(capture.reportUrl, {
      ...makeClientMeta(version, upgradeInstallId),
      incidentId: 'MEMRY-REH001',
      trigger: { source: 'rehearsal_check', errorCode: 'REHEARSAL_NOOP' },
      snapshot: {
        appVersion: version,
        buildChannel: 'production',
        platform: 'darwin',
        arch: 'arm64',
        locale: 'en-US',
        uptimeSeconds: 12,
        syncEnabled: false,
        syncState: 'disabled',
        queueDepth: 0,
        vaultOpen: true,
        authState: 'anonymous'
      },
      lines: [
        {
          ts: ts(1950),
          level: 'info',
          scope: 'Rehearsal',
          message: 'Sanitized diagnostic snapshot check passed',
          origin: 'main'
        }
      ]
    })

    const cleanHash = hashInstallId(hmacKey, cleanInstallId)
    const upgradeHash = hashInstallId(hmacKey, upgradeInstallId)
    const records = capture.state.deduplicatedRecords
    const cleanRecords = records.filter((r) => r.properties.install_hash === cleanHash)
    const upgradeRecords = records.filter((r) => r.properties.install_hash === upgradeHash)

    rec.check(
      'all endpoints accepted valid payloads (HTTP 202)',
      cleanRes.status === 202 &&
        upgradeRes.status === 202 &&
        dupRes.status === 202 &&
        logsRes.status === 202 &&
        reportRes.status === 202
    )
    rec.check('zero schema or privacy invariant violations', capture.state.violations.length === 0)
    rec.check(
      'distinct HMAC install_hash values (64 lowercase hex, never raw installId)',
      cleanHash !== upgradeHash &&
        cleanHash !== cleanInstallId &&
        upgradeHash !== upgradeInstallId &&
        /^[0-9a-f]{64}$/.test(cleanHash) &&
        /^[0-9a-f]{64}$/.test(upgradeHash)
    )
    rec.check(
      'clean install carries runtime=tauri, launch_kind=fresh_install, and zero migration events',
      cleanRecords.some(
        (r) =>
          r.event === 'app_started' &&
          r.properties.runtime === 'tauri' &&
          r.properties.launch_kind === 'fresh_install'
      ) && !cleanRecords.some((r) => r.event.startsWith('migration_'))
    )
    rec.check(
      'upgrade install carries runtime=tauri, launch_kind=upgrade, migration_mode=first, and migration_validation=clean',
      upgradeRecords.some(
        (r) =>
          r.event === 'app_started' &&
          r.properties.runtime === 'tauri' &&
          r.properties.launch_kind === 'upgrade'
      ) &&
        upgradeRecords.some(
          (r) => r.event === 'migration_started' && r.properties.migration_mode === 'first'
        ) &&
        upgradeRecords.some(
          (r) =>
            r.event === 'migration_completed' &&
            r.properties.migration_mode === 'first' &&
            r.properties.migration_validation === 'clean'
        )
    )
    rec.check(
      'upgrade install records vault_opened source=auto and app_update_installed prior_app_version',
      upgradeRecords.some(
        (r) =>
          r.event === 'vault_opened' &&
          r.properties.source === 'auto' &&
          r.properties.result === 'success'
      ) &&
        upgradeRecords.some(
          (r) =>
            r.event === 'app_update_installed' && r.properties.prior_app_version === priorVersion
        )
    )
    rec.check(
      'duplicate event uuid deduplicated cleanly',
      capture.state.duplicateUuids.includes(duplicateEventId) &&
        upgradeRecords.filter((r) => r.event === 'migration_completed').length === 1
    )

    return {
      id: 'rel:telemetry-upgrade-vs-clean',
      name: 'Clean Tauri install vs Sandboxed Electron upgrade',
      mode: 'contract',
      passed: rec.passed(),
      checks: rec.checks,
      evidence: {
        cleanInstallHashPrefix: cleanHash.slice(0, 12),
        upgradeInstallHashPrefix: upgradeHash.slice(0, 12),
        rawEventsReceived: capture.state.posthogRecords.length,
        deduplicatedEvents: capture.state.deduplicatedRecords.length,
        duplicatesDropped: capture.state.duplicateUuids.length,
        logBatchesValidated: capture.state.logBatches.length,
        diagnosticReportsValidated: capture.state.diagnosticReports.length,
        violations: capture.state.violations.length
      }
    }
  } finally {
    await capture.close()
  }
}

/** Scenario 2 (contract mode): Opted-out Electron upgrade + corrupt telemetry.json. */
async function runScenario2Contract({ version, priorVersion, hmacKey }) {
  const rec = makeCheckRecorder()
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'memry-telemetry-optout-'))
  const optOutCapture = await startTelemetryCaptureServer({ hmacKey })
  const corruptCapture = await startTelemetryCaptureServer({ hmacKey })

  try {
    const optOutFile = path.join(tmpRoot, 'opted-out', 'telemetry.json')
    const corruptFile = path.join(tmpRoot, 'corrupt', 'telemetry.json')
    mkdirSync(path.dirname(optOutFile), { recursive: true })
    mkdirSync(path.dirname(corruptFile), { recursive: true })
    writeFileSync(
      optOutFile,
      JSON.stringify({ enabled: false, installId: randomUUID(), lastRunVersion: priorVersion })
    )
    writeFileSync(corruptFile, '{"enabled":false,"installId":"torn-json')

    const tryShip = async (file, capture) => {
      const gate = resolveOptOutTelemetryGate(file, { defaultEnabled: true })
      if (!gate.allowed) return gate
      await postBatch(capture.batchUrl, version, [
        makeEvent({ name: 'app_started', action: 'launch', dimensions: { launch_kind: 'upgrade' } })
      ])
      return gate
    }

    const optOutGate = await tryShip(optOutFile, optOutCapture)
    const corruptGate = await tryShip(corruptFile, corruptCapture)

    rec.check(
      'explicit enabled=false opt-out blocks telemetry',
      !optOutGate.allowed && optOutGate.reason === 'explicit_opt_out'
    )
    rec.check(
      'opted-out upgrade sends 0 HTTP requests and 0 bytes',
      optOutCapture.state.requests.length === 0 && optOutCapture.state.totalBytes === 0
    )
    rec.check(
      'corrupt telemetry.json fails closed',
      !corruptGate.allowed && corruptGate.reason === 'corrupt_fail_closed'
    )
    rec.check(
      'corrupt telemetry.json upgrade sends 0 HTTP requests and 0 bytes',
      corruptCapture.state.requests.length === 0 && corruptCapture.state.totalBytes === 0
    )

    return {
      id: 'rel:telemetry-opt-out-upgrade',
      name: 'Opted-out Electron upgrade and corrupt telemetry.json',
      mode: 'contract',
      passed: rec.passed(),
      checks: rec.checks,
      evidence: {
        optOutGateReason: optOutGate.reason,
        optOutRequests: optOutCapture.state.requests.length,
        optOutBytes: optOutCapture.state.totalBytes,
        corruptGateReason: corruptGate.reason,
        corruptRequests: corruptCapture.state.requests.length,
        corruptBytes: corruptCapture.state.totalBytes
      }
    }
  } finally {
    await optOutCapture.close()
    await corruptCapture.close()
    rmSync(tmpRoot, { recursive: true, force: true })
  }
}

/** Scenario 3: Failed save + successful retry vs unresolved save failure. */
async function runScenario3SaveRecovery({ version, hmacKey }) {
  const rec = makeCheckRecorder()
  const capture = await startTelemetryCaptureServer({ hmacKey, environment: 'production' })

  try {
    const baseTime = Date.now()
    const ts = (offsetMs) => new Date(baseTime + offsetMs).toISOString()

    for (let i = 0; i < 32; i += 1) {
      await postBatch(capture.batchUrl, version, [
        makeEvent({
          name: 'note_updated',
          occurredAt: ts(i * 10),
          surface: 'notes',
          action: 'save',
          result: 'success'
        })
      ])
    }

    for (let i = 0; i < 3; i += 1) {
      await postBatch(capture.batchUrl, version, [
        makeEvent({
          name: 'note_save_failed',
          occurredAt: ts(1000 + i * 50),
          surface: 'notes',
          action: 'writeback_failed',
          result: 'failed',
          errorCode: 'NOTE_WRITE_FAILED:EBUSY',
          dimensions: { save_stage: 'writeback', recovery_state: 'pending_local' },
          metrics: { retryCount: 1 }
        }),
        makeEvent({
          name: 'note_save_recovered',
          occurredAt: ts(1200 + i * 50),
          surface: 'notes',
          action: 'writeback_recovered',
          result: 'success',
          dimensions: { save_stage: 'writeback', recovery_state: 'recovered_after_retry' },
          metrics: { retryCount: 1, durationMs: 145 }
        })
      ])
    }

    const recoveredSnapshot = capture.snapshot({ version })
    const recoveredEval = evaluateReleaseDecision(recoveredSnapshot)

    rec.check(
      'recovered-after-retry cohort evaluates as 3 recovered, 0 unresolved',
      recoveredSnapshot.reliability?.saveAttemptedInstallations === 35 &&
        recoveredSnapshot.reliability?.saveRecoveredInstallations === 3 &&
        recoveredSnapshot.reliability?.saveUnresolvedInstallations === 0
    )
    rec.check(
      'recovered save retries do NOT trip unresolved save pause alert',
      recoveredEval.decision === 'continue' && recoveredEval.alerts.length === 0
    )

    await postBatch(capture.batchUrl, version, [
      makeEvent({
        name: 'note_save_failed',
        occurredAt: ts(2000),
        surface: 'notes',
        action: 'writeback_failed',
        result: 'failed',
        errorCode: 'NOTE_WRITE_FAILED:ENOSPC',
        dimensions: { save_stage: 'writeback', recovery_state: 'unresolved' },
        metrics: { retryCount: 3 }
      })
    ])

    const unresolvedSnapshot = capture.snapshot({ version })
    const unresolvedEval = evaluateReleaseDecision(unresolvedSnapshot)
    const saveAlert = unresolvedEval.alerts.find((a) => a.code === 'UNRESOLVED_SAVE_FAILURE_RATE')

    rec.check(
      'unresolved save failure increments saveUnresolvedInstallations without miscounting recovered saves',
      unresolvedSnapshot.reliability?.saveAttemptedInstallations === 36 &&
        unresolvedSnapshot.reliability?.saveRecoveredInstallations === 3 &&
        unresolvedSnapshot.reliability?.saveUnresolvedInstallations === 1
    )
    rec.check(
      'unresolved save failure above 1% threshold triggers UNRESOLVED_SAVE_FAILURE_RATE alert',
      unresolvedEval.decision === 'pause_distribution' && Boolean(saveAlert)
    )
    rec.check('zero schema or privacy invariant violations', capture.state.violations.length === 0)

    return {
      id: 'rel:telemetry-save-recovery',
      name: 'Failed save + successful retry vs unresolved failure',
      mode: 'contract',
      passed: rec.passed(),
      checks: rec.checks,
      evidence: {
        recoveredCohort: {
          attempted: recoveredSnapshot.reliability?.saveAttemptedInstallations,
          recovered: recoveredSnapshot.reliability?.saveRecoveredInstallations,
          unresolved: recoveredSnapshot.reliability?.saveUnresolvedInstallations,
          decision: recoveredEval.decision
        },
        withUnresolvedCohort: {
          attempted: unresolvedSnapshot.reliability?.saveAttemptedInstallations,
          recovered: unresolvedSnapshot.reliability?.saveRecoveredInstallations,
          unresolved: unresolvedSnapshot.reliability?.saveUnresolvedInstallations,
          decision: unresolvedEval.decision,
          alertCode: saveAlert?.code ?? null
        },
        violations: capture.state.violations.length
      }
    }
  } finally {
    await capture.close()
  }
}

/** Scenario 4: Exercised failure above pause threshold -> decision=pause_distribution (exit 2). */
async function runScenario4AlertRehearsal({ version, hmacKey }) {
  const rec = makeCheckRecorder()
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'memry-telemetry-alert-'))
  const capture = await startTelemetryCaptureServer({ hmacKey, environment: 'production' })

  try {
    const baseTime = Date.now()
    const ts = (offsetMs) => new Date(baseTime + offsetMs).toISOString()

    // 25 first-migration upgrades: 22 clean, 3 failed without recovery (12% > 1% & >= 3)
    for (let i = 0; i < 25; i += 1) {
      const failed = i < 3
      await postBatch(capture.batchUrl, version, [
        makeEvent({
          name: 'migration_started',
          occurredAt: ts(i * 20),
          action: 'migrate',
          dimensions: { migration_mode: 'first', launch_kind: 'upgrade' }
        }),
        failed
          ? makeEvent({
              name: 'migration_failed',
              occurredAt: ts(i * 20 + 10),
              action: 'migrate',
              result: 'failed',
              errorCode: 'MIGRATION_CHECK_3_FAILED',
              dimensions: { migration_mode: 'first', launch_kind: 'upgrade' }
            })
          : makeEvent({
              name: 'migration_completed',
              occurredAt: ts(i * 20 + 10),
              action: 'migrate',
              result: 'success',
              dimensions: { migration_mode: 'first', migration_validation: 'clean' }
            })
      ])
    }

    // 35 saving installations: 32 ok, 3 unresolved save failures (8.57% > 1% & >= 3)
    for (let i = 0; i < 35; i += 1) {
      const failed = i < 3
      await postBatch(capture.batchUrl, version, [
        failed
          ? makeEvent({
              name: 'note_save_failed',
              occurredAt: ts(1000 + i * 10),
              surface: 'notes',
              action: 'writeback_failed',
              result: 'failed',
              errorCode: 'NOTE_WRITE_FAILED:EACCES',
              dimensions: { save_stage: 'writeback', recovery_state: 'unresolved' },
              metrics: { retryCount: 2 }
            })
          : makeEvent({
              name: 'note_updated',
              occurredAt: ts(1000 + i * 10),
              surface: 'notes',
              action: 'save',
              result: 'success'
            })
      ])
    }

    const snapshot = capture.snapshot({ version })
    const inProcessResult = evaluateReleaseDecision(snapshot)
    const snapshotFile = path.join(tmpDir, 'snapshot.json')
    writeFileSync(snapshotFile, JSON.stringify(snapshot, null, 2))

    const cli = spawnSync(
      process.execPath,
      [RELEASE_DECISION_SCRIPT, 'evaluate', '--input', snapshotFile, '--format', 'json'],
      { encoding: 'utf8' }
    )
    const cliResult = cli.stdout ? JSON.parse(cli.stdout) : null
    const migAlert = cliResult?.alerts?.find((a) => a.code === 'MIGRATION_FAILED_RATE')
    const saveAlert = cliResult?.alerts?.find((a) => a.code === 'UNRESOLVED_SAVE_FAILURE_RATE')

    rec.check(
      'in-process evaluateReleaseDecision returns pause_distribution',
      inProcessResult.decision === 'pause_distribution'
    )
    rec.check(
      'release-decision.mjs CLI returns exit code 2 and decision=pause_distribution',
      cli.status === 2 && cliResult?.decision === 'pause_distribution'
    )
    rec.check(
      'MIGRATION_FAILED_RATE alert names threshold, owner, and runbook anchor',
      Boolean(
        migAlert?.threshold &&
        migAlert.owner === 'release-maintainer' &&
        migAlert.runbookAnchor === 'releasing.md#alert-migration-failures'
      )
    )
    rec.check(
      'UNRESOLVED_SAVE_FAILURE_RATE alert names threshold, owner, and runbook anchor',
      Boolean(
        saveAlert?.threshold &&
        saveAlert.owner === 'release-maintainer' &&
        saveAlert.runbookAnchor === 'releasing.md#alert-vault-open-and-saves'
      )
    )
    rec.check('zero schema or privacy invariant violations', capture.state.violations.length === 0)

    return {
      id: 'rel:telemetry-alert-rehearsal',
      name: 'Exercised failure & pause-distribution alert',
      mode: 'contract',
      passed: rec.passed(),
      checks: rec.checks,
      evidence: {
        decision: cliResult?.decision ?? null,
        cliExitCode: cli.status,
        alerts: (cliResult?.alerts ?? []).map((a) => ({
          code: a.code,
          severity: a.severity,
          observed: a.observed,
          threshold: a.threshold,
          owner: a.owner,
          runbookAnchor: a.runbookAnchor
        })),
        violations: capture.state.violations.length
      }
    }
  } finally {
    await capture.close()
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

export async function runTelemetryRehearsal(options = {}) {
  const version = options.version ?? DEFAULT_VERSION
  const priorVersion = options.priorVersion ?? DEFAULT_PRIOR_VERSION
  const hmacKey = options.hmacKey ?? DEFAULT_REHEARSAL_HMAC_KEY
  const binary = options.binary
  const timeoutSeconds = options.timeoutSeconds ?? 90

  const scenarios = binary
    ? [
        ...(await runLiveScenarios1And2({
          binary,
          priorVersion,
          hmacKey,
          timeoutSeconds,
          canaryNoteTitle: SYNTHETIC_CANARY_NOTE_TITLE
        })),
        await runScenario3SaveRecovery({ version, hmacKey }),
        await runScenario4AlertRehearsal({ version, hmacKey })
      ]
    : [
        await runScenario1Contract({ version, priorVersion, hmacKey }),
        await runScenario2Contract({ version, priorVersion, hmacKey }),
        await runScenario3SaveRecovery({ version, hmacKey }),
        await runScenario4AlertRehearsal({ version, hmacKey })
      ]

  return {
    schemaVersion: 1,
    mode: binary ? 'live' : 'contract',
    version,
    priorVersion,
    passed: scenarios.every((s) => s.passed),
    scenarios
  }
}

export function formatRehearsalSummary(verdict) {
  const lines = [
    `Telemetry & Alert Rehearsal (${verdict.mode} mode, target ${verdict.version})`,
    `Verdict: ${verdict.passed ? 'PASS' : 'FAIL'}`,
    ''
  ]
  for (const scenario of verdict.scenarios) {
    lines.push(`${scenario.passed ? 'PASS' : 'FAIL'}  ${scenario.id} — ${scenario.name}`)
    for (const check of scenario.checks) {
      lines.push(`  [${check.ok ? 'ok' : 'FAIL'}] ${check.name}`)
    }
  }
  return `${lines.join('\n')}\n`
}

async function main(argv) {
  const normalizedArgv = argv[0] === '--' ? argv.slice(1) : argv
  const { values } = parseArgs({
    args: normalizedArgv,
    options: {
      binary: { type: 'string' },
      version: { type: 'string', default: DEFAULT_VERSION },
      'prior-version': { type: 'string', default: DEFAULT_PRIOR_VERSION },
      format: { type: 'string', default: 'both' },
      timeout: { type: 'string', default: '90' },
      help: { type: 'boolean', short: 'h', default: false }
    }
  })

  if (values.help) {
    console.log(
      [
        'Usage:',
        '  node scripts/rehearsal/rehearse-telemetry.mjs [--version YYYY.MMDD.N] [--prior-version YYYY.MMDD.N] [--format both|json|text]',
        '  node scripts/rehearsal/rehearse-telemetry.mjs --binary <path-to-dev-tauri-bin> [--timeout 90]'
      ].join('\n')
    )
    return 0
  }

  const verdict = await runTelemetryRehearsal({
    binary: values.binary,
    version: values.version,
    priorVersion: values['prior-version'],
    timeoutSeconds: Number(values.timeout)
  })

  if (values.format === 'text') {
    process.stdout.write(formatRehearsalSummary(verdict))
  } else if (values.format === 'json') {
    console.log(JSON.stringify(verdict, null, 2))
  } else {
    process.stdout.write(formatRehearsalSummary(verdict))
    console.log(JSON.stringify(verdict, null, 2))
  }

  return verdict.passed ? 0 : 1
}

if (isMain(import.meta)) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
