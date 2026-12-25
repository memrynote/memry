#!/usr/bin/env node
// Release Decision View & Ongoing Analytics Query Pack runner + threshold evaluator (#7981).
//
// Usage:
//   node scripts/analytics/release-decision.mjs list
//   node scripts/analytics/release-decision.mjs render <query-id> [--version <ver>] [--window-hours <h>] [--lookback-days <d>]
//   node scripts/analytics/release-decision.mjs evaluate --input <snapshot.json> [--format json|markdown]
//
// Exit codes for `evaluate`:
//   0  decision is `continue`
//   1  investigate (including invalid or unavailable measurements)
//   2  decision is `pause_distribution`
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { isMain } from '../release/is-main.mjs'

export const QUERIES_DIR = path.join(import.meta.dirname, 'queries')
export const DEFAULT_OWNER = 'release-maintainer'

export const SPARSE_SAMPLE_DEFAULTS = {
  min_n_p50: 10,
  min_n_p95: 30,
  min_n_p99: 100
}

/**
 * Pause-distribution and investigation thresholds for desktop releases.
 * Keep in sync with `apps/docs/src/contribute/releasing.md#pause-distribution-thresholds`.
 */
export const PAUSE_THRESHOLDS = {
  failedInstallRate: {
    code: 'FAILED_INSTALL_RATE',
    maxRate: 0.02,
    minSample: 50,
    severity: 'pause_distribution',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-failed-installs'
  },
  migrationFailedRate: {
    code: 'MIGRATION_FAILED_RATE',
    maxRate: 0.01,
    minSample: 20,
    minAbsoluteCount: 3,
    severity: 'pause_distribution',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-migration-failures'
  },
  migrationDropoffRate: {
    code: 'MIGRATION_DROPOFF_RATE',
    maxRate: 0.05,
    minSample: 20,
    severity: 'pause_distribution',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-migration-failures'
  },
  vaultAutoOpenFailedRate: {
    code: 'VAULT_AUTO_OPEN_FAILED_RATE',
    maxRate: 0.02,
    minSample: 30,
    severity: 'pause_distribution',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-vault-open-and-saves'
  },
  unresolvedSaveFailureRate: {
    code: 'UNRESOLVED_SAVE_FAILURE_RATE',
    maxRate: 0.01,
    minSample: 30,
    minAbsoluteCount: 3,
    severity: 'pause_distribution',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-vault-open-and-saves'
  },
  confirmedCrashRate: {
    code: 'CONFIRMED_CRASH_RATE',
    maxRate: 0.01,
    maxBaselineMultiplier: 2,
    minSample: 50,
    severity: 'pause_distribution',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-crashes-and-hangs'
  },
  uncleanShutdownMultiplier: {
    code: 'UNCLEAN_SHUTDOWN_SPIKE',
    maxBaselineMultiplier: 2,
    minSample: 50,
    severity: 'investigate',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-crashes-and-hangs'
  },
  hangRate: {
    code: 'APP_HANG_RATE',
    maxRate: 0.03,
    minSample: 50,
    severity: 'pause_distribution',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-crashes-and-hangs'
  },
  webview2FailedRate: {
    code: 'WEBVIEW2_FAILURE_RATE',
    maxRate: 0.02,
    minSample: 30,
    minAbsoluteCount: 3,
    severity: 'pause_distribution',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-webview2'
  },
  unresolvedSyncFailureRate: {
    code: 'UNRESOLVED_SYNC_FAILURE_RATE',
    maxRate: 0.05,
    minSample: 30,
    severity: 'pause_distribution',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-sync-health'
  },
  routineUsabilityP95Ms: {
    code: 'ROUTINE_USABILITY_REGRESSION',
    maxMs: 5000,
    maxBaselineMultiplier: 2,
    minSample: SPARSE_SAMPLE_DEFAULTS.min_n_p95,
    severity: 'pause_distribution',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-time-to-usability'
  },
  telemetryRejectionRate: {
    code: 'TELEMETRY_HEALTH_REJECTION',
    maxRate: 0.05,
    minSample: 20,
    severity: 'investigate',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-telemetry-health'
  },
  telemetryVolumeDropRatio: {
    code: 'TELEMETRY_HEALTH_BLACKOUT',
    minRatio: 0.5,
    minExpected: 20,
    severity: 'investigate',
    owner: DEFAULT_OWNER,
    runbookAnchor: 'releasing.md#alert-telemetry-health'
  }
}

