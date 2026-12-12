//! #3553 W1 and A10: the typed builders match the frozen Electron schema, [`full_pair`] holds a
//! row in every table, and every instant the import carries reaches the core with the meaning
//! Electron gave it.

use std::collections::BTreeSet;

use memry_core::storage::import::{DATA_FILE, INDEX_FILE};
use memry_desktop::electron_import::ProfileLock;
use memry_desktop::electron_import::vault_db::sync_state::{KeyMatch, SYNC_STATE_KEYS};
use memry_desktop::electron_import::vault_db::tables::{Importer, SourceDb, TABLE_MAP, mapping};
use memry_desktop::electron_import::vault_db::{VaultImportInput, stage_vault_import};
use rusqlite::Connection;
use rusqlite::types::Value;

use super::docs::folded;
use super::electron_full::{self, full_pair, instant_columns, instant_iso, instant_ms};
use super::electron_rows;
use super::{Vault, electron_db, electron_profile, staged};

/// Every builder names its table's columns in the order the replayed schema declares them, and
/// every table `TABLE_MAP` maps has one.
#[test]
fn every_table_has_a_typed_builder_with_its_columns() {
    let dir = tempfile::tempdir().unwrap();
    let pair = electron_db::create_pair(&dir.path().join(".memry"));
    let built: BTreeSet<(&str, &str)> = electron_rows::BUILDERS
        .iter()
        .map(|(db, table, _)| (*db, *table))
        .collect();
    let mapped: BTreeSet<(&str, &str)> = TABLE_MAP.iter().map(|m| (m.db.name(), m.table)).collect();
    assert_eq!(built, mapped);
    for (db, table, columns) in electron_rows::BUILDERS {
        let path = if *db == "data.db" {
            &pair.data
        } else {
            &pair.index
        };
        let conn = Connection::open(path).unwrap();
        let declared: Vec<String> = conn
            .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(declared, *columns, "{db}/{table}");
    }
}

fn full_vault() -> Vault {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    std::fs::create_dir_all(&root).unwrap();
    let pair = full_pair(&root.join(".memry"));
    let profile = electron_profile(dir.path());
    let lock = ProfileLock::probe(&profile).unwrap();
    Vault {
        _dir: dir,
        root,
        pair,
        profile,
        lock,
        device_id: Some(super::ELECTRON_DEVICE),
    }
}

fn source_db(db: &str) -> SourceDb {
    if db == "data.db" {
        SourceDb::Data
    } else {
        SourceDb::Index
    }
}

