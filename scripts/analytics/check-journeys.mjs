// Offline fixture for the report SQL. DuckDB is not a hosted HogQL syntax check.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const fixture = `
SET TimeZone='UTC';
CREATE TABLE events AS
SELECT id AS distinct_id, event, today() - days * INTERVAL 1 DAY + minute_offset * INTERVAL 1 MINUTE AS timestamp,
  struct_pack(install_hash := id, "$session_id" := session_key, environment := 'production',
    platform := 'darwin', app_version := '2026.1225.1', runtime := IF(id='old', 'electron', 'tauri'),
    launch_kind := IF(id='upgrade', 'upgrade', 'fresh_install'), migration_mode := NULL::VARCHAR,
    action := action,
    result := result, surface := 'notes', save_stage := 'ipc_update', source := 'later_day',
    setting := NULL::VARCHAR, duration_ms := duration, memory_rss_mb := 32,
    hang_kind := 'main', sync_queue_age_ms := 12) AS properties
FROM (VALUES
  ('a',14,0,'s','app_started','started','success',NULL),
  ('b',14,0,'s','app_started','started','success',NULL),
  ('c',14,0,'s','app_started','started','success',NULL),
  ('d',14,0,'s','app_started','started','success',NULL),
  ('old',14,0,'s','app_started','started','success',NULL),
  ('upgrade',14,0,'s','app_started','started','success',NULL),
  ('young',2,0,'s','app_started','started','success',NULL),
  ('a',14,1,'s','note_save_outcome','persisted','success','9'),
  ('a',13,0,'t','note_opened','returned_to_saved','success',NULL),
  ('a',13,1,'t','app_active_heartbeat','heartbeat','success',NULL),
  ('a',7,0,'u','app_started','started','success',NULL),
  ('b',14,1,'s','note_save_recovered','save_recovered','success','10'),
  ('b',13,1,'t','note_opened','opened','success','4'),
  ('c',13,1,'s','search_performed','queried','success','7'),
  ('c',13,2,'s','search_result_opened','confirmed','success',NULL),
  ('c',7,1,'t','task_completed','completed','success',NULL),
  ('d',14,1,'s','inbox_filed','filed','failed',NULL),
  ('d',14,2,'s','search_performed','queried','success','8'),
  ('d',14,3,'s','search_result_opened','opened',NULL,NULL),
  ('d',14,4,'t','search_result_opened','confirmed','success',NULL),
  ('d',14,5,'t','search_performed','queried','failed','89'),
  ('d',14,6,'t','note_save_outcome','withheld','skipped','90'),
  ('upgrade',13,1,'s','onboarding_completed','completed','success',NULL),
  ('upgrade',13,2,'s','journal_updated','updated','success',NULL),
  ('upgrade',13,3,'s','task_completed','completed','success',NULL),
  ('upgrade',13,4,'s','inbox_captured','captured','success',NULL),
  ('upgrade',13,5,'s','inbox_filed','filed','success',NULL),
  ('upgrade',13,6,'s','device_pairing_completed','completed','success',NULL),
  ('upgrade',13,7,'s','app_memory_sampled','sampled','success',NULL),
  ('upgrade',13,8,'s','app_launch_phase_completed','note_readable','success','12'),
  ('upgrade',13,9,'s','app_launch_phase_completed','note_readable','success','-1'),
  ('upgrade',13,10,'s','app_launch_phase_completed','note_readable','success','bad'),
  ('upgrade',13,11,'s','sync_run_completed','completed','success',NULL),
  ('upgrade',13,12,'s','app_hang_detected','detected','success','80')
) f(id,days,minute_offset,session_key,event,action,result,duration);
`

function report(file, extra = '') {
  const sql = readFileSync(new URL(`queries/${file}.sql`, import.meta.url), 'utf8')
    .replaceAll('{{lookback_days}}', '45')
    .replaceAll('{{window_hours}}', '1080')
    .replaceAll('{{target_version}}', '2026.1225.1')
    .replaceAll('{{min_n_p50}}', '10')
    .replaceAll('{{min_n_p95}}', '30')
    .replaceAll('{{min_n_p99}}', '100')
    .replaceAll('properties.$session_id', 'properties."$session_id"')
    .replaceAll('\\\\', '\\')
    .replace(/multiIf\(\n([\s\S]*?)\n      \) AS/g, (_, branches) => {
      const lines = branches.trim().split('\n')
      const fallback = lines.pop()
      return (
        'CASE ' +
        lines
          .map((line) =>
            line.replace(/^\s*(event = [^,]+|event IN \([^)]+\)[^,]*), (.+),$/, 'WHEN $1 THEN $2')
          )
          .join(' ') +
        ' ELSE ' +
        fallback +
        ' END AS'
      )
    })
    .replaceAll('match(', 'regexp_matches(')
    .replaceAll('toDate(', 'date(')
    .replaceAll(
      'toStartOfWeek(first_ts, 0)',
      "date_trunc('week',first_ts + INTERVAL 1 DAY) - INTERVAL 1 DAY"
    )
    .replaceAll(
      'toStartOfWeek(now(), 0)',
      "date_trunc('week',now() + INTERVAL 1 DAY) - INTERVAL 1 DAY"
    )
    .replaceAll(
      "ifNull(properties.setting = 'general.onboardingCompleted', 0)",
      "coalesce(properties.setting = 'general.onboardingCompleted', false)"
    )
    .replaceAll('has(', 'list_contains(')
    .replaceAll('uniq(', 'count(distinct ')
    .replace(/uniq(?:Exact)?If\(([^,]+), (.+)\) AS /g, 'count(distinct $1) FILTER (WHERE $2) AS ')
    // Hosted HogQL keeps both sources visible for USING keys. DuckDB merges them.
    .replace(/FROM (\w+) LEFT JOIN (\w+) USING \(([^)]+)\)/gi, (_, left, right, keys) => {
      const on = keys.split(',').map((key) => `${left}.${key.trim()} = ${right}.${key.trim()}`)
      return `FROM ${left} LEFT JOIN ${right} ON ${on.join(' AND ')}`
    })
    .replace(
      /maxIf\(timestamp, (.+)\) AS /g,
      'coalesce(epoch(max(timestamp) FILTER (WHERE $1)), 0) AS '
    )
    .replaceAll('argMinIf(', 'arg_min(')
    .replaceAll(
      ", timestamp, event = 'app_started')",
      ", timestamp) FILTER (WHERE event = 'app_started')"
    )
    .replace(/(min|max)If\(([^,]+), (.+)\) AS /g, '$1($2) FILTER (WHERE $3) AS ')
    .replace(
      /groupUniqArrayIf\(day, (.+)\) AS /g,
      'coalesce(list(distinct day) FILTER (WHERE $1), []) AS '
    )
    .replace(/toFloatOrNull\(toString\(([^)]+)\)\)/g, 'try_cast($1 AS DOUBLE)')
    .replaceAll('toFloat(properties.duration_ms)', 'try_cast(properties.duration_ms AS DOUBLE)')
    .replace(/quantile\(([0-9.]+)\)\((.*)\)(, 1)?\), NULL/g, 'quantile_cont($2, $1)$3), NULL')
  return JSON.parse(
    execFileSync('duckdb', ['-json', '-bail'], {
      input: fixture + extra + sql + ';',
      encoding: 'utf8'
    }),
    (key, value) => (value !== null && /_(installations|events)$/.test(key) ? Number(value) : value)
  )
}

function check(row, expected) {
  for (const [key, count] of Object.entries(expected)) assert.equal(row[key], count, key)
}

const actions = report('product-journeys/01-activation-and-workflows')
assert.equal(actions.length, 3)
check(
  actions.find((r) => r.runtime === 'electron'),
  {
    meaningful_activated_installations: null,
    same_saved_note_return_installations: null,
    search_opened_result_installations: null
  }
)
check(
  actions.find((r) => r.cohort_installations === 4),
  {
    meaningful_activated_installations: 3,
    saved_note_installations: 2,
    same_saved_note_return_installations: 1,
    same_saved_note_later_day_installations: 1,
    search_installations: 2,
    search_opened_result_installations: 1
  }
)
check(
  actions.find((r) => r.launch_kind === 'upgrade'),
  {
    onboarding_completed_installations: 1,
    journal_updated_installations: 1,
    task_completed_installations: 1,
    inbox_processed_installations: 1,
    pairing_completed_installations: 1
  }
)
const retention = report('product-journeys/02-d1-d7-return-cohorts')
check(
  retention.find((r) => r.cohort_installations === 4),
  {
    d1_alive_installations: 1,
    d1_product_action_installations: 2,
    d1_unknown_installations: 2,
    d7_eligible_installations: 4,
    d7_alive_installations: 1,
    d7_product_action_installations: 1,
    d7_unknown_installations: 2
  }
)
assert.equal(
  retention.filter((r) => r.d7_eligible_installations === 0 && r.d7_unknown_installations === 0)
    .length,
  1
)
const samples = report('performance/01-desktop-performance-summary')
assert.deepEqual(Object.fromEntries(samples.map((r) => [r.metric_name, r.sample_count])), {
  note_read_ms: 1,
  save_ipc_update_ms: 2,
  search_latency_ms: 2,
  main_process_rss_mib: 1,
  launch_note_readable_ms: 1,
  sync_queue_age_ms: 1,
  hang_main_ms: 1
})
for (const sample of samples) check(sample, { p50: null, p95: null, p99: null })
for (const n of [10, 30, 100]) {
  const populated = report(
    'performance/01-desktop-performance-summary',
    `INSERT INTO events SELECT events.* FROM events, range(${n - 1}) WHERE event = 'note_opened' AND properties.action = 'opened';`
  )
  check(
    populated.find((r) => r.metric_name === 'note_read_ms'),
    {
      sample_count: n,
      installations: 1,
      p50: 4,
      p95: n >= 30 ? 4 : null,
      p99: n >= 100 ? 4 : null
    }
  )
}
const launches = `
INSERT INTO events
SELECT distinct_id, event_name, timestamp, struct_update(properties,
  "$session_id" := session_key, launch_kind := kind, migration_mode := mode)
