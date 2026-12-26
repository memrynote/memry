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

    fn folder_changes(&mut self) -> Vec<String> {
        self.f
            .facts()
            .into_iter()
            .filter_map(|fact| match fact {
                Applied::FolderChanged { path } => Some(path),
                _ => None,
            })
            .collect()
    }

    fn opened(&self) {
        self.applier.identity.opened(&self.applier.ctx());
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
    let mut t = folders();
    t.record("Parent");
    t.mkdir("Parent");
    t.opened();
    t.mkdir("Parent/Child");
    assert_eq!(t.found("Parent"), Step::Done);
    assert_eq!(t.live(), ["Parent"]);
    assert_eq!(
        t.folder_changes(),
        Vec::<String>::new(),
        "exact recorded parent touch publishes no FolderChanged"
    );
    assert_eq!(t.found("Parent/Child"), Step::Done);
    assert_eq!(t.live(), ["Parent", "Parent/Child"]);
    assert_eq!(t.folder_changes(), ["Parent/Child"]);
}

#[test]
fn unmaterialized_recorded_folder_appearing_on_disk_refreshes_once_and_marks_receipt() {
    let mut t = folders();
    t.record("Remote");
    t.mkdir("Remote");

    assert_eq!(t.found("Remote"), Step::Done);
    assert_eq!(t.folder_changes(), ["Remote"]);
    assert_eq!(
        t.f.vault.note_files().list_folders_on_disk().unwrap(),
        ["Remote"]
    );

    assert_eq!(t.found("Remote"), Step::Done);
    assert_eq!(t.folder_changes(), Vec::<String>::new());
}

#[test]
fn external_delete_of_folder_held_by_core_note_still_refreshes_sidebar() {
    let mut t = folders();
    t.mkdir("Held");
    assert_eq!(t.found("Held"), Step::Done);
    let _ = t.folder_changes();
    t.writer
        .create("Ghost".into(), Some("Held".into()))
        .unwrap();

    fs::remove_dir(t.f.root.join("Held")).unwrap();
    assert_eq!(t.gone("Held"), Step::Done);
    assert_eq!(t.live(), ["Held"]);
    assert_eq!(t.folder_changes(), ["Held"]);

    t.mkdir("Held");
    assert_eq!(t.found("Held"), Step::Done);
    assert_eq!(t.folder_changes(), ["Held"]);
    assert_eq!(t.found("Held"), Step::Done);
    assert_eq!(t.folder_changes(), Vec::<String>::new());
}

#[test]
fn new_empty_folder_and_removed_folder_publish_folder_changed() {
    let mut t = folders();
    t.mkdir("Solo");
    assert_eq!(t.found("Solo"), Step::Done);
    assert_eq!(t.live(), ["Solo"]);
    assert_eq!(t.folder_changes(), ["Solo"]);

    assert_eq!(t.found("Solo"), Step::Done);
    assert_eq!(t.folder_changes(), Vec::<String>::new());

    fs::remove_dir(t.f.root.join("Solo")).unwrap();
    assert_eq!(t.gone("Solo"), Step::Done);
    assert_eq!(t.live(), Vec::<String>::new());
    assert_eq!(t.folder_changes(), ["Solo"]);
}

#[test]
fn recreated_tombstoned_folder_publishes_once_and_not_on_second_touch() {
    let mut t = folders();
    t.record("Old");
    t.writer.delete_folder("Old".into()).unwrap();
    t.mkdir("Old");

    assert_eq!(t.found("Old"), Step::Done);
    assert_eq!(t.live(), Vec::<String>::new(), "tombstone blocks re-record");
    assert_eq!(t.folder_changes(), ["Old"]);

    assert_eq!(t.found("Old"), Step::Done);
    assert_eq!(
        t.folder_changes(),
        Vec::<String>::new(),
        "second touch of unseen-record folder must not spam"
    );

    fs::remove_dir(t.f.root.join("Old")).unwrap();
    assert_eq!(t.gone("Old"), Step::Done);
    assert_eq!(
        t.folder_changes(),
        ["Old"],
        "removing a seen unrecorded folder refreshes sidebar"
    );
}

#[test]
fn non_folder_file_gone_publishes_no_folder_changed() {
    let mut t = folders();
    assert_eq!(t.gone("draft.txt"), Step::Done);
    assert_eq!(t.folder_changes(), Vec::<String>::new());
}

#[test]
fn unrecorded_empty_folder_seen_then_removed_publishes_folder_changed() {
    let mut t = folders();
    t.mkdir(" pad");
    assert_eq!(t.found(" pad"), Step::Done);
    assert_eq!(t.live(), Vec::<String>::new());
    assert_eq!(t.folder_changes(), [" pad"]);

    fs::remove_dir(t.f.root.join(" pad")).unwrap();
    assert_eq!(t.gone(" pad"), Step::Done);
    assert_eq!(t.folder_changes(), [" pad"]);

    assert_eq!(t.gone(" pad"), Step::Done);
    assert_eq!(t.folder_changes(), Vec::<String>::new());
}

#[test]
fn case_only_external_rename_refreshes_once_and_does_not_spam() {
    let mut t = folders();
    t.record("Work");
    t.mkdir("Work");
    t.opened();
    assert_eq!(t.found("Work"), Step::Done);
    assert_eq!(t.folder_changes(), Vec::<String>::new());

    fs::rename(t.f.root.join("Work"), t.f.root.join("work")).unwrap();
    assert_eq!(t.found("work"), Step::Done);
    assert_eq!(t.folder_changes(), ["work"]);
    assert_eq!(t.found("work"), Step::Done);
    assert_eq!(t.folder_changes(), Vec::<String>::new());

    fs::rename(t.f.root.join("work"), t.f.root.join("Work")).unwrap();
    assert_eq!(t.found("Work"), Step::Done);
    assert_eq!(t.folder_changes(), ["Work"]);
    assert_eq!(t.found("Work"), Step::Done);
    assert_eq!(t.folder_changes(), Vec::<String>::new());
}
