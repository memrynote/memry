//! Electron's journal template settings. Electron's reader (`getJournalSettings`,
//! `ipc/settings-handlers.ts:463-466`) reads them from the flat `journal.defaultTemplate` and
//! `journal.weekdayTemplates` rows alone, and copies a write into the synced record only while
//! the sync runtime is up (`sync/local-mutations.ts:952`). The core reads them from the synced
//! record alone, so the import puts what Electron's reader returned there.

use memry_core::domain::journal_ops::seed::resolve_template_for;
use memry_core::domain::journal_ops::settings::{JournalTemplateSettingsView, journal_settings};
use memry_core::storage::import::DATA_FILE;
use memry_desktop::electron_import::vault_db::stage_vault_import;
use rusqlite::{Connection, OptionalExtension};

use super::settings::seed;
use super::{Vault, import, staged};

fn view(default: Option<&str>, days: &[(usize, &str)]) -> JournalTemplateSettingsView {
    let mut weekday_templates: [Option<String>; 7] = Default::default();
    for &(day, id) in days {
        weekday_templates[day] = Some(id.to_owned());
    }
    JournalTemplateSettingsView {
        default_template: default.map(str::to_owned),
        weekday_templates,
    }
}

fn payload(conn: &Connection) -> Option<serde_json::Value> {
    conn.query_row(
        "SELECT payload FROM sync_items WHERE item_type = 'settings' AND item_id = 'synced_settings'",
        [],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .unwrap()
    .map(|text| serde_json::from_str(&text).unwrap())
}

fn local_keys(conn: &Connection) -> Vec<String> {
    let mut stmt = conn
        .prepare("SELECT key FROM local_settings ORDER BY key")
        .unwrap();
    stmt.query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// A user who never signed in has the two rows and no synced record: the record is created
/// with the values and no clocks, and a template id the import does not hold is kept, so the
/// day seeds once the template arrives, as Electron's `use-journal-entry.ts:247` retries.
#[test]
fn a_never_signed_in_users_own_rows_reach_the_core_reader() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    seed(&conn, "journal.defaultTemplate", "daily");
    seed(
        &conn,
        "journal.weekdayTemplates",
        r#"{"1":"tpl-mon","3":null,"9":"junk","5":7}"#,
    );
    drop(conn);

    let report = import(&vault);
    let table = &report.tables["data.db/settings"];
    assert_eq!((table.source_count, table.target_count), (2, 2));

    let core = Connection::open(vault.core().join(DATA_FILE)).unwrap();
    assert_eq!(
        journal_settings(&core).unwrap(),
        view(Some("daily"), &[(1, "tpl-mon")])
    );
    // 2026-01-05 is a Monday; 2026-01-07 a Wednesday, whose cleared day falls back.
    assert_eq!(
        resolve_template_for(&core, "2026-01-05")
            .unwrap()
            .as_deref(),
        Some("tpl-mon")
    );
    assert_eq!(
        resolve_template_for(&core, "2026-01-07")
            .unwrap()
            .as_deref(),
        Some("daily")
    );
    assert_eq!(
        payload(&core).unwrap(),
        serde_json::json!({
            "settings": {"journal": {
                "defaultTemplate": "daily",
                "weekdayTemplates": {"1": "tpl-mon", "3": null}
            }},
            "fieldClocks": {}
        })
    );
    assert!(local_keys(&core).is_empty(), "{:?}", local_keys(&core));
}

/// A signed-in user's rows and synced copy agree: the record is Electron's, byte for byte.
#[test]
fn a_signed_in_users_synced_copy_is_kept_as_electron_wrote_it() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    let settings = r#"{"general":{"theme":"dark"},"journal":{"defaultTemplate":"daily","weekdayTemplates":{"1":"tpl-mon","x":"kept"}}}"#;
    let clocks = r#"{"journal.defaultTemplate":{"dev":1},"journal.weekdayTemplates.1":{"dev":2}}"#;
    seed(&conn, "synced_settings", settings);
    seed(&conn, "synced_settings_clocks", clocks);
    seed(&conn, "journal.defaultTemplate", "daily");
    seed(&conn, "journal.weekdayTemplates", r#"{"1":"tpl-mon"}"#);
    drop(conn);

    import(&vault);
    let core = Connection::open(vault.core().join(DATA_FILE)).unwrap();
    let text: String = core
        .query_row(
            "SELECT payload FROM sync_items WHERE item_type = 'settings'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        text,
        format!(r#"{{"settings":{settings},"fieldClocks":{clocks}}}"#)
    );
    assert_eq!(
        journal_settings(&core).unwrap(),
        view(Some("daily"), &[(1, "tpl-mon")])
    );
}

/// The template paths whose value differs between Electron's synced copy and the imported
/// record must be unclocked in the record: a changed value under an unchanged clock leaves this
/// device and the server with two values under one clock (#2287).
fn assert_changed_paths_unclocked(electron: &serde_json::Value, stored: &serde_json::Value) {
    let clocks = stored["fieldClocks"].as_object().unwrap();
    let paths = ["/defaultTemplate".to_owned()]
        .into_iter()
        .chain((0..7).map(|day| format!("/weekdayTemplates/{day}")));
    for path in paths {
        let before = electron.pointer(&format!("/journal{path}"));
        let after = stored["settings"].pointer(&format!("/journal{path}"));
        let key = format!("journal{}", path.replace('/', "."));
        if before != after {
            assert!(!clocks.contains_key(&key), "{key} changed under its clock");
        }
    }
}

/// Set while signed in, changed while signed out: a path the synced record clocks keeps the
/// record's value and clock (what Electron's next pull writes back to its rows), an unclocked
/// path takes the rows, a day the rows lack falls back as it did in Electron, and a second run
/// stages the same record.
#[test]
fn a_clocked_path_keeps_the_records_value_and_an_unclocked_one_takes_the_rows() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    let electron = serde_json::json!({
        "general": {"theme": "dark"},
        "journal": {
            "defaultTemplate": "old",
            "weekdayTemplates": {"2": "tpl-tue", "4": "tpl-thu", "6": "tpl-sat"},
            "showTasks": false
        }
    });
    seed(&conn, "synced_settings", &electron.to_string());
    let clocks = serde_json::json!({
        "journal.defaultTemplate": {"dev": 1},
        "journal.weekdayTemplates.2": {"dev": 1},
        "journal.weekdayTemplates.4": {"dev": 1}
    });
    seed(&conn, "synced_settings_clocks", &clocks.to_string());
    seed(&conn, "journal.defaultTemplate", "new");
    seed(
        &conn,
        "journal.weekdayTemplates",
        r#"{"2":null,"5":"tpl-fri"}"#,
    );
    drop(conn);

    let run = staged(stage_vault_import(vault.input()).unwrap());
    let first = payload(&Connection::open(vault.staging().join(DATA_FILE)).unwrap());
    drop(run);
    import(&vault);
    let core = Connection::open(vault.core().join(DATA_FILE)).unwrap();
    let stored = payload(&core).unwrap();
    assert_eq!(Some(&stored), first.as_ref());
    assert_eq!(
        journal_settings(&core).unwrap(),
        view(
            Some("old"),
            &[(2, "tpl-tue"), (4, "tpl-thu"), (5, "tpl-fri")]
        )
    );
    assert_eq!(
        stored,
        serde_json::json!({
            "settings": {
                "general": {"theme": "dark"},
                "journal": {
                    "defaultTemplate": "old",
                    "weekdayTemplates": {"2": "tpl-tue", "4": "tpl-thu", "5": "tpl-fri", "6": null},
                    "showTasks": false
                }
            },
            "fieldClocks": clocks
        })
    );
    assert_changed_paths_unclocked(&electron, &stored);
}

/// A weekday row that will not parse reads as no weekday templates (`parseWeekdayTemplateMap`,
/// `settings/journal-template-keys.ts:38-66`) and a missing default row reads `null`
/// (`getSetting`). The record clocks the default, so it keeps it; a clock on the whole weekday
/// map covers each day, so the synced day stays too.
#[test]
fn a_malformed_weekday_row_and_a_missing_default_row_leave_clocked_paths_alone() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    let electron = serde_json::json!({"journal": {"defaultTemplate": "daily", "weekdayTemplates": {"1": "tpl-mon"}}});
    seed(&conn, "synced_settings", &electron.to_string());
    let clocks = serde_json::json!({
        "journal.defaultTemplate": {"dev": 1},
        "journal.weekdayTemplates": {"dev": 1}
    });
    seed(&conn, "synced_settings_clocks", &clocks.to_string());
    seed(&conn, "journal.weekdayTemplates", "{not json");
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.notices.get("unreadableWeekdayTemplates"), Some(&1));
    let core = Connection::open(vault.core().join(DATA_FILE)).unwrap();
    assert_eq!(
        journal_settings(&core).unwrap(),
        view(Some("daily"), &[(1, "tpl-mon")])
    );
    let stored = payload(&core).unwrap();
    assert_eq!(
        stored,
        serde_json::json!({"settings": electron, "fieldClocks": clocks})
    );
    assert_changed_paths_unclocked(&electron, &stored);
}

