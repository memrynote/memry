use std::fs;
use std::sync::Arc;

use memry_core::domain::folders;
use memry_core::domain::note_files::NoteFileStat;
use memry_core::seams::secure_store::SecureStore;
use memry_core::sync::apply::apply_pulled_delete;
use memry_core::sync::clock::VectorClock;
use memry_core::sync::delete_keep::VaultFiles;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::vault::consumer::Applied;
use memry_desktop::vault::consumer::identity::{IdentityCtx, NoteIdentity};

use crate::vault_env::{Env, env, indexed};

fn open_fresh() -> (Env, Arc<NotesService>, Arc<dyn SecureStore>) {
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    e.open();
    e.facts_until(indexed);
    let store = kept.expect("the store");
    let notes = NotesService::new(e.tier.clone(), store.clone());
    (e, notes, store)
}

fn reopen_after(
    mut e: Env,
    while_closed: impl FnOnce(&std::path::Path),
) -> (Env, Vec<Applied>, Arc<dyn SecureStore>) {
    e.close();
    while_closed(&e.vault);
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = e.restart(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    e.open();
    let facts = e.facts_until(indexed);
    (e, facts, kept.expect("the store"))
}

fn live_paths(e: &Env) -> Vec<String> {
    let mut paths: Vec<String> = e
        .core()
        .notes()
        .folders()
        .unwrap()
        .into_iter()
        .map(|f| f.path)
        .collect();
    paths.sort();
    paths
}

fn folder_changes(facts: &[Applied]) -> Vec<String> {
    facts
        .iter()
        .filter_map(|fact| match fact {
            Applied::FolderChanged { path } => Some(path.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn unmaterialized_remote_child_under_seen_parent_protects_parent_while_sibling_tombstones() {
    let (e, notes, _store) = open_fresh();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Work").unwrap();
    notes.create_folder(&open, "Work/Old").unwrap();
    open.vault
        .db_handle()
        .call_blocking(|conn| {
            folders::create(conn, "Work/Proposal", None, "peer-device", 1)?.acknowledge();
            Ok(())
        })
        .unwrap();
    assert!(!e.vault.join("Work/Proposal").exists());
    drop(open);

    let (e, facts, _) = reopen_after(e, |vault| {
        fs::remove_dir_all(vault.join("Work")).unwrap();
    });

    assert_eq!(live_paths(&e), ["Work", "Work/Proposal"]);
    assert_eq!(folder_changes(&facts), ["Work/Old"]);
}

#[test]
fn remote_tombstone_and_stale_receipt_pruning_prevent_false_tombstone_on_recreate() {
    let (e, notes, _store) = open_fresh();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Temp").unwrap();
    assert_eq!(
        open.vault.note_files().list_folders_on_disk().unwrap(),
        ["Temp"]
    );

    let vault_root = e.vault.clone();
    open.vault
        .db_handle()
        .call_blocking(move |conn| {
            apply_pulled_delete(
                conn,
                "folder_config",
                "Temp",
                10,
                &VectorClock::default(),
                10,
                "peer-device",
                VaultFiles {
                    root: vault_root,
                    own_writes: None,
                },
            )
        })
        .unwrap();
    assert_eq!(
        open.vault.note_files().list_folders_on_disk().unwrap(),
        Vec::<String>::new()
    );

    open.vault
        .note_files()
        .mark_folders_on_disk(&["StaleFromV58".into()])
        .unwrap();
    drop(open);

    let (e, _facts, _) = reopen_after(e, |vault| {
        fs::remove_dir_all(vault.join("Temp")).unwrap();
    });
    assert_eq!(
        e.core().note_files().list_folders_on_disk().unwrap(),
        Vec::<String>::new()
    );

    e.core()
        .db_handle()
        .call_blocking(|conn| {
            folders::create(conn, "StaleFromV58", None, "peer-device", 20)?.acknowledge();
            folders::create(conn, "Temp", None, "peer-device", 21)?.acknowledge();
            Ok(())
        })
        .unwrap();

    let (e, facts, _) = reopen_after(e, |_| {});
    assert_eq!(live_paths(&e), ["StaleFromV58", "Temp"]);
    assert_eq!(folder_changes(&facts), Vec::<String>::new());
}

#[test]
fn v58_upgrade_seeds_present_folders_on_first_open_and_tombstones_offline_delete_on_next() {
    let (e, _notes, _store) = open_fresh();
    let open = e.session.current().unwrap();
    fs::create_dir_all(e.vault.join("Existing")).unwrap();
    open.vault
        .db_handle()
        .call_blocking(|conn| {
            folders::create(conn, "Existing", None, "dev-1", 1)?.acknowledge();
            folders::create(conn, "RemoteOnly", None, "peer-1", 2)?.acknowledge();
            Ok(())
        })
        .unwrap();
    assert_eq!(
        open.vault.note_files().list_folders_on_disk().unwrap(),
        Vec::<String>::new()
    );
    drop(open);

    let (e, facts, _) = reopen_after(e, |_| {});
    assert_eq!(live_paths(&e), ["Existing", "RemoteOnly"]);
    assert_eq!(folder_changes(&facts), Vec::<String>::new());
    assert_eq!(
        e.core().note_files().list_folders_on_disk().unwrap(),
        ["Existing"]
    );

    let (e, facts, _) = reopen_after(e, |vault| {
        fs::remove_dir(vault.join("Existing")).unwrap();
    });
    assert_eq!(live_paths(&e), ["RemoteOnly"]);
    assert_eq!(folder_changes(&facts), ["Existing"]);
}

#[test]
fn regular_file_matching_remote_folder_name_does_not_seed_disk_receipt() {
    let (e, _notes, _store) = open_fresh();
    let open = e.session.current().unwrap();
    fs::write(e.vault.join("Shadow"), "plain file").unwrap();
    open.vault
        .db_handle()
        .call_blocking(|conn| {
            folders::create(conn, "Shadow", None, "peer-1", 1)?.acknowledge();
            Ok(())
        })
        .unwrap();
    drop(open);

    let (e, _, _) = reopen_after(e, |_| {});
    assert_eq!(
        e.core().note_files().list_folders_on_disk().unwrap(),
        Vec::<String>::new()
    );

    let (e, facts, _) = reopen_after(e, |vault| {
        fs::remove_file(vault.join("Shadow")).unwrap();
    });
    assert_eq!(live_paths(&e), ["Shadow"]);
    assert_eq!(folder_changes(&facts), Vec::<String>::new());
}

#[test]
fn case_folded_journal_and_nested_excluded_folders_stay_protected() {
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    e.write(
        ".memry/config.json",
        r#"{"journalFolder":"Journal","journalShowInSidebar":true,"excludePatterns":["vendor"]}"#,
    );
    e.open();
    e.facts_until(indexed);
    let notes = NotesService::new(e.tier.clone(), kept.expect("the store"));
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Work").unwrap();
    notes.create_folder(&open, "Work/Drop").unwrap();
    open.vault
        .db_handle()
        .call_blocking(|conn| {
            folders::create(conn, "journal", None, "dev-1", 1)?.acknowledge();
            folders::create(conn, "Work/vendor", None, "dev-1", 2)?.acknowledge();
            Ok(())
        })
        .unwrap();
    open.vault
        .note_files()
        .mark_folders_on_disk(&["journal".into(), "Work/vendor".into()])
        .unwrap();
    drop(open);

    let (e, facts, _) = reopen_after(e, |vault| {
        fs::remove_dir_all(vault.join("Work")).unwrap();
    });

    assert_eq!(live_paths(&e), ["Work", "Work/vendor", "journal"]);
    assert_eq!(folder_changes(&facts), ["Work/Drop"]);
}

#[test]
fn folded_case_kept_note_protects_offline_deleted_folder() {
    let (e, notes, store) = open_fresh();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Held").unwrap();
    fs::create_dir_all(e.vault.join("held")).unwrap();
    fs::write(e.vault.join("held/Doc.pdf"), b"%PDF-1.4 bytes").unwrap();
    let id = open
        .vault
        .notes_writer(store)
        .unwrap()
        .create("Doc".into(), Some("held".into()))
        .unwrap();
    open.vault
        .note_files()
        .upsert_stat(NoteFileStat {
            note_id: id,
            path: "held/Doc.pdf".into(),
            file_type: "pdf".into(),
            mime_type: Some("application/pdf".into()),
            file_size: Some(14),
            content_hash: None,
            file_hash: None,
            indexed_at: 0,
        })
        .unwrap();
    drop(open);

    let (e, facts, _) = reopen_after(e, |vault| {
        let _ = fs::remove_dir_all(vault.join("Held"));
        let _ = fs::remove_dir_all(vault.join("held"));
    });

    assert_eq!(live_paths(&e), ["Held"]);
    assert_eq!(folder_changes(&facts), Vec::<String>::new());
}

#[test]
fn post_open_refresh_does_not_tombstone_temporarily_absent_folder() {
    let (e, notes, store) = open_fresh();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Swap").unwrap();

    let identity = NotesIdentity::new(store);
    let ctx = IdentityCtx {
        root: &open.path,
        vault: &open.vault,
        search: &open.search,
    };
    identity.opened(&ctx);
    fs::remove_dir(e.vault.join("Swap")).unwrap();
    fs::create_dir(e.vault.join("MissedAdd")).unwrap();

    let changed = identity.refresh_observed_folders(&ctx).unwrap();
    assert_eq!(changed, ["MissedAdd", "Swap"]);
    assert!(
        live_paths(&e).contains(&"Swap".to_owned()),
        "{:?}",
        live_paths(&e)
    );
}
