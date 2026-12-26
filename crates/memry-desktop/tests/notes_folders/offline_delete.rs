use std::fs;
use std::sync::Arc;

use memry_core::domain::folders;
use memry_core::domain::notes::identity::ELECTRON_IMPORT_META_KEY;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::vault::consumer::Applied;
use memry_desktop::vault::consumer::identity::{IdentityCtx, NoteIdentity};

use crate::notes_folder_move::file_note;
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

fn queued_ops(e: &Env) -> Vec<(String, String)> {
    e.core()
        .db_handle()
        .call_blocking(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT item_id, op FROM outbox WHERE item_type = 'folder_config' \
                     ORDER BY item_id, id",
                )
                .unwrap();
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .unwrap();
            Ok(rows.map(Result::unwrap).collect())
        })
        .unwrap()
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
fn offline_empty_folder_delete_tombstones_queues_and_publishes_folder_changed() {
    let (e, notes, _store) = open_fresh();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Gone").unwrap();
    notes.create_folder(&open, "Kept").unwrap();
    drop(open);

    let (e, facts, _) = reopen_after(e, |vault| {
        fs::remove_dir(vault.join("Gone")).unwrap();
    });

    assert_eq!(live_paths(&e), ["Kept"]);
    assert!(
        queued_ops(&e).contains(&("Gone".into(), "delete".into())),
        "{:?}",
        queued_ops(&e)
    );
    assert_eq!(folder_changes(&facts), ["Gone"]);
}

#[test]
fn offline_nested_folder_delete_tombstones_whole_subtree() {
    let (e, notes, _store) = open_fresh();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Tree").unwrap();
    notes.create_folder(&open, "Tree/Branch").unwrap();
    notes.create_folder(&open, "Tree/Branch/Leaf").unwrap();
    notes.create_folder(&open, "Sibling").unwrap();
    drop(open);

    let (e, facts, _) = reopen_after(e, |vault| {
        fs::remove_dir_all(vault.join("Tree")).unwrap();
    });

    assert_eq!(live_paths(&e), ["Sibling"]);
    let ops = queued_ops(&e);
    for path in ["Tree", "Tree/Branch", "Tree/Branch/Leaf"] {
        assert!(
            ops.contains(&(path.into(), "delete".into())),
            "missing delete for {path}: {ops:?}"
        );
    }
    assert_eq!(folder_changes(&facts), ["Tree"]);
}

#[test]
fn offline_folder_with_notes_deleted_removes_notes_and_tombstones_folder() {
    let (mut e, notes, _store) = open_fresh();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Project").unwrap();
    drop(open);
    e.write("Project/note.md", "# Plan\nbody\n");
    e.facts_until(|f| matches!(f, Applied::Added { path, .. } if path == "Project/note.md"));

    let (e, facts, _) = reopen_after(e, |vault| {
        fs::remove_dir_all(vault.join("Project")).unwrap();
    });

    assert_eq!(e.rows(), Vec::<(String, String)>::new());
    assert_eq!(live_paths(&e), Vec::<String>::new());
    assert!(queued_ops(&e).contains(&("Project".into(), "delete".into())));
    assert_eq!(folder_changes(&facts), ["Project"]);
}

#[test]
fn offline_folder_with_kept_note_stays_live_while_deleted_sibling_is_tombstoned() {
    let (mut e, notes, store) = open_fresh();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Held").unwrap();
    notes.create_folder(&open, "Empty").unwrap();
    drop(open);
    file_note(&mut e, &store, "Held/Doc.pdf");

    let (e, facts, _) = reopen_after(e, |vault| {
        fs::remove_dir_all(vault.join("Held")).unwrap();
        fs::remove_dir_all(vault.join("Empty")).unwrap();
    });

    assert_eq!(live_paths(&e), ["Held"]);
    assert!(queued_ops(&e).contains(&("Empty".into(), "delete".into())));
    assert!(!queued_ops(&e).contains(&("Held".into(), "delete".into())));
    assert_eq!(folder_changes(&facts), ["Empty"]);
}

