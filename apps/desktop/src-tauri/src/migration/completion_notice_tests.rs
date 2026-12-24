use std::path::Path;

use memry_desktop::electron_import::orchestrator::marker::{MARKER_VERSION, Marker, MarkerVault};
use memry_desktop::electron_import::report::{REPORT_FILE, VaultStatus};
use serde_json::{Value, json};

use super::completion::{self, Completion};

pub(super) fn write_marker(dir: &Path, vaults: &[(&str, VaultStatus)]) {
    Marker {
        version: MARKER_VERSION,
        completed_at: 1,
        electron_profile: "/electron-profile".to_owned(),
        vaults: vaults
            .iter()
            .map(|(path, status)| MarkerVault {
                path: (*path).to_owned(),
                vault_uuid: None,
                status: *status,
                reason: None,
                store: None,
                source_fingerprint: None,
                noticed_fingerprint: None,
                shared_with: Vec::new(),
                extra: Default::default(),
            })
            .collect(),
        legacy_store_read_by: None,
        extra: Default::default(),
    }
    .write(dir)
    .unwrap();
}

fn message(dir: &Path, report: &Value) -> Completion {
    let path = dir.join(REPORT_FILE);
    std::fs::write(&path, report.to_string()).unwrap();
    completion::message("en", &path, Path::new("/electron-profile"))
}

#[test]
fn rebuilt_vectors_and_session_bookkeeping_are_not_metadata_omissions() {
    let dir = tempfile::tempdir().unwrap();
    write_marker(dir.path(), &[("/vaults/Home", VaultStatus::Imported)]);
    for drops in [
        json!({"vectorsOfAnotherWidth": 2}),
        json!({"lastManifestCheckAt": 1}),
        json!({"settingsSessionStatus": 1}),
    ] {
        let mut report = json!({"version": 1, "vaults": [{
            "path": "/vaults/Home", "status": "imported", "stage": {"dropped": drops}
        }]});
        assert!(!message(dir.path(), &report).show_report, "{drops}");
        report["vaults"][0]["stage"]["dropped"]["unknownFieldsWithoutRecord"] = json!(1);
        assert!(
            message(dir.path(), &report)
                .body
                .contains("wasn't imported:\nMetadata")
        );
    }
}

#[test]
fn importer_bookkeeping_is_not_reported_as_lost_metadata() {
    use memry_desktop::electron_import::vault_db::sync_state;
    use rusqlite::Connection;

    let source = Connection::open_in_memory().unwrap();
    source
        .execute_batch(
            "CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);
             INSERT INTO sync_state VALUES
                ('lastSyncAt', '1740000000000', 1740000000),
                ('initialSeedDone', 'true', 1740000000),
                ('crdtUnmergedDebt', '0', 1740000000),
                ('packSeeded:proof-note', '1', 1740000000),
                ('note-cover:proof-note', 'present', 1740000000);",
        )
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    write_marker(dir.path(), &[("/vaults/Home", VaultStatus::Imported)]);
    let completion = || {
        let drops = sync_state::plan(&source)
            .unwrap()
            .stats
            .dropped
            .into_iter()
            .collect::<std::collections::BTreeMap<_, _>>();
        assert!(drops.contains_key("packSeeded:") && drops.contains_key("note-cover:"));
        message(
            dir.path(),
            &json!({"version": 1, "vaults": [{
                "path": "/vaults/Home", "status": "imported", "stage": {"dropped": drops}
            }]}),
        )
    };
    let clean = completion();
    assert!(!clean.show_report, "{}", clean.body);
    for (key, value) in [("packSeeded:", "1"), ("lastCursor", "not-a-cursor")] {
        source
            .execute(
                "INSERT INTO sync_state VALUES (?1, ?2, 1740000000)",
                [key, value],
            )
            .unwrap();
        assert!(completion().body.contains("wasn't imported:\nMetadata"));
        source
            .execute("DELETE FROM sync_state WHERE key = ?1", [key])
            .unwrap();
    }
}

