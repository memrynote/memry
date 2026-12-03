//! Folders made or removed outside the app while the vault is open get or lose their
//! `folder_config` records at once (`handleDirAdd`, `handleDirUnlink` of `vault/watcher.ts`):
//! the reconciler on a real folder with its own clock, then the running tier with the shipped
//! identity and OS watcher.
//!
//! | Test                                                         | Rule                                  |
//! | ------------------------------------------------------------ | ------------------------------------- |
//! | a folder that showed up is reported found                    | `addDir`                              |
//! | a removed folder is reported gone once it stayed gone        | `DIR_UNLINK_SETTLE_MS`                |
//! | a folder made again inside the settle is not gone            | an editor's atomic swap               |
//! | a removed note's file and the app's own removal are not gone | `isAppFolderChange`, files are notes' |
//! | a folder made outside the app gets its records, pushed once  | `syncFolderConfigDiscovered`          |
//! | a folder removed outside the app loses its records           | `syncFolderConfigDelete`, #2850       |
//! | a folder removed and made again at once keeps its record     | an editor's atomic swap               |
//! | the app's folder delete writes one tombstone                 | the app owns its delete's records     |
//! | a folder found while its pulled delete applies goes          | `scheduleDeletedFolderPrune`, #2512   |

#[allow(unused_imports)]
use crate::index_support;
#[allow(unused_imports)]
use crate::vault_env;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use index_support::until;
use memry_core::api::vault::Vault;
use memry_core::domain::note_files::NoteFileStat;
use memry_core::storage::OpenOptions;
use memry_core::storage::repositories::projectors;
use memry_core::sync::store::mark_deleted;
use memry_desktop::vault::empty_folder::Quiet;
use memry_desktop::vault::hash::content_hash;
use memry_desktop::vault::trash::move_to_trash;
use memry_desktop::vault::watch::folders::DIR_UNLINK_SETTLE;
use memry_desktop::vault::watch::reconcile::Reconciler;
use memry_desktop::vault::watch::{EchoGuard, VaultEvent};
use vault_env::{Env, QUIET};

use crate::notes_folder_move::{armed, live_folder_records, opened_with};

type Log = Arc<Mutex<Vec<VaultEvent>>>;

struct Disk {
    _dir: tempfile::TempDir,
    root: PathBuf,
    vault: Vault,
    echo: Arc<EchoGuard>,
    log: Log,
}

fn disk() -> (Disk, Reconciler) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    let core = root.join(".memry/core");
    fs::create_dir_all(&core).unwrap();
    let vault =
        Vault::open_with(core.to_string_lossy().into_owned(), OpenOptions::default()).unwrap();
    let (echo, log) = (Arc::new(EchoGuard::default()), Log::default());
    let sink_log = log.clone();
    let r = Reconciler::new(
        root.clone(),
        vec![],
        vault.note_files(),
        echo.clone(),
        Arc::new(move |event| sink_log.lock().unwrap().push(event)),
    );
    let d = Disk {
        _dir: dir,
        root,
        vault,
        echo,
        log,
    };
    (d, r)
}

impl Disk {
    fn gone(&self) -> Vec<String> {
        let log = self.log.lock().unwrap();
        (log.iter())
            .filter_map(|event| match event {
                VaultEvent::FolderGone { path } => Some(path.clone()),
                _ => None,
            })
            .collect()
    }
}

#[test]
fn a_folder_that_showed_up_is_reported_found() {
    let (d, mut r) = disk();
    fs::create_dir_all(d.root.join("Made/Inner")).unwrap();
    r.batch(vec!["Made".into()], Instant::now());
    let found = d.log.lock().unwrap().clone();
    assert!(
        found.contains(&VaultEvent::FolderFound {
            path: "Made".into()
        }),
        "{found:?}"
    );
}

#[test]
fn a_removed_folder_is_reported_gone_once_it_stayed_gone() {
    let (d, mut r) = disk();
    fs::create_dir_all(d.root.join("Gone/Sub")).unwrap();
    fs::remove_dir_all(d.root.join("Gone")).unwrap();
    let t0 = Instant::now();
    r.batch(vec!["Gone".into(), "Gone/Sub".into()], t0);
    r.settle_expired(t0 + DIR_UNLINK_SETTLE - Duration::from_millis(100));
    assert_eq!(d.gone(), Vec::<String>::new(), "not before the settle");
    r.settle_expired(t0 + 2 * DIR_UNLINK_SETTLE);
    let mut gone = d.gone();
    gone.sort();
    assert_eq!(gone, ["Gone", "Gone/Sub"]);
    r.settle_expired(t0 + 3 * DIR_UNLINK_SETTLE);
    assert_eq!(d.gone().len(), 2, "reported once");
}

