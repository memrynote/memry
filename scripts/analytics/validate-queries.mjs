// Static validator for HogQL queries under scripts/analytics/queries/ and marketing/growth/queries/.
// Enforces PostHog snake_case property naming, production environment filtering, desktop platform
// scoping, installation-key hygiene (install_hash), sparse-sample guards on quantiles, and
// contract-spec compliance (#7981).
import { readFileSync } from 'node:fs'

import { parseQueryMetadata } from './release-decision.mjs'

// Finalized event names (85 baseline + 7 #7981 Wave 1 additions + PostHog/server events).
export const ALLOWED_EVENTS = new Set([
  'app_started',
  'app_backgrounded',
  'app_active_heartbeat',
  'app_launch_phase_completed',
  'app_log_recorded',
  'onboarding_started',
  'onboarding_completed',
  'vault_created',
  'vault_opened',
  'page_viewed',
  'note_created',
  'note_opened',
  'note_updated',
  'note_deleted',
  'note_save_outcome',
  'note_save_failed',
  'note_save_recovered',
  'journal_opened',
  'journal_updated',
  'task_created',
  'task_completed',
  'task_reopened',
  'task_updated',
  'task_deleted',
  'project_created',
  'project_opened',
  'project_updated',
  'project_archived',
  'project_deleted',
  'project_item_linked',
  'tag_created',
  'tag_renamed',
  'tag_deleted',
  'tag_merged',
  'tag_category_created',
  'canvas_created',
  'canvas_opened',
  'canvas_deleted',
  'canvas_card_added',
  'canvas_sync_conflict_copy',
  'canvas_too_large',
  'canvas_asset_uploaded',
  'canvas_asset_dedup_hit',
  'canvas_asset_gc_reaped',
  'inbox_captured',
  'inbox_filed',
  'inbox_archived',
  'inbox_snoozed',
  'search_opened',
  'search_performed',
  'search_result_opened',
  'calendar_event_created',
  'calendar_event_updated',
  'calendar_event_deleted',
  'calendar_google_connected',
  'calendar_google_disconnected',
  'calendar_google_sync_completed',
  'readwise_connected',
  'readwise_sync_completed',
  'readwise_disconnected',
  'graph_opened',
  'setting_changed',
  'sync_enabled',
  'sync_run_completed',
  'sync_error',
  'sync_skipped_unknown_type',
  'sync_bootstrap',
  'voice_recording_completed',
  'transcription_completed',
  'ai_action_completed',
  'agent_chat_started',
  'agent_chat_message_sent',
  'command_palette_opened',
  'app_update_installed',
  'app_error_seen',
  'app_crashed',
  'app_hang_detected',
  'app_memory_sampled',
  'note_imported',
  'note_exported',
  'import_completed',
  'deep_link_opened',
  'home_board_customized',
  'reminder_created',
  'reminder_deleted',
  'migration_started',
  'migration_completed',
  'migration_failed',
  'lens_scan_completed',
  'lens_ocr_completed',
  'device_pairing_started',
  'device_pairing_completed',
  'device_pairing_failed',
  '$pageview',
  '$exception',
  'server_error_seen',
  'server_log_recorded',
  'landing_download_click',
  'release_download_count_snapshot'
])

// CamelCase desktop contract fields that are snake_case in PostHog (posthog-transform.ts).
const FORBIDDEN_CAMEL_PROPERTIES = [
  'appVersion',
  'errorCode',
  'installId',
  'sessionId',
  'buildChannel',
  'authState',
  'syncState',
  'objectType',
  'durationMs',
  'itemCount',
  'byteCount',
  'queueCount',
  'resultCount',
  'retryCount',
  'activeSeconds',
  'memoryRssMb',
  'syncQueueAgeMs',
  'suppressedCount',
  'clientQueueDepth',
  'httpStatus',
  'serverCode'
]

function stripSqlComments(sql) {
  return sql
    .split(/\r?\n/)
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
}

function balancedParens(sql) {
  let depth = 0
  let inSingle = false
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i]
    if (ch === "'" && sql[i - 1] !== '\\') {
      inSingle = !inSingle
      continue
    }
    if (inSingle) continue
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth < 0) return false
    }
  }
  return depth === 0 && !inSingle
}