#[test]
fn retry_only_summarizes_vaults_in_the_completed_plan() {
    let dir = tempfile::tempdir().unwrap();
    write_marker(dir.path(), &[("/vaults/Home", VaultStatus::Imported)]);
    let mut report = json!({"version": 1, "vaults": [
        {"path": "/vaults/Removed", "status": "staged", "stage": {
            "notices": {"canvasesOverSyncCap": 1}
        }},
        {"path": "/vaults/Home", "status": "imported", "stage": {"dropped": {}}}
    ]});
    assert!(!message(dir.path(), &report).show_report);
    // A failed install can also leave earlier vaults committed but outside the retry plan.
    report["vaults"][0]["status"] = json!("imported");
    report["vaults"][1]["stage"]["dropped"]["unknownFieldsWithoutRecord"] = json!(1);
    let completion = message(dir.path(), &report);
    assert!(completion.body.contains("wasn't imported:\nMetadata"));
    assert!(!completion.body.contains("too large to sync"));
}

#[test]
fn a_skipped_packaged_local_storage_entry_names_settings_even_without_a_vault() {
    let dir = tempfile::tempdir().unwrap();
    write_marker(dir.path(), &[]);
    let mut report = json!({"version": 1, "appState": {
        "localStorage": {"entries": 5, "skipped": 1, "tornFiles": 0, "alreadyApplied": false}
    }});
    let completion = message(dir.path(), &report);
    assert!(completion.show_report);
    assert!(completion.body.contains("wasn't imported:\nSettings"));
    report["appState"]["localStorage"]["skipped"] = json!(0);
    assert!(!message(dir.path(), &report).show_report);
}

#[test]
fn post_m11_bookkeeping_is_silent_while_active_case_twin_holds_warn_metadata() {
    use memry_desktop::electron_import::report::{VaultSection, VerificationReport};
    use memry_desktop::electron_import::vault_db::sync_state;
    use rusqlite::Connection;

    let source = Connection::open_in_memory().unwrap();
    source
        .execute_batch(
            "CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);
             INSERT INTO sync_state VALUES
                ('journalClockEra', '2026-12-01T00:00:00.000Z', 1736071200),
                ('caseTwinLandedHashes', '{}', 1736071200),
                ('caseTwinHeldChanges', '[]', 1736071200),
                ('crdtUnmergedDebt', '0', 1736071200),
                ('attachmentRecheckPending', '1', 1736071200);",
        )
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    write_marker(dir.path(), &[("/vaults/Home", VaultStatus::Imported)]);
    let classify = || {
        let drops: std::collections::BTreeMap<_, _> = sync_state::plan(&source)
            .unwrap()
            .stats
            .dropped
            .into_iter()
            .collect();
        let mut vault = VaultSection::new("/vaults/Home", VaultStatus::Imported);
        vault.stage = Some(json!({ "dropped": drops }));
        let report = VerificationReport {
            vaults: vec![vault],
            ..VerificationReport::default()
        };
        let path = dir.path().join(REPORT_FILE);
        std::fs::write(&path, serde_json::to_vec_pretty(&report).unwrap()).unwrap();
        (
            drops,
            completion::message("en", &path, Path::new("/electron-profile")),
        )
    };

    let (clean_drops, clean) = classify();
    assert_eq!(clean_drops.get("journalClockEra"), Some(&1));
    assert_eq!(clean_drops.get("caseTwinLandedHashes"), Some(&1));
    assert_eq!(clean_drops.get("caseTwinHeldChanges"), Some(&1));
    assert_eq!(clean_drops.get("crdtUnmergedDebt"), Some(&1));
    assert!(!clean_drops.contains_key("caseTwinHolds"));
    assert!(!clean.show_report, "{}", clean.body);

    source
        .execute(
            "UPDATE sync_state SET value = ?1 WHERE key = 'caseTwinHeldChanges'",
            [r#"["notes/Getting Started.md"]"#],
        )
        .unwrap();
    let (partial_drops, partial) = classify();
    assert_eq!(partial_drops.get("caseTwinHolds"), Some(&1));
    assert!(partial.show_report, "{}", partial.body);
    assert!(
        partial.body.contains("wasn't imported:\nMetadata"),
        "{}",
        partial.body
    );
}