#[test]
fn a_folder_made_again_inside_the_settle_is_not_gone() {
    let (d, mut r) = disk();
    fs::create_dir(d.root.join("Swap")).unwrap();
    fs::remove_dir(d.root.join("Swap")).unwrap();
    let t0 = Instant::now();
    r.batch(vec!["Swap".into()], t0);
    fs::create_dir(d.root.join("Swap")).unwrap();
    r.settle_expired(t0 + 2 * DIR_UNLINK_SETTLE);
    assert_eq!(d.gone(), Vec::<String>::new());
}

#[test]
fn a_removed_notes_file_and_the_apps_own_removal_are_not_gone() {
    let (d, mut r) = disk();
    fs::write(d.root.join("a.md"), "a").unwrap();
    d.vault
        .note_files()
        .upsert_stat(NoteFileStat {
            note_id: "n1".into(),
            path: "a.md".into(),
            file_type: "markdown".into(),
            mime_type: None,
            file_size: Some(1),
            content_hash: Some(content_hash("a")),
            file_hash: Some(content_hash("a")),
            indexed_at: i64::MAX / 2,
        })
        .unwrap();
    fs::create_dir(d.root.join("App")).unwrap();
    fs::remove_file(d.root.join("a.md")).unwrap();
    (d.echo)
        .removing("App", || fs::remove_dir(d.root.join("App")))
        .unwrap();
    let t0 = Instant::now();
    r.batch(vec!["a.md".into(), "App".into()], t0);
    r.settle_expired(t0 + 2 * DIR_UNLINK_SETTLE);
    let events = d.log.lock().unwrap().clone();
    assert!(
        events
            .iter()
            .any(|event| matches!(event, VaultEvent::Removed { note_id, .. } if note_id == "n1")),
        "{events:?}"
    );
    assert_eq!(d.gone(), Vec::<String>::new());
}

