# Activation insight and first-run funnel

Issue #3462 and Epic #7981. This file specifies the SQL insights for the PostHog dashboard
"Growth · Weekly Overview" (2143655), their agreement with the local `growth-review` and
`inspect-users` skills, and the Electron-to-Tauri cutover annotations. Agents stay read-only on
PostHog, so Kaan updates saved insights by pasting the files in `queries/` (and
`scripts/analytics/queries/` for Tauri release health, product journeys, error diagnosis,
performance, and telemetry health).

The repo is public, so this file holds no counts. Private run outputs stay in the gitignored
`.user-insights/`.

## Event definitions

Every query filters `properties.environment = 'production'`, which the sync server sets on each
event (`apps/sync-server/src/services/posthog-transform.ts`).

| Term           | Meaning                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installation   | In legacy `growth-review` cohort series: a PostHog `person_id` (where a signed-in second device merges into the account person). In Tauri-era queries (`scripts/analytics/queries/`): `coalesce(properties.install_hash, distinct_id)`, which stays distinct per installation even after sign-in. Label installations and sessions as such, never as people. Installations with telemetry off send nothing. |
| `app_started`  | Sent once per launch when the desktop telemetry service starts (`crates/memry-desktop-kernel/src/telemetry/service.rs`, wired in `apps/desktop/src-tauri/src/shell/services.rs`). Tauri builds attach `launch_kind` (`fresh_install`, `upgrade`, `routine`) and batch `runtime = 'tauri'`.                                                                                                                  |
| Engaged event  | Any of the 17 events in action 369611 "Desktop · Engaged use", excluding `setting_changed` with `setting = 'general.onboardingCompleted'`. `app_active_heartbeat` fires only while a window has focus.                                                                                                                                                                                                      |
| `note_updated` | Throttled per-note edit signal (at most once per note every 5 minutes) plus structural note mutations (`apps/docs/src/architecture/observability.md`). Separate from durable save outcomes (`note_save_failed` / `note_save_recovered`).                                                                                                                                                                    |
| Activation     | Historical baseline: at least 3 `note_updated` within 7 days of the installation's first engaged event. For Tauri, re-validate against meaningful completed actions in `scripts/analytics/queries/product-journeys/01-activation-and-workflows.sql` alongside D1/D7 return cohorts.                                                                                                                         |
| `platform`     | `darwin`, `win32`, `linux` or `ios`, set on every event. Filter desktop on `platform IN ('darwin', 'win32', 'linux')` across **all** CTEs (`firsts`, `engaged`, and `writes`), not just the anchor CTE, so iOS events on merged accounts cannot leak into desktop cohorts.                                                                                                                                  |
| `runtime`      | Optional batch envelope property (`'electron'` or `'tauri'`). Historical Electron builds omit it, so queries spanning the cutover use `coalesce(properties.runtime, 'electron')` and annotate the boundary.                                                                                                                                                                                                 |
| `app_version`  | The release that sent the event. Packaged releases match `^\d{4}\.\d+\.\d+$` (e.g., `2026.1030.1`). Every cohort query filters out non-calendar versions so dev and VM runs never enter production cohorts.                                                                                                                                                                                                 |
| `locale`       | A person property only, so it holds the installation's latest locale.                                                                                                                                                                                                                                                                                                                                       |

## Insights

All insights are SQL (HogQL). Most desktop installations never sign in, and PostHog native
person-based insights such as Lifecycle and Weekly Retention drop anonymous persons (and label
installations as "users"). HogQL preserves anonymous installations and lets each step use the
installation's own window.

### Growth · Aktivasyon (haftalık kohort)

- Query: `queries/activation-weekly.sql` (saved as PostHog insight `14319419`). Columns:
  `cohort_week`, `new_installs`, `activated`.
- Filters: `environment = 'production'`, desktop platforms on both `firsts` and `writes`,
  `setting = 'general.onboardingCompleted'` excluded from `firsts`, and calendar-version match
  (`^\d{4}\.\d+\.\d+$`) so unpackaged dev/test builds stay out.
