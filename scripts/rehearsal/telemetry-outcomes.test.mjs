import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { evaluateReleaseDecision } from '../analytics/release-decision.mjs'
import { buildReleaseDecisionSnapshot, startTelemetryCaptureServer } from './telemetry-capture.mjs'
import { buildLiveEnv, runLiveScenarios } from './telemetry-live-runner.mjs'

const version = '2026.1225.1'
const record = (event, time, properties = {}) => ({
  event,
  timestamp: new Date(time).toISOString(),
  properties: {
    app_version: version,
    runtime: 'tauri',
    platform: 'darwin',
    install_hash: 'a',
    session_id: 's',
    ...properties
  }
})
const snapshot = (...rows) => buildReleaseDecisionSnapshot(rows.toReversed(), { version })

test('edits, renames and withheld writes are not persistence; overlapping failures resolve independently', () => {
  const failure = (time, value, recovery_state) =>
    record('note_save_failed', time, { save_stage: 'writeback', value, recovery_state })
  const rows = [
    record('note_updated', 1, { action: 'updated', result: 'success' }),
    record('note_updated', 2, { action: 'renamed', install_hash: 'b' }),
    record('note_save_outcome', 3, { result: 'skipped', install_hash: 'c' }),
    record('note_save_outcome', 4, { result: 'success', install_hash: 'd' }),
    failure(5, 1, 'unresolved'),
    failure(6, 2, 'pending_local'),
    record('note_save_recovered', 7, { save_stage: 'writeback', value: 1, result: 'success' })
  ]
  const rel = snapshot(...rows).reliability
  assert.equal(rel.saveAttemptedInstallations, 2)
  assert.equal(rel.savePendingInstallations, 1)
  assert.equal(rel.saveWithheldInstallations, 1)
  assert.equal(rel.saveUnresolvedInstallations, 0)
  assert.equal(rel.saveRecoveredInstallations, 1)
  assert.equal(
    snapshot(...rows, failure(8, 3, 'unresolved')).reliability.saveUnresolvedInstallations,
    1
  )
})

test('only a readable note from a routine session measures routine usability', () => {
  const result = snapshot(
    record('app_started', 1, { launch_kind: 'routine' }),
    record('app_launch_phase_completed', 2, { action: 'window_shown', duration_ms: 20 }),
    record('app_launch_phase_completed', 3, { action: 'note_readable', duration_ms: 500 }),
    record('app_started', 4, { session_id: 'upgrade', launch_kind: 'upgrade' }),
    record('app_launch_phase_completed', 5, {
      session_id: 'upgrade',
      action: 'note_readable',
      duration_ms: 5000
    })
  )
  assert.equal(result.performance.routineUsabilitySampleCount, 1)
  assert.equal(result.performance.routineUsabilityP95Ms, undefined)
})

test('upgrade recovery crosses attempts but excludes deferred imports and early stages', () => {
  const migration = (name, t, migration_mode) => record(`migration_${name}`, t, { migration_mode })
  const rows = [
    migration('started', 1, 'first'),
    migration('failed', 2, 'first'),
    migration('completed', 3, 'deferred_open')
  ]
  assert.equal(snapshot(...rows).migration.firstUnresolvedFailedInstallations, 1)
  const result = snapshot(
    ...rows,
    migration('started', 4, 'sign_in_retry'),
    record('vault_opened', 5, { source: 'auto', result: 'success' }),
    migration('completed', 6, 'sign_in_retry'),
    record('note_save_outcome', 7, { result: 'success' })
  ).migration
  assert.equal(result.firstUnresolvedFailedInstallations, 0)
  assert.equal(result.recoveredInstallations, 1)
  assert.equal(result.postMigrationVaultOpened, 0)
  assert.equal(result.postMigrationSavedNote, 1)
})

test('a body flush does not prove that full sync recovered or the first enabled sync succeeded', () => {
  const rows = [
    record('migration_started', 1, { migration_mode: 'first' }),
    record('migration_completed', 2, { migration_mode: 'first', migration_validation: 'clean' }),
    record('sync_run_completed', 3, {
      source: 'body_flush',
      sync_state: 'enabled',
      result: 'success'
    }),
    record('sync_run_completed', 4, { source: 'full', sync_state: 'enabled', result: 'failed' }),
    record('sync_run_completed', 5, {
      source: 'body_flush',
      sync_state: 'enabled',
      result: 'success'
    })
  ]
  assert.equal(snapshot(...rows).sync.unresolvedErrorInstallations, 1)
  const recovered = snapshot(
    ...rows,
    record('sync_run_completed', 6, { source: 'full', sync_state: 'enabled', result: 'success' })
  )
  assert.equal(recovered.sync.unresolvedErrorInstallations, 0)
  assert.equal(recovered.migration.postMigrationFirstSyncSucceeded, 0)
  assert.equal(recovered.migration.postMigrationSyncEnabledInstallations, 1)
  assert.equal(recovered.migration.validatedCleanInstallations, 1)
})