/// `(id, op)` of the folder record's queued push, if any. A record's enqueue supersedes the one
/// queued before it, so a second write of the record shows as another id.
fn queued(e: &Env, path: &str) -> Option<(i64, String)> {
    let path = path.to_owned();
    e.core()
        .db_handle()
        .call_blocking(move |conn| {
            let mut statement = conn
                .prepare(
                    "SELECT id, op FROM outbox WHERE item_type = 'folder_config' AND item_id = ?1",
                )
                .unwrap();
            let rows = statement
                .query_map([path], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap();
            Ok(rows.collect::<Result<Vec<_>, _>>().unwrap())
        })
        .unwrap()
        .pop()
}

fn recorded(e: &Env) -> Vec<String> {
    let records = live_folder_records(e);
    records.into_iter().map(|(path, _)| path).collect()
}

/// Past the settle of every removal made before, and every fact before it applied.
fn settled(e: &mut Env) {
    std::thread::sleep(QUIET);
    armed(e);
}

/// The test's trash: the folder moves out of the vault, beside it.
fn bin(path: &Path) -> Result<(), String> {
    let name = path.file_name().ok_or("no name")?.to_string_lossy();
    let to = path.parent().and_then(Path::parent).ok_or("no parent")?;
    fs::rename(path, to.join(format!("trash-{name}"))).map_err(|error| error.to_string())
}

#[test]
fn a_folder_made_outside_the_app_gets_its_records_pushed_once() {
    let (mut e, _notes, _store) = opened_with(move_to_trash);
    for made in [
        "Made/Inner/Deep",
        ".hidden/x",
        "canvases/x",
        "attachments/x",
    ] {
        fs::create_dir_all(e.vault.join(made)).unwrap();
    }
    let all = ["Made", "Made/Inner", "Made/Inner/Deep"];
    until("the found folders' records", || {
        all.iter()
            .all(|path| recorded(&e).iter().any(|at| at == path))
    });
    let pushes: Vec<_> = all.iter().map(|path| queued(&e, path)).collect();
    assert!(pushes.iter().all(Option::is_some), "{pushes:?}");

    fs::write(e.vault.join("Made/Inner/n.md"), "n").unwrap();
    settled(&mut e);
    let again: Vec<_> = all.iter().map(|path| queued(&e, path)).collect();
    assert_eq!(again, pushes, "no second push");
    let records = recorded(&e);
    assert!(
        !records
            .iter()
            .any(|path| [".hidden", "canvases", "attachments"]
                .iter()
                .any(|hidden| path.starts_with(hidden))),
        "{records:?}"
    );
}

#[test]
fn a_folder_removed_outside_the_app_loses_its_records_after_the_settle() {
    let (mut e, notes, _store) = opened_with(move_to_trash);
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Gone").unwrap();
    notes.create_folder(&open, "Gone/Sub").unwrap();
    notes.create_folder(&open, "Kept").unwrap();
    settled(&mut e);
    assert_eq!(recorded(&e), ["Gone", "Gone/Sub", "Kept"]);

    let removed = Instant::now();
    fs::remove_dir_all(e.vault.join("Gone")).unwrap();
    until("the removed folder's records", || recorded(&e) == ["Kept"]);
    assert!(removed.elapsed() >= DIR_UNLINK_SETTLE);
    for path in ["Gone", "Gone/Sub"] {
        let push = queued(&e, path).map(|(_, op)| op);
        assert_eq!(push.as_deref(), Some("delete"), "{path}");
    }
}

#[test]
fn a_folder_removed_and_made_again_at_once_keeps_its_record() {
    let (mut e, notes, _store) = opened_with(move_to_trash);
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Swap").unwrap();
    settled(&mut e);
    let push = queued(&e, "Swap");

    fs::remove_dir(e.vault.join("Swap")).unwrap();
    fs::create_dir(e.vault.join("Swap")).unwrap();
    settled(&mut e);
    assert_eq!(recorded(&e), ["Swap"]);
    assert_eq!(queued(&e, "Swap"), push);
}

#[test]
fn the_apps_folder_delete_writes_one_tombstone() {
    let (mut e, notes, _store) = opened_with(bin);
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Work/Sub").unwrap();
    notes.create_folder(&open, "Work").unwrap();
    settled(&mut e);

    notes.delete_folder(&open, "Work").unwrap();
    let tombstones: Vec<_> = ["Work", "Work/Sub"]
        .iter()
        .map(|path| queued(&e, path))
        .collect();
    assert!(
        (tombstones.iter()).all(|push| push.as_ref().is_some_and(|(_, op)| op == "delete")),
        "{tombstones:?}"
    );
    settled(&mut e);
    let again: Vec<_> = ["Work", "Work/Sub"]
        .iter()
        .map(|path| queued(&e, path))
        .collect();
    assert_eq!(again, tombstones, "no second tombstone");
    assert_eq!(recorded(&e), Vec::<String>::new());
}

/// A pulled delete with no clock, of a folder with no record here, leaves no tombstone: the
/// watcher finding the folder while the delete applies must not record it, or the prune takes it
/// for made again and keeps it, and the record pushes it back over the delete.
#[test]
fn a_folder_found_while_its_pulled_delete_applies_gets_no_record_and_goes() {
    let (mut e, notes, _store) = opened_with(move_to_trash);
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Old").unwrap();
    settled(&mut e);
    // As a pull applies a delete that carries no clock (`apply_tombstone`): the record and its
    // projection deleted and its queued push dropped, no tombstone clock kept.
    (e.core().db_handle())
        .call_blocking(|conn| {
            mark_deleted(conn, "folder_config", "Old", 1, None, 1)?;
            projectors::delete(conn, "folder_config", "Old", 1)?;
            let sql = "DELETE FROM outbox WHERE item_type = 'folder_config' AND item_id = 'Old'";
            conn.execute(sql, []).unwrap();
            Ok(())
        })
        .unwrap();
    let quiet = Quiet {
        window: Duration::ZERO,
        timeout: Duration::from_secs(1),
    };
    // Between the prune's wait and its check, the watcher finds the folder and is answered.
    let mut found = |_: &str| {
        fs::remove_dir(e.vault.join("Old")).unwrap();
        fs::create_dir(e.vault.join("Old")).unwrap();
        settled(&mut e);
    };
    let removed = notes
        .prune_deleted_folders_checked(&open, "Old", true, quiet, &mut found)
        .unwrap();
    assert_eq!(removed, ["Old"]);
    assert!(!e.vault.join("Old").exists());
    assert_eq!(recorded(&e), Vec::<String>::new());
    assert_eq!(queued(&e, "Old"), None, "nothing pushed back");
}
