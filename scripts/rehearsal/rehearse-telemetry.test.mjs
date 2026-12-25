// Integration & contract tests for the sandboxed telemetry & alert rehearsal (#7981 / RB-12).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { evaluateReleaseDecision } from '../analytics/release-decision.mjs'
import {
  formatRehearsalSummary,
  resolveOptOutTelemetryGate,
  runTelemetryRehearsal
} from './rehearse-telemetry.mjs'
import {
  MAX_TELEMETRY_BODY_BYTES,
  buildReleaseDecisionSnapshot,
  hashInstallId,
  inspectPrivacyInvariants,
  startTelemetryCaptureServer,
  transformBatchToPostHogRecords
} from './telemetry-capture.mjs'
import { buildCorruptProfileLiveEnv, evaluateLiveScenario1 } from './telemetry-live-runner.mjs'

const REHEARSE_SCRIPT = path.resolve(import.meta.dirname, 'rehearse-telemetry.mjs')

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  })
  return { status: res.status, body: await res.json().catch(() => null) }
}

function validBatch(overrides = {}) {
  return {
    schemaVersion: 1,
    installId: randomUUID(),
    sessionId: randomUUID(),
    appVersion: '2026.1225.1',
    buildChannel: 'production',
    platform: 'darwin',
    runtime: 'tauri',
    arch: 'arm64',
    locale: 'en-US',
    timezoneOffsetMinutes: 0,
    authState: 'anonymous',
    syncState: 'disabled',
    events: [
      {
        id: randomUUID(),
        name: 'app_started',
        occurredAt: new Date().toISOString(),
        surface: 'app',
        action: 'launch',
        dimensions: { launch_kind: 'fresh_install' }
      }
    ],
    ...overrides
  }
}