export function validateHogqlQuery(
  filePath,
  { requirePackHeaders = true, requireInstallHash = true } = {}
) {
  const raw = readFileSync(filePath, 'utf8')
  const errors = []
  const body = stripSqlComments(raw).trim()

  if (!body) errors.push('SQL body is empty')
  if (!/^(WITH|SELECT)\b/i.test(body)) errors.push('SQL must start with WITH or SELECT')
  if (!balancedParens(body)) errors.push('Unbalanced parentheses or unclosed string literal')

  if (requirePackHeaders) {
    const meta = parseQueryMetadata(raw)
    for (const key of ['report', 'query', 'unit', 'denominator', 'comparability']) {
      if (!meta[key]) errors.push(`Missing required header comment "-- ${key}:"`)
    }
  }

  for (const prop of FORBIDDEN_CAMEL_PROPERTIES) {
    const re = new RegExp(`properties\\.${prop}\\b`)
    if (re.test(body)) {
      errors.push(`Forbidden camelCase PostHog property "properties.${prop}"; use snake_case`)
    }
  }

  if (/\bmemry_product_telemetry_production\b|\bblob1\b|\bindex1\b/.test(body)) {
    errors.push('References retired Cloudflare Analytics Engine dataset/columns')
  }

  if (!/properties\.environment\s*=\s*'production'/.test(body)) {
    errors.push("Missing production filter (properties.environment = 'production')")
  }

  if (!/properties\.platform\s+IN\s*\(\s*'darwin'\s*,\s*'win32'\s*,\s*'linux'\s*\)/.test(body)) {
    errors.push(
      "Missing desktop platform filter (properties.platform IN ('darwin', 'win32', 'linux'))"
    )
  }

  if (requireInstallHash && !/properties\.install_hash/.test(body)) {
    errors.push('Tauri analytics query must key installations on properties.install_hash')
  }

  if (/\bquantile(?:If|Exact|TDigest)?\s*\(/.test(body)) {
    if (!/if\s*\(\s*count(?:If)?\s*\([^)]*\)\s*>=\s*(?:\{\{min_n_p\d+\}\}|\d+)/i.test(body)) {
      errors.push(
        'Quantile query missing sparse-sample guard (if(count(...) >= ..., quantile(...), NULL))'
      )
    }
  }

  // Ensure every engaged-use query mentioning setting_changed excludes general.onboardingCompleted.
  if (/'setting_changed'/.test(body) && !/general\.onboardingCompleted/.test(body)) {
    errors.push("Query includes 'setting_changed' without excluding general.onboardingCompleted")
  }

  // Guard against HogQL join_use_nulls=1 pitfall (comparing nullable LEFT JOIN keys directly to '').
  if (/\bLEFT\s+JOIN\b/i.test(body) && /\b[a-z]\.install_key\s*(!?=)\s*''/.test(body)) {
    errors.push(
      "Nullable LEFT JOIN install_key compared directly to ''; use coalesce(..., '') or IS [NOT] NULL"
    )
  }

  // Guard against querying WebView2 success outcomes via error_code (Present emits nothing; Installed emits app_update_installed action='webview2').
  if (/error_code\s+IN\s*\([^)]*WEBVIEW2_(?:PRESENT|INSTALLED)/i.test(body)) {
    errors.push(
      "WEBVIEW2_PRESENT emits no event and WEBVIEW2_INSTALLED emits app_update_installed (action='webview2'), not error_code"
    )
  }

  // Verify literal event names referenced via `event = '...'` or `event IN (...)`.
  for (const match of body.matchAll(/\bevent\s*=\s*'([^']+)'/g)) {
    if (!ALLOWED_EVENTS.has(match[1])) {
      errors.push(`Unknown event name "${match[1]}"`)
    }
  }
  for (const match of body.matchAll(/\bevent\s+IN\s*\(([^)]+)\)/g)) {
    for (const item of match[1].matchAll(/'([^']+)'/g)) {
      if (!ALLOWED_EVENTS.has(item[1])) {
        errors.push(`Unknown event name "${item[1]}" in IN (...)`)
      }
    }
  }

  return errors
}