test('hang recovery clears only the same session and kind, before installation rollup', () => {
  const rows = Array.from({ length: 50 }, (_, i) =>
    record('app_started', 1, { install_hash: String(i) })
  )
  for (let i = 0; i < 3; i++) {
    const props = { install_hash: String(i), hang_kind: 'renderer_unresponsive' }
    rows.push(
      record('app_hang_detected', 2, props),
      record('app_hang_detected', 3, { ...props, action: 'recovered' })
    )
  }
  assert.equal(snapshot(...rows).stability.hangInstallations, 0)
  assert.equal(
    snapshot(
      ...rows,
      record('app_hang_detected', 2, {
        install_hash: '0',
        session_id: 'other',
        hang_kind: 'renderer_unresponsive'
      })
    ).stability.hangInstallations,
    1
  )
})

test('missing, invalid or unmapped data cannot authorize a release; SQL save rows can pause it', () => {
  for (const invalid of [
    {},
    { version, reliability: { saveAttemptedInstallations: -1 } },
    { version, typo: 1 }
  ]) {
    assert.equal(evaluateReleaseDecision(invalid).decision, 'investigate')
  }
  const result = evaluateReleaseDecision({
    version,
    reliability: { save_sample_installations: 100, save_unresolved_installations: 45 }
  })
  assert.equal(result.decision, 'pause_distribution')
  assert.equal(
    result.alerts.find((a) => a.code === 'UNRESOLVED_SAVE_FAILURE_RATE').affectedInstallations,
    45
  )
})

test('loopback capture checks the original body before unknown fields are stripped', async (t) => {
  const capture = await startTelemetryCaptureServer({ forbiddenStrings: ['CanaryTitle'] })
  t.after(() => capture.close())
  const body = JSON.stringify({
    schemaVersion: 1,
    runtime: 'tauri',
    installId: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    appVersion: version,
    buildChannel: 'development',
    platform: 'darwin',
    arch: 'arm64',
    locale: 'en',
    timezoneOffsetMinutes: 0,
    authState: 'anonymous',
    syncState: 'disabled',
    events: [
      {
        id: crypto.randomUUID(),
        occurredAt: new Date().toISOString(),
        name: 'app_started',
        surface: 'app',
        action: 'started',
        CanaryTitle: 'CanaryTitle'
      }
    ]
  })
  const response = await fetch(capture.batchUrl, { method: 'POST', body })
  assert.equal(response.status, 422)
  assert.doesNotMatch(JSON.stringify(capture.state.violations), /CanaryTitle/)
})

test(
  'live rehearsal never launches a replacement for the checked binary',
  {
    skip: process.platform === 'win32' && 'Requires executable shebang scripts'
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'telemetry-runner-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const binary = join(dir, 'fixture')
    const result = join(dir, 'launched')
    const script = (name) => `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(result)}, '${name}')
`
    writeFileSync(
      binary,
      script('checked') +
        '// memry-isolated-e2e-telemetry-v1 e2e-secure-store.json MEMRY_TEST_ELECTRON_SAFE_STORAGE',
      { mode: 0o700 }
    )
    const run = runLiveScenarios({ binary, timeoutSeconds: 35 })
    writeFileSync(binary, script('replacement'))
    await assert.rejects(run, /before writing runtime config/)
    assert.equal(readFileSync(result, 'utf8'), 'checked')
  }
)

test('live preflight refuses non-rehearsal executables before spawning and redirects every endpoint', async () => {
  const dirs = { appData: '/tmp/app', profile: '/tmp/profile', logs: '/tmp/logs' }
  const env = buildLiveEnv({ ...dirs, telemetryEndpoint: 'http://127.0.0.1:41555/telemetry/batch' })
  assert.equal(env.MEMRY_E2E, '1')
  assert.equal(env.SYNC_SERVER_URL, 'http://127.0.0.1:41555')
  assert.throws(() =>
    buildLiveEnv({ ...dirs, telemetryEndpoint: 'https://example.invalid/telemetry/batch' })
  )
  await assert.rejects(
    runLiveScenarios({ binary: process.execPath, timeoutSeconds: 1 }),
    /isolation/
  )
})
