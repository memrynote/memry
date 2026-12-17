//! Every Electron `sync_state` key and where it goes. Keys come from `SYNC_STATE_KEYS`
//! (`sync/engine/sync-context.ts`) over Electron's history, plus the keys and per-item prefixes
//! written outside it; a test pins the list against Electron's current writers. A key the list
//! does not match is reported (`unknownSyncStateKeys`) and the import carries on, as Electron
//! ignores a key it does not read: it can come from a newer Electron, or from a writer the list
//! missed. A skipped key whose value holds state the core has no home for (a case twin hold) is
//! reported under its [`Omission`], which the import notice warns about.
//!
//! The `sync_state` table's importer ([`import`]) reads every row: a carried key's handler
//! parses its value as Electron reads it into [`ImportSyncState`], which the core writes in one
//! transaction (`storage::import::sync_state` names each key's core owner). Stage check 5
//! re-plans the source and compares the staged state ([`mismatches`]).

use memry_core::protocol::types::Declaration;
use memry_core::storage::import::{ImportRecordCursor, ImportSyncState, ImportWriter};
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use super::journal_day_merges::journal_day_merge;
use super::sync_state_ledgers::{declined_sync_refs, quarantined_items, schema_invalid_items};

use super::source::source_error;
use super::tables::records::malformed;
use super::tables::{SourceDb, TableStats};
use super::{ImportError, TableCtx, read_source_id};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyMatch {
    Exact(&'static str),
    /// The prefix followed by at least one character (a note or item id).
    Prefix(&'static str),
}

/// What a handler did with its key's row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Carried {
    Written,
    /// Not carried, for the named reason; the core reads the key's state as absent.
    Dropped(&'static str),
}

/// Parses one key's value into the plan, as Electron reads it.
pub type KeyFn = fn(&mut SyncStatePlan, &str) -> Carried;

/// A skipped key whose value can hold state the core has no home for. A value `holds` reads as
/// such is reported under `report`, which is no `Skip` rule's report name, so the import notice
/// warns about it; any other value is bookkeeping, reported under the key's report name.
#[derive(Debug, Clone, Copy)]
pub struct Omission {
    pub report: &'static str,
    pub holds: fn(&str) -> bool,
}

/// What the import does with a key. A key that carries data names its handler, so a carried key
/// without one cannot be written.
#[derive(Debug, Clone, Copy)]
pub enum KeyRule {
    /// Dropped into the report, under the key's report name or, for a value its `omission` holds,
    /// under the omission's report.
    Skip {
        reason: &'static str,
        omission: Option<Omission>,
    },
    /// Carried by `handler`, which the `sync_state` table's importer runs per key.
    Convert {
        handler: KeyFn,
        reason: &'static str,
    },
}

#[derive(Debug, Clone, Copy)]
pub struct SyncStateKey {
    pub key: KeyMatch,
    pub rule: KeyRule,
}

impl SyncStateKey {
    fn matches(&self, key: &str) -> bool {
        match self.key {
            KeyMatch::Exact(exact) => key == exact,
            KeyMatch::Prefix(prefix) => key.len() > prefix.len() && key.starts_with(prefix),
        }
    }

    /// The report line a dropped key counts under: the key, or the prefix of a prefixed key.
    pub fn report_name(&self) -> &'static str {
        match self.key {
            KeyMatch::Exact(key) | KeyMatch::Prefix(key) => key,
        }
    }
}

const fn convert(key: KeyMatch, handler: KeyFn, reason: &'static str) -> SyncStateKey {
    SyncStateKey {
        key,
        rule: KeyRule::Convert { handler, reason },
    }
}

const fn skip(key: KeyMatch, reason: &'static str) -> SyncStateKey {
    SyncStateKey {
        key,
        rule: KeyRule::Skip {
            reason,
            omission: None,
        },
    }
}

const fn omit(key: KeyMatch, omission: Omission, reason: &'static str) -> SyncStateKey {
    SyncStateKey {
        key,
        rule: KeyRule::Skip {
            reason,
            omission: Some(omission),
        },
    }
}

use KeyMatch::{Exact, Prefix};

const CASE_TWIN: &str = "the core keeps no case twin hold (vault/path_key.rs refuses a second note \
     on one file; runtime support is #7756): a hold is reported, an empty value is bookkeeping";

/// A case twin key: a value `holds` reads as a hold is reported under `caseTwinHolds`.
const fn case_twin(key: KeyMatch, holds: fn(&str) -> bool) -> SyncStateKey {
    let report = "caseTwinHolds";
    omit(key, Omission { report, holds }, CASE_TWIN)
}

pub const SYNC_STATE_KEYS: &[SyncStateKey] = &[
    convert(
        Exact("lastCursor"),
        last_cursor,
        "sync_cursors scope record, with the desktop declaration and first_sync.completed",
    ),
    skip(
        Exact("lastSyncAt"),
        "session status; Electron clears it per session and core keeps it in memory",
    ),
    convert(
        Exact("syncPaused"),
        sync_paused,
        "Step 17 pause state (meta sync.paused): a paused vault stays paused",
    ),
    skip(
        Exact("initialSeedDone"),
        "gates nothing: Electron's runInitialSeed seeds every unclocked row whatever the flag \
         (initial-seed.ts:23-31), and so does the import's runtime-start seed (36c2)",
    ),
    convert(
        Exact("quarantinedItems"),
        quarantined_items,
        "Step 17 sync_quarantine ledger, reasons kept",
    ),
    convert(
        Exact("schemaInvalidItems"),
        schema_invalid_items,
        "Step 17 sync_refused_items; refetched on the first pull, kind kept",
    ),
    convert(
        Exact("cursorSkipRepair"),
        cursor_skip_repair,
        "meta sync.cursor_skip_repair, the same three states",
    ),
    skip(
        Exact("noteBodyFeedCursor"),
        "core pulls per document and defines no note body feed cursor",
    ),
    skip(
        Exact("noteBodyLegacySweep"),
        "core pulls per document and runs no legacy note body sweep",
    ),
    skip(
        Exact("packsAppliedThroughCursor"),
        "the core keeps no pack watermark since #5339: a vault holding a cursor is past its \
         first sync and runs no pack bootstrap",
    ),
    skip(
        Exact("packSeedSettlePending"),
        "pack seed settling is Electron's; dropped with a report line",
    ),
    skip(
        Prefix("packSeeded:"),
        "pack seed settling is Electron's; dropped with a report line",
    ),
    skip(
        Exact("lastManifestCheckAt"),
        "throttle only: the next manifest check runs early",
    ),
    skip(
        Exact("crdtStoreEpoch"),
        "store and database come from one snapshot, nothing left to mismatch",
    ),
    skip(
        Exact("crdtBodyDebtMirrorAt"),
        "read with crdtUnmergedDebt: the time of the debt Electron already converted",
    ),
    convert(
        Exact("crdtUnmergedDebt"),
        unmerged_debt,
        "not yet converted: a core body debt for every live markdown note and journal day",
    ),
    skip(
        Exact("lastCrdtSweepAt"),
        "retired in #2421; the row stays only for older Electron builds",
    ),
    convert(
        Exact("declinedSyncRefs"),
        declined_sync_refs,
        "the calendar sources Electron declined as duplicates of a local row, which the core's \
         manifest check skips (meta sync.declined_refs); a declined note, journal or project is \
         pulled again",
    ),
    convert(
        Prefix("journalDayMerge:"),
        journal_day_merge,
        "the core's owed merge of the same foreign id, this device's day text kept",
    ),
    skip(
        Prefix("note-cover:"),
        "read by the note_metadata importer: a removal rides in the note payload as cover null, \
         and the core then tells a removal from the frontmatter it edits",
    ),
    skip(
        Exact("journalClockEra"),
        "the core keeps no clock era; the import's journal dirty sweep replays a dirty day at its \
         stored clock, and re-clocking a day edited since the era is #7757",
    ),
    case_twin(Exact("caseTwinHeldChanges"), held_changes),
    case_twin(Exact("caseTwinLandedHashes"), landed_hashes),
    case_twin(Exact("caseTwinKeptCopies"), kept_copies),
    case_twin(Exact("caseTwinForeignBytes"), legacy_marks),
    case_twin(Prefix("caseTwinForeignBytes:"), any_row),
    skip(
        Exact("attachmentUploadRefusals"),
        "the core keeps its own refusals (meta attachment_upload.refusals) and imports none: a \
         refused file costs one more offer (attachments/store/upload_queue.rs REFUSALS_KEY)",
    ),
    skip(
        Prefix("binarySyncedHash:"),
        "the core reads the bytes a server holds from the imported attachment_files and its \
         holds (memry-desktop sync/attachments/own_file.rs); a missing hash reads as a change on \
         no server in both apps",
    ),
    skip(
        Prefix("sync.binaryNoteRecordHeal:"),
        "the core keeps the own file and never re-pushes (domain/note_file.rs keep_own_file)",
    ),
    skip(
        Prefix("sync.reviveHeal:"),
        "the core keeps its own verdicts (sync/revive_heal.rs sync.revive_heal:<id>); a note \
         without one is judged again from the server body",
    ),
    skip(
        Prefix("sync.reviveHealTried:"),
        "the order of Electron's revive heal retries; the core judges a note without a verdict \
         again",
    ),
    skip(
        Prefix("journal.fields:"),
        "a journal day's last synced tags, properties and unit clocks, read only to stamp a push \
         (journal-fields.ts localJournalFields): the core keeps the same base in the stored \
         journal payload (sync/journal_merge.rs edit_stamp), and an imported unstamped payload \
         syncs whole at its clock, as Electron syncs a day with no base",
    ),
    skip(
        Prefix("journalReplayTick:"),
        "the core feeds outside edits against its own baseline at open \
         (vault/consumer/apply.rs); a missing tick costs one more push",
    ),
    skip(
        Exact("binaryNoteTextBlobs"),
        "the core has no binary note restore, and its uploader refuses text in media \
         (attachments/store/upload_queue.rs holds_text)",
    ),
    skip(
        Exact("bootstrapPending"),
        "as packsAppliedThroughCursor: a vault holding a cursor is past its first sync, and \
         without one the core runs its own",
    ),
    skip(
        Exact("recordPacksApplied"),
        "the core's first sync applies record packs itself (first_sync/reconcile.rs)",
    ),
    skip(
        Exact("recordPacksUnresolved"),
        "the core's manifest check asks about notes, journals and bookmarks first \
         (hardening/manifest.rs PROBED)",
    ),
    skip(
        Exact("bodyRepublishPending"),
        "no manifest watermark is imported, so the core's first manifest check is complete and \
         re-uploads a note or journal the server lacks with its whole body \
         (sync/driver/repairs.rs check_manifest)",
    ),
    convert(
        Exact("attachmentRecheckPending"),
        attachment_recheck,
        "the core's revived-note check (attachment_revived_notes) for every live note with \
         attachments, as Electron's queueKeyChangeRecheck queues them",
    ),
];

pub fn classify(key: &str) -> Option<&'static SyncStateKey> {
    SYNC_STATE_KEYS.iter().find(|rule| rule.matches(key))
}