/// The same rows against an unclocked synced copy: the missing default row clears the synced
/// default and the synced day the rows lack falls back.
#[test]
fn a_malformed_weekday_row_and_a_missing_default_row_read_as_electron_reads_them() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    seed(
        &conn,
        "synced_settings",
        r#"{"journal":{"defaultTemplate":"daily","weekdayTemplates":{"1":"tpl-mon"}}}"#,
    );
    seed(&conn, "journal.weekdayTemplates", "{not json");
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.notices.get("unreadableWeekdayTemplates"), Some(&1));
    let core = Connection::open(vault.core().join(DATA_FILE)).unwrap();
    assert_eq!(journal_settings(&core).unwrap(), view(None, &[]));
    assert_eq!(
        payload(&core).unwrap()["settings"]["journal"],
        serde_json::json!({"defaultTemplate": null, "weekdayTemplates": {"1": null}})
    );
}

/// No rows and no synced copy: no record, the core reads the defaults. A synced copy with no
/// template paths and no rows is stored as Electron wrote it.
#[test]
fn missing_rows_add_nothing() {
    let empty = Vault::new();
    drop(empty.data_conn());
    import(&empty);
    let core = Connection::open(empty.core().join(DATA_FILE)).unwrap();
    assert_eq!(payload(&core), None);
    assert_eq!(
        journal_settings(&core).unwrap(),
        JournalTemplateSettingsView::default()
    );

    let vault = Vault::new();
    seed(
        &vault.data_conn(),
        "synced_settings",
        r#"{"journal":{"showTasks":false}}"#,
    );
    import(&vault);
    let core = Connection::open(vault.core().join(DATA_FILE)).unwrap();
    assert_eq!(
        payload(&core).unwrap(),
        serde_json::json!({"settings": {"journal": {"showTasks": false}}, "fieldClocks": {}})
    );
}
