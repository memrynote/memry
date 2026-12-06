//! An attachment block copied from one note and pasted into another (#7195), on a real vault:
//! the ref the receiving note gets has to name a file that is in the receiving vault.
//!
//! | Test                                                          | Guard                         |
//! | ------------------------------------------------------------- | ----------------------------- |
//! | same vault: the ref names the source file, nothing is copied  | `relative_ref` of the source  |
//! | another vault: the file is copied into the receiving note     | `save`, the registry check    |
//! | a missing file, an unknown vault or a climbing ref is refused | `resolve`, the registry check |

use crate::vault_env;

use std::fs;
use std::path::{Path, PathBuf};

use memry_desktop::attachments::{self, PasteFailure, PastedAttachmentSource};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::read;
use memry_desktop::session::OpenVault;
use vault_env::{Env, env, indexed};

const COPIED_REF: &str = "../attachments/src-note/k3f9x2-photo.png";

struct Setup {
    e: Env,
    open: OpenVault,
    /// `Deep/Folder/Target.md` of the open vault.
    target: String,
    /// Holds `vault/`, a second vault with `attachments/src-note/k3f9x2-photo.png`, and
    /// `secret.png` next to it.
    root: tempfile::TempDir,
}

impl Setup {
    fn new() -> Self {
        let mut e = env(|store| Some(NotesIdentity::new(store)));
        e.write("Deep/Folder/Target.md", "Target\n");
        e.write("Sub/Source.md", "Source\n");
        e.open();
        e.facts_until(indexed);
        let open = e.session.current().expect("open");
        let target = read::get_by_path(&open, "Deep/Folder/Target.md", None)
            .unwrap()
            .expect("target")
            .id;
        let root = tempfile::tempdir().unwrap();
        put(
            root.path(),
            "vault/attachments/src-note/k3f9x2-photo.png",
            b"photo-bytes",
        );
        put(root.path(), "secret.png", b"outside");
        Self {
            e,
            open,
            target,
            root,
        }
    }

    fn other(&self) -> PathBuf {
        self.root.path().join("vault")
    }

    fn source_in(&self, vault: &Path) -> PastedAttachmentSource {
        PastedAttachmentSource {
            vault_path: vault.to_string_lossy().into_owned(),
            note_path: "Sub/Source.md".to_owned(),
            note_id: "src-note".to_owned(),
        }
    }

    fn adopt(
        &self,
        known: &[PathBuf],
        reference: &str,
        source: &PastedAttachmentSource,
    ) -> Result<String, PasteFailure> {
        attachments::adopt_pasted(&self.open, known, &self.target, reference, source)
    }

    /// The file a ref written in the target note names.
    fn named(&self, reference: &str) -> PathBuf {
        self.e.vault.join("Deep/Folder").join(reference)
    }
}

fn put(root: &Path, rel: &str, bytes: &[u8]) {
    let path = root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
}

#[test]
fn same_vault_the_ref_names_the_source_file_and_nothing_is_copied() {
    let s = Setup::new();
    put(
        &s.e.vault,
        "attachments/src-note/k3f9x2-photo.png",
        b"photo-bytes",
    );
    let source = s.source_in(&s.e.vault);

    let reference = s.adopt(&[], COPIED_REF, &source).unwrap();

    assert_eq!(reference, "../../attachments/src-note/k3f9x2-photo.png");
    assert_eq!(fs::read(s.named(&reference)).unwrap(), b"photo-bytes");
    assert!(!s.e.vault.join("attachments").join(&s.target).exists());
}

#[test]
fn another_vault_the_file_is_copied_into_the_receiving_note() {
    let s = Setup::new();
    let source = s.source_in(&s.other());

    let reference = s.adopt(&[s.other()], COPIED_REF, &source).unwrap();

    let copied = s.named(&reference);
    assert_eq!(
        copied.parent().unwrap().canonicalize().unwrap(),
        s.e.vault
            .join("attachments")
            .join(&s.target)
            .canonicalize()
            .unwrap()
    );
    let name = copied.file_name().unwrap().to_string_lossy().into_owned();
    assert!(
        name.ends_with("-photo.png") && name.len() == "k3f9x2-photo.png".len(),
        "{name}"
    );
    assert_eq!(fs::read(&copied).unwrap(), b"photo-bytes");
}

#[test]
fn a_missing_file_an_unknown_vault_or_a_climbing_ref_is_refused() {
    let s = Setup::new();
    let source = s.source_in(&s.other());
    let known = [s.other()];
    let missing = PasteFailure::SourceMissing;

    assert_eq!(s.adopt(&[], COPIED_REF, &source), Err(missing));
    assert_eq!(s.adopt(&known, "../../secret.png", &source), Err(missing));
    fs::remove_dir_all(s.other().join("attachments")).unwrap();
    assert_eq!(s.adopt(&known, COPIED_REF, &source), Err(missing));
    assert!(!s.e.vault.join("attachments").join(&s.target).exists());
}
