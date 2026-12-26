-- report: product-journeys
-- query: d1-d7-return-cohorts
-- unit: installations (properties.install_hash)
-- denominator: new desktop installations per (cohort_day, runtime, first_version, platform, launch_kind)
-- comparability: compares return via app_started/app_active_heartbeat alongside product actions
--   (engaged excluding heartbeat) so an operator can separate user churn from a broken product event path.
--   Excludes general.onboardingCompleted from setting_changed engaged use.
--
-- Parameters:
--   {{lookback_days}}  default 45
WITH
  scoped AS (
    SELECT
      properties.install_hash AS install_key,
      toDate(timestamp) AS day,
      timestamp,
      properties.platform AS platform,
      properties.app_version AS app_version,
      coalesce(properties.runtime, 'electron') AS runtime,
      coalesce(properties.launch_kind, 'unknown') AS launch_kind,
      event,
      properties.setting AS setting
    FROM events
    WHERE (event = 'app_started' OR timestamp >= toDate(now()) - INTERVAL {{lookback_days}} DAY)
      AND properties.environment = 'production'
      AND coalesce(properties.install_hash, '') != ''
      AND properties.platform IN ('darwin', 'win32', 'linux')
      AND match(coalesce(properties.app_version, ''), '^\\d{4}\\.\\d+\\.\\d+$')
      AND (
        event IN (
          'app_started', 'app_active_heartbeat', 'note_opened', 'note_created', 'inbox_filed', 'device_pairing_completed', 'search_result_opened', 'note_updated',
          'journal_opened', 'journal_updated', 'search_performed', 'command_palette_opened',
          'task_created', 'task_updated', 'task_completed', 'canvas_opened', 'graph_opened',
          'project_opened', 'inbox_captured', 'agent_chat_message_sent', 'setting_changed'
        )
        AND (event != 'search_result_opened' OR (properties.action = 'confirmed' AND properties.result = 'success'))
        AND (event != 'note_opened' OR coalesce(properties.runtime, 'electron') != 'tauri' OR properties.action = 'returned_to_saved')
        AND (event NOT IN ('inbox_filed', 'device_pairing_completed') OR properties.result = 'success')
        AND NOT (event = 'setting_changed' AND ifNull(properties.setting = 'general.onboardingCompleted', 0))
      )
  ),
  per_install AS (
    SELECT
      install_key,
      minIf(day, event = 'app_started') AS cohort_day,
      argMinIf(platform, timestamp, event = 'app_started') AS platform,
      argMinIf(app_version, timestamp, event = 'app_started') AS first_version,
      argMinIf(runtime, timestamp, event = 'app_started') AS runtime,
      argMinIf(launch_kind, timestamp, event = 'app_started') AS launch_kind,
      groupUniqArrayIf(day, event IN ('app_started', 'app_active_heartbeat')) AS alive_days,
      groupUniqArrayIf(day, event NOT IN ('app_started', 'app_active_heartbeat')) AS product_action_days
    FROM scoped
    GROUP BY install_key
    HAVING cohort_day >= toDate(now()) - INTERVAL {{lookback_days}} DAY
      AND cohort_day < toDate(now()) - INTERVAL 1 DAY
  )
SELECT
  cohort_day,
  runtime,
  first_version,
  platform,
  launch_kind,
  count() AS cohort_installations,
  countIf(has(alive_days, cohort_day + INTERVAL 1 DAY)) AS d1_alive_installations,
  countIf(has(product_action_days, cohort_day + INTERVAL 1 DAY)) AS d1_product_action_installations,
  countIf(NOT has(alive_days, cohort_day + INTERVAL 1 DAY) AND NOT has(product_action_days, cohort_day + INTERVAL 1 DAY)) AS d1_unknown_installations,
  countIf(cohort_day < toDate(now()) - INTERVAL 7 DAY) AS d7_eligible_installations,
  countIf(cohort_day < toDate(now()) - INTERVAL 7 DAY AND NOT has(alive_days, cohort_day + INTERVAL 7 DAY) AND NOT has(product_action_days, cohort_day + INTERVAL 7 DAY)) AS d7_unknown_installations,
  countIf(cohort_day < toDate(now()) - INTERVAL 7 DAY AND has(alive_days, cohort_day + INTERVAL 7 DAY)) AS d7_alive_installations,
  countIf(cohort_day < toDate(now()) - INTERVAL 7 DAY AND has(product_action_days, cohort_day + INTERVAL 7 DAY)) AS d7_product_action_installations
FROM per_install
GROUP BY cohort_day, runtime, first_version, platform, launch_kind
ORDER BY cohort_day, runtime, platform, first_version, launch_kind
