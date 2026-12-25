use std::collections::BTreeSet;
use std::path::Path;

use memry_desktop::electron_import::orchestrator::marker::Marker;
use memry_desktop::electron_import::report::{VaultStatus, VerificationReport};
use memry_desktop::electron_import::vault_db::sync_state::{KeyRule, SYNC_STATE_KEYS};
use memry_desktop::i18n::{self, Arg, Args};
use serde_json::Value;

use super::path_args;

const CANVASES: &str = "notes:menus.mention.canvases";
const METADATA: &str = "system:migration.completedPartial.metadata";
const NOTES: &str = "notes:references.filterNotes";
const SETTINGS: &str = "system:migration.completedPartial.settings";

pub(super) struct Completion {
    pub body: String,
    pub show_report: bool,
}

pub(super) fn message(locale: &str, report_path: &Path, backup: &Path) -> Completion {
    let report = read_report(report_path).filter(|report| report.failure.is_none());
    let marker = report
        .as_ref()
        .and_then(|_| match Marker::read(report_path.parent()?) {
            Ok(marker) => marker,
            Err(error) => {
                tracing::warn!(scope = "Migration", "completion marker not read: {error}");
                None
            }
        });
    let mut kept = Vec::new();
    let mut omitted = BTreeSet::new();
    let mut held = false;
    let finished = report.as_ref().zip(marker.as_ref());
    if finished
        .and_then(|(report, _)| report.app_state.as_ref())
        .and_then(|state| state.local_storage.as_ref())
        .is_some_and(|storage| storage.skipped > 0)
    {
        omitted.insert(SETTINGS);
    }
    // The report retains earlier attempts; the marker lists only the completed plan.
    for (report, entry) in finished
        .into_iter()
        .flat_map(|(report, marker)| marker.vaults.iter().map(move |entry| (report, entry)))
    {
        if !matches!(
            entry.status,
            VaultStatus::Imported | VaultStatus::AlreadyImported | VaultStatus::Kept
        ) {
            continue;
        }
        let Some(vault) = report
            .vaults
            .iter()
            .find(|vault| vault.path == entry.path && vault.status == entry.status)
        else {
            continue;
        };
        if entry.status == VaultStatus::Kept {
            kept.push(entry.path.as_str());
        }
        let Some(stage) = &vault.stage else { continue };
        if let Some(dropped) = stage.get("dropped").and_then(Value::as_object) {
            for (reason, _) in dropped.iter().filter(|(_, count)| positive(count)) {
                match reason.as_str() {
                    "overSyncCapQueueRows" => held = true,
                    // The settings importer treats lastSyncAt as session status.
                    "vectorsOfAnotherWidth" | "settingsSessionStatus" => (),
                    // Only '1' means debt; the importer carries it rather than reporting a drop.
                    "crdtUnmergedDebt" => (),
                    reason
                        if SYNC_STATE_KEYS.iter().any(|key| {
                            matches!(key.rule, KeyRule::Skip { .. }) && key.report_name() == reason
                        }) => {}
                    _ => {
                        omitted.insert(category(reason));
                    }
                }
            }
        }
        // Notices also count successful transformations, such as relocated canvas files.
        if let Some(notices) = stage.get("notices").and_then(Value::as_object) {
            held |= notices.get("canvasesOverSyncCap").is_some_and(positive);
            for (reason, label) in [
                ("unreadNoteFiles", NOTES),
                ("inboxJobPayloadsDropped", METADATA),
                ("reminderFireTimesUnreadable", METADATA),
                ("reminderLocalTimesUnreadable", METADATA),
                ("unreadableQuarantineEntries", METADATA),
                ("unreadableSchemaInvalidEntries", METADATA),
                ("unreadableWeekdayTemplates", SETTINGS),
                ("unreadableSyncedSettings", SETTINGS),
            ] {
                if notices.get(reason).is_some_and(positive) {
                    omitted.insert(label);
                }
            }
        }
    }

    let mut args = path_args(backup);
    let key = if kept.is_empty() {
        "system:migration.completed.body"
    } else {
        let count = i64::try_from(kept.len()).unwrap_or(i64::MAX);
        args.insert("count".to_owned(), Arg::from(count));
        args.insert("vaults".to_owned(), Arg::from(kept.join("\n").as_str()));
        "system:migration.completedKept.body"
    };
    let mut body = i18n::t(locale, key, &args);
    let show_report = held || !omitted.is_empty();
    if !omitted.is_empty() {
        let categories = omitted
            .into_iter()
            .map(|key| i18n::t(locale, key, &Args::new()))
            .collect::<Vec<_>>()
            .join("\n");
        body.push_str("\n\n");
        body.push_str(&i18n::t(
            locale,
            "system:migration.completedPartial.omitted",
            &Args::from([("categories".to_owned(), Arg::from(categories.as_str()))]),
        ));
    }
    if held {
        body.push_str("\n\n");
        body.push_str(&i18n::t(
            locale,
            "system:migration.completedPartial.held",
            &Args::new(),
        ));
    }
    if show_report {
        body.push_str("\n\n");
        body.push_str(&report_path.to_string_lossy());
    }
    Completion { body, show_report }
}