export function parseQueryMetadata(sql) {
  const meta = {}
  for (const line of sql.split(/\r?\n/)) {
    if (!line.startsWith('--')) break
    const match = /^--\s*([a-z_]+):\s*(.+)$/.exec(line)
    if (match) meta[match[1]] = match[2].trim()
  }
  return meta
}

export function listQueries(queriesDir = QUERIES_DIR) {
  const out = []
  const files = readdirSync(queriesDir, { recursive: true })
    .filter((file) => String(file).endsWith('.sql'))
    .map((file) => String(file).split(path.sep).join('/'))
    .toSorted()

  for (const rel of files) {
    const abs = path.join(queriesDir, rel)
    const sql = readFileSync(abs, 'utf8')
    const meta = parseQueryMetadata(sql)
    const id = rel.slice(0, -'.sql'.length)
    out.push({ id, path: rel, absPath: abs, ...meta })
  }
  return out
}

const SAFE_VERSION = /^\d{4}\.\d+\.\d+$/

export function renderQuery(queryId, params = {}, queriesDir = QUERIES_DIR) {
  const found = listQueries(queriesDir).find(
    (q) => q.id === queryId || q.query === queryId || q.path === queryId
  )
  if (!found) {
    throw new Error(`Unknown query "${queryId}". Run "list" to inspect available query IDs.`)
  }
  const sql = readFileSync(found.absPath, 'utf8')
  const merged = {
    window_hours: 24,
    lookback_days: 14,
    ...SPARSE_SAMPLE_DEFAULTS,
    ...params
  }
  if (merged.target_version !== undefined && !SAFE_VERSION.test(String(merged.target_version))) {
    throw new Error(`Invalid target_version "${merged.target_version}"; expected YYYY.MMDD.N`)
  }
  const numericKeys = ['window_hours', 'lookback_days', 'min_n_p50', 'min_n_p95', 'min_n_p99']
  for (const key of numericKeys) {
    const val = Number(merged[key])
    if (!Number.isInteger(val) || val <= 0) {
      throw new Error(`Invalid numeric parameter ${key}="${merged[key]}"`)
    }
    merged[key] = val
  }

  let rendered = sql
  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) continue
    rendered = rendered.replaceAll(`{{${key}}}`, String(value))
  }
  const unresolved = [...rendered.matchAll(/\{\{([a-z0-9_]+)\}\}/g)].map((m) => m[1])
  if (unresolved.length > 0) {
    throw new Error(
      `Missing required parameter(s) for ${found.id}: ${[...new Set(unresolved)].join(', ')}`
    )
  }
  return { query: found, sql: rendered }
}

const pct = (rate) => `${(rate * 100).toFixed(2)}%`

