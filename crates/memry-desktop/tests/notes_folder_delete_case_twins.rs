//! A folder delete that would remove a note filed under another spelling of the folder is
//! refused (Electron b68862090a, #5642). The sidebar draws a folder for each spelling the rows
//! have, but a case-insensitive disk keeps them in one folder: deleting either spelling trashes
//! the one folder, with the notes the other spelling's rows name.
//!
//! | Test                                                              | Rule                        |
//! | ----------------------------------------------------------------- | --------------------------- |
//! | a folder holding a case twin's other spelling is not deleted      | `deleteCaseTwins`, case-blind disks |
//! | a folder holding twins spelled with its own name is deleted       | the guard looks at other spellings only |

#[allow(unused_imports)]
use crate::vault_env;

use std::fs;
use std::path::Path;

use memry_core::domain::note_files::NoteFileStat;
use memry_desktop::notes::error::NotesError;
use vault_env::indexed;

use crate::notes_folder_move::{armed, note, opened_with, rows};

/// The test's trash: the folder moves out of the vault, beside it.
fn bin(path: &Path) -> Result<(), String> {
    let vault = path
        .ancestors()
        .find(|at| at.file_name().is_some_and(|name| name == "vault"))
        .ok_or("not in the vault")?;
    let name = path.file_name().ok_or("no name")?.to_string_lossy();
    let to = vault
        .parent()
        .ok_or("no parent")?
        .join(format!("trash-{name}"));
    fs::rename(path, to).map_err(|error| error.to_string())
}

/// Whether the disk under `dir` answers a name in another case (APFS and NTFS by default).
fn case_blind(dir: &Path) -> bool {
    let probe = dir.join("case-probe");
    fs::write(&probe, "").unwrap();
    let blind = dir.join("CASE-PROBE").exists();
    fs::remove_file(probe).unwrap();
    blind
}

fn listed(dir: &Path) -> Option<Vec<String>> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .ok()?
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    Some(names)
}

/// The disk holds `SuperNotes/` with `a.md` and `real.md`, both notes of their own. A synced
/// twin `upper` is filed under `Supernotes/a.md` (Electron's `twinInOldSpelling`): its row names
/// the other spelling, its file is the one in `SuperNotes/`.
#[test]
fn a_folder_holding_a_case_twins_other_spelling_is_not_deleted() {
    let (mut e, notes, store) = opened_with(bin);
    if !case_blind(&e.vault) {
        return;
    }
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "SuperNotes").unwrap();
    notes.create(&open, note("a", "SuperNotes")).unwrap();
    notes.create(&open, note("real", "SuperNotes")).unwrap();
    drop(open);
    let core = e.core();
    let upper = core
        .notes_writer(store.clone())
        .unwrap()
        .create("a".into(), Some("Supernotes".into()))
        .unwrap();
    core.note_files()
        .upsert_stat(NoteFileStat {
            note_id: upper.clone(),
            path: "Supernotes/a.md".into(),
            file_type: "markdown".into(),
            mime_type: None,
            file_size: Some(1),
            content_hash: None,
            file_hash: None,
            indexed_at: 0,
        })
        .unwrap();
    drop(core);
    e.close();
    e.open();
    e.facts_until(indexed);
    armed(&mut e);
    let before = rows(&e);
    assert!(
        before
            .iter()
            .any(|(id, path)| *id == upper && path == "Supernotes/a.md"),
        "{before:?}"
    );
    let folder = e.vault.join("SuperNotes");
    let files = listed(&folder);
    assert_eq!(
        files.as_deref(),
        Some(&["a.md".to_owned(), "real.md".to_owned()][..])
    );

    let open = e.session.current().unwrap();
    let paths = ["Supernotes", "Supernotes/", "./Supernotes", "SuperNotes"];
    let outcomes: Vec<_> = paths
        .iter()
        .map(|path| {
            // The sidebar's check before the delete, then the delete.
            let checked = notes.check_folder_delete(&open, path);
            let refused = notes.delete_folder(&open, path);
            let kind = matches!(checked, Err(NotesError::FolderCaseTwins))
                && matches!(refused, Err(NotesError::FolderCaseTwins));
            (*path, kind, format!("{refused:?}"))
        })
        .collect();

    assert_eq!(
        (outcomes, listed(&folder), rows(&e)),
        (
            paths
                .iter()
                .map(|path| (*path, true, "Err(FolderCaseTwins)".to_owned()))
                .collect(),
            files,
            before
        )
    );
}

/// Twins spelled with the folder's own name live in it: deleting it takes both.
#[test]
fn a_folder_holding_twins_spelled_with_its_own_name_is_deleted() {
    let (e, notes, _store) = opened_with(bin);
    let open = e.session.current().unwrap();
    notes.create_folder(&open, "Supernotes").unwrap();
    notes.create(&open, note("a", "Supernotes")).unwrap();
    notes.create(&open, note("b", "Supernotes")).unwrap();

    notes.check_folder_delete(&open, "Supernotes").unwrap();
    notes.delete_folder(&open, "Supernotes").unwrap();

    assert!(!e.vault.join("Supernotes").exists());
    assert_eq!(rows(&e), []);
}