#[test]
fn unapplied_remote_folder_stays_live_while_applied_remote_folder_deleted_offline_tombstones() {
    let (e, notes, _store) = open_fresh();
    let open = e.session.current().unwrap();
    open.vault
        .db_handle()
        .call_blocking(|conn| {
            folders::create(conn, "RemoteUnapplied", None, "peer-device", 1)?.acknowledge();
            folders::create(conn, "RemoteApplied", Some("lucide:book"), "peer-device", 2)?
                .acknowledge();
            Ok(())
        })
        .unwrap();
    notes
        .apply_remote_folder(&open, "RemoteApplied", Some("lucide:book"), None)
        .unwrap();
    assert!(e.vault.join("RemoteApplied").is_dir());
    assert!(!e.vault.join("RemoteUnapplied").exists());
    drop(open);

    let (e, facts, _) = reopen_after(e, |vault| {
        fs::remove_dir_all(vault.join("RemoteApplied")).unwrap();
    });

    assert_eq!(live_paths(&e), ["RemoteUnapplied"]);
    assert!(queued_ops(&e).contains(&("RemoteApplied".into(), "delete".into())));
    assert!(!queued_ops(&e).contains(&("RemoteUnapplied".into(), "delete".into())));
    assert_eq!(folder_changes(&facts), ["RemoteApplied"]);
}

#[test]
fn unreadable_vault_config_blocks_offline_folder_tombstoning() {
    let (e, notes, _store) = open_fresh();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Work").unwrap();
    drop(open);
    let (e, facts, _) = reopen_after(e, |vault| {
        fs::write(vault.join(".memry/config.json"), "{").unwrap();
        fs::remove_dir(vault.join("Work")).unwrap();
    });
    assert_eq!(live_paths(&e), ["Work"]);
    assert_eq!(folder_changes(&facts), Vec::<String>::new());
}

#[test]
fn journal_folder_and_ancestors_stay_protected_when_deleted_offline() {
    let mut kept_journal: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept_journal = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    e.write(
        ".memry/config.json",
        r#"{"journalFolder":"Personal/journal","journalShowInSidebar":true}"#,
    );
    e.open();
    e.facts_until(indexed);
    let notes = NotesService::new(e.tier.clone(), kept_journal.expect("the store"));
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Personal").unwrap();
    notes.create_folder(&open, "Personal/journal").unwrap();
    notes.create_folder(&open, "Personal/journal/2026").unwrap();
    notes.create_folder(&open, "Other").unwrap();
    drop(open);
    let (e, facts, _) = reopen_after(e, |vault| {
        fs::remove_dir_all(vault.join("Personal")).unwrap();
        fs::remove_dir_all(vault.join("Other")).unwrap();
    });
    assert_eq!(
        live_paths(&e),
        ["Personal", "Personal/journal", "Personal/journal/2026"]
    );
    assert_eq!(folder_changes(&facts), ["Other"]);
}

#[test]
fn note_mass_removal_withholding_blocks_offline_folder_tombstoning() {
    let (mut e, notes, _store) = open_fresh();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "BulkGone").unwrap();
    drop(open);
    for i in 0..25 {
        e.write(&format!("n{i:02}.md"), &format!("# Note {i}\nbody\n"));
    }
    let mut added = std::collections::HashSet::new();
    while added.len() < 25 {
        for fact in e.facts_until(|f| matches!(f, Applied::Added { .. })) {
            if let Applied::Added { path, .. } = fact {
                added.insert(path);
            }
        }
    }
    let (e, facts, _) = reopen_after(e, |vault| {
        for i in 0..25 {
            fs::remove_file(vault.join(format!("n{i:02}.md"))).unwrap();
        }
        fs::remove_dir(vault.join("BulkGone")).unwrap();
    });
    assert_eq!(live_paths(&e), ["BulkGone"]);
    assert_eq!(folder_changes(&facts), Vec::<String>::new());
}

#[test]
fn folder_mass_removal_threshold_blocks_offline_folder_tombstoning() {
    let (e, notes, _store) = open_fresh();
    let open = e.session.current().unwrap();
    for i in 0..25 {
        notes.create_folder(&open, &format!("F{i:02}")).unwrap();
    }
    drop(open);
    let (e, facts, _) = reopen_after(e, |vault| {
        for i in 0..21 {
            fs::remove_dir(vault.join(format!("F{i:02}"))).unwrap();
        }
    });
    assert_eq!(live_paths(&e).len(), 25);
    assert_eq!(folder_changes(&facts), Vec::<String>::new());
}