// One row per report for the chosen version/window and cohort. Never sum distinct
// installations across overlapping launch kinds, or average per-platform percentiles.
const columns = {
  telemetryHealth: {
    totalBatches: 'total_batches',
    rejectedBatches: 'rejected_batches',
    expectedActiveInstallations: 'expected_active_installations',
    observedActiveInstallations: 'observed_active_installations'
  },
  installs: {
    attemptedInstallations: 'attempted_installations',
    failedInstallations: 'failed_install_installations'
  },
  migration: {
    firstStartedInstallations: 'started_installations',
    firstUnresolvedFailedInstallations: 'unresolved_failed_installations',
    firstStartedWithoutOutcomeInstallations: 'started_without_outcome_unknown'
  },
  reliability: {
    autoOpenAttemptedInstallations: 'auto_open_sample_installations',
    autoOpenFailedInstallations: 'auto_open_failed_installations',
    saveAttemptedInstallations: 'save_sample_installations',
    saveUnresolvedInstallations: 'save_unresolved_installations',
    saveRecoveredInstallations: 'save_recovered_installations'
  },
  stability: {
    activeInstallations: 'active_installations',
    confirmedCrashInstallations: 'confirmed_crash_installations',
    uncleanShutdownInstallations: 'unclean_shutdown_installations',
    hangInstallations: 'outstanding_hang_installations',
    windowsActiveInstallations: 'windows_active_installations',
    webview2FailedInstallations: 'webview2_failed_installations',
    baselineConfirmedCrashRate: 'baseline_confirmed_crash_rate',
    baselineUncleanShutdownRate: 'baseline_unclean_shutdown_rate'
  },
  sync: {
    syncingInstallations: 'syncing_installations',
    unresolvedErrorInstallations: 'unresolved_sync_error_installations'
  },
  performance: {
    routineUsabilitySampleCount: 'sample_count',
    routineUsabilityP95Ms: 'p95_ms',
    routineUsabilityInstallations: 'installations',
    baselineRoutineUsabilityP95Ms: 'baseline_routine_usability_p95_ms'
  }
}

function normalizeSnapshot(input) {
  const unavailable = []
  const snapshot = {}
  const platforms = new Set()
  if (typeof input?.version === 'string' && SAFE_VERSION.test(input.version))
    snapshot.version = input.version
  else unavailable.push('version')
  if (Number.isSafeInteger(input?.windowHours) && input.windowHours > 0)
    snapshot.windowHours = input.windowHours
  else unavailable.push('windowHours')
  for (const [group, mapping] of Object.entries(columns)) {
    const row = input?.[group] ?? (group === 'reliability' ? input : null)
    const mapped = {}
    snapshot[group] = mapped
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      unavailable.push(group)
      continue
    }
    if (row.platform !== undefined) platforms.add(row.platform)
    if (
      (row.app_version !== undefined && row.app_version !== snapshot.version) ||
      (row.runtime !== undefined && row.runtime !== 'tauri') ||
      (group === 'performance' &&
        ((row.phase && row.phase !== 'note_readable') ||
          (row.launch_kind && row.launch_kind !== 'routine'))) ||
      (group === 'migration' && row.migration_mode && row.migration_mode !== 'first')
    ) {
      unavailable.push(group)
      continue
    }
    for (const [key, column] of Object.entries(mapping)) {
      const value = Object.hasOwn(row, key) ? row[key] : row[column]
      const valid =
        key.endsWith('Ms') || key.endsWith('Rate')
          ? Number.isFinite(value)
          : Number.isSafeInteger(value)
      if (
        !valid ||
        value < 0 ||
        (key.endsWith('Rate') && value > 1) ||
        (Object.hasOwn(row, key) && Object.hasOwn(row, column))
      ) {
        unavailable.push(`${group}.${key}`)
      } else mapped[key] = value
    }
  }
  if (
    !(
      snapshot.telemetryHealth.expectedActiveInstallations >=
      PAUSE_THRESHOLDS.telemetryVolumeDropRatio.minExpected
    )
  )
    unavailable.push('telemetry baseline')
  if (platforms.size > 1 || [...platforms].some((p) => !['darwin', 'linux', 'win32'].includes(p)))
    unavailable.push('platform')
  const { reliability, stability, performance } = snapshot
  if (reliability.saveRecoveredInstallations > reliability.saveAttemptedInstallations)
    unavailable.push('recovered saves')
  if (performance.routineUsabilityInstallations > performance.routineUsabilitySampleCount)
    unavailable.push('usability installations')
  if (
    stability.windowsActiveInstallations > stability.activeInstallations ||
    stability.uncleanShutdownInstallations > stability.activeInstallations
  )
    unavailable.push('active installations')
  const nonWindows = ['darwin', 'linux'].includes(input?.stability?.platform)
  if (nonWindows && (stability.windowsActiveInstallations || stability.webview2FailedInstallations))
    unavailable.push('Windows cohort')
  return { snapshot, unavailable, nonWindows }
}

