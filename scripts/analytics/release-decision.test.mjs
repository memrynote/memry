// Unit & contract tests for the Release Decision View query pack, HogQL static validator,
// marketing growth SQL queries, and pause-distribution threshold evaluator (#7981).
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  evaluateReleaseDecision,
  formatReleaseDecisionReport,
  listQueries,
  renderQuery
} from './release-decision.mjs'
import { validateHogqlQuery } from './validate-queries.mjs'

const REPO_ROOT = path.join(import.meta.dirname, '..', '..')
const GROWTH_QUERIES_DIR = path.join(REPO_ROOT, 'marketing/growth/queries')

describe('HogQL analytics query pack validation', () => {
  const packQueries = listQueries()

  it('contains all five report areas (release-decision, product-journeys, error-diagnosis, performance, telemetry-health)', () => {
    const areas = new Set(packQueries.map((q) => q.report))
    for (const expected of [
      'release-decision',
      'product-journeys',
      'error-diagnosis',
      'performance',
      'telemetry-health'
    ]) {
      assert.ok(areas.has(expected), `missing report area: ${expected}`)
    }
    assert.ok(
      packQueries.length >= 11,
      `expected at least 11 pack queries, got ${packQueries.length}`
    )
  })

  it('passes static schema, snake_case, install_hash, and sparse-sample validation on every pack query', () => {
    for (const q of packQueries) {
      const errors = validateHogqlQuery(q.absPath, {
        requirePackHeaders: true,
        requireInstallHash: true
      })
      assert.deepEqual(errors, [], `${q.path} failed validation: ${errors.join('; ')}`)
    }
  })

  it('renders every pack query with valid calendar version and default parameters leaving no unresolved placeholders', () => {
    for (const q of packQueries) {
      const { sql } = renderQuery(q.id, { target_version: '2026.1225.1', window_hours: 24 })
      assert.doesNotMatch(sql, /\{\{[^}]+\}\}/, `${q.id} left unresolved template placeholders`)
    }
  })

  it('rejects non-calendar target_version values in renderQuery', () => {
    assert.throws(
      () => renderQuery('release-decision/01-adoption-and-launches', { target_version: '1.0.0' }),
      /Invalid target_version/
    )
  })
})

describe('marketing/growth/queries SQL drift guards', () => {
  const files = readdirSync(GROWTH_QUERIES_DIR)
    .filter((f) => f.endsWith('.sql'))
    .toSorted()

  it('validates every growth SQL file (production filter, desktop platform, onboardingCompleted exclusion, snake_case)', () => {
    assert.ok(files.length >= 4, 'expected growth SQL files')
    for (const file of files) {
      const errors = validateHogqlQuery(path.join(GROWTH_QUERIES_DIR, file), {
        requirePackHeaders: false,
        requireInstallHash: false
      })
      assert.deepEqual(errors, [], `marketing/growth/queries/${file}: ${errors.join('; ')}`)
    }
  })
})

