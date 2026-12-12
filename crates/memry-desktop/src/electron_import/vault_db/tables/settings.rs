//! Electron's `settings` table, one key-value row per setting, kept apart as Electron keeps it:
//!
//! - the synced part (`synced_settings` and `synced_settings_clocks`, `SettingsSyncManager`)
//!   becomes the core `settings` record `synced_settings`, payload `{settings, fieldClocks}` as
//!   Electron's `getPayload` pushes it, per-path clocks included;
//! - the vault key verifier and the account binding go to the core `meta` table under the same
//!   keys, before any key is installed, so Step 37's first `set_at_rest_key` checks the key
//!   against Electron's verifier; so do the tag field rename job and the preset offer flag,
//!   which the core reads from `meta` under Electron's keys and values; a sync binding also binds
//!   the server vault the vault synced with ([`binds_server_vault`]);
//! - `general` and `editor` are copied verbatim like every local row: Electron's rows alone
//!   hold this device's fields (`onboardingCompleted`, `clockFormat`, `zoomFactor`, editor
//!   `width`), and the core reads of a group skip the synced fields of its row, so the synced
//!   record and `.memry/config.json` still own theirs;
//! - Electron's flat `journal.show*`/`allYearsView`, `tabs.*` and `noteEditor.toolbarMode`
//!   rows ([`GROUP_FIELDS`]) become fields of the `local_settings` row of their core group,
//!   each value as Electron's reader reads the row, so a missing row reads as the group default;
//!   a row under one of these groups' own names is dropped, as that reader never reads it;
//! - Electron's flat `journal.defaultTemplate` and `journal.weekdayTemplates` rows
//!   ([`fold_templates`]) become the paths the synced record does not clock, the one place the
//!   core reads them, valued as Electron's reader reads the rows;
//! - the Readwise run state ([`READWISE_RUN_STATE`]) goes to `readwise_run_state` under its
//!   key without the `readwise.` prefix, value text unchanged, and never into `local_settings`;
//! - the sync state rows and a tag rename cut off mid-run wait for their stages;
//! - every other row is device-local and lands in `local_settings` under its key, value
//!   verbatim (`ai-inline` with its key: the desktop `InlineAiStore` moves it into the keychain
//!   on its first read). A key outside [`KNOWN_LOCAL_KEYS`] is copied too and counted.

use memry_core::storage::import::{ImportLocalSetting, ImportReadwiseRunState, ImportRecord};
use memry_core::storage::repositories::instants::to_epoch_ms;
use memry_core::sync::server_vault::META_SERVER_VAULT_ID;
use serde_json::{Map, Value};

use super::js_json::{self, JsonError};
use super::locks::read_rows;
use super::records::{malformed, text};
use super::{SourceDb, TableStats};
use crate::account::binding::{BindingMode, StoredBinding};
use crate::electron_import::vault_db::source::source_error;
use crate::electron_import::vault_db::{ImportError, TableCtx, read_source_id};

const TABLE: &str = "settings";

/// `SETTINGS_SYNC_SETTINGS_KEY` and `SETTINGS_SYNC_CLOCKS_KEY` (`sync-client/settings-sync.ts`).
const SYNCED: &str = "synced_settings";
const SYNCED_CLOCKS: &str = "synced_settings_clocks";

/// Electron's flat rows of the two synced journal template settings
/// (`settings/journal-template-keys.ts:13,16`).
const DEFAULT_TEMPLATE: &str = "journal.defaultTemplate";
const WEEKDAY_TEMPLATES: &str = "journal.weekdayTemplates";

/// The weekday keys Electron keeps (`isWeekdayKey`, `settings/journal-template-keys.ts:28`).
const WEEKDAYS: [&str; 7] = ["0", "1", "2", "3", "4", "5", "6"];

/// Electron keys the core keeps in `meta` under the same name and value: the key verifier
/// (`crypto/vault-key-state.ts:17`), the account binding (`vault-account-binding.ts:39`), the
/// field rename a locked note held (`field-rename.ts:25`, core `tag_schema/rename.rs`) and the
/// dismissed preset offer (`presets.ts:17`, core `tag_schema::preset_offer_dismissed`).
const META_KEYS: [&str; 4] = [
    "vault.crypto.verifier.v1",
    ACCOUNT_BINDING,
    "tags.fieldRenameJob",
    "tagFields.presetOfferDismissed",
];

/// `VAULT_ACCOUNT_BINDING_SETTING` (`vault-account-binding.ts:39`).
const ACCOUNT_BINDING: &str = "sync.account-binding.v1";

