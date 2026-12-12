//! Stage 36b4: Electron's `settings` table. The synced part becomes the core `settings`
//! record with its per-path clocks, the key verifier, account binding and tag keys go to `meta`,
//! and every other row stays device-local in `local_settings`.

use memry_core::storage::import::DATA_FILE;
use memry_desktop::electron_import::ImportError;
use memry_desktop::electron_import::vault_db::stage_vault_import;
use rusqlite::Connection;
use rusqlite::types::Value;

use super::{Vault, electron_db, import, staged};

const MODIFIED: &str = "2026-01-03T03:04:05.123Z";
const MODIFIED_MS: i64 = 1_767_409_445_123;

pub(super) fn seed(conn: &Connection, key: &str, value: &str) {
    electron_db::seed(
        conn,
        "settings",
        &[
            ("key", Value::Text(key.into())),
            ("value", Value::Text(value.into())),
            ("modified_at", Value::Text(MODIFIED.into())),
        ],
    );
}

fn installed(vault: &Vault) -> Connection {
    Connection::open(vault.core().join(DATA_FILE)).unwrap()
}

#[test]
fn settings_rows_reach_their_owners() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    seed(
        &conn,
        "synced_settings",
        r#"{"general":{"theme":"dark"},"experimental":{"x":1}}"#,
    );
    seed(
        &conn,
        "synced_settings_clocks",
        r#"{"general.theme":{"dev":2}}"#,
    );
    seed(&conn, "vault.crypto.verifier.v1", "verifier-text");
    seed(
        &conn,
        "sync.account-binding.v1",
        r#"{"userId":"u-1","mode":"bound"}"#,
    );
    seed(&conn, "general", r#"{"theme":"light"}"#);
    seed(&conn, "editor", "{}");
    seed(&conn, "lastSyncAt", "1767000000000");
    let ai = r#"{"enabled":true,"provider":"openai","model":"m","apiKey":"sk-1","baseUrl":""}"#;
    seed(&conn, "ai-inline", ai);
    seed(&conn, "journal.defaultTemplate", "daily");
    seed(&conn, "someFutureKey", "[1]");
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    let table = &report.tables["data.db/settings"];
    assert_eq!(
        (table.source_count, table.dropped, table.target_count),
        (10, 1, 9)
    );
    assert_eq!(report.dropped.get("settingsSessionStatus"), Some(&1));
    assert_eq!(report.notices.get("unknownSettingsKeys"), Some(&1));

    let core = installed(&vault);
    let payload: String = core
        .query_row(
            "SELECT payload FROM sync_items WHERE item_type = 'settings' AND item_id = 'synced_settings'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        payload,
        r#"{"settings":{"general":{"theme":"dark"},"experimental":{"x":1},"journal":{"defaultTemplate":"daily"}},"fieldClocks":{"general.theme":{"dev":2}}}"#
    );
    let clock: String = core
        .query_row(
            "SELECT clock FROM settings_field_clocks WHERE path = 'general.theme'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(clock, r#"{"dev":2}"#);

    let meta = |key: &str| -> String {
        core.query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .unwrap()
    };
    assert_eq!(meta("vault.crypto.verifier.v1"), "verifier-text");
    assert_eq!(
        meta("sync.account-binding.v1"),
        r#"{"userId":"u-1","mode":"bound"}"#
    );

    let mut stmt = core
        .prepare("SELECT key, value, updated_at FROM local_settings ORDER BY key")
        .unwrap();
    let local: Vec<(String, String, i64)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(
        local,
        vec![
            ("ai-inline".to_owned(), ai.to_owned(), MODIFIED_MS),
            ("editor".to_owned(), "{}".to_owned(), MODIFIED_MS),
            (
                "general".to_owned(),
                r#"{"theme":"light"}"#.to_owned(),
                MODIFIED_MS
            ),
            ("someFutureKey".to_owned(), "[1]".to_owned(), MODIFIED_MS),
        ]
    );
}

fn local_rows(conn: &Connection) -> Vec<(String, String, i64)> {
    let mut stmt = conn
        .prepare("SELECT key, value, updated_at FROM local_settings ORDER BY key")
        .unwrap();
    stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// Electron's flat `journal.show*`/`allYearsView`, `tabs.*` and `noteEditor.toolbarMode` rows
/// become one `local_settings` row per core group, values as Electron's reader reads them
/// (`readScalarGroup`), each source row counted written; every other row stays as it was
/// (the template key goes to the synced record, `journal_templates.rs`), a row under a group's
/// own name is dropped as Electron's reader never reads it, and a second run stages the same
/// rows.
#[test]
fn flat_group_keys_become_one_group_row_each_and_a_rerun_stages_the_same() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    for (key, value) in [
        ("journal.showSchedule", "false"),
        ("journal.showTasks", "anything"),
        ("journal.showAIConnections", "true"),
        ("journal.showOnThisDay", "false"),
        ("journal.showStatsFooter", "true"),
        ("journal.allYearsView", "TRUE"),
        ("journal.defaultTemplate", "daily"),
        ("tabs.restoreSessionOnStart", "true"),
        ("tabs.tabCloseButton", "sometimes"),
        ("noteEditor.toolbarMode", "sticky"),
        ("theme", "dark"),
        ("tabs", r#"{"x":1,"tabCloseButton":"active"}"#),
        ("journal", r#"{"showSchedule":true}"#),
        ("noteEditor", "not json"),
    ] {
        seed(&conn, key, value);
    }
    drop(conn);

    let run = staged(stage_vault_import(vault.input()).unwrap());
    let first = local_rows(&Connection::open(vault.staging().join(DATA_FILE)).unwrap());
    drop(run);
    let report = import(&vault);
    let table = &report.tables["data.db/settings"];
    assert_eq!(
        (table.source_count, table.dropped, table.target_count),
        (14, 3, 11)
    );
    assert_eq!(report.dropped.get("unreadSettingsGroupRows"), Some(&3));
    assert_eq!(report.notices.get("unknownSettingsKeys"), None);

    let rows = local_rows(&installed(&vault));
    assert_eq!(rows, first);
    let value = |key: &str| -> serde_json::Value {
        let (_, text, at) = rows.iter().find(|(k, _, _)| k == key).unwrap();
        assert_eq!(*at, MODIFIED_MS, "{key}");
        serde_json::from_str(text).unwrap()
    };
    assert_eq!(
        rows.iter().map(|(k, _, _)| k.as_str()).collect::<Vec<_>>(),
        ["journal", "noteEditor", "tabs", "theme"]
    );
    assert_eq!(
        value("journal"),
        serde_json::json!({
            "showSchedule": false,
            "showTasks": true,
            "showAIConnections": true,
            "showOnThisDay": false,
            "showStatsFooter": true,
            "allYearsView": false
        })
    );
    assert_eq!(
        value("tabs"),
        serde_json::json!({"restoreSessionOnStart": true, "tabCloseButton": "sometimes"})
    );
    assert_eq!(
        value("noteEditor"),
        serde_json::json!({"toolbarMode": "sticky"})
    );
    assert!(rows.contains(&("theme".into(), "dark".into(), MODIFIED_MS)));
}

#[test]
fn unreadable_synced_settings_read_as_empty_as_electron_reads_them() {
    let vault = Vault::new();
    seed(&vault.data_conn(), "synced_settings", "{not json");
    let report = import(&vault);
    assert_eq!(report.notices.get("unreadableSyncedSettings"), Some(&1));
    let payload: String = installed(&vault)
        .query_row(
            "SELECT payload FROM sync_items WHERE item_type = 'settings'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(payload, r#"{"settings":{},"fieldClocks":{}}"#);
}

/// The nine `readwise.*` rows of `sync-state.ts` become `readwise_run_state` rows under the key
/// without its prefix, text unchanged, and never `local_settings` rows; the `readwise` options
/// row stays local.
#[test]
fn readwise_run_state_rows_land_in_readwise_run_state_with_their_text() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    let run_state = [
        ("cursor", "2026-01-02T03:04:04.000Z"),
        ("errorToastShown", "true"),
        ("fullPass", "true"),
        ("highlightIndex", "ready"),
        ("journalPending", r#"{"2026-01-02":{"7":2}}"#),
        ("lastFullRead", "2026-01-01T00:00:00.000Z"),
        (
            "lastRun",
            r#"{"at":"2026-01-02T03:04:05.000Z","needsAttention":false}"#,
        ),
        ("readerCursor", "2026-01-02T01:00:00.000Z"),
        (
            "retryList",
            r#"[{"readwiseBookId":9,"reason":"http 500","attempts":1}]"#,
        ),
    ];
    for (key, value) in run_state {
        seed(&conn, &format!("readwise.{key}"), value);
    }
    seed(&conn, "readwise", r#"{"enabled":true}"#);
    drop(conn);

    let report = import(&vault);
    assert!(report.dropped.is_empty(), "{:?}", report.dropped);
    assert_eq!(report.tables["data.db/settings"].target_count, 10);
    let core = installed(&vault);
    let rows: Vec<(String, String, i64)> = core
        .prepare("SELECT key, value, modified_at FROM readwise_run_state ORDER BY key")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let expected: Vec<(String, String, i64)> = run_state
        .iter()
        .map(|(key, value)| ((*key).into(), (*value).into(), MODIFIED_MS))
        .collect();
    assert_eq!(rows, expected);
    let local: Vec<String> = core
        .prepare("SELECT key FROM local_settings WHERE key LIKE 'readwise%'")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(local, ["readwise"]);
}

/// Electron's tag rename cut off mid-run: the core's job needs a plan this import cannot derive,
/// so the vault is refused until Electron has finished it.
#[test]
fn an_unfinished_tag_rename_is_not_ready_before_anything_is_written() {
    let vault = Vault::new();
    seed(
        &vault.data_conn(),
        "tags.renameJob",
        r#"{"from":"a","to":"b","runId":"r1"}"#,
    );
    let Err(error) = stage_vault_import(vault.input()) else {
        panic!("the import was not refused");
    };
    assert!(
        matches!(
            &error,
            ImportError::NotReady {
                area: "tag rename that has not finished",
                detail,
            } if detail.contains("tags.renameJob")
        ),
        "{error:?}"
    );
    assert!(!vault.staging().exists());
}

/// #7489: Electron syncs a vault under its `vault_metadata` uuid and keeps no other server vault
/// id, so a sync binding imports with the core's server vault bound to that uuid. A local or
/// unreadable binding, or a vault with no uuid, binds none: the first open decides it.
#[test]
fn a_sync_binding_binds_the_server_vault_electron_synced_with() {
    const UUID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
    let cases = [
        (r#"{"userId":"u-1","mode":"sync"}"#, true, Some(UUID)),
        (r#"{"userId":"u-1","mode":"local"}"#, true, None),
        (r#"{"userId":"","mode":"sync"}"#, true, None),
        (r#"{"userId":"u-1","mode":"sync"}"#, false, None),
    ];
    for (binding, singleton, want) in cases {
        let vault = Vault::new();
        let conn = vault.data_conn();
        seed(&conn, "sync.account-binding.v1", binding);
        if singleton {
            electron_db::seed(
                &conn,
                "vault_metadata",
                &[
                    ("id", Value::Text("singleton".into())),
                    ("vault_uuid", Value::Text(UUID.into())),
                ],
            );
        }
        drop(conn);

        let mut input = vault.input();
        input.vault_id = UUID.into();
        staged(stage_vault_import(input).unwrap())
            .install()
            .unwrap();
        let bound: Option<String> = installed(&vault)
            .query_row(
                "SELECT value FROM meta WHERE key = 'sync.server_vault_id'",
                [],
                |row| row.get(0),
            )
            .ok();
        assert_eq!(bound.as_deref(), want, "{binding}, singleton {singleton}");
    }
}