describe('evaluateReleaseDecision', () => {
  const healthySnapshot = {
    version: '2026.1225.1',
    windowHours: 24,
    telemetryHealth: {
      totalBatches: 1000,
      rejectedBatches: 2,
      expectedActiveInstallations: 200,
      observedActiveInstallations: 195
    },
    installs: { attemptedInstallations: 100, failedInstallations: 1 },
    migration: {
      firstStartedInstallations: 80,
      firstUnresolvedFailedInstallations: 0,
      firstStartedWithoutOutcomeInstallations: 1
    },
    reliability: {
      autoOpenAttemptedInstallations: 150,
      autoOpenFailedInstallations: 1,
      saveAttemptedInstallations: 120,
      saveUnresolvedInstallations: 0,
      saveRecoveredInstallations: 4
    },
    stability: {
      activeInstallations: 195,
      confirmedCrashInstallations: 0,
      baselineConfirmedCrashRate: 0.005,
      uncleanShutdownInstallations: 2,
      baselineUncleanShutdownRate: 0.02,
      hangInstallations: 1,
      windowsActiveInstallations: 60,
      webview2FailedInstallations: 0
    },
    sync: { syncingInstallations: 80, unresolvedErrorInstallations: 1 },
    performance: {
      routineUsabilitySampleCount: 90,
      routineUsabilityInstallations: 70,
      routineUsabilityP95Ms: 1400,
      baselineRoutineUsabilityP95Ms: 1200
    }
  }

  it('returns continue with zero alerts on a healthy release snapshot', () => {
    const result = evaluateReleaseDecision(healthySnapshot)
    assert.equal(result.decision, 'continue')
    assert.deepEqual(result.alerts, [])
    assert.deepEqual(result.insufficientSample, [])
  })

  it('evaluates one platform without requiring Windows samples on macOS or combining mismatched reports', () => {
    const stability = {
      ...healthySnapshot.stability,
      platform: 'darwin',
      windowsActiveInstallations: 0
    }
    const mac = { ...healthySnapshot, stability }
    assert.equal(evaluateReleaseDecision(mac).decision, 'continue')
    assert.equal(
      evaluateReleaseDecision({ ...mac, sync: { ...mac.sync, platform: 'linux' } }).decision,
      'investigate'
    )
    assert.equal(
      evaluateReleaseDecision({
        ...mac,
        reliability: { ...mac.reliability, saveRecoveredInstallations: 121 }
      }).decision,
      'investigate'
    )
    assert.equal(
      evaluateReleaseDecision({
        ...mac,
        performance: { ...mac.performance, routineUsabilityInstallations: 100 }
      }).decision,
      'investigate'
    )
  })

  it('distinguishes a failed save followed by successful retry from an unresolved save failure', () => {
    const recoveredOnly = evaluateReleaseDecision({
      ...healthySnapshot,
      reliability: {
        ...healthySnapshot.reliability,
        saveAttemptedInstallations: 100,
        saveRecoveredInstallations: 12,
        saveUnresolvedInstallations: 0
      }
    })
    assert.equal(recoveredOnly.decision, 'continue')
    assert.deepEqual(recoveredOnly.alerts, [])

    const unresolvedFailure = evaluateReleaseDecision({
      ...healthySnapshot,
      reliability: {
        ...healthySnapshot.reliability,
        saveAttemptedInstallations: 100,
        saveRecoveredInstallations: 2,
        saveUnresolvedInstallations: 3
      }
    })
    assert.equal(unresolvedFailure.decision, 'pause_distribution')
    assert.ok(
      unresolvedFailure.alerts.some((a) => a.code === 'UNRESOLVED_SAVE_FAILURE_RATE'),
      'expected UNRESOLVED_SAVE_FAILURE_RATE alert'
    )
  })

  it('suppresses rate-based alerts on sparse samples below minSample while recording insufficientSample', () => {
    const sparse = evaluateReleaseDecision({
      version: '2026.1225.1',
      windowHours: 1,
      installs: { attemptedInstallations: 10, failedInstallations: 1 },
      performance: {
        routineUsabilitySampleCount: 12,
        routineUsabilityP95Ms: 8000,
        baselineRoutineUsabilityP95Ms: 1200
      }
    })
    assert.equal(sparse.decision, 'investigate')
    assert.ok(sparse.unavailable.includes('telemetryHealth'))
    assert.deepEqual(sparse.alerts, [])
    assert.deepEqual(
      sparse.insufficientSample.map((s) => s.code),
      ['FAILED_INSTALL_RATE', 'ROUTINE_USABILITY_REGRESSION']
    )
  })

  it('triggers pause_distribution on migration failures, failed installs, crashes, hangs, sync failures, and usability regressions', () => {
    const failing = evaluateReleaseDecision({
      ...healthySnapshot,
      installs: { attemptedInstallations: 60, failedInstallations: 3 },
      migration: {
        firstStartedInstallations: 50,
        firstUnresolvedFailedInstallations: 3,
        firstStartedWithoutOutcomeInstallations: 4
      },
      reliability: {
        ...healthySnapshot.reliability,
        autoOpenAttemptedInstallations: 50,
        autoOpenFailedInstallations: 3
      },
      stability: {
        ...healthySnapshot.stability,
        activeInstallations: 100,
        confirmedCrashInstallations: 2,
        hangInstallations: 5,
        windowsActiveInstallations: 40,
        webview2FailedInstallations: 3
      },
      sync: { syncingInstallations: 40, unresolvedErrorInstallations: 4 },
      performance: {
        routineUsabilitySampleCount: 50,
        routineUsabilityInstallations: 40,
        routineUsabilityP95Ms: 5500,
        baselineRoutineUsabilityP95Ms: 1200
      }
    })
    assert.equal(failing.decision, 'pause_distribution')
    const codes = new Set(failing.alerts.map((a) => a.code))
    for (const expected of [
      'FAILED_INSTALL_RATE',
      'MIGRATION_FAILED_RATE',
      'MIGRATION_DROPOFF_RATE',
      'VAULT_AUTO_OPEN_FAILED_RATE',
      'CONFIRMED_CRASH_RATE',
      'APP_HANG_RATE',
      'WEBVIEW2_FAILURE_RATE',
      'UNRESOLVED_SYNC_FAILURE_RATE',
      'ROUTINE_USABILITY_REGRESSION'
    ]) {
      assert.ok(codes.has(expected), `expected alert ${expected}, got ${[...codes].join(', ')}`)
    }
    const md = formatReleaseDecisionReport(failing)
    assert.match(md, /Verdict: `pause_distribution`/)
    assert.match(md, /MIGRATION_FAILED_RATE/)
    assert.match(md, /Unknown gap:/)
  })

  it('flags telemetry blackout and high batch rejection rates as investigate', () => {
    const brokenTelemetry = evaluateReleaseDecision({
      ...healthySnapshot,
      telemetryHealth: {
        totalBatches: 100,
        rejectedBatches: 12,
        expectedActiveInstallations: 200,
        observedActiveInstallations: 40
      }
    })
    assert.equal(brokenTelemetry.decision, 'investigate')
    const codes = new Set(brokenTelemetry.alerts.map((a) => a.code))
    assert.ok(codes.has('TELEMETRY_HEALTH_REJECTION'))
    assert.ok(codes.has('TELEMETRY_HEALTH_BLACKOUT'))
  })
})
