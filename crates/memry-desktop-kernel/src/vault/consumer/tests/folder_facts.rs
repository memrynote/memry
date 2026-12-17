//! Folder facts applied by the shipped notes identity (`folder_records`), one at a time, over a
//! real `data.db` and real folders: the case and Unicode scope of the recorded, deleted and gone
//! checks, a core refusal kept rather than retried, and a recorded folder not walked again.

use std::fs;

use super::*;
use crate::notes::identity::NotesIdentity;

struct Folders {
    f: Fixture,
    applier: Applier,
    writer: Arc<NotesWriter>,
}

fn folders() -> Folders {
    let f = fixture();
    let identity = NotesIdentity::new(f.store.clone());
    let applier = applier(&f.root, &f.vault, &f.store, &f.rows, identity);
    let writer = f.vault.notes_writer(f.store.clone()).unwrap();
    Folders { f, applier, writer }
}

impl Folders {
    fn found(&self, path: &str) -> Step {
        let path = path.to_owned();
        self.applier.apply(VaultEvent::FolderFound { path })
    }

    fn gone(&self, path: &str) -> Step {
        let path = path.to_owned();
        self.applier.apply(VaultEvent::FolderGone { path })
    }

    fn record(&self, path: &str) {
        self.writer.create_folder(path.into(), None).unwrap();
    }

    fn mkdir(&self, path: &str) {
        fs::create_dir_all(self.f.root.join(path)).unwrap();
    }

    fn live(&self) -> Vec<String> {
        let mut live: Vec<String> = (self.f.vault.notes().folders().unwrap().into_iter())
            .map(|folder| folder.path)
            .collect();
        live.sort();
        live
    }

    /// Whether the vault's volume tells `Work` from `work` (Linux), unlike APFS and NTFS.
    fn case_sensitive(&self) -> bool {
        let probe = self.f.root.join("Case-Probe");
        fs::write(&probe, "").unwrap();
        let sensitive = !self.f.root.join("case-probe").exists();
        fs::remove_file(probe).unwrap();
        sensitive
    }
}

/// A peer deleted `Work` while the disk holds `work`; the next touch of `work` does not bring
/// the deleted folder back.
#[test]
fn a_found_folder_deleted_in_another_case_gets_no_record() {
    let t = folders();
    t.record("Work");
    t.writer.delete_folder("Work".into()).unwrap();
    t.mkdir("work");
    assert_eq!(t.found("work"), Step::Done);
    assert_eq!(t.live(), Vec::<String>::new());
}

/// `rm -r work` while the record says `Work`: its records go, as `Work`'s removal would take
/// them.
#[test]
fn a_folder_removed_in_another_case_loses_its_records() {
    let t = folders();
    t.record("Work");
    t.record("Work/Sub");
    t.record("Kept");
    t.mkdir("Kept");
    assert_eq!(t.gone("work"), Step::Done);
    assert_eq!(t.live(), ["Kept"]);
}

/// An outside `mv Work work`: found `work`, then `Work` gone. A volume that folds names holds
/// one folder, which keeps its record; a case-sensitive one ends with `work`'s record only.
#[test]
fn an_outside_case_rename_leaves_the_record_of_the_folder_on_disk() {
    let t = folders();
    t.record("Work");
    t.mkdir("work");
    let sensitive = t.case_sensitive();
    assert_eq!(t.found("work"), Step::Done);
    let both: &[&str] = if sensitive {
        &["Work", "work"]
    } else {
        &["Work"]
    };
    assert_eq!(t.live(), both, "case-sensitive: {sensitive}");
    assert_eq!(t.gone("Work"), Step::Done);
    let after = if sensitive { "work" } else { "Work" };
    assert_eq!(t.live(), [after], "case-sensitive: {sensitive}");
}

/// A note the core holds in the folder and no file row names (pulled before its file is
/// written): the core keeps the records, which is an answer, not a failure to retry.
#[test]
fn a_folder_whose_core_holds_a_note_keeps_its_records_without_a_retry() {
    let t = folders();
    t.record("Held");
    t.writer
        .create("Ghost".into(), Some("Held".into()))
        .unwrap();
    assert_eq!(t.gone("Held"), Step::Done);
    assert_eq!(t.live(), ["Held"]);
}

/// A recorded folder's fact (Windows reports the parent on every change of a child) does not
/// walk its subtree; the child's own fact records the child.
#[test]
fn a_recorded_folder_is_not_walked_again() {
    let t = folders();
    t.record("Parent");
    t.mkdir("Parent/Child");
    assert_eq!(t.found("Parent"), Step::Done);
    assert_eq!(t.live(), ["Parent"]);
    assert_eq!(t.found("Parent/Child"), Step::Done);
    assert_eq!(t.live(), ["Parent", "Parent/Child"]);
}