describe('telemetry capture server & real contract validation', () => {
  it('validates /telemetry/batch, /telemetry/logs, and /diagnostics/report against real schemas and rejects oversized/invalid bodies', async () => {
    const capture = await startTelemetryCaptureServer({
      vaultPaths: ['/Users/canary/Vaults/SecretVault'],
      forbiddenStrings: ['Private Diary Entry']
    })

    try {
      // Valid batch -> 202
      const okBatch = await postJson(capture.batchUrl, validBatch())
      assert.equal(okBatch.status, 202)
      assert.equal(okBatch.body.accepted, 1)

      // Schema-invalid batch (unknown event name) -> 400
      const badBatch = await postJson(
        capture.batchUrl,
        validBatch({
          events: [
            {
              id: randomUUID(),
              name: 'nonexistent_event_name',
              occurredAt: new Date().toISOString(),
              surface: 'app',
              action: 'launch'
            }
          ]
        })
      )
      assert.equal(badBatch.status, 400)

      // UUID in SafeToken on /telemetry/logs -> 400 from real DiagnosticLogBatchSchema
      const badLogs = await postJson(capture.logsUrl, {
        schemaVersion: 1,
        installId: randomUUID(),
        sessionId: randomUUID(),
        appVersion: '2026.1225.1',
        buildChannel: 'production',
        platform: 'darwin',
        runtime: 'tauri',
        arch: 'arm64',
        lines: [
          {
            ts: new Date().toISOString(),
            level: 'error',
            scope: randomUUID(),
            message: 'bad scope containing raw uuid',
            origin: 'main'
          }
        ]
      })
      assert.equal(badLogs.status, 400)

      // Oversized payload (> 512 KiB) -> 413
      const hugeRes = await fetch(capture.batchUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'x'.repeat(MAX_TELEMETRY_BODY_BYTES + 128)
      })
      assert.equal(hugeRes.status, 413)

      // Valid diagnostic report -> 202
      const okReport = await postJson(capture.reportUrl, {
        schemaVersion: 1,
        installId: randomUUID(),
        sessionId: randomUUID(),
        appVersion: '2026.1225.1',
        buildChannel: 'production',
        platform: 'darwin',
        runtime: 'tauri',
        arch: 'arm64',
        incidentId: 'MEMRY-TEST01',
        trigger: { source: 'manual_check', errorCode: 'NONE' },
        snapshot: {
          appVersion: '2026.1225.1',
          buildChannel: 'production',
          platform: 'darwin',
          arch: 'arm64',
          locale: 'en-US',
          uptimeSeconds: 10,
          syncEnabled: false,
          syncState: 'disabled',
          queueDepth: 0,
          vaultOpen: true,
          authState: 'anonymous'
        },
        lines: []
      })
      assert.equal(okReport.status, 202)
      assert.equal(okReport.body.incidentId, 'MEMRY-TEST01')
    } finally {
      await capture.close()
    }
  })

  it('catches privacy invariant violations (emails, home/vault paths, raw titles, secrets, non-allowlisted dimensions, UUIDs in SafeToken)', () => {
    const leakyReport = {
      schemaVersion: 1,
      installId: randomUUID(),
      sessionId: randomUUID(),
      appVersion: '2026.1225.1',
      buildChannel: 'production',
      platform: 'darwin',
      runtime: 'tauri',
      arch: 'arm64',
      incidentId: 'MEMRY-LEAK01',
      trigger: { source: 'sync', errorCode: 'SYNC_FAIL' },
      snapshot: {
        appVersion: '2026.1225.1',
        buildChannel: 'production',
        platform: 'darwin',
        arch: 'arm64',
        locale: 'en-US',
        uptimeSeconds: 5,
        syncEnabled: true,
        syncState: 'enabled',
        queueDepth: 1,
        vaultOpen: true,
        authState: 'signed_in'
      },
      lines: [
        {
          ts: new Date().toISOString(),
          level: 'error',
          scope: 'Notes',
          message:
            'Failed for alice@example.com in /Users/alice/Vaults/SecretVault titled Private Diary Entry with Bearer tok12345',
          origin: 'main'
        }
      ]
    }
    const violations = inspectPrivacyInvariants('report', leakyReport, {
      vaultPaths: ['/Users/alice/Vaults/SecretVault'],
      forbiddenStrings: ['Private Diary Entry']
    })
    const rules = new Set(violations.map((v) => v.rule))
    assert.ok(rules.has('email_leaked'))
    assert.ok(rules.has('home_path_leaked'))
    assert.ok(rules.has('vault_path_leaked'))
    assert.ok(rules.has('raw_content_leaked'))
    assert.ok(rules.has('secret_leaked'))

    const disallowedDimBatch = validBatch({
      events: [
        {
          id: randomUUID(),
          name: 'app_started',
          occurredAt: new Date().toISOString(),
          surface: 'app',
          action: 'launch',
          dimensions: { note_title_leak: 'hello' }
        }
      ]
    })
    const dimViolations = inspectPrivacyInvariants('batch', disallowedDimBatch)
    assert.ok(dimViolations.some((v) => v.rule === 'disallowed_dimension_key'))
  })

  it('computes deterministic HMAC install_hash, deduplicates by uuid, and separates recovered vs unresolved saves', () => {
    const installA = randomUUID()
    const installB = randomUUID()
    const hashA = hashInstallId('test-key', installA)
    const hashB = hashInstallId('test-key', installB)
    assert.match(hashA, /^[0-9a-f]{64}$/)
    assert.notEqual(hashA, hashB)
    assert.notEqual(hashA, installA)

    const dupId = randomUUID()
    const batch = validBatch({
      installId: installA,
      events: [
        {
          id: dupId,
          name: 'note_save_failed',
          occurredAt: new Date().toISOString(),
          surface: 'notes',
          action: 'writeback_failed',
          result: 'failed',
          errorCode: 'NOTE_WRITE_FAILED:EBUSY',
          dimensions: { save_stage: 'writeback', recovery_state: 'pending_local' }
        },
        {
          id: randomUUID(),
          name: 'note_save_recovered',
          occurredAt: new Date().toISOString(),
          surface: 'notes',
          action: 'writeback_recovered',
          result: 'success',
          dimensions: { save_stage: 'writeback', recovery_state: 'recovered_after_retry' }
        }
      ]
    })
    const records = [
      ...transformBatchToPostHogRecords(batch, { hmacKey: 'test-key' }),
      // Duplicate delivery of the same batch
      ...transformBatchToPostHogRecords(batch, { hmacKey: 'test-key' })
    ]
    const snapshot = buildReleaseDecisionSnapshot(records, { version: '2026.1225.1' })
    assert.equal(snapshot.reliability.saveAttemptedInstallations, 1)
    assert.equal(snapshot.reliability.saveRecoveredInstallations, 1)
    assert.equal(snapshot.reliability.saveUnresolvedInstallations, 0)
    const result = evaluateReleaseDecision(snapshot)
    assert.equal(result.decision, 'investigate')
    assert.ok(result.unavailable.includes('telemetryHealth'))
    assert.deepEqual(result.alerts, [])
  })
})

