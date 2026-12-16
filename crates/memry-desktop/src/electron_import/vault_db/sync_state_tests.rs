use memry_test_kit::{on_small_stack, proptest_config};
use proptest::prelude::*;

use super::*;

#[test]
fn prefixes_need_an_id_and_exact_keys_match_exactly() {
    assert!(classify("packSeeded:").is_none());
    assert!(classify("packSeeded:-0QKFMSbJ-18").is_some());
    assert!(classify("lastCursor").is_some());
    assert!(classify("lastCursor ").is_none());
    assert!(classify("LASTCURSOR").is_none());
    assert!(matches!(
        classify("note-cover:x").unwrap().rule,
        KeyRule::Skip { .. }
    ));
}

/// Every `sync_state` key Electron writes on origin/main (072ec9ad64, 16 Dec 2026), a prefix
/// with an id, paths under `apps/desktop/src/main/`: `SYNC_STATE_KEYS` in
/// `sync/engine/sync-context.ts`, `initialSeedDone` (`sync/initial-seed.ts`), `declinedSyncRefs`
/// (`packages/sync-client/src/declined-refs.ts`), `packSeeded:`
/// (`sync/engine/pack-seeded-docs.ts`), `journalDayMerge:` (`sync/journal-day-merge.ts`),
/// `note-cover:` (`sync/item-handlers/note-cover-sync.ts`), `journalClockEra`
/// (`sync/journal-clock-era.ts`), the case twin keys (`vault/case-twin-bytes.ts`),
/// `binarySyncedHash:` (`sync/binary-synced-hash.ts`), `sync.binaryNoteRecordHeal:`
/// (`sync/item-handlers/binary-note-record.ts`), `sync.reviveHeal:` and `sync.reviveHealTried:`
/// (`sync/revive-heal.ts`), `journal.fields:` (`sync/journal-fields.ts`), `journalReplayTick:`
/// (`vault/missed-journal-ticks.ts`), `bootstrapPending` (`sync/engine/full-sync-runner.ts`),
/// and `bodyRepublishPending` and `attachmentRecheckPending` (`crypto/vault-key-state.ts`).
/// `lastCrdtSweepAt` is retired (#2421), but older builds wrote it. Found by
/// `git grep -nE "setStateValue\(|insert\(syncState\)"` and the `syncState` imports over those
/// two trees; a new writer goes here and in [`SYNC_STATE_KEYS`].
const ELECTRON_KEYS: &[&str] = &[
    "lastCursor",
    "lastSyncAt",
    "syncPaused",
    "initialSeedDone",
    "quarantinedItems",
    "lastManifestCheckAt",
    "lastCrdtSweepAt",
    "crdtUnmergedDebt",
    "crdtBodyDebtMirrorAt",
    "packsAppliedThroughCursor",
    "packSeedSettlePending",
    "cursorSkipRepair",
    "schemaInvalidItems",
    "noteBodyLegacySweep",
    "noteBodyFeedCursor",
    "crdtStoreEpoch",
    "declinedSyncRefs",
    "packSeeded:n-1",
    "journalDayMerge:2026-11-18",
    "note-cover:n-1",
    "journalClockEra",
    "caseTwinHeldChanges",
    "caseTwinLandedHashes",
    "caseTwinKeptCopies",
    "caseTwinForeignBytes",
    "caseTwinForeignBytes:n-1",
    "attachmentUploadRefusals",
    "binarySyncedHash:n-1",
    "sync.binaryNoteRecordHeal:n-1",
    "sync.reviveHeal:n-1",
    "sync.reviveHealTried:n-1",
    "journal.fields:j2026-11-18",
    "journalReplayTick:j2026-11-18",
    "binaryNoteTextBlobs",
    "bootstrapPending",
    "recordPacksApplied",
    "recordPacksUnresolved",
    "bodyRepublishPending",
    "attachmentRecheckPending",
];

