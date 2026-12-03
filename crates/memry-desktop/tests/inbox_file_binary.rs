//! A file capture filed into a folder (`fileBinaryToFolder`, `inbox/filing.ts:651`) moves its
//! file there (`filing.ts:696-706`) on a real vault: no copy is made under the filing lock, and a
//! filing that fails or crashes after the move leaves the capture whole, so a retry into another
//! folder leaves one file.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::services::inbox_items::{FileResponse, FileTarget, InboxItems};

use crate::vault_env::{Env, env, indexed};

const CLIP: &[u8] = b"\x00\x00\x00\x18ftypmp42 not really a video";

struct Vault {
    e: Env,
    notes: Arc<NotesService>,
    store: Arc<dyn SecureStore>,
    items: InboxItems,
}

fn opened() -> Vault {
    let kept = Mutex::new(None);
    let mut e = env(|store| {
        *kept.lock().unwrap() = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    let store: Arc<dyn SecureStore> = kept.into_inner().unwrap().expect("the store");
    e.write("Target.md", "First line\n");
    e.open();
    e.facts_until(indexed);
    let notes = NotesService::new(e.tier.clone(), store.clone());
    let items = InboxItems::open(&e.session.current().unwrap(), store.clone()).unwrap();
    Vault {
        e,
        notes,
        store,
        items,
    }
}

impl Vault {
    /// A video capture of `CLIP` under `attachments/inbox/<id>/clip.mp4`, as a capture stores
    /// it; its id and vault-relative file.
    fn capture(&self) -> (String, String) {
        let open = self.e.session.current().unwrap();
        let inbox = open.vault.inbox(self.store.clone()).unwrap();
        let id = inbox.new_id();
        let rel = format!("attachments/inbox/{id}/clip.mp4");
        std::fs::create_dir_all(self.e.vault.join(format!("attachments/inbox/{id}"))).unwrap();
        std::fs::write(self.e.vault.join(&rel), CLIP).unwrap();
        inbox
            .capture_file(
                id.clone(),
                "video/mp4".to_owned(),
                "clip.mp4".to_owned(),
                CLIP.len() as u64,
                rel.clone(),
                None,
                None,
                None,
            )
            .unwrap();
        (id, rel)
    }

    fn file(&self, id: &str, folder: &str) -> FileResponse {
        let open = self.e.session.current().unwrap();
        let target = FileTarget::Folder {
            path: folder.to_owned(),
            tags: Vec::new(),
        };
        self.items
            .file(&self.notes, &open, id.to_owned(), target, false)
            .response
    }

    /// The files in the vault folder `folder`, sorted; none when it is missing.
    fn names_in(&self, folder: &str) -> Vec<String> {
        let mut names: Vec<String> = match std::fs::read_dir(self.e.vault.join(folder)) {
            Ok(entries) => entries
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect(),
            Err(_) => Vec::new(),
        };
        names.sort();
        names
    }

    fn journal(&self, id: &str) -> std::path::PathBuf {
        self.e
            .vault
            .join(".memry/inbox-filing")
            .join(format!("{id}.json"))
    }

    /// The state a crash right after a folder filing's move leaves: the file in `folder` as the
    /// journal names it, and nothing in the inbox.
    fn crashed_after_the_move(&self, id: &str, source: &str, folder: &str) -> String {
        let file = format!("{folder}/clip.mp4");
        std::fs::create_dir_all(self.e.vault.join(folder)).unwrap();
        std::fs::rename(self.e.vault.join(source), self.e.vault.join(&file)).unwrap();
        self.write_journal(id, folder, &file);
        file
    }

    /// A folder filing's journal, in the shape `.memry/inbox-filing/<id>.json` ships.
    fn write_journal(&self, id: &str, folder: &str, file: &str) {
        std::fs::create_dir_all(self.e.vault.join(".memry/inbox-filing")).unwrap();
        let journal = serde_json::json!({ "noteId": "", "folder": folder, "file": file });
        std::fs::write(self.journal(id), journal.to_string()).unwrap();
    }

    /// Every filed mark fails, as a crash between the move and the mark would.
    fn crash_filed_marks(&self) {
        self.db(
            "CREATE TRIGGER crash_mid_file BEFORE UPDATE OF filed_at ON inbox_items
               WHEN NEW.filed_at IS NOT NULL
               BEGIN SELECT RAISE(ABORT, 'crash between steps'); END",
        );
    }

    fn heal_filed_marks(&self) {
        self.db("DROP TRIGGER crash_mid_file");
    }

    fn db(&self, sql: &'static str) {
        let open = self.e.session.current().unwrap();
        open.vault
            .db_handle()
            .call_blocking(move |conn| {
                conn.execute_batch(sql).unwrap();
                Ok(())
            })
            .unwrap();
    }

    fn filed_to(&self, id: &str) -> Option<String> {
        let item = self.items.get(id.to_owned()).unwrap().expect("the capture");
        item.filed_at?;
        item.filed_to
    }
}

fn modified(path: &Path) -> SystemTime {
    std::fs::metadata(path).unwrap().modified().unwrap()
}

/// `rename(sourcePath, finalPath)`: the filed file is the capture's own file, moved, so a large
/// video holds the filing lock no longer than a small one. A copy would be a new file with a
/// new modified time.
#[test]
fn a_folder_filing_moves_the_capture_file_instead_of_copying_it() {
    let v = opened();
    let (id, source) = v.capture();
    let old = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000_000);
    std::fs::File::options()
        .write(true)
        .open(v.e.vault.join(&source))
        .unwrap()
        .set_modified(old)
        .unwrap();
    #[cfg(unix)]
    let inode = {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(v.e.vault.join(&source)).unwrap().ino()
    };

    let response = v.file(&id, "Media");

    assert!(response.success, "{response:?}");
    let filed = response.filed_to.expect("the filed file");
    assert!(filed.starts_with("Media/"), "{filed}");
    let on_disk = v.e.vault.join(&filed);
    assert_eq!(std::fs::read(&on_disk).unwrap(), CLIP);
    assert_eq!(
        modified(&on_disk),
        old,
        "the capture's own file, not a copy"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        assert_eq!(std::fs::metadata(&on_disk).unwrap().ino(), inode);
    }
    assert_eq!(v.filed_to(&id), Some(filed));
    assert!(!v.e.vault.join(format!("attachments/inbox/{id}")).exists());
    assert!(!v.journal(&id).exists());
}

/// A filed mark that fails after the move puts the file back with the capture at once; filing
/// it again into another folder leaves one file there and none in the first folder.
#[test]
fn a_failed_filing_retried_into_another_folder_leaves_one_file() {
    let v = opened();
    let (id, source) = v.capture();
    v.crash_filed_marks();

    let failed = v.file(&id, "Media");

    assert!(!failed.success, "{failed:?}");
    assert_eq!(std::fs::read(v.e.vault.join(&source)).unwrap(), CLIP);
    assert!(v.names_in("Media").is_empty(), "{:?}", v.names_in("Media"));
    assert_eq!(v.filed_to(&id), None);
    v.heal_filed_marks();

    let retried = v.file(&id, "Other");

    assert!(retried.success, "{retried:?}");
    assert!(v.names_in("Media").is_empty(), "{:?}", v.names_in("Media"));
    assert_eq!(v.names_in("Other").len(), 1, "{:?}", v.names_in("Other"));
    let filed = retried.filed_to.expect("the filed file");
    assert_eq!(std::fs::read(v.e.vault.join(&filed)).unwrap(), CLIP);
    assert_eq!(v.filed_to(&id), Some(filed));
    assert!(!v.e.vault.join(format!("attachments/inbox/{id}")).exists());
    assert!(!v.journal(&id).exists());
}

/// A crash right after the move leaves the file where the journal names it and none in the
/// inbox. Filing again, into another folder or the same one, files that file with no second one.
#[test]
fn a_crash_after_the_move_files_the_moved_file_on_a_retry() {
    let v = opened();
    let (elsewhere, source) = v.capture();
    let moved = v.crashed_after_the_move(&elsewhere, &source, "Media");
    let (same, other_source) = v.capture();

    let retried = v.file(&elsewhere, "Other");

    assert!(retried.success, "{retried:?}");
    assert!(!v.e.vault.join(&moved).exists(), "no copy left in Media");
    let filed = retried.filed_to.expect("the filed file");
    assert!(filed.starts_with("Other/"), "{filed}");
    assert_eq!(std::fs::read(v.e.vault.join(&filed)).unwrap(), CLIP);
    assert_eq!(v.names_in("Other").len(), 1, "{:?}", v.names_in("Other"));
    assert!(!v.journal(&elsewhere).exists());

    v.crashed_after_the_move(&same, &other_source, "Kept");
    let again = v.file(&same, "Kept");

    assert!(again.success, "{again:?}");
    assert_eq!(v.names_in("Kept").len(), 1, "{:?}", v.names_in("Kept"));
    let filed = again.filed_to.expect("the filed file");
    assert_eq!(std::fs::read(v.e.vault.join(&filed)).unwrap(), CLIP);
    assert_eq!(v.filed_to(&same), Some(filed));
}

/// Archiving a capture whose filing crashed after the move brings its file back to it, so the
/// archived capture keeps its file and no stray one is left in the folder.
#[test]
fn archiving_after_a_crashed_move_brings_the_file_back() {
    let v = opened();
    let (id, source) = v.capture();
    v.crashed_after_the_move(&id, &source, "Media");

    let archived = v.items.archive(id.clone()).response;

    assert!(archived.success, "{archived:?}");
    assert_eq!(std::fs::read(v.e.vault.join(&source)).unwrap(), CLIP);
    assert!(v.names_in("Media").is_empty(), "{:?}", v.names_in("Media"));
    assert!(!v.journal(&id).exists());
}

/// A filing that copied (a rename across volumes) and crashed before the filed mark leaves the
/// copy beside the inbox file. Filing again into another folder removes that copy when it still
/// equals the capture's file, and keeps one the user changed since.
#[test]
fn a_left_copy_goes_on_a_retry_elsewhere_unless_it_was_changed() {
    let v = opened();
    let (equal, _) = v.capture();
    let (changed, _) = v.capture();
    std::fs::create_dir_all(v.e.vault.join("Media")).unwrap();
    std::fs::write(v.e.vault.join("Media/equal.mp4"), CLIP).unwrap();
    std::fs::write(v.e.vault.join("Media/changed.mp4"), b"edited since").unwrap();
    v.write_journal(&equal, "Media", "Media/equal.mp4");
    v.write_journal(&changed, "Media", "Media/changed.mp4");

    let first = v.file(&equal, "Other");
    let second = v.file(&changed, "Other");

    assert!(first.success, "{first:?}");
    assert!(second.success, "{second:?}");
    assert_eq!(v.names_in("Media"), ["changed.mp4"]);
    assert_eq!(
        std::fs::read(v.e.vault.join("Media/changed.mp4")).unwrap(),
        b"edited since"
    );
    assert_eq!(v.names_in("Other").len(), 2, "{:?}", v.names_in("Other"));
}

/// A moved file that cannot go back to the inbox (here a file holds the inbox folder's name)
/// stays journaled: filing into another folder refuses and leaves it where it is, and once it
/// can go back the filing goes through with one file.
#[test]
fn a_moved_file_that_cannot_go_back_refuses_a_filing_elsewhere() {
    let v = opened();
    let (id, source) = v.capture();
    let moved = v.crashed_after_the_move(&id, &source, "Media");
    let inbox = v.e.vault.join(format!("attachments/inbox/{id}"));
    std::fs::remove_dir(&inbox).unwrap();
    std::fs::write(&inbox, b"in the way").unwrap();

    let refused = v.file(&id, "Other");

    assert!(!refused.success, "{refused:?}");
    assert!(
        refused
            .error
            .as_deref()
            .is_some_and(|error| error.contains(&moved)),
        "{refused:?}"
    );
    assert_eq!(std::fs::read(v.e.vault.join(&moved)).unwrap(), CLIP);
    assert!(v.names_in("Other").is_empty(), "{:?}", v.names_in("Other"));
    assert!(v.journal(&id).is_file());
    std::fs::remove_file(&inbox).unwrap();

    let retried = v.file(&id, "Other");

    assert!(retried.success, "{retried:?}");
    assert!(v.names_in("Media").is_empty(), "{:?}", v.names_in("Media"));
    assert_eq!(v.names_in("Other").len(), 1, "{:?}", v.names_in("Other"));
}

/// A capture whose file is gone refuses before anything is journaled, so no later filing takes
/// a file that lands at the name it would have used.
#[test]
fn a_capture_without_its_file_refuses_and_journals_no_name() {
    let v = opened();
    let (id, source) = v.capture();
    std::fs::remove_file(v.e.vault.join(&source)).unwrap();

    let refused = v.file(&id, "Media");

    assert!(!refused.success, "{refused:?}");
    assert!(v.names_in("Media").is_empty(), "{:?}", v.names_in("Media"));
    let journal = std::fs::read_to_string(v.journal(&id)).unwrap_or_default();
    assert!(!journal.contains("\"file\""), "{journal}");
}
