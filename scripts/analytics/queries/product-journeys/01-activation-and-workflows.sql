-- report: product-journeys
-- query: activation-and-workflows
-- unit: installations (properties.install_hash)
-- denominator: new desktop installations per (cohort_week, runtime, app_version, platform, launch_kind)
-- comparability: fresh Tauri baseline; splits runtime ('electron' vs 'tauri') and launch_kind.
--   Onboarding conversion is annotated because Tauri's wizard emits onboarding_started (action='wizard')
--   only on finish with telemetry on, whereas Electron emitted it on wizard mount.
--
-- Parameters:
--   {{lookback_days}}  default 56
WITH
  starts AS (
    SELECT
      properties.install_hash AS install_key,
      min(timestamp) AS first_ts,
      argMin(properties.platform, timestamp) AS platform,
      argMin(properties.app_version, timestamp) AS first_version,
      argMin(coalesce(properties.runtime, 'electron'), timestamp) AS runtime,
      argMin(coalesce(properties.launch_kind, 'unknown'), timestamp) AS launch_kind
    FROM events
    WHERE properties.environment = 'production'
      AND coalesce(properties.install_hash, '') != ''
      AND properties.platform IN ('darwin', 'win32', 'linux')
      AND match(coalesce(properties.app_version, ''), '^\\d{4}\\.\\d+\\.\\d+$')
      AND event = 'app_started'
    GROUP BY install_key
  ),
  cohort AS (
    SELECT
      install_key,
      first_ts,
      toStartOfWeek(first_ts, 0) AS cohort_week,
      platform,
      first_version,
      runtime,
      launch_kind
    FROM starts
    WHERE first_ts >= now() - INTERVAL {{lookback_days}} DAY
      AND toStartOfWeek(first_ts, 0) <= toStartOfWeek(now(), 0) - INTERVAL 2 WEEK
  ),
  searches AS (
    SELECT c.install_key AS install_key,
      e.properties.$session_id AS session_key,
      minIf(e.timestamp, e.event = 'search_performed' AND e.properties.result = 'success') AS searched_at,
      maxIf(e.timestamp, e.event = 'search_result_opened' AND e.properties.action = 'confirmed' AND e.properties.result = 'success') AS opened_at
    FROM events e INNER JOIN cohort c ON e.properties.install_hash = c.install_key
    WHERE e.timestamp >= c.first_ts AND e.timestamp < c.first_ts + INTERVAL 7 DAY
      AND e.properties.environment = 'production' AND e.properties.platform IN ('darwin', 'win32', 'linux')
      AND e.properties.runtime = 'tauri' AND c.runtime = 'tauri'
      AND e.event IN ('search_performed','search_result_opened') AND e.properties.$session_id IS NOT NULL
    GROUP BY c.install_key, e.properties.$session_id
  ),
  actions AS (
    SELECT
      c.install_key AS install_key,
      countIf(e.event = 'onboarding_completed' AND e.properties.result = 'success') > 0 AS completed_onboarding,
      countIf(e.event = 'vault_opened' AND e.properties.result = 'success') > 0 AS opened_vault,
      countIf(e.event = 'note_updated') AS note_updates_7d,
      countIf(e.event IN ('note_save_outcome','note_save_recovered') AND e.properties.result = 'success' AND e.properties.surface = 'notes' AND e.properties.save_stage = 'ipc_update') > 0 AS saved_note,
      countIf(e.event = 'note_opened' AND e.properties.action = 'returned_to_saved' AND e.properties.result = 'success') > 0 AS returned_note,
      countIf(e.event = 'note_opened' AND e.properties.action = 'returned_to_saved' AND e.properties.result = 'success' AND e.properties.source = 'later_day') > 0 AS returned_later,
      countIf(e.event = 'search_performed') > 0 AS searched,
      countIf(s.searched_at >= c.first_ts AND s.opened_at > s.searched_at) > 0 AS opened_search_result,
      countIf(e.event = 'journal_opened') > 0 AS opened_journal,
      countIf(e.event = 'journal_updated') > 0 AS updated_journal,
      countIf(e.event = 'task_created') > 0 AS created_task,
      countIf(e.event = 'task_completed' AND e.properties.result = 'success') > 0 AS completed_task,
      countIf(e.event = 'inbox_captured') > 0 AS captured_inbox,
      countIf(e.event IN ('inbox_filed', 'inbox_archived', 'inbox_snoozed') AND e.properties.result = 'success') > 0 AS processed_inbox,
      countIf(e.event = 'device_pairing_started') > 0 AS started_pairing,
      countIf(e.event = 'device_pairing_completed' AND e.properties.result = 'success') > 0 AS completed_pairing,
      countIf(e.event = 'device_pairing_failed') > 0 AS failed_pairing,
      countIf(
        e.properties.result = 'success' AND (
          e.event IN ('task_completed', 'inbox_filed') OR
          (e.event IN ('note_save_outcome', 'note_save_recovered') AND e.properties.save_stage = 'ipc_update')
        )
      ) > 0 AS activated_meaningful
    FROM events e
    INNER JOIN cohort c ON e.properties.install_hash = c.install_key
    LEFT JOIN searches s ON s.install_key = c.install_key AND s.session_key = e.properties.$session_id
    WHERE e.timestamp >= c.first_ts
      AND e.timestamp < c.first_ts + INTERVAL 7 DAY
      AND coalesce(e.properties.runtime, 'electron') = c.runtime
      AND e.properties.environment = 'production'
      AND e.properties.platform IN ('darwin', 'win32', 'linux')
    GROUP BY c.install_key
  )
SELECT
  c.cohort_week AS cohort_week,
  c.runtime AS runtime,
  c.first_version AS first_version,
  c.platform AS platform,
  c.launch_kind AS launch_kind,
  count() AS cohort_installations,
  countIf(a.completed_onboarding) AS onboarding_completed_installations,
  countIf(a.opened_vault) AS vault_opened_installations,
  countIf(a.note_updates_7d >= 3) AS legacy_3_note_updates_installations,
  if(c.runtime = 'tauri', countIf(a.activated_meaningful OR a.opened_search_result), NULL) AS meaningful_activated_installations,
  if(c.runtime = 'tauri', countIf(a.saved_note), NULL) AS saved_note_installations,
  if(c.runtime = 'tauri', countIf(a.saved_note AND a.returned_note), NULL) AS same_saved_note_return_installations,
  if(c.runtime = 'tauri', countIf(a.saved_note AND a.returned_later), NULL) AS same_saved_note_later_day_installations,
  countIf(a.searched) AS search_installations,
  if(c.runtime = 'tauri', countIf(a.searched AND a.opened_search_result), NULL) AS search_opened_result_installations,
  countIf(a.opened_journal) AS journal_opened_installations,
  countIf(a.updated_journal) AS journal_updated_installations,
  countIf(a.created_task) AS task_created_installations,
  countIf(a.completed_task) AS task_completed_installations,
  countIf(a.captured_inbox) AS inbox_captured_installations,
  countIf(a.captured_inbox AND a.processed_inbox) AS inbox_processed_installations,
  countIf(a.started_pairing) AS pairing_started_installations,
  countIf(a.completed_pairing) AS pairing_completed_installations,
  countIf(a.failed_pairing) AS pairing_failed_installations
FROM cohort c
LEFT JOIN actions a ON a.install_key = c.install_key
GROUP BY cohort_week, runtime, first_version, platform, launch_kind
ORDER BY cohort_week, runtime, platform, first_version, launch_kind