/// Every value of every table of the installed core pair.
fn core_values(vault: &Vault) -> Vec<(String, Value)> {
    let mut values = Vec::new();
    for name in [DATA_FILE, INDEX_FILE] {
        let conn = Connection::open(vault.core().join(name)).unwrap();
        for (table, _) in electron_db::tables(&conn) {
            let Ok(mut stmt) = conn.prepare(&format!("SELECT * FROM \"{table}\"")) else {
                continue;
            };
            let width = stmt.column_count();
            let names: Vec<String> = stmt.column_names().iter().map(|c| c.to_string()).collect();
            let rows = stmt
                .query_map([], |row| {
                    (0..width)
                        .map(|i| row.get::<_, Value>(i))
                        .collect::<Result<Vec<_>, _>>()
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            for row in rows {
                for (i, value) in row.into_iter().enumerate() {
                    values.push((format!("{name}/{table}.{}", names[i]), value));
                }
            }
        }
    }
    values
}

fn contains(value: &Value, needle: &str) -> bool {
    match value {
        Value::Text(text) => text.contains(needle),
        Value::Blob(bytes) => bytes.windows(needle.len()).any(|w| w == needle.as_bytes()),
        _ => false,
    }
}

/// Every table `TABLE_MAP` maps holds a row of [`full_pair`], and every `sync_state` key rule
/// a seeded key, so a test over it reaches every importer and key handler.
#[test]
fn the_full_pair_holds_a_row_in_every_table() {
    let vault = full_vault();
    let empty: Vec<String> = TABLE_MAP
        .iter()
        .filter(|m| {
            let path = match m.db {
                SourceDb::Data => &vault.pair.data,
                SourceDb::Index => &vault.pair.index,
            };
            let rows: i64 = Connection::open(path)
                .unwrap()
                .query_row(
                    &format!("SELECT count(*) FROM \"{}\"", m.table),
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            rows == 0
        })
        .map(|m| format!("{}/{}", m.db.name(), m.table))
        .collect();
    assert_eq!(empty, Vec::<String>::new());
    let unseeded: Vec<&str> = SYNC_STATE_KEYS
        .iter()
        .filter(|rule| {
            !electron_full::SYNC_STATE
                .iter()
                .any(|(key, _)| match rule.key {
                    KeyMatch::Exact(exact) => *key == exact,
                    KeyMatch::Prefix(prefix) => key.len() > prefix.len() && key.starts_with(prefix),
                })
        })
        .map(|rule| rule.report_name())
        .collect();
    assert_eq!(unseeded, Vec::<&str>::new(), "sync_state keys");
}

/// What the installed core holds of an Electron instant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kept {
    /// The ISO text verbatim: in a record payload as Electron pushes it, or a column that keeps
    /// text.
    Iso,
    /// Epoch ms: converted from ISO text or seconds, or copied from ms.
    Ms,
    /// Both: the record payload keeps the ISO text and its projection holds the ms.
    IsoAndMs,
    /// Neither, for the reason given.
    Dropped(&'static str),
    /// The table's importer is still pending: its rows refuse the import (`NotReady`). The stage
    /// that builds the importer classifies the column here.
    Pending,
}

use Kept::{Dropped, Iso, IsoAndMs, Ms, Pending};

const BODY_DEBT: &str = "a body debt is owed afresh with its failure count at 0 (docs.rs body_debts): \
     the core pulls the body at once";
const LIBRARY_ITEM: &str = "the library file holds the items alone, as Electron's migration writes \
     them (canvas/reconcile.ts:460-470); library items never sync";
const NOT_PUSHED: &str = "not in the payload Electron pushes, so no other device has it either";

/// Every instant column of a table the import carries (`copy` or `convert`), by database,
/// table and column, with what the core keeps of it.
#[rustfmt::skip]
const INSTANTS: &[(&str, &str, &str, Kept)] = &[
    ("data.db", "agent_conversations", "created_at", Ms),
    ("data.db", "agent_conversations", "updated_at", Ms),
    ("data.db", "agent_conversations", "deleted_at", Ms),
    ("data.db", "agent_conversations", "last_synced_at", Ms),
    ("data.db", "agent_messages", "created_at", Ms),
    ("data.db", "agent_messages", "updated_at", Ms),
    ("data.db", "agent_messages", "deleted_at", Ms),
    ("data.db", "attachment_download_failures", "next_attempt_at", Ms),
    ("data.db", "attachment_download_failures", "updated_at", Ms),
    ("data.db", "attachment_files", "recorded_at", Ms),
    ("data.db", "attachment_upload_queue", "created_at", Ms),
    ("data.db", "attachment_upload_queue", "updated_at", Ms),
    ("data.db", "bookmarks", "created_at", IsoAndMs),
    ("data.db", "bookmarks", "synced_at", IsoAndMs),
    ("data.db", "calendar_bindings", "archived_at", Iso),
    ("data.db", "calendar_bindings", "synced_at", Ms),
    ("data.db", "calendar_bindings", "created_at", IsoAndMs),
    ("data.db", "calendar_bindings", "modified_at", IsoAndMs),
    ("data.db", "calendar_events", "start_at", Iso),
    ("data.db", "calendar_events", "end_at", Iso),
    ("data.db", "calendar_events", "archived_at", Iso),
    ("data.db", "calendar_events", "synced_at", Ms),
    ("data.db", "calendar_events", "created_at", IsoAndMs),
    ("data.db", "calendar_events", "modified_at", IsoAndMs),
    ("data.db", "calendar_external_events", "remote_updated_at", Iso),
    ("data.db", "calendar_external_events", "start_at", Iso),
    ("data.db", "calendar_external_events", "end_at", Iso),
    ("data.db", "calendar_external_events", "archived_at", Iso),
    ("data.db", "calendar_external_events", "synced_at", Ms),
    ("data.db", "calendar_external_events", "created_at", IsoAndMs),
    ("data.db", "calendar_external_events", "modified_at", IsoAndMs),
    ("data.db", "calendar_sources", "last_synced_at", Iso),
    ("data.db", "calendar_sources", "archived_at", Iso),
    ("data.db", "calendar_sources", "synced_at", Ms),
    ("data.db", "calendar_sources", "created_at", IsoAndMs),
    ("data.db", "calendar_sources", "modified_at", IsoAndMs),
    ("data.db", "canvas_assets", "created_at", Pending),
    ("data.db", "canvas_folders", "created_at", Dropped(NOT_PUSHED)),
    ("data.db", "canvas_folders", "updated_at", Dropped(NOT_PUSHED)),
    ("data.db", "canvas_folders", "deleted_at", Ms),
    ("data.db", "canvas_folders", "synced_at", Ms),
    ("data.db", "canvas_library_items", "created_at", Dropped(LIBRARY_ITEM)),
    ("data.db", "canvas_library_items", "updated_at", Dropped(LIBRARY_ITEM)),
    ("data.db", "canvas_library_items", "deleted_at", Dropped(LIBRARY_ITEM)),
    ("data.db", "canvas_library_items", "last_synced_at", Dropped(LIBRARY_ITEM)),
    ("data.db", "canvases", "created_at", Pending),
    ("data.db", "canvases", "updated_at", Pending),
    ("data.db", "canvases", "deleted_at", Pending),
    ("data.db", "canvases", "last_synced_at", Pending),
    ("data.db", "crdt_body_debts", "last_failed_at", Dropped(BODY_DEBT)),
    ("data.db", "crdt_body_debts", "created_at", Dropped(BODY_DEBT)),
    ("data.db", "crdt_body_debts", "updated_at", Dropped(BODY_DEBT)),
    ("data.db", "crdt_body_withheld", "created_at", Dropped(BODY_DEBT)),
    ("data.db", "crdt_owed_file_bodies", "created_at", Ms),
    ("data.db", "custom_icons", "created_at", Iso),
    ("data.db", "custom_icons", "updated_at", Iso),
    ("data.db", "custom_icons", "synced_at", Iso),
    ("data.db", "deleted_asset_releases", "deleted_at", Ms),
    ("data.db", "folder_configs", "created_at", IsoAndMs),
    ("data.db", "folder_configs", "modified_at", IsoAndMs),
    ("data.db", "home_pages", "created_at", IsoAndMs),
    ("data.db", "home_pages", "updated_at", IsoAndMs),
    ("data.db", "home_pages", "synced_at", IsoAndMs),
    ("data.db", "inbox_attachment_uploads", "created_at", Ms),
    ("data.db", "inbox_item_tags", "created_at", Ms),
    ("data.db", "inbox_items", "created_at", IsoAndMs),
    ("data.db", "inbox_items", "modified_at", IsoAndMs),
    ("data.db", "inbox_items", "filed_at", IsoAndMs),
    ("data.db", "inbox_items", "snoozed_until", IsoAndMs),
    ("data.db", "inbox_items", "viewed_at", Iso),
    ("data.db", "inbox_items", "archived_at", IsoAndMs),
    ("data.db", "inbox_items", "synced_at", IsoAndMs),
    ("data.db", "inbox_jobs", "run_at", Ms),
    ("data.db", "inbox_jobs", "started_at", Ms),
    ("data.db", "inbox_jobs", "completed_at", Ms),
    ("data.db", "inbox_jobs", "created_at", Ms),
    ("data.db", "inbox_jobs", "updated_at", Ms),
    ("data.db", "note_body_sync", "last_sent_at", Ms),
    ("data.db", "note_body_sync", "last_confirmed_at", Ms),
    ("data.db", "note_body_sync", "last_failed_at", Ms),
    ("data.db", "note_body_sync", "last_rejected_at", Ms),
    ("data.db", "note_body_sync", "updated_at", Ms),
    ("data.db", "note_body_sync", "last_snapshot_at", Ms),
    ("data.db", "note_metadata", "synced_at", Ms),
    ("data.db", "note_metadata", "created_at", IsoAndMs),
    ("data.db", "note_metadata", "modified_at", IsoAndMs),
    ("data.db", "note_metadata", "stored_at", Dropped("written by note-metadata-repository.ts:154,172 and read by no Electron code")),
    ("data.db", "project_links", "created_at", IsoAndMs),
    ("data.db", "projects", "created_at", IsoAndMs),
    ("data.db", "projects", "modified_at", IsoAndMs),
    ("data.db", "projects", "archived_at", Iso),
    ("data.db", "projects", "synced_at", IsoAndMs),
    ("data.db", "property_definitions", "created_at", IsoAndMs),
    ("data.db", "property_definitions", "synced_at", Ms),
    ("data.db", "readwise_highlights", "highlighted_at", Pending),
    ("data.db", "readwise_highlights", "created_at", Pending),
    ("data.db", "readwise_links", "updated_at", Pending),
    ("data.db", "recently_opened", "opened_at", Ms),
    ("data.db", "reminders", "remind_at", IsoAndMs),
    ("data.db", "reminders", "triggered_at", Ms),
    ("data.db", "reminders", "dismissed_at", Iso),
    ("data.db", "reminders", "snoozed_until", IsoAndMs),
    ("data.db", "reminders", "created_at", IsoAndMs),
    ("data.db", "reminders", "modified_at", IsoAndMs),
    ("data.db", "reminders", "synced_at", IsoAndMs),
    ("data.db", "saved_filters", "created_at", IsoAndMs),
    ("data.db", "saved_filters", "synced_at", IsoAndMs),
    ("data.db", "search_reasons", "visited_at", Ms),
    ("data.db", "settings", "modified_at", Ms),
    ("data.db", "statuses", "created_at", IsoAndMs),
    ("data.db", "sticky_drafts", "created_at", IsoAndMs),
    ("data.db", "sticky_drafts", "modified_at", IsoAndMs),
    ("data.db", "sticky_drafts", "synced_at", IsoAndMs),
    ("data.db", "suggestion_feedback", "created_at", Ms),
    ("data.db", "sync_history", "created_at", Ms),
    ("data.db", "sync_intents", "created_at", Dropped("read by no Electron code: the drain queues at its next start (sync-intents.ts:133-196), and the import queues at the import time")),
    ("data.db", "sync_pending_deletes", "created_at", Ms),
    ("data.db", "sync_queue", "created_at", Ms),
    ("data.db", "sync_state", "updated_at", Dropped("read, not kept: the crdtUnmergedDebt rule compares it with crdtBodyDebtMirrorAt (sync_state.rs unconverted_debt, owed_work.rs)")),
    ("data.db", "sync_tombstone_clocks", "updated_at", Ms),
    ("data.db", "sync_unknown_fields", "updated_at", Dropped("merged into the record payload; Electron reads only fields and nested_fields (unknown-fields.ts:157)")),
    ("data.db", "tag_categories", "created_at", IsoAndMs),
    ("data.db", "tag_categories", "updated_at", IsoAndMs),
    ("data.db", "tag_categories", "deleted_at", IsoAndMs),
    ("data.db", "tag_definitions", "created_at", IsoAndMs),
    ("data.db", "task_activity", "created_at", IsoAndMs),
    ("data.db", "task_activity", "synced_at", IsoAndMs),
    ("data.db", "task_canvases", "created_at", Dropped(NOT_PUSHED)),
    ("data.db", "task_notes", "created_at", Dropped(NOT_PUSHED)),
    ("data.db", "tasks", "completed_at", Iso),
    ("data.db", "tasks", "archived_at", Iso),
    ("data.db", "tasks", "synced_at", IsoAndMs),
    ("data.db", "tasks", "created_at", IsoAndMs),
    ("data.db", "tasks", "modified_at", IsoAndMs),
    ("data.db", "templates", "synced_at", IsoAndMs),
    ("data.db", "templates", "created_at", IsoAndMs),
    ("data.db", "templates", "modified_at", IsoAndMs),
    ("data.db", "vault_lock_baselines", "updated_at", Ms),
    ("data.db", "vault_locks", "created_at", IsoAndMs),
    ("data.db", "vault_locks", "updated_at", IsoAndMs),
    ("data.db", "vault_locks", "synced_at", Ms),
    ("data.db", "vault_metadata", "created_at", Dropped("Electron reads only vault_uuid (vault-id.ts:39-48, vault-adoption.ts:23-29)")),
    ("data.db", "vault_metadata", "updated_at", Dropped("Electron reads only vault_uuid (vault-id.ts:39-48, vault-adoption.ts:23-29)")),
    ("index.db", "file_text_jobs", "updated_at", Iso),
    ("index.db", "graph_layouts", "updated_at", Ms),
    ("index.db", "note_snapshots", "created_at", Iso),
];

/// Every instant column of a carried table is listed, and each reaches the core as listed:
/// [`full_pair`] stores a value no other column shares, and the installed core is searched for
/// its ISO text, its epoch ms (a column or a JSON number) and, for a seconds column, the
/// seconds unconverted. A dropped instant leaves none of them; a converted seconds column
/// never leaves the seconds.
#[test]
fn every_instant_the_import_carries_keeps_its_meaning() {
    let vault = full_vault();
    let columns = instant_columns(&vault.pair);
    let listed: BTreeSet<(&str, &str, &str)> = INSTANTS
        .iter()
        .map(|(db, table, column, _)| (*db, *table, *column))
        .collect();
    let carried: BTreeSet<(&str, &str, &str)> = columns
        .iter()
        .filter(|c| {
            mapping(source_db(c.db), &c.table).is_some_and(|m| m.class.importer().is_some())
        })
        .map(|c| (c.db, c.table.as_str(), c.column.as_str()))
        .collect();
    assert_eq!(
        carried.difference(&listed).collect::<Vec<_>>(),
        Vec::<&(&str, &str, &str)>::new(),
        "unlisted instants"
    );
    assert_eq!(
        listed.difference(&carried).collect::<Vec<_>>(),
        Vec::<&(&str, &str, &str)>::new(),
        "stale entries"
    );
    for (db, table, column, kept) in INSTANTS {
        let pending = matches!(
            mapping(source_db(db), table).and_then(|m| m.class.importer()),
            Some(Importer::Pending(_))
        );
        assert_eq!(
            pending,
            *kept == Pending,
            "{db}/{table}.{column}: the importer is {}; classify the instant",
            if pending { "pending" } else { "built" }
        );
    }

    // The pending tables' rows refuse the import, so they leave the source this test imports;
    // the dirty capture of a vault with a device is refused too (never_synced.rs).
    for m in TABLE_MAP {
        if let Some(Importer::Pending(_)) = m.class.importer() {
            let path = match m.db {
                SourceDb::Data => &vault.pair.data,
                SourceDb::Index => &vault.pair.index,
            };
            Connection::open(path)
                .unwrap()
                .execute(&format!("DELETE FROM \"{}\"", m.table), [])
                .unwrap();
        }
    }
    vault
        .data_conn()
        .execute(
            "UPDATE inbox_items SET synced_at =
               (SELECT synced_at FROM inbox_items WHERE id = 'inbox-clean')",
            [],
        )
        .unwrap();
    let staged = staged(
        stage_vault_import(VaultImportInput {
            vault_id: electron_full::VAULT_ID.into(),
            docs: vec![folded(electron_full::NOTE, "The full fixture.\n", None)],
            ..vault.input()
        })
        .unwrap(),
    );
    staged.install().unwrap();

    let values = core_values(&vault);
    let mut wrong = Vec::new();
    for (n, column) in columns.iter().enumerate() {
        let key = (column.db, column.table.as_str(), column.column.as_str());
        let Some((.., kept)) = INSTANTS.iter().find(|(db, t, c, _)| (*db, *t, *c) == key) else {
            continue;
        };
        if *kept == Pending {
            continue;
        }
        let (ms, iso) = (instant_ms(n), instant_iso(n));
        let found = |hit: &dyn Fn(&Value) -> bool| -> Vec<&str> {
            values
                .iter()
                .filter(|(_, v)| hit(v))
                .map(|(at, _)| at.as_str())
                .collect()
        };
        let as_ms = found(&|v| *v == Value::Integer(ms) || contains(v, &ms.to_string()));
        let as_iso = found(&|v| contains(v, &iso));
        let as_seconds = if column.seconds() {
            found(&|v| *v == Value::Integer(ms / 1_000))
        } else {
            Vec::new()
        };
        let ok = match kept {
            Iso => !as_iso.is_empty(),
            Ms => !as_ms.is_empty() && as_seconds.is_empty(),
            IsoAndMs => !as_iso.is_empty() && !as_ms.is_empty(),
            Dropped(_) => as_iso.is_empty() && as_ms.is_empty() && as_seconds.is_empty(),
            Pending => unreachable!(),
        };
        if !ok {
            wrong.push(format!(
                "{}/{}.{} listed {kept:?}: ms {as_ms:?}, iso {as_iso:?}, seconds {as_seconds:?}",
                column.db, column.table, column.column
            ));
        }
    }
    assert_eq!(wrong, Vec::<String>::new());
}