/// The cap on a carried value, checked before it is parsed.
pub const MAX_VALUE_BYTES: usize = 8 * 1024 * 1024;

/// The sync state the source holds and the row counts of the `sync_state` table.
#[derive(Debug, Default)]
pub struct SyncStatePlan {
    pub state: ImportSyncState,
    pub stats: TableStats,
    /// Foreign ids of the `journalDayMerge:` rows whose fold needs this device's holder text,
    /// tags or attachment references: the import refuses them.
    pub local_folds: Vec<String>,
}

const TABLE: &str = "sync_state";

/// Reads every `sync_state` row. Pure: stage check 5 runs it again.
pub fn plan(source: &Connection) -> Result<SyncStatePlan, ImportError> {
    let db = SourceDb::Data;
    let mut plan = SyncStatePlan::default();
    let mut stmt = source
        .prepare("SELECT rowid, key, value FROM sync_state ORDER BY key")
        .map_err(|e| source_error(db, e))?;
    let mut rows = stmt.query([]).map_err(|e| source_error(db, e))?;
    while let Some(row) = rows.next().map_err(|e| source_error(db, e))? {
        let rowid: i64 = row.get("rowid").map_err(|e| source_error(db, e))?;
        let key = read_source_id(row, db, TABLE, "key")?;
        let carried = match classify(&key) {
            None => {
                // A newer Electron's key. The name before any `:` only: a prefixed key ends in
                // an item id.
                let name = key.split(':').next().unwrap_or_default();
                tracing::warn!(
                    key = name,
                    "the vault import does not know a sync_state key"
                );
                Carried::Dropped("unknownSyncStateKeys")
            }
            Some(rule) => match rule.rule {
                KeyRule::Skip { omission: None, .. } => Carried::Dropped(rule.report_name()),
                KeyRule::Skip {
                    omission: Some(omission),
                    ..
                } => {
                    // A value that is not text, or is over the cap, may hold state too.
                    let holds = match row.get_ref("value").map_err(|e| source_error(db, e))? {
                        ValueRef::Text(bytes) if bytes.len() <= MAX_VALUE_BYTES => {
                            std::str::from_utf8(bytes).map_or(true, omission.holds)
                        }
                        _ => true,
                    };
                    Carried::Dropped(if holds {
                        omission.report
                    } else {
                        rule.report_name()
                    })
                }
                KeyRule::Convert { handler, .. } => {
                    let value = match row.get_ref("value").map_err(|e| source_error(db, e))? {
                        ValueRef::Text(bytes) => std::str::from_utf8(bytes)
                            .map_err(|_| malformed(TABLE, rowid, "a value that is not UTF-8"))?,
                        _ => return Err(malformed(TABLE, rowid, "a value that is not text")),
                    };
                    if value.len() > MAX_VALUE_BYTES {
                        return Err(malformed(TABLE, rowid, "a value is over 8 MiB"));
                    }
                    handler(&mut plan, value)
                }
            },
        };
        match carried {
            Carried::Written => plan.stats.written += 1,
            Carried::Dropped(reason) => plan.stats.dropped.push((reason, 1)),
        }
    }
    // Electron writes the debt on every vault open with an unmarked store but converts it only
    // at sync start (`crdt-store-epoch.ts:56-73`, `engine.ts:292`), so a vault that never synced
    // (free, signed out, held) keeps a dormant one. Without a record cursor the core's first
    // sync owes every live document itself (`first_sync_store::owe_live_documents`); owing them
    // here would freeze write-back and outside edits until a sync that may never run.
    plan.state.owe_every_body = plan.state.record_cursor.is_some() && unconverted_debt(source)?;
    plan.state
        .journal_merges
        .sort_by(|a, b| a.foreign_id.cmp(&b.foreign_id));
    Ok(plan)
}