/**
 * Evaluate a Release Decision snapshot (synthetic or pulled from PostHog queries)
 * against PAUSE_THRESHOLDS. All counts are installations (never people) or launch samples.
 */
export function evaluateReleaseDecision(input) {
  const { snapshot, unavailable, nonWindows } = normalizeSnapshot(input)
  const alerts = []
  const insufficientSample = []

  const checkRate = ({ rule, metric, affected, sample, unknownGap, detail }) => {
    if (sample === undefined || affected === undefined) return
    if (affected > sample) {
      unavailable.push(metric)
      return
    }
    const rate = sample > 0 ? affected / sample : 0
    const absoluteTrip =
      typeof rule.minAbsoluteCount === 'number' && affected >= rule.minAbsoluteCount
    if (sample < rule.minSample && !absoluteTrip) {
      insufficientSample.push({
        code: rule.code,
        metric,
        sampleSize: sample,
        requiredMinSample: rule.minSample,
        affectedInstallations: affected
      })
      return
    }
    if (rate > rule.maxRate || absoluteTrip) {
      alerts.push({
        code: rule.code,
        severity: rule.severity,
        metric,
        observed: `${affected}/${sample} (${pct(rate)})`,
        threshold:
          typeof rule.minAbsoluteCount === 'number'
            ? `>${pct(rule.maxRate)} (n>=${rule.minSample}) or >=${rule.minAbsoluteCount} installations`
            : `>${pct(rule.maxRate)} (n>=${rule.minSample})`,
        sampleSize: sample,
        affectedInstallations: affected,
        ...(unknownGap ? { unknownGap } : {}),
        ...(detail ? { detail } : {}),
        owner: rule.owner,
        runbookAnchor: rule.runbookAnchor
      })
    }
  }

  // 1. Telemetry health (evaluate first so measurement break is flagged alongside product checks)
  const th = snapshot.telemetryHealth ?? {}
  if (th.totalBatches !== undefined && th.rejectedBatches !== undefined) {
    checkRate({
      rule: PAUSE_THRESHOLDS.telemetryRejectionRate,
      metric: 'telemetry_batch_rejection_rate',
      affected: th.rejectedBatches,
      sample: th.totalBatches,
      detail: 'Verify server_error_seen on /telemetry/batch before treating dips as product churn.'
    })
  }
  if (
    typeof th.expectedActiveInstallations === 'number' &&
    typeof th.observedActiveInstallations === 'number' &&
    th.expectedActiveInstallations >= PAUSE_THRESHOLDS.telemetryVolumeDropRatio.minExpected
  ) {
    const ratio = th.observedActiveInstallations / th.expectedActiveInstallations
    if (ratio < PAUSE_THRESHOLDS.telemetryVolumeDropRatio.minRatio) {
      const rule = PAUSE_THRESHOLDS.telemetryVolumeDropRatio
      alerts.push({
        code: rule.code,
        severity: rule.severity,
        metric: 'telemetry_active_installation_volume_ratio',
        observed: `${th.observedActiveInstallations}/${th.expectedActiveInstallations} (${pct(ratio)})`,
        threshold: `<${pct(rule.minRatio)} of expected baseline (n>=${rule.minExpected})`,
        sampleSize: th.expectedActiveInstallations,
        affectedInstallations: th.expectedActiveInstallations - th.observedActiveInstallations,
        detail: 'Possible silent telemetry blackout; verify sync-server POSTHOG_KEY and 4xx/5xx.',
        owner: rule.owner,
        runbookAnchor: rule.runbookAnchor
      })
    }
  }

  // 2. Failed installs (UPDATE_INSTALL_DID_NOT_APPLY)
  const inst = snapshot.installs ?? {}
  if (inst.failedInstallations !== undefined && inst.attemptedInstallations !== undefined) {
    checkRate({
      rule: PAUSE_THRESHOLDS.failedInstallRate,
      metric: 'failed_install_installations',
      affected: inst.failedInstallations,
      sample: inst.attemptedInstallations
    })
  }

  // 3. Migration outcomes (first_migration only; retries and deferred tracked separately)
  const mig = snapshot.migration ?? {}
  if (mig.firstStartedInstallations !== undefined) {
    checkRate({
      rule: PAUSE_THRESHOLDS.migrationFailedRate,
      metric: 'first_migration_unresolved_failures',
      affected: mig.firstUnresolvedFailedInstallations ?? 0,
      sample: mig.firstStartedInstallations,
      unknownGap:
        'Pre-app-state failures and opted-out upgrades are unreachable and remain unknown.'
    })
    checkRate({
      rule: PAUSE_THRESHOLDS.migrationDropoffRate,
      metric: 'first_migration_started_without_outcome',
      affected: mig.firstStartedWithoutOutcomeInstallations ?? 0,
      sample: mig.firstStartedInstallations,
      unknownGap: 'Started installations with neither migration_completed nor migration_failed.'
    })
  }

  // 4. Vault auto-open & Note save / writeback reliability
  const rel = snapshot.reliability ?? {}
  if (rel.autoOpenAttemptedInstallations !== undefined) {
    checkRate({
      rule: PAUSE_THRESHOLDS.vaultAutoOpenFailedRate,
      metric: 'vault_auto_open_failures',
      affected: rel.autoOpenFailedInstallations ?? 0,
      sample: rel.autoOpenAttemptedInstallations
    })
  }
  if (rel.saveAttemptedInstallations !== undefined) {
    checkRate({
      rule: PAUSE_THRESHOLDS.unresolvedSaveFailureRate,
      metric: 'note_save_unresolved_failures',
      affected: rel.saveUnresolvedInstallations ?? 0,
      sample: rel.saveAttemptedInstallations,
      detail:
        rel.saveRecoveredInstallations !== undefined
          ? `Recovered at least one episode (other episodes may still be unresolved): ${rel.saveRecoveredInstallations} installations.`
          : undefined
    })
  }

  // 5. Confirmed crashes, unclean shutdowns, hangs, WebView2
  const stab = snapshot.stability ?? {}
  if (stab.activeInstallations !== undefined) {
    const active = stab.activeInstallations
    if (stab.confirmedCrashInstallations !== undefined) {
      const rule = PAUSE_THRESHOLDS.confirmedCrashRate
      const rate = active > 0 ? stab.confirmedCrashInstallations / active : 0
      const baseline = stab.baselineConfirmedCrashRate
      const multiplierTripped =
        typeof baseline === 'number' && baseline > 0 && rate > baseline * rule.maxBaselineMultiplier
      if (active < rule.minSample) {
        insufficientSample.push({
          code: rule.code,
          metric: 'confirmed_crash_installations',
          sampleSize: active,
          requiredMinSample: rule.minSample,
          affectedInstallations: stab.confirmedCrashInstallations
        })
      } else if (rate > rule.maxRate || multiplierTripped) {
        alerts.push({
          code: rule.code,
          severity: rule.severity,
          metric: 'confirmed_crash_installations',
          observed: `${stab.confirmedCrashInstallations}/${active} (${pct(rate)})`,
          threshold: `>${pct(rule.maxRate)} or >${rule.maxBaselineMultiplier}x baseline (n>=${rule.minSample})`,
          sampleSize: active,
          affectedInstallations: stab.confirmedCrashInstallations,
          owner: rule.owner,
          runbookAnchor: rule.runbookAnchor
        })
      }
    }

    if (
      stab.uncleanShutdownInstallations !== undefined &&
      typeof stab.baselineUncleanShutdownRate === 'number' &&
      stab.baselineUncleanShutdownRate > 0
    ) {
      const rule = PAUSE_THRESHOLDS.uncleanShutdownMultiplier
      const rate = active > 0 ? stab.uncleanShutdownInstallations / active : 0
      if (active < rule.minSample) {
        insufficientSample.push({
          code: rule.code,
          metric: 'unclean_shutdown_installations',
          sampleSize: active,
          requiredMinSample: rule.minSample,
          affectedInstallations: stab.uncleanShutdownInstallations
        })
      } else if (rate > stab.baselineUncleanShutdownRate * rule.maxBaselineMultiplier) {
        alerts.push({
          code: rule.code,
          severity: rule.severity,
          metric: 'unclean_shutdown_installations',
          observed: `${stab.uncleanShutdownInstallations}/${active} (${pct(rate)})`,
          threshold: `>${rule.maxBaselineMultiplier}x baseline (${pct(stab.baselineUncleanShutdownRate)})`,
          sampleSize: active,
          affectedInstallations: stab.uncleanShutdownInstallations,
          owner: rule.owner,
          runbookAnchor: rule.runbookAnchor
        })
      }
    }

    if (stab.hangInstallations !== undefined) {
      checkRate({
        rule: PAUSE_THRESHOLDS.hangRate,
        metric: 'app_hang_installations',
        affected: stab.hangInstallations,
        sample: active
      })
    }
  }

  if (
    !nonWindows &&
    stab.windowsActiveInstallations !== undefined &&
    stab.webview2FailedInstallations !== undefined
  ) {
    checkRate({
      rule: PAUSE_THRESHOLDS.webview2FailedRate,
      metric: 'windows_webview2_failures',
      affected: stab.webview2FailedInstallations,
      sample: stab.windowsActiveInstallations,
      unknownGap:
        'Installations that never succeed in installing WebView2 cannot relaunch to flush.'
    })
  }

  // 6. Sync health
  const sync = snapshot.sync ?? {}
  if (sync.syncingInstallations !== undefined) {
    checkRate({
      rule: PAUSE_THRESHOLDS.unresolvedSyncFailureRate,
      metric: 'unresolved_sync_failure_installations',
      affected: sync.unresolvedErrorInstallations ?? 0,
      sample: sync.syncingInstallations
    })
  }

  // 7. Routine startup time-to-usability (first-migration launches excluded from routine budget)
  const perf = snapshot.performance ?? {}
  if (perf.routineUsabilitySampleCount !== undefined && perf.routineUsabilityP95Ms !== undefined) {
    const rule = PAUSE_THRESHOLDS.routineUsabilityP95Ms
    if (perf.routineUsabilitySampleCount < rule.minSample) {
      insufficientSample.push({
        code: rule.code,
        metric: 'routine_usability_p95_ms',
        sampleSize: perf.routineUsabilitySampleCount,
        requiredMinSample: rule.minSample,
        affectedInstallations: null
      })
    } else {
      const baseline = perf.baselineRoutineUsabilityP95Ms
      const exceedsAbsolute = perf.routineUsabilityP95Ms > rule.maxMs
      const exceedsBaseline =
        typeof baseline === 'number' &&
        baseline > 0 &&
        perf.routineUsabilityP95Ms > baseline * rule.maxBaselineMultiplier
      if (exceedsAbsolute || exceedsBaseline) {
        alerts.push({
          code: rule.code,
          severity: rule.severity,
          metric: 'routine_usability_p95_ms',
          observed: `${perf.routineUsabilityP95Ms} ms (n=${perf.routineUsabilitySampleCount})`,
          threshold: `>${rule.maxMs} ms or >${rule.maxBaselineMultiplier}x baseline (n>=${rule.minSample})`,
          sampleSize: perf.routineUsabilitySampleCount,
          affectedInstallations: perf.routineUsabilityInstallations ?? null,
          owner: rule.owner,
          runbookAnchor: rule.runbookAnchor
        })
      }
    }
  }

  const hasPause = alerts.some((a) => a.severity === 'pause_distribution')
  const decision = hasPause
    ? 'pause_distribution'
    : alerts.length || unavailable.length || insufficientSample.length
      ? 'investigate'
      : 'continue'

  return {
    version: snapshot.version ?? 'unknown',
    windowHours: snapshot.windowHours ?? 24,
    decision,
    unavailable,
    alerts,
    insufficientSample
  }
}