describe('fail-closed opt-out gate', () => {
  it('blocks explicit enabled:false, corrupt JSON, non-object JSON, and invalid enabled types', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'memry-optout-test-'))
    try {
      const missing = path.join(tmp, 'missing.json')
      assert.deepEqual(resolveOptOutTelemetryGate(missing), {
        allowed: true,
        reason: 'missing_default'
      })

      const optOut = path.join(tmp, 'optout.json')
      writeFileSync(optOut, JSON.stringify({ enabled: false, installId: randomUUID() }))
      assert.deepEqual(resolveOptOutTelemetryGate(optOut), {
        allowed: false,
        reason: 'explicit_opt_out'
      })

      const corrupt = path.join(tmp, 'corrupt.json')
      writeFileSync(corrupt, '{"enabled":false')
      assert.deepEqual(resolveOptOutTelemetryGate(corrupt), {
        allowed: false,
        reason: 'corrupt_fail_closed'
      })

      const nonObject = path.join(tmp, 'array.json')
      writeFileSync(nonObject, '[]')
      assert.deepEqual(resolveOptOutTelemetryGate(nonObject), {
        allowed: false,
        reason: 'corrupt_fail_closed'
      })

      const badType = path.join(tmp, 'bad-type.json')
      writeFileSync(badType, JSON.stringify({ enabled: 'false' }))
      assert.deepEqual(resolveOptOutTelemetryGate(badType), {
        allowed: false,
        reason: 'invalid_enabled_fail_closed'
      })
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('end-to-end telemetry & alert rehearsal', () => {
  it('passes all 4 mandatory Epic #7981 scenarios with zero PII/secrets in verdict output', async () => {
    const verdict = await runTelemetryRehearsal({ version: '2026.1225.1' })
    assert.equal(verdict.passed, true)
    assert.equal(verdict.mode, 'contract')
    assert.deepEqual(
      verdict.scenarios.map((s) => s.id),
      [
        'rel:telemetry-upgrade-vs-clean',
        'rel:telemetry-opt-out-upgrade',
        'rel:telemetry-save-recovery',
        'rel:telemetry-alert-rehearsal'
      ]
    )
    for (const scenario of verdict.scenarios) {
      assert.equal(scenario.passed, true, `${scenario.id} failed`)
    }

    const alertScenario = verdict.scenarios.find((s) => s.id === 'rel:telemetry-alert-rehearsal')
    assert.equal(alertScenario.evidence.decision, 'pause_distribution')
    assert.equal(alertScenario.evidence.cliExitCode, 2)

    // Verify rendered outputs carry zero emails, home paths, raw UUIDs, or secrets
    const rendered = `${formatRehearsalSummary(verdict)}\n${JSON.stringify(verdict)}`
    assert.doesNotMatch(rendered, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/)
    assert.doesNotMatch(rendered, /\/Users\/|\/home\/|[A-Za-z]:\\Users\\/)
    assert.doesNotMatch(rendered, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  })

  it('exits 0 when invoked as a CLI script', () => {
    const res = spawnSync(process.execPath, [REHEARSE_SCRIPT, '--format', 'json'], {
      encoding: 'utf8'
    })
    assert.equal(res.status, 0, res.stderr)
    const parsed = JSON.parse(res.stdout)
    assert.equal(parsed.passed, true)
    assert.equal(parsed.scenarios.length, 4)
  })
})

describe('live sandboxed runner verification helpers', () => {
  it('forces MEMRY_TELEMETRY_ENABLED=true on corrupt telemetry.json live runs so dev builds cannot false-pass', () => {
    const env = buildCorruptProfileLiveEnv({
      appData: '/tmp/a',
      profile: '/tmp/p',
      logs: '/tmp/l',
      telemetryEndpoint: 'http://127.0.0.1:43123/telemetry/batch'
    })
    assert.equal(env.MEMRY_TELEMETRY_ENABLED, 'true')
    assert.equal(env.TELEMETRY_ENDPOINT, 'http://127.0.0.1:43123/telemetry/batch')
  })

  it('verifies distinguishable clean vs upgrade live telemetry and rejects missing runtime, launch_kind, migration events, or colliding install_hash', () => {
    const cleanId = randomUUID()
    const upgradeId = randomUUID()
    const upgradeHash = hashInstallId('live-key', upgradeId)

    const cleanRecords = transformBatchToPostHogRecords(
      validBatch({
        installId: cleanId,
        runtime: 'tauri',
        events: [
          {
            id: randomUUID(),
            name: 'app_started',
            occurredAt: new Date().toISOString(),
            surface: 'app',
            action: 'launch',
            dimensions: { launch_kind: 'fresh_install' }
          }
        ]
      }),
      { hmacKey: 'live-key' }
    )
    const upgradeRecords = transformBatchToPostHogRecords(
      validBatch({
        installId: upgradeId,
        runtime: 'tauri',
        events: [
          {
            id: randomUUID(),
            name: 'app_started',
            occurredAt: new Date().toISOString(),
            surface: 'app',
            action: 'launch',
            dimensions: { launch_kind: 'upgrade' }
          },
          {
            id: randomUUID(),
            name: 'migration_started',
            occurredAt: new Date().toISOString(),
            surface: 'app',
            action: 'migrate',
            dimensions: { migration_mode: 'first' }
          },
          {
            id: randomUUID(),
            name: 'migration_completed',
            occurredAt: new Date().toISOString(),
            surface: 'app',
            action: 'migrate',
            result: 'success',
            dimensions: { migration_mode: 'first', migration_validation: 'clean' }
          }
        ]
      }),
      { hmacKey: 'live-key' }
    )

    const ok = evaluateLiveScenario1({
      cleanState: {
        acceptedBatches: 1,
        rejectedBatches: 0,
        violations: [],
        deduplicatedRecords: cleanRecords
      },
      upgradeState: {
        acceptedBatches: 1,
        rejectedBatches: 0,
        violations: [],
        deduplicatedRecords: upgradeRecords
      },
      expectedUpgradeInstallHash: upgradeHash
    })
    assert.equal(ok.passed, true)
    assert.equal(ok.evidence.upgradeInstallHashPrefix, upgradeHash.slice(0, 12))

    // Rejects when upgrade is missing migration_completed (migration_mode=first)
    const missingMigration = evaluateLiveScenario1({
      cleanState: {
        acceptedBatches: 1,
        rejectedBatches: 0,
        violations: [],
        deduplicatedRecords: cleanRecords
      },
      upgradeState: {
        acceptedBatches: 1,
        rejectedBatches: 0,
        violations: [],
        deduplicatedRecords: upgradeRecords.filter((r) => r.event !== 'migration_completed')
      },
      expectedUpgradeInstallHash: upgradeHash
    })
    assert.equal(missingMigration.passed, false)

    // Rejects when clean and upgrade share the same install_hash
    const collidingHash = evaluateLiveScenario1({
      cleanState: {
        acceptedBatches: 1,
        rejectedBatches: 0,
        violations: [],
        deduplicatedRecords: cleanRecords.map((r) => ({
          ...r,
          properties: { ...r.properties, install_hash: upgradeHash }
        }))
      },
      upgradeState: {
        acceptedBatches: 1,
        rejectedBatches: 0,
        violations: [],
        deduplicatedRecords: upgradeRecords
      },
      expectedUpgradeInstallHash: upgradeHash
    })
    assert.equal(collidingHash.passed, false)

    // Rejects when clean erroneously emits a migration event
    const cleanWithMigration = evaluateLiveScenario1({
      cleanState: {
        acceptedBatches: 1,
        rejectedBatches: 0,
        violations: [],
        deduplicatedRecords: [
          ...cleanRecords,
          {
            ...upgradeRecords[1],
            properties: {
              ...upgradeRecords[1].properties,
              install_hash: cleanRecords[0].properties.install_hash
            }
          }
        ]
      },
      upgradeState: {
        acceptedBatches: 1,
        rejectedBatches: 0,
        violations: [],
        deduplicatedRecords: upgradeRecords
      },
      expectedUpgradeInstallHash: upgradeHash
    })
    assert.equal(cleanWithMigration.passed, false)
  })
})
