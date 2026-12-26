-- report: release-decision
-- query: adoption-and-launches
-- unit: installations (coalesce(properties.install_hash, distinct_id)) and sessions (properties.$session_id)
-- denominator: active desktop installations on target release or attempted Electron-to-Tauri upgrade installations
-- comparability: split by runtime ('electron' vs 'tauri') and launch_kind ('fresh_install', 'upgrade', 'routine'); calendar versions only
--
-- Parameters:
--   {{target_version}}  e.g. 2026.1225.1
--   {{window_hours}}    e.g. 24 (use 1, 24, or 168 for 1h / 24h / 7d release checks)
WITH
  prior_electron AS (
    SELECT DISTINCT
      coalesce(properties.install_hash, distinct_id) AS install_key,
      argMax(properties.platform, timestamp) AS platform
    FROM events
    WHERE timestamp >= now() - INTERVAL 60 DAY
      AND timestamp < now() - INTERVAL {{window_hours}} HOUR
      AND properties.environment = 'production'
      AND properties.platform IN ('darwin', 'win32', 'linux')
      AND coalesce(properties.runtime, 'electron') = 'electron'
      AND match(coalesce(properties.app_version, ''), '^\\d{4}\\.\\d+\\.\\d+$')
    GROUP BY install_key
  ),
  target_launches AS (
    SELECT
      coalesce(properties.install_hash, distinct_id) AS install_key,
      properties.$session_id AS session_id,
      coalesce(properties.runtime, 'electron') AS runtime,
      properties.app_version AS app_version,
      properties.platform AS platform,
      coalesce(properties.launch_kind, 'unknown') AS launch_kind,
      event,
      properties.action AS action,
      properties.source AS source,
      properties.from_version AS from_version,
      properties.error_code AS error_code,
      properties.target_app_version AS target_app_version
    FROM events
    WHERE timestamp >= now() - INTERVAL {{window_hours}} HOUR
      AND properties.environment = 'production'
      AND properties.platform IN ('darwin', 'win32', 'linux')
      AND match(coalesce(properties.app_version, ''), '^\\d{4}\\.\\d+\\.\\d+$')
      AND (
        properties.app_version = '{{target_version}}'
        OR (
          event = 'app_error_seen'
          AND properties.error_code = 'UPDATE_INSTALL_DID_NOT_APPLY'
          AND properties.target_app_version = '{{target_version}}'
        )
      )
  ),
  attempts AS (
    SELECT platform, runtime,
      uniqExact(install_key) AS attempted_installations,
      uniqExactIf(install_key, event = 'app_error_seen') AS failed_install_installations
    FROM target_launches
    WHERE (event = 'app_error_seen' AND error_code = 'UPDATE_INSTALL_DID_NOT_APPLY' AND target_app_version = '{{target_version}}')
      OR (event = 'app_started' AND launch_kind = 'upgrade')
      OR (event = 'app_update_installed' AND action IN ('installed','migrated'))
    GROUP BY platform, runtime
  )
SELECT
  t.runtime AS runtime,
  t.platform AS platform,
  t.launch_kind AS launch_kind,
  uniqIf(t.install_key, t.app_version = '{{target_version}}' AND t.event = 'app_started') AS active_installations,
  uniqIf(t.session_id, t.app_version = '{{target_version}}' AND t.event = 'app_started') AS sessions,
  uniqIf(t.install_key, t.app_version = '{{target_version}}' AND coalesce(p.install_key, '') != '') AS reached_from_electron_60d,
  uniqIf(t.install_key, t.app_version = '{{target_version}}' AND t.event = 'app_update_installed' AND t.action IN ('installed', 'migrated')) AS update_installed_installations,
  max(a.attempted_installations) AS attempted_installations,
  max(a.failed_install_installations) AS failed_install_installations,
  countIf(t.event = 'app_error_seen' AND t.error_code = 'UPDATE_INSTALL_DID_NOT_APPLY') AS failed_install_events
FROM target_launches t
LEFT JOIN prior_electron p ON p.install_key = t.install_key
LEFT JOIN attempts a ON a.platform = t.platform AND a.runtime = t.runtime
GROUP BY t.runtime, t.platform, t.launch_kind
ORDER BY platform, runtime, launch_kind