/// Plans a source whose `sync_state` holds `rows`, in Electron's table shape.
fn plan_of(rows: &[(&str, &str)]) -> SyncStatePlan {
    let source = Connection::open_in_memory().unwrap();
    source
        .execute_batch(
            "CREATE TABLE sync_state (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL,
                                      updated_at INTEGER)",
        )
        .unwrap();
    for (key, value) in rows {
        source
            .execute(
                "INSERT INTO sync_state (key, value) VALUES (?1, ?2)",
                [key, value],
            )
            .unwrap();
    }
    plan(&source).unwrap()
}

/// Each key Electron writes since the list was last refreshed lands under its own rule, never
/// under `unknownSyncStateKeys`: the bookkeeping under its report name, which the import notice
/// keeps silent, a hold under its omission, and the recheck carried.
#[test]
fn each_key_electron_added_lands_under_its_rule() {
    let keys = [
        (
            "journalClockEra",
            "2026-12-01T00:00:00.000Z",
            Some("journalClockEra"),
        ),
        ("caseTwinHeldChanges", r#"["a.png"]"#, Some("caseTwinHolds")),
        (
            "caseTwinLandedHashes",
            r#"{"a.png":"ab"}"#,
            Some("caseTwinHolds"),
        ),
        (
            "caseTwinKeptCopies",
            r#"{"a.png":{"sha256":"ab","copy":"a 1.png"}}"#,
            Some("caseTwinHolds"),
        ),
        (
            "caseTwinForeignBytes",
            r#"{"n-1":null}"#,
            Some("caseTwinHolds"),
        ),
        (
            "caseTwinForeignBytes:n-1",
            r#"{"sha256":"ab"}"#,
            Some("caseTwinHolds"),
        ),
        (
            "attachmentUploadRefusals",
            r#"{"a.png":{}}"#,
            Some("attachmentUploadRefusals"),
        ),
        ("binarySyncedHash:n-1", "ab", Some("binarySyncedHash:")),
        (
            "sync.binaryNoteRecordHeal:n-1",
            "1",
            Some("sync.binaryNoteRecordHeal:"),
        ),
        ("sync.reviveHeal:n-1", "healthy", Some("sync.reviveHeal:")),
        (
            "sync.reviveHealTried:n-1",
            "1767225600000",
            Some("sync.reviveHealTried:"),
        ),
        (
            "journal.fields:j-1",
            r#"{"tags":[]}"#,
            Some("journalFieldBases"),
        ),
        ("journalReplayTick:j-1", "ab", Some("journalReplayTick:")),
        ("binaryNoteTextBlobs", "[]", Some("binaryNoteTextBlobs")),
        ("bootstrapPending", "1", Some("bootstrapPending")),
        ("recordPacksApplied", "{}", Some("recordPacksApplied")),
        ("recordPacksUnresolved", "[]", Some("recordPacksUnresolved")),
        ("bodyRepublishPending", "1", Some("bodyRepublishPending")),
        ("attachmentRecheckPending", "1", None),
    ];
    let wrong: Vec<(&str, Vec<(&str, u64)>)> = keys
        .into_iter()
        .filter_map(|(key, value, dropped)| {
            let plan = plan_of(&[(key, value)]);
            let expected = dropped.map_or(Vec::new(), |reason| vec![(reason, 1)]);
            let right = plan.stats.dropped == expected
                && plan.stats.written == u64::from(dropped.is_none())
                && plan.state.recheck_attachments == dropped.is_none();
            (!right).then_some((key, plan.stats.dropped))
        })
        .collect();
    assert_eq!(wrong, Vec::new());
}

/// A case twin value Electron reads as holding nothing is bookkeeping; a mark row is a hold
/// whatever its value, and text that does not parse is reported.
#[test]
fn a_case_twin_value_is_a_hold_only_when_electron_reads_one() {
    let empty = [
        ("caseTwinHeldChanges", ""),
        ("caseTwinHeldChanges", "[]"),
        ("caseTwinHeldChanges", "[1,null]"),
        ("caseTwinHeldChanges", r#"{"a":"b"}"#),
        ("caseTwinLandedHashes", "{}"),
        ("caseTwinLandedHashes", r#"{"a.png":1}"#),
        ("caseTwinLandedHashes", r#"["ab"]"#),
        ("caseTwinKeptCopies", "{}"),
        ("caseTwinKeptCopies", r#"{"a.png":"ab"}"#),
        ("caseTwinKeptCopies", r#"{"a.png":{"sha256":"ab"}}"#),
        ("caseTwinForeignBytes", ""),
        ("caseTwinForeignBytes", "{}"),
        ("caseTwinForeignBytes", "[null]"),
        ("caseTwinForeignBytes", r#"{"n-1":5}"#),
        ("caseTwinForeignBytes", r#"{"n-1":{"size":1}}"#),
    ];
    for (key, value) in empty {
        let plan = plan_of(&[(key, value)]);
        assert_eq!(plan.stats.dropped, vec![(key, 1)], "{key} {value:?}");
    }
    let held = [
        ("caseTwinHeldChanges", "["),
        ("caseTwinHeldChanges", r#"[1,"a.png"]"#),
        (
            "caseTwinKeptCopies",
            r#"{"a.png":{"sha256":"ab","copy":"a 1.png","x":1}}"#,
        ),
        ("caseTwinForeignBytes", r#"{"n-1":{"size":1,"mtimeMs":2}}"#),
        ("caseTwinForeignBytes", r#"{"n-1":{"sha256":"ab"}}"#),
        ("caseTwinForeignBytes:n-1", ""),
        ("caseTwinForeignBytes:n-1", "null"),
        ("caseTwinForeignBytes:n-1", "{"),
    ];
    for (key, value) in held {
        let plan = plan_of(&[(key, value)]);
        assert_eq!(
            plan.stats.dropped,
            vec![("caseTwinHolds", 1)],
            "{key} {value:?}"
        );
    }
}

/// A value over the cap is reported unparsed: whitespace around an empty list would read as
/// no hold if it were parsed.
#[test]
fn a_case_twin_value_over_the_cap_is_a_hold_unparsed() {
    let padded = format!("[]{}", " ".repeat(MAX_VALUE_BYTES));
    let plan = plan_of(&[("caseTwinHeldChanges", padded.as_str())]);
    assert_eq!(plan.stats.dropped, vec![("caseTwinHolds", 1)]);
}

/// The import notice stays silent on a `Skip` rule's report name, so an omission's report must
/// be none of them.
#[test]
fn no_omission_reports_under_a_skip_report_name() {
    for omission in omissions() {
        assert!(
            SYNC_STATE_KEYS
                .iter()
                .all(|rule| rule.report_name() != omission.report),
            "{}",
            omission.report
        );
    }
}

#[test]
fn only_a_one_marks_the_attachment_recheck() {
    for value in ["0", "", "true"] {
        let plan = plan_of(&[("attachmentRecheckPending", value)]);
        assert_eq!(
            plan.stats.dropped,
            vec![("unreadableAttachmentRecheckPending", 1)]
        );
        assert!(!plan.state.recheck_attachments);
    }
}

#[test]
fn the_rules_are_exactly_electrons_keys() {
    for key in ELECTRON_KEYS {
        assert!(classify(key).is_some(), "{key} has no rule");
    }
    for rule in SYNC_STATE_KEYS {
        assert!(
            ELECTRON_KEYS.iter().any(|key| rule.matches(key)),
            "{} matches no Electron key",
            rule.report_name()
        );
    }
}

#[test]
fn no_key_matches_two_rules() {
    for rule in SYNC_STATE_KEYS {
        let sample = match rule.key {
            KeyMatch::Exact(key) => key.to_owned(),
            KeyMatch::Prefix(prefix) => format!("{prefix}id"),
        };
        let hits = SYNC_STATE_KEYS
            .iter()
            .filter(|r| r.matches(&sample))
            .count();
        assert_eq!(hits, 1, "{sample}");
    }
}

fn omissions() -> Vec<Omission> {
    SYNC_STATE_KEYS
        .iter()
        .filter_map(|key| match key.rule {
            KeyRule::Skip { omission, .. } => omission,
            KeyRule::Convert { .. } => None,
        })
        .collect()
}

fn handlers() -> Vec<KeyFn> {
    SYNC_STATE_KEYS
        .iter()
        .filter_map(|key| match key.rule {
            KeyRule::Convert { handler, .. } => Some(handler),
            _ => None,
        })
        .collect()
}

/// serde_json's recursion limit (128) bounds the depth: a ledger nested far deeper is
/// unreadable, on a thread with a 2 MiB stack.
#[test]
fn a_deeply_nested_ledger_is_unreadable_not_a_stack_overflow() {
    on_small_stack(|| {
        let deep = format!("{}{}", "[".repeat(100_000), "]".repeat(100_000));
        let nested = format!(r#"{{"entries":{deep}}}"#);
        for value in [deep.as_str(), nested.as_str()] {
            let mut plan = SyncStatePlan::default();
            assert!(matches!(
                quarantined_items(&mut plan, value),
                Carried::Dropped(_)
            ));
            assert!(matches!(
                schema_invalid_items(&mut plan, value),
                Carried::Dropped(_)
            ));
            assert!(matches!(
                declined_sync_refs(&mut plan, value),
                Carried::Dropped(_)
            ));
            for omission in omissions() {
                assert!((omission.holds)(value), "{}", omission.report);
            }
        }
        let merge = format!(r#"{{"foreignId":"f","date":"2026-01-05","clock":{deep}}}"#);
        let mut plan = SyncStatePlan::default();
        assert_eq!(
            journal_day_merge(&mut plan, &merge),
            Carried::Dropped("unreadableJournalDayMerges")
        );
        assert!(plan.state.journal_merges.is_empty());
        let entry = format!(r#"{{"k":{deep}}}"#);
        let mut plan = SyncStatePlan::default();
        assert_eq!(
            schema_invalid_items(&mut plan, &entry),
            Carried::Dropped("unreadableSchemaInvalidState")
        );
    });
}

/// One ledger entry is one row: the work grows with the entries and nothing else.
#[test]
fn a_ledger_of_n_entries_plans_n_rows() {
    let entries: Vec<String> = (0..2_000)
        .map(|n| {
            format!(
                r#""t:{n}":{{"id":"{n}","type":"t","kind":"payload","lastRefusedByVersion":"1","failedAt":{n}}}"#
            )
        })
        .collect();
    let mut plan = SyncStatePlan::default();
    let value = format!("{{{}}}", entries.join(","));
    assert_eq!(schema_invalid_items(&mut plan, &value), Carried::Written);
    assert_eq!(plan.state.refused.len(), 2_000);
}

#[test]
fn cursors_carry_only_what_electron_reads_as_an_integer() {
    for (value, carried) in [
        ("4200", Some("4200")),
        ("0", Some("0")),
        ("007", Some("7")),
        ("", None),
        ("-1", None),
        ("1e3", None),
        ("99999999999999999999", None),
    ] {
        let mut plan = SyncStatePlan::default();
        last_cursor(&mut plan, value);
        assert_eq!(
            plan.state.record_cursor.as_ref().map(|c| c.cursor.as_str()),
            carried,
            "{value:?}"
        );
    }
}

proptest! {
    #![proptest_config(proptest_config(256))]

    /// Any value: no handler panics, and planning it twice gives the same state, which is what
    /// stage check 5 relies on.
    #[test]
    fn any_value_plans_the_same_twice(value in ".{0,64}|\\{.{0,64}\\}|\\[.{0,64}\\]") {
        for handler in handlers() {
            let mut first = SyncStatePlan::default();
            let mut second = SyncStatePlan::default();
            let a = handler(&mut first, &value);
            let b = handler(&mut second, &value);
            prop_assert_eq!(a, b);
            prop_assert_eq!(&first.state, &second.state);
        }
        for omission in omissions() {
            prop_assert_eq!((omission.holds)(&value), (omission.holds)(&value));
        }
    }
}