export function formatReleaseDecisionReport(result) {
  const lines = [
    `# Release Decision: ${result.version} (${result.windowHours}h window)`,
    '',
    `- Verdict: \`${result.decision}\``,
    `- Alerts: ${result.alerts.length}`,
    `- Missing or invalid measurements: ${result.unavailable.join(', ') || 'none'}`,
    `- Sparse-sample checks skipped: ${result.insufficientSample.length}`
  ]
  if (result.alerts.length > 0) {
    lines.push('', '## Alerts', '')
    for (const a of result.alerts) {
      lines.push(
        `- [${a.severity}] \`${a.code}\` (${a.metric}): observed ${a.observed}, threshold ${a.threshold} — owner: \`${a.owner}\`, runbook: \`${a.runbookAnchor}\``
      )
      if (a.unknownGap) lines.push(`  - Unknown gap: ${a.unknownGap}`)
      if (a.detail) lines.push(`  - Note: ${a.detail}`)
    }
  }
  if (result.insufficientSample.length > 0) {
    lines.push('', '## Insufficient Sample Sizes', '')
    for (const s of result.insufficientSample) {
      lines.push(
        `- \`${s.code}\` (${s.metric}): n=${s.sampleSize} < required ${s.requiredMinSample}`
      )
    }
  }
  return `${lines.join('\n')}\n`
}

