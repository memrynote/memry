use std::collections::BTreeSet;
use std::path::Path;

use memry_desktop::electron_import::report::{VaultStatus, VerificationReport};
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
    let mut kept = Vec::new();
    let mut omitted = BTreeSet::new();
    let mut held = false;
    for vault in report.iter().flat_map(|report| &report.vaults) {
        if vault.status == VaultStatus::Kept {
            kept.push(vault.path.as_str());
        }
        let Some(stage) = &vault.stage else { continue };
        if let Some(dropped) = stage.get("dropped").and_then(Value::as_object) {
            for (reason, count) in dropped {
                if positive(count) && reason != "overSyncCapQueueRows" {
                    omitted.insert(category(reason));
                }
            }
            held |= dropped.get("overSyncCapQueueRows").is_some_and(positive);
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