/// Whether the account binding `value` is a sync binding of a vault Electron synced under its
/// `vault_metadata` uuid, the core vault id. Electron keeps no separate server vault id: every
/// request names the vault by that uuid (`getSyncVaultId`, `sync/sync-vault-id.ts:7-23`, through
/// `getOrCreateVaultUuid`, `agent/storage/vault-id.ts:35-56`), and a merge adopts the server's
/// uuid into it before binding (`vault-binding-resolve.ts:44`). The core keeps it in its own
/// `meta` key, which sync requires (#7489). A binding the core reads as none
/// ([`read_binding`](crate::account::binding::read_binding)) and a vault with no singleton, whose
/// id this import minted, bind nothing: the first open decides them.
fn binds_server_vault(ctx: &TableCtx<'_>, value: &str) -> Result<bool, ImportError> {
    let sync = serde_json::from_str::<StoredBinding>(value)
        .is_ok_and(|b| !b.user_id.is_empty() && b.mode == BindingMode::Sync);
    if !sync {
        return Ok(false);
    }
    ctx.source
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM vault_metadata WHERE id = 'singleton')",
            [],
            |row| row.get(0),
        )
        .map_err(|e| source_error(SourceDb::Data, e))
}

/// Electron's tag rename in progress (`rename-tag.ts:33`, `{from, to, runId}`). The core's
/// (`tags.rename_job`) carries the plan Electron recomputes: the name pairs and the holders not
/// renamed yet, which this import cannot derive from the job alone. Electron finishes it at its
/// next start, so a vault holding one is refused until it has.
const TAG_RENAME_JOB: &str = "tags.renameJob";

/// The Readwise run state (`readwise/sync-state.ts:13-21`), owned by Step 33's
/// `readwise_run_state` (`readwise/run_state.rs`) under the key after [`READWISE_PREFIX`].
const READWISE_PREFIX: &str = "readwise.";
const READWISE_RUN_STATE: [&str; 9] = [
    "readwise.cursor",
    "readwise.errorToastShown",
    "readwise.fullPass",
    "readwise.highlightIndex",
    "readwise.journalPending",
    "readwise.lastFullRead",
    "readwise.lastRun",
    "readwise.readerCursor",
    "readwise.retryList",
];

/// Device-local keys Electron writes (`getSetting`/`setSetting` callers on `main`).
const KNOWN_LOCAL_KEYS: &[&str] = &[
    "ai-inline",
    "ai.enabled",
    "ai.imageEmbeddings",
    "ai.summarizeAgent",
    "ai.summarizeLongNotes",
    "backup",
    "calendar",
    "calendar.caldav",
    "calendar.caldav.authFailures",
    "calendar.defaultWriteTarget",
    "calendar.google",
    "calendar.google.pushUnsupportedSources",
    "calendar.ics",
    "captureAllowedOrigins",
    "codeLinkReindexV2",
    "editor",
    "editor.calloutTypes",
    "features",
    "features.spatialCanvasPromoted",
    "frontmatterPropertiesRootV1",
    "general",
    "general.openPagesInNewTabDefaultFlipped",
    "graph",
    "graphViews",
    "inbox",
    "inbox.reviewLastNotifiedDate",
    "inbox.staleThresholdDays",
    "keyboard",
    "noteCoverReindexV1",
    "noteTaskIdsReindexV2",
    "projectFrontmatterBackfill",
    "propertyDefinitionsFileBackfillV1",
    "readwise",
    "search.ftsDedupeVersion",
    "sidebar.navCollapsed",
    "sidebar.notesFirst",
    "sidebar.railOrder",
    "sidebar.sectionOrder",
    "sidebar.showFiles",
    "sidebar.sortModes",
    "sticky",
    "sync",
    "tagSearches",
    "tasks",
    "templates.importedFromFiles",
    "theme",
    "vaultIcon",
    "voiceTranscription",
];

/// Electron's flat `<group>.<field>` rows of the core's `journal`, `tabs` and `noteEditor`
/// groups, with the value `readScalarGroup` (`packages/app-core/src/settings.ts`) reads from a
/// present row: the four panels are on unless `'false'`, the footer and the all-years view are on only when `'true'`,
/// a present restore flag is on only when `'true'`, and the two choices are the row's text.
const GROUP_FIELDS: [(&str, &str, Reading); 9] = [
    ("journal", "showSchedule", Reading::NotFalse),
    ("journal", "showTasks", Reading::NotFalse),
    ("journal", "showAIConnections", Reading::NotFalse),
    ("journal", "showOnThisDay", Reading::NotFalse),
    ("journal", "showStatsFooter", Reading::IsTrue),
    ("journal", "allYearsView", Reading::IsTrue),
    ("tabs", "restoreSessionOnStart", Reading::IsTrue),
    ("tabs", "tabCloseButton", Reading::Text),
    ("noteEditor", "toolbarMode", Reading::Text),
];