function main(argv) {
  const [command, ...rest] = argv
  if (!command || command === '--help' || command === '-h') {
    console.log(
      [
        'Usage:',
        '  node scripts/analytics/release-decision.mjs list',
        '  node scripts/analytics/release-decision.mjs render <query-id> [--version YYYY.MMDD.N] [--window-hours 24] [--lookback-days 14]',
        '  node scripts/analytics/release-decision.mjs evaluate --input <snapshot.json> [--format json|markdown]'
      ].join('\n')
    )
    return
  }

  if (command === 'list') {
    for (const q of listQueries()) {
      console.log(`${q.id}\t[${q.report ?? 'unknown'}]\tunit=${q.unit ?? 'unspecified'}`)
    }
    return
  }

  if (command === 'render') {
    const queryId = rest[0]
    const { values } = parseArgs({
      args: rest.slice(1),
      options: {
        version: { type: 'string' },
        'window-hours': { type: 'string' },
        'lookback-days': { type: 'string' }
      }
    })
    const { sql } = renderQuery(queryId, {
      ...(values.version ? { target_version: values.version } : {}),
      ...(values['window-hours'] ? { window_hours: Number(values['window-hours']) } : {}),
      ...(values['lookback-days'] ? { lookback_days: Number(values['lookback-days']) } : {})
    })
    process.stdout.write(sql)
    return
  }

  if (command === 'evaluate') {
    const { values } = parseArgs({
      args: rest,
      options: {
        input: { type: 'string' },
        format: { type: 'string', default: 'markdown' }
      }
    })
    if (!values.input) throw new Error('--input <snapshot.json> is required')
    const snapshot = JSON.parse(readFileSync(values.input, 'utf8'))
    const result = evaluateReleaseDecision(snapshot)
    if (values.format === 'json') {
      console.log(JSON.stringify(result, null, 2))
    } else {
      process.stdout.write(formatReleaseDecisionReport(result))
    }
    if (result.decision !== 'continue')
      process.exitCode = result.decision === 'pause_distribution' ? 2 : 1
    return
  }

  throw new Error(`Unknown command "${command}"`)
}

if (isMain(import.meta)) {
  main(process.argv.slice(2))
}