#[test]
fn unreachable_vault_and_withheld_flag_block_offline_folder_tombstoning() {
    let (e, notes, store) = open_fresh();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Gone").unwrap();
    notes.create_folder(&open, "Target").unwrap();
    fs::remove_dir(e.vault.join("Gone")).unwrap();

    let identity = NotesIdentity::new(store);
    let ctx = IdentityCtx {
        root: &open.path,
        vault: &open.vault,
        search: &open.search,
    };
    let unmounted = tempfile::tempdir().unwrap();
    let unmounted_ctx = IdentityCtx {
        root: unmounted.path(),
        vault: &open.vault,
        search: &open.search,
    };
    assert_eq!(
        identity.reconcile_folders(&unmounted_ctx, false).unwrap(),
        Vec::<String>::new()
    );
    assert_eq!(
        identity.reconcile_folders(&ctx, true).unwrap(),
        Vec::<String>::new()
    );
    assert_eq!(live_paths(&e), ["Gone", "Target"]);
}

#[test]
fn pending_folder_moves_and_deletes_block_offline_folder_tombstoning() {
    let (e, notes, store) = open_fresh();
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Gone").unwrap();
    notes.create_folder(&open, "Target").unwrap();
    fs::remove_dir(e.vault.join("Gone")).unwrap();

    let identity = NotesIdentity::new(store.clone());
    let writer = open.vault.notes_writer(store).unwrap();
    let ctx = IdentityCtx {
        root: &open.path,
        vault: &open.vault,
        search: &open.search,
    };

    writer.begin_folder_move("Target", "Moved", &[]).unwrap();
    assert_eq!(
        identity.reconcile_folders(&ctx, false).unwrap(),
        Vec::<String>::new()
    );
    assert_eq!(live_paths(&e), ["Gone", "Target"]);
    writer.abandon_folder_move("Target", "Moved").unwrap();

    writer.begin_folder_delete("Target", &[]).unwrap();
    assert_eq!(
        identity.reconcile_folders(&ctx, false).unwrap(),
        Vec::<String>::new()
    );
    assert_eq!(live_paths(&e), ["Gone", "Target"]);
    writer.abandon_folder_delete("Target").unwrap();

    assert_eq!(identity.reconcile_folders(&ctx, false).unwrap(), ["Gone"]);
    assert_eq!(live_paths(&e), ["Target"]);
}

#[test]
fn awaits_import_blocks_offline_folder_tombstoning_until_import_completes() {
    let mut electron_store: Option<Arc<dyn SecureStore>> = None;
    let mut electron_env = env(|store| {
        electron_store = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    electron_env.write(".memry/data.db", "");
    electron_env.open();
    electron_env.facts_until(indexed);
    let electron_store = electron_store.expect("the store");
    let electron_open = electron_env.session.current().unwrap();
    electron_open
        .vault
        .db_handle()
        .call_blocking(|conn| {
            folders::create(conn, "ElectronGone", None, "dev-1", 1)?.acknowledge();
            Ok(())
        })
        .unwrap();
    electron_open
        .vault
        .note_files()
        .mark_folders_on_disk(&["ElectronGone".into()])
        .unwrap();
    let electron_identity = NotesIdentity::new(electron_store);
    let electron_ctx = IdentityCtx {
        root: &electron_open.path,
        vault: &electron_open.vault,
        search: &electron_open.search,
    };
    assert_eq!(
        electron_identity
            .reconcile_folders(&electron_ctx, false)
            .unwrap(),
        Vec::<String>::new()
    );
    assert_eq!(live_paths(&electron_env), ["ElectronGone"]);

    electron_open
        .vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute(
                "INSERT INTO meta (key, value) VALUES (?1, '{\"version\":1}')",
                [ELECTRON_IMPORT_META_KEY],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    assert_eq!(
        electron_identity
            .reconcile_folders(&electron_ctx, false)
            .unwrap(),
        ["ElectronGone"]
    );
    assert_eq!(live_paths(&electron_env), Vec::<String>::new());
}