/// Summarizes the migration verification outcome into the bounded `migration_validation`
/// telemetry dimension (`sign_in_again` | `kept_vaults` | `dropped_rows` | `partial` | `clean`).
pub(crate) fn validation_outcome(report_path: &Path, sign_in_again: bool) -> &'static str {
    if sign_in_again {
        return "sign_in_again";
    }
    let Some(report) = read_report(report_path).filter(|report| report.failure.is_none()) else {
        return "clean";
    };
    let marker = report_path
        .parent()
        .and_then(|dir| Marker::read(dir).ok().flatten());
    let mut kept = false;
    let mut dropped_rows = false;
    let mut held = false;
    if report
        .app_state
        .as_ref()
        .and_then(|state| state.local_storage.as_ref())
        .is_some_and(|storage| storage.skipped > 0)
    {
        dropped_rows = true;
    }
    if let Some(marker) = &marker {
        for entry in &marker.vaults {
            if !matches!(
                entry.status,
                VaultStatus::Imported | VaultStatus::AlreadyImported | VaultStatus::Kept
            ) {
                continue;
            }
            if entry.status == VaultStatus::Kept {
                kept = true;
            }
            let Some(vault) = report
                .vaults
                .iter()
                .find(|v| v.path == entry.path && v.status == entry.status)
            else {
                continue;
            };
            let Some(stage) = &vault.stage else { continue };
            if let Some(dropped) = stage.get("dropped").and_then(Value::as_object) {
                for (reason, _) in dropped.iter().filter(|(_, count)| positive(count)) {
                    match reason.as_str() {
                        "overSyncCapQueueRows" => held = true,
                        "vectorsOfAnotherWidth" | "settingsSessionStatus" | "crdtUnmergedDebt" => {}
                        reason
                            if SYNC_STATE_KEYS.iter().any(|key| {
                                matches!(key.rule, KeyRule::Skip { .. })
                                    && key.report_name() == reason
                            }) => {}
                        _ => dropped_rows = true,
                    }
                }
            }
            if let Some(notices) = stage.get("notices").and_then(Value::as_object) {
                held |= notices.get("canvasesOverSyncCap").is_some_and(positive);
                if [
                    "unreadNoteFiles",
                    "inboxJobPayloadsDropped",
                    "reminderFireTimesUnreadable",
                    "reminderLocalTimesUnreadable",
                    "unreadableQuarantineEntries",
                    "unreadableSchemaInvalidEntries",
                    "unreadableWeekdayTemplates",
                    "unreadableSyncedSettings",
                ]
                .iter()
                .any(|reason| notices.get(*reason).is_some_and(positive))
                {
                    dropped_rows = true;
                }
            }
        }
    }
    if kept {
        "kept_vaults"
    } else if dropped_rows {
        "dropped_rows"
    } else if held {
        "partial"
    } else {
        "clean"
    }
}

fn positive(count: &Value) -> bool {
    count.as_u64().is_some_and(|count| count > 0)
}

fn category(reason: &str) -> &'static str {
    match reason {
        "canvasesWithoutDocument"
        | "canvasDocumentsUnreadable"
        | "canvasesNotADrawing"
        | "libraryRowsWithoutKey"
        | "libraryRowsUndecryptable"
        | "libraryRows"
        | "libraryRowsFileKept" => CANVASES,
        "eventkitCalendars" | "eventkitEvents" | "archivedFeedEvents" => {
            "system:migration.completedPartial.calendar"
        }
        "unreadableRecentlyOpenedRows"
        | "unreadableSearchReasonRows"
        | "unreadableGraphLayouts"
        | "recentlyOpenedBeyond50"
        | "searchReasonsBeyond20" => "system:migration.completedPartial.navigation",
        "unreadSettingsGroupRows" => SETTINGS,
        "snapshotsWithoutNote" => NOTES,
        _ => METADATA,
    }
}

fn read_report(path: &Path) -> Option<VerificationReport> {
    match std::fs::read(path) {
        Ok(bytes) => match VerificationReport::parse(&bytes) {
            Ok(report) => return Some(report),
            Err(error) => tracing::warn!(scope = "Migration", "import report not read: {error}"),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(error) => tracing::warn!(scope = "Migration", "import report not read: {error}"),
    }
    None
}