/// The `sync_state` table's importer.
pub fn import(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    let plan = plan(ctx.source)?;
    ctx.writer.put_sync_state(&plan.state, ctx.now_ms)?;
    Ok(plan.stats)
}

/// Stage check 5's part: what differs between the staged sync state and the source's, by field.
pub fn mismatches(source: &Connection, writer: &ImportWriter) -> Result<Vec<String>, ImportError> {
    let planned = plan(source)?.state;
    let staged = writer.staged_sync_state()?;
    let differ = [
        ("cursor", planned.record_cursor != staged.record_cursor),
        (
            "cursor repair",
            planned.cursor_skip_repair != staged.cursor_skip_repair,
        ),
        ("pause", planned.paused != staged.paused),
        ("quarantine", planned.quarantined != staged.quarantined),
        ("refused items", planned.refused != staged.refused),
        (
            "body debts",
            planned.owe_every_body && !staged.owe_every_body,
        ),
        (
            "journal day merges",
            planned.journal_merges != staged.journal_merges,
        ),
        ("declined refs", planned.declined != staged.declined),
        (
            "attachment rechecks",
            planned.recheck_attachments && !staged.recheck_attachments,
        ),
    ];
    Ok(differ
        .into_iter()
        .filter(|(_, differs)| *differs)
        .map(|(field, _)| format!("sync_state: the staged {field} differs from the source"))
        .collect())
}