/// How Electron's reader turns a flat row's text into its group field.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reading {
    NotFalse,
    IsTrue,
    Text,
}

impl Reading {
    fn read(self, raw: &str) -> Value {
        match self {
            Self::NotFalse => Value::Bool(raw != "false"),
            Self::IsTrue => Value::Bool(raw == "true"),
            Self::Text => Value::String(raw.to_owned()),
        }
    }
}

/// What the import does with one settings key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingRule {
    /// Part of the synced settings record.
    Synced,
    /// A journal template row, folded into the synced settings record.
    JournalTemplate,
    /// Copied into core `meta`.
    Meta,
    /// Dropped into the report under the reason.
    Skip(&'static str),
    /// Carried once the named stage writes it; a source holding it fails with `NotReady`.
    Pending(&'static str),
    /// A `readwise_run_state` row.
    ReadwiseRunState,
    /// A field of a core group's `local_settings` row.
    GroupField {
        group: &'static str,
        field: &'static str,
        reading: Reading,
    },
    /// Copied into `local_settings`; `known` is false for a key Electron's code does not name.
    Local { known: bool },
}

pub fn rule(key: &str) -> SettingRule {
    match key {
        SYNCED | SYNCED_CLOCKS => SettingRule::Synced,
        DEFAULT_TEMPLATE | WEEKDAY_TEMPLATES => SettingRule::JournalTemplate,
        key if META_KEYS.contains(&key) => SettingRule::Meta,
        TAG_RENAME_JOB => SettingRule::Pending("tagRename"),
        // The sync state table's rules (`sync_state.rs`): session status, then 36c3's keys.
        "lastSyncAt" => SettingRule::Skip("settingsSessionStatus"),
        "syncPaused" | "quarantinedItems" => SettingRule::Pending("36c3"),
        key if READWISE_RUN_STATE.contains(&key) => SettingRule::ReadwiseRunState,
        // A row under a `GROUP_FIELDS` group's own name (only a raw `set` writes one) is never
        // read by Electron's `readScalarGroup`; imported, the core's group read would take its
        // fields over the defaults Electron showed.
        key if GROUP_FIELDS.iter().any(|(group, ..)| *group == key) => {
            SettingRule::Skip("unreadSettingsGroupRows")
        }
        key if let Some(&(group, field, reading)) = GROUP_FIELDS
            .iter()
            .find(|(group, field, _)| key.split_once('.') == Some((group, field))) =>
        {
            SettingRule::GroupField {
                group,
                field,
                reading,
            }
        }
        key => SettingRule::Local {
            known: KNOWN_LOCAL_KEYS.contains(&key),
        },
    }
}

struct Row {
    key: String,
    value: String,
    updated_at: i64,
    rowid: i64,
}

pub fn settings(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    let rows = read_rows(
        ctx,
        "SELECT rowid, key, value, modified_at FROM settings ORDER BY rowid",
        |row, rowid| {
            Ok(Row {
                key: read_source_id(row, SourceDb::Data, TABLE, "key")?,
                value: text(row, "value")?
                    .ok_or_else(|| malformed(TABLE, rowid, "value is NULL"))?,
                updated_at: text(row, "modified_at")?
                    .and_then(|iso| to_epoch_ms(&iso))
                    .ok_or_else(|| malformed(TABLE, rowid, "modified_at is not an ISO instant"))?,
                rowid,
            })
        },
    )?;
    let mut stats = TableStats::default();
    let mut synced: (Option<&Row>, Option<&Row>) = (None, None);
    let mut templates: (Option<&Row>, Option<&Row>) = (None, None);
    let mut local = Vec::new();
    let mut run_state = Vec::new();
    let mut unknown = 0;
    let mut grouped: Vec<(&str, Map<String, Value>, i64)> = Vec::new();
    for row in &rows {
        match rule(&row.key) {
            SettingRule::Synced if row.key == SYNCED => synced.0 = Some(row),
            SettingRule::Synced => synced.1 = Some(row),
            SettingRule::JournalTemplate if row.key == DEFAULT_TEMPLATE => templates.0 = Some(row),
            SettingRule::JournalTemplate => templates.1 = Some(row),
            SettingRule::Meta => {
                ctx.writer.put_meta(&row.key, &row.value)?;
                if row.key == ACCOUNT_BINDING && binds_server_vault(ctx, &row.value)? {
                    ctx.writer.put_meta(META_SERVER_VAULT_ID, ctx.vault_id)?;
                }
                stats.written += 1;
            }
            SettingRule::Skip(reason) => count(&mut stats.dropped, reason),
            // The preflight refused the run before anything was written.
            SettingRule::Pending(stage) => {
                return Err(ImportError::CheckFailed {
                    check: 1,
                    detail: format!("settings key of stage {stage} reached its importer"),
                });
            }
            SettingRule::ReadwiseRunState => run_state.push(ImportReadwiseRunState {
                key: row.key[READWISE_PREFIX.len()..].to_owned(),
                value: row.value.clone(),
                modified_at: row.updated_at,
            }),
            SettingRule::GroupField {
                group,
                field,
                reading,
            } => {
                match grouped.iter_mut().find(|(name, ..)| *name == group) {
                    Some((_, fields, at)) => {
                        fields.insert(field.into(), reading.read(&row.value));
                        *at = (*at).max(row.updated_at);
                    }
                    None => {
                        let fields = Map::from_iter([(field.to_owned(), reading.read(&row.value))]);
                        grouped.push((group, fields, row.updated_at));
                    }
                }
                stats.written += 1;
            }
            SettingRule::Local { known } => {
                unknown += u64::from(!known);
                local.push(ImportLocalSetting {
                    key: row.key.clone(),
                    value: row.value.clone(),
                    updated_at: row.updated_at,
                });
            }
        }
    }
    if unknown > 0 {
        stats.notices.push(("unknownSettingsKeys", unknown));
    }
    ctx.writer.put_readwise_run_state(&run_state)?;
    stats.written += (local.len() + run_state.len()) as u64;
    local.extend(
        grouped
            .into_iter()
            .map(|(group, fields, updated_at)| ImportLocalSetting {
                key: group.to_owned(),
                value: Value::Object(fields).to_string(),
                updated_at,
            }),
    );
    ctx.writer.put_local_settings(&local)?;
    let weekdays = match templates.1 {
        Some(row) => weekday_map(row, &mut stats)?,
        None => Map::new(),
    };
    // Each template row lands in the record, or reads as a value the record already states.
    stats.written += u64::from(templates.0.is_some()) + u64::from(templates.1.is_some());
    let mut settings = loaded(synced.0, &mut stats)?;
    let clocks = loaded(synced.1, &mut stats)?;
    let folded = match &mut settings {
        Value::Object(settings) => fold_templates(
            settings,
            clocks.as_object(),
            templates.0.map(|row| row.value.as_str()),
            &weekdays,
        ),
        _ => false,
    };
    let payload = Map::from_iter([
        ("settings".to_owned(), settings),
        ("fieldClocks".to_owned(), clocks),
    ]);
    if let (None, None) = synced
        && !folded
    {
        return Ok(stats);
    }
    let record = ImportRecord {
        item_type: "settings",
        item_id: SYNCED.into(),
        payload: js_json::stringify(&Value::Object(payload)),
        synced_at: None,
    };
    ctx.writer.put_records(&[record], ctx.now_ms)?;
    // Each source row lands in the one record.
    stats.written += u64::from(synced.0.is_some()) + u64::from(synced.1.is_some());
    Ok(stats)
}

/// Electron's journal reader (`getJournalSettings`, `ipc/settings-handlers.ts:463-466`) reads both
/// template settings from their flat rows alone. A write reaches the synced record only while the
/// sync runtime is up (`syncSettingsFieldUpdate`, `sync/local-mutations.ts:952`, from
/// `writeJournalSettings`, `ipc/settings-handlers.ts:501,515`), and a pull writes the record's
/// values back to the rows (`propagateMergedJournalSettings`,
/// `sync/item-handlers/settings-handler.ts:383-406`). The core reads them from the record alone
/// (`journal_ops/settings.rs`), so each path the record does not clock takes what Electron's reader
/// returned: the default row's text, `null` for a missing default row, each day of the rows' map,
/// and `null` for a day the map lacks (absent and `null` both fall back,
/// `resolveJournalTemplateId`). A template id is kept as written, whether or not the import holds
/// its template.
///
/// A clocked path keeps the record's value and clock, the value Electron's next pull writes back to
/// its rows. Folding a different value under the record's clock would leave this device and the
/// server holding two values under one clock, and an equal-clock tie would pick the winner (#2287).
/// The clocks stay Electron's: a folded value is unclocked, as Electron never pushes a value set
/// without sync (`seedUnclocked` returns 0, `settings-handler.ts:92`), so every merge skips it and
/// a clocked remote value for the path replaces it on a pull. Returns whether `settings` changed.
fn fold_templates(
    settings: &mut Map<String, Value>,
    clocks: Option<&Map<String, Value>>,
    default: Option<&str>,
    weekdays: &Map<String, Value>,
) -> bool {
    // A clock on the path or on a parent of it (`journal.weekdayTemplates`) makes the merge
    // set the path.
    let clocked = |path: &str| {
        clocks.is_some_and(|clocks| {
            path.match_indices('.')
                .map(|(at, _)| &path[..at])
                .chain([path])
                .any(|prefix| clocks.contains_key(prefix))
        })
    };
    let stored = settings.get("journal").and_then(Value::as_object);
    let mut journal = stored.cloned().unwrap_or_default();
    match default {
        _ if clocked(DEFAULT_TEMPLATE) => {}
        Some(id) => {
            journal.insert("defaultTemplate".into(), Value::String(id.to_owned()));
        }
        None if journal.get("defaultTemplate").is_some_and(Value::is_string) => {
            journal.insert("defaultTemplate".into(), Value::Null);
        }
        None => {}
    }
    let stored_days = journal.get("weekdayTemplates").and_then(Value::as_object);
    let mut days = stored_days.cloned().unwrap_or_default();
    for day in WEEKDAYS {
        if clocked(&format!("{WEEKDAY_TEMPLATES}.{day}")) {
            continue;
        }
        match weekdays.get(day) {
            Some(value) => {
                days.insert(day.into(), value.clone());
            }
            None if days.get(day).is_some_and(Value::is_string) => {
                days.insert(day.into(), Value::Null);
            }
            None => {}
        }
    }
    if stored_days != Some(&days) && !(stored_days.is_none() && days.is_empty()) {
        journal.insert("weekdayTemplates".into(), Value::Object(days));
    }
    if stored == Some(&journal) || (stored.is_none() && journal.is_empty()) {
        return false;
    }
    settings.insert("journal".into(), Value::Object(journal));
    true
}

/// `parseWeekdayTemplateMap` (`settings/journal-template-keys.ts:38-66`): the `"0".."6"` keys
/// holding a string or `null`; text that does not parse, or is not an object, reads as `{}`.
fn weekday_map(row: &Row, stats: &mut TableStats) -> Result<Map<String, Value>, ImportError> {
    if row.value.is_empty() {
        return Ok(Map::new());
    }
    let parsed = match js_json::parse(&row.value) {
        Ok(value) => value,
        Err(JsonError::NotJson) => {
            count(&mut stats.notices, "unreadableWeekdayTemplates");
            return Ok(Map::new());
        }
        Err(JsonError::Unsupported) => {
            return Err(malformed(
                TABLE,
                row.rowid,
                "weekday templates this import cannot re-serialise",
            ));
        }
    };
    let Value::Object(map) = parsed else {
        return Ok(Map::new());
    };
    Ok(map
        .into_iter()
        .filter(|(day, value)| {
            WEEKDAYS.contains(&day.as_str()) && (value.is_string() || value.is_null())
        })
        .collect())
}

/// `loadSettings`/`loadClocks`: a missing row or text that does not parse reads as `{}`.
fn loaded(row: Option<&Row>, stats: &mut TableStats) -> Result<Value, ImportError> {
    let Some(row) = row else {
        return Ok(Value::Object(Map::new()));
    };
    match js_json::parse(&row.value) {
        Ok(value) => Ok(value),
        Err(JsonError::NotJson) => {
            count(&mut stats.notices, "unreadableSyncedSettings");
            Ok(Value::Object(Map::new()))
        }
        Err(JsonError::Unsupported) => Err(malformed(
            TABLE,
            row.rowid,
            "synced settings this import cannot re-serialise",
        )),
    }
}

fn count(list: &mut Vec<(&'static str, u64)>, reason: &'static str) {
    match list.iter_mut().find(|(name, _)| *name == reason) {
        Some((_, n)) => *n += 1,
        None => list.push((reason, 1)),
    }
}