FROM events CROSS JOIN (VALUES
  ('first', 'app_started', 'upgrade', NULL),
  ('first', 'migration_started', NULL, 'first'),
  ('first', 'migration_started', NULL, 'retry'),
  ('first', 'app_launch_phase_completed', 'upgrade', NULL),
  ('retry', 'migration_started', NULL, 'sign_in_retry'),
  ('retry', 'app_launch_phase_completed', 'upgrade', NULL),
  ('routine', 'app_started', 'routine', NULL),
  ('routine', 'migration_started', NULL, 'deferred_open'),
  ('routine', 'app_launch_phase_completed', NULL, NULL),
  ('missing', 'app_launch_phase_completed', NULL, NULL)
) AS cases(session_key, event_name, kind, mode)
WHERE event = 'app_launch_phase_completed' AND properties.duration_ms = '12';
`
for (const file of [
  'performance/01-desktop-performance-summary',
  'release-decision/05-time-to-usability'
]) {
  const rows = report(file, launches).filter(
    (r) => r.metric_name === 'launch_note_readable_ms' || r.phase === 'note_readable'
  )
  assert.deepEqual(
    rows.map((r) => [r.launch_kind, r.sample_count]).toSorted(),
    [
      ['first_migration', 1],
      ['migration_retry', 1],
      ['routine', 1],
      ['unknown', 1],
      ['upgrade', 1]
    ],
    file
  )
}

const phases = report('release-decision/05-time-to-usability')
assert.equal(phases.length, 1)
check(phases[0], {
  phase: 'note_readable',
  launch_kind: 'upgrade',
  sample_count: 1,
  p50_ms: null,
  p95_ms: null,
  p99_ms: null
})
const stability = report(
  'release-decision/04-crashes-hangs-and-webview2',
  `CREATE OR REPLACE TABLE events AS
   SELECT id AS distinct_id, event, now() - minutes_ago * INTERVAL 1 MINUTE AS timestamp,
     struct_pack(install_hash := id, "$session_id" := session_key, environment := 'production',
       app_version := '2026.1225.1', runtime := runtime, platform := platform, action := action,
       hang_kind := kind, crash_kind := 'confirmed_dump', result := 'success', error_code := NULL::VARCHAR) AS properties
   FROM (VALUES
     ('a','tauri','win32','s',10,'app_started',NULL,NULL),
     ('a','tauri','win32','s',9,'app_hang_detected','detected','main_thread_stall'),
     ('a','tauri','win32','t',8,'app_started',NULL,NULL),
     ('a','tauri','win32','t',7,'app_hang_detected','recovered','main_thread_stall'),
     ('a','tauri','win32','s',6,'app_hang_detected','recovered','renderer_unresponsive'),
     ('a','tauri','win32','t',5,'app_crashed',NULL,NULL),
     ('a','tauri','win32','t',4,'app_crashed',NULL,NULL),
     ('b','tauri','win32','u',9,'app_started',NULL,NULL),
     ('b','tauri','win32','u',8,'app_hang_detected','detected','renderer_unresponsive'),
     ('b','tauri','win32','u',7,'app_hang_detected','recovered','renderer_unresponsive'),
     ('b','tauri','win32','u',6,'app_update_installed','webview2',NULL),
     ('a','electron','win32','v',9,'app_started',NULL,NULL),
     ('a','tauri','linux','w',9,'app_started',NULL,NULL)
   ) f(id,runtime,platform,session_key,minutes_ago,event,action,kind);`
)
assert.deepEqual(
  stability.map((r) => [
    r.runtime,
    r.platform,
    r.active_installations,
    r.outstanding_hang_installations
  ]),
  [
    ['tauri', 'linux', 1, 0],
    ['electron', 'win32', 1, 0],
    ['tauri', 'win32', 2, 1]
  ]
)
check(stability[2], {
  windows_active_installations: 2,
  active_sessions: 3,
  confirmed_crash_installations: 1,
  confirmed_crash_events: 2,
  unclean_shutdown_installations: 0,
  shutdown_failure_installations: 0,
  main_thread_stall_installations: 1,
  renderer_unresponsive_installations: 1,
  hang_recovered_installations: 2,
  webview2_failed_installations: 0,
  webview2_installed_installations: 1
})
console.log(
  'Passed synthetic activation, D1/D7, performance, usability and stability reports (DuckDB dialect).'
)