/// Electron reads `Number(lastCursor)`; a value that is no non-negative integer is not carried,
/// so the core reads the feed from the start.
fn last_cursor(plan: &mut SyncStatePlan, value: &str) -> Carried {
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Carried::Dropped("unreadableLastCursor");
    }
    let Ok(cursor) = value.parse::<i64>() else {
        return Carried::Dropped("unreadableLastCursor");
    };
    plan.state.record_cursor = Some(ImportRecordCursor {
        cursor: cursor.to_string(),
        // Electron advanced the cursor under `SYNC_TYPES_HEADER_VALUE`, which is byte for byte
        // the desktop declaration (`protocol/types.rs`).
        declaration: Declaration::desktop().header_value(),
    });
    Carried::Written
}

/// `setPaused` writes `'true'` or `'false'`; `isPaused` is `=== 'true'`.
fn sync_paused(plan: &mut SyncStatePlan, value: &str) -> Carried {
    plan.state.paused = value == "true";
    Carried::Written
}

/// `done` and `pending:<cursor>` carry; anything else Electron reads as not started, which the
/// core does for an absent key.
fn cursor_skip_repair(plan: &mut SyncStatePlan, value: &str) -> Carried {
    let pending = value
        .strip_prefix("pending:")
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    if value != "done" && !pending {
        return Carried::Dropped("unreadableCursorSkipRepair");
    }
    plan.state.cursor_skip_repair = Some(value.to_owned());
    Carried::Written
}