- Display: table, newest week last. A bar chart of `new_installs` with `activated` as a second
  series also works. Annotate a vertical break line at the first Tauri release week.
- Agreement with `growth-review`: keep `.agents/skills/growth-review/collect.js`'s `activation`
  query identical to `queries/activation-weekly.sql`.

### Growth · İlk çalıştırma hunisi (platform) and (sürüm)

- Queries: `queries/first-run-funnel-platform.sql` (one row per cohort week, `runtime`, and
  `platform`) and `queries/first-run-funnel-version.sql` (one row per first release, `runtime`,
  and `platform`).
- Steps, each counted inside the previous one:
  1. `started`: the installation's first `app_started`. It sets the cohort week, `runtime`,
     `platform`, and `app_version`.
  2. `engaged`: the first engaged event (action 369611, excluding `setting_changed` for
     `general.onboardingCompleted`, desktop platforms only) within 7 days of that start.
  3. `edited`: at least 1 desktop `note_updated` within 7 days of the first engaged event.
  4. `activated`: at least 3 desktop `note_updated` in the same window.
- Builds without a calendar release version are left out. A cohort appears once every member had
  21 days: up to 7 days to the first engaged event, then 7 days to edit, then the rest of the
  week.

## Dashboard & platform filter status

- Dashboard "Growth · Weekly Overview" (`2143655`) holds the weekly summary (`K6VSQnix`),
  activation (`14319419`), and the first-run funnels.
- Action `369611` ("Desktop · Engaged use") was updated on 2026-11-18 (#3462) to filter desktop
  platforms (`darwin`, `win32`, `linux`) and exclude `setting = 'general.onboardingCompleted'`.
- Insight `K6VSQnix` ("Growth · Weekly summary") filters desktop platforms and excludes
  `general.onboardingCompleted` since 2026-12-03.
- Other saved PostHog dashboards (`1694748` Desktop Usage, `1890218` Retention & Lifecycle, and
  Reliability — Errors & Health) must use explicit `environment = 'production'` (not just
  excluding `development`/`staging`), filter desktop vs `ios`, split by `runtime` / `app_version`,
  and replace native Lifecycle/Retention tiles that drop anonymous installations with HogQL from
  `scripts/analytics/queries/`.

## Electron-to-Tauri cutover & local skill sync

Because `.agents/skills/{growth-review,inspect-users}` live outside this repository (gitignored
dotfiles symlinks), keep them synchronized with the tracked SQL whenever updating queries:

- `growth-review/collect.js`: match `queries/activation-weekly.sql` (add calendar-version filter
  on `firsts` and desktop platform filter + `e.timestamp >= c.first_ts` on `writes`; add
  calendar-version filter on `retention`).
- `growth-review/SKILL.md`: update the stale note claiming action `369611` has no platform filter.
- `growth-review/report.html`: replace "kişi" with "ziyaretçi" / "kurulum" in the channels lede
  and annotate the Tauri cutover week on weekly/activation charts.
- `inspect-users/collect.js` & `dashboard.html`: keep `WRITE` aligned with restored Tauri
  `note_updated` / `journal_updated` signals, split `runtime` (`electron` vs `tauri`) in version
  tables, and label D1 rows explicitly as "hesap" (accounts) rather than "kişi" (people).

## Caveats

- Test traffic in historical Electron cohorts: Electron builds had no env kill switch, so
  2026-10-23/24 batch test runs sit in the 2026-10-18 cohort (`activation-drop.md`). Tauri release
  builds honor `MEMRY_TELEMETRY_ENABLED=false` (#5142), keeping VM and automation runs out of
  production.
- Weekly cells per platform hold a small number of installations. Read changes over three or more
  weeks and avoid percentile claims on sparse samples.
- All queries in `queries/` and `scripts/analytics/queries/` are validated by
  `node --test scripts/analytics/release-decision.test.mjs`.