/// `queueKeyChangeRecheck` (`note-attachment-revival.ts:76-95`) reads only `'1'` as owed.
fn attachment_recheck(plan: &mut SyncStatePlan, value: &str) -> Carried {
    if value != "1" {
        return Carried::Dropped("unreadableAttachmentRecheckPending");
    }
    plan.state.recheck_attachments = true;
    Carried::Written
}

/// A case twin value as Electron's `readValue` reads it (`case-twin-bytes.ts:82-95`): empty text
/// holds nothing. Text that does not parse is reported: Electron starts a corrupt value again,
/// but text nested past serde_json's depth limit may still parse there.
fn case_twin_json(value: &str, holds: impl Fn(&Value) -> bool) -> bool {
    !value.is_empty() && serde_json::from_str(value).map_or(true, |parsed: Value| holds(&parsed))
}

/// `readHeld` (`case-twin-bytes.ts:110-113`): the string entries of an array.
fn held_changes(value: &str) -> bool {
    case_twin_json(value, |v| {
        v.as_array()
            .is_some_and(|paths| paths.iter().any(Value::is_string))
    })
}

/// `readLandedHashes` (`case-twin-bytes.ts:232-240`): the string values of an object.
fn landed_hashes(value: &str) -> bool {
    case_twin_json(value, |v| {
        v.as_object()
            .is_some_and(|hashes| hashes.values().any(Value::is_string))
    })
}

/// `readKeptCopies` (`case-twin-bytes.ts:274-290`): the `{sha256, copy}` string pairs of an
/// object.
fn kept_copies(value: &str) -> bool {
    case_twin_json(value, |v| {
        v.as_object().is_some_and(|copies| {
            copies.values().any(|kept| {
                kept.get("sha256").is_some_and(Value::is_string)
                    && kept.get("copy").is_some_and(Value::is_string)
            })
        })
    })
}

/// The marks older builds kept in one object, which `moveLegacyMarks` moves to their own rows
/// (`case-twin-bytes.ts:120-161`): an entry `toMarkedFile` reads, null, `{sha256}` or
/// `{size, mtimeMs}`.
fn legacy_marks(value: &str) -> bool {
    case_twin_json(value, |v| {
        v.as_object().is_some_and(|marks| {
            marks.values().any(|mark| {
                mark.is_null()
                    || mark.get("sha256").is_some_and(Value::is_string)
                    || (mark.get("size").is_some() && mark.get("mtimeMs").is_some())
            })
        })
    })
}

/// Every row holds. A `caseTwinForeignBytes:<noteId>` row is a hold whatever its value: Electron
/// reads a mark it cannot parse as a file held as changed (`toMark`, `case-twin-bytes.ts:164-187`,
/// `holdsCaseTwinForeignBytes` `:342-344`) and clears a hold by deleting its row.
fn any_row(_: &str) -> bool {
    true
}

/// `convertUnmergedDebtMirror` reads only `'1'` as a debt. Whether Electron converted it
/// already is read with the row's time ([`unconverted_debt`]).
fn unmerged_debt(_: &mut SyncStatePlan, value: &str) -> Carried {
    match value {
        "1" => Carried::Written,
        _ => Carried::Dropped("crdtUnmergedDebt"),
    }
}

/// `convertUnmergedDebtMirror` (`crdt-body-debts.ts:465-482`): a `crdtUnmergedDebt = '1'` is
/// converted at engine start unless `crdtBodyDebtMirrorAt` holds the row's `updated_at` as
/// `Date#getTime`. Drizzle's `timestamp` mode stores seconds. A time that is not an integer
/// counts as not converted: an owed body costs one pull.
fn unconverted_debt(source: &Connection) -> Result<bool, ImportError> {
    let row: Option<(Option<i64>, Option<String>)> = source
        .query_row(
            "SELECT CASE WHEN typeof(d.updated_at) = 'integer' THEN d.updated_at END,
                    (SELECT value FROM sync_state WHERE key = 'crdtBodyDebtMirrorAt')
             FROM sync_state d WHERE d.key = 'crdtUnmergedDebt' AND d.value = '1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| source_error(SourceDb::Data, e))?;
    Ok(row.is_some_and(|(at, mirror_at)| {
        let row_at = at
            .and_then(|s| s.checked_mul(1000))
            .map(|ms| ms.to_string());
        row_at.is_none() || row_at != mirror_at
    }))
}

#[cfg(test)]
#[path = "sync_state_tests.rs"]
mod tests;
