//! Renaming an attachment from its block menu (`attachments::rename`, #3531 14f-2b) on a real
//! vault: the cases of Electron's `attachment-rename.test.ts`, the url shapes of
//! `resolveAttachment`, and the paths a renderer or a synced note body could use to rename
//! something outside the note's own folder.
//!
//! | Test                                                          | Guard                            |
//! | ------------------------------------------------------------- | -------------------------------- |
//! | the file moves and the block gets its new url and name        | `renameAttachment`               |
//! | every url shape names the file, a stale one through self-heal | `resolveAttachment`, #1713       |
//! | a taken name gets a suffix, the same name changes nothing     | `resolveCollision`               |
//! | a refused rename leaves the disk alone                        | owner, name, url checks          |
//! | a link out of the vault is never renamed through              | `resolve_under_root`, file type  |
//! | a link swapped in before the rename is refused                | the recheck before the rename    |
//! | the rename never replaces a file that appears at its target   | `rename_no_replace`              |
//! | a stale url renames only a file that kept its prefix          | prefix-only heal for a write     |
//! | a folder that is a link, even inside the vault, is refused    | no link on the folder path       |
//! | the name on disk, not the url's spelling, keeps its prefix    | the directory entry's name       |

#[allow(unused_imports)]
use crate::device_key;
#[allow(unused_imports)]
use crate::vault_env;

use std::fs;
use std::path::{Path, PathBuf};

use memry_desktop::attachments::{self, AttachmentError, RenamedAttachment};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::read;
use memry_desktop::session::OpenVault;
use vault_env::{Env, env, indexed};

fn names(dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

struct Vault {
    e: Env,
    open: OpenVault,
    /// `notes/My Note.md`.
    note: String,
    /// `Other.md`.
    other: String,
}

impl Vault {
    fn new() -> Self {
        let mut e = env(|store| Some(NotesIdentity::new(store)));
        e.write("notes/My Note.md", "Body\n");
        e.write("Other.md", "Other\n");
        e.open();
        e.facts_until(indexed);
        let open = e.session.current().expect("open");
        let id = |path: &str| {
            read::get_by_path(&open, path, None)
                .unwrap()
                .expect(path)
                .id
        };
        let (note, other) = (id("notes/My Note.md"), id("Other.md"));
        Self {
            e,
            open,
            note,
            other,
        }
    }

    fn folder(&self, note: &str) -> PathBuf {
        self.e.vault.join("attachments").join(note)
    }

    /// Writes `attachments/<note>/<file>` with `bytes`.
    fn attach(&self, note: &str, file: &str, bytes: &[u8]) -> PathBuf {
        fs::create_dir_all(self.folder(note)).unwrap();
        let path = self.folder(note).join(file);
        fs::write(&path, bytes).unwrap();
        path
    }

    fn rename(&self, url: &str, name: &str) -> Result<RenamedAttachment, AttachmentError> {
        attachments::rename(&self.open, &self.note, url, name)
    }
}

#[test]
fn the_file_moves_and_the_block_gets_its_new_url_and_name() {
    let v = Vault::new();
    v.attach(&v.note, "k3f9x2-scan_0031.pdf", b"pdf-bytes");
    let renamed = v
        .rename(
            &format!("../attachments/{}/k3f9x2-scan_0031.pdf", v.note),
            "Invoice March",
        )
        .unwrap();
    assert_eq!(
        renamed,
        RenamedAttachment {
            stored_filename: "k3f9x2-Invoice-March.pdf".into(),
            url: format!("../attachments/{}/k3f9x2-Invoice-March.pdf", v.note),
            name: "Invoice March.pdf".into(),
        }
    );
    assert_eq!(names(&v.folder(&v.note)), ["k3f9x2-Invoice-March.pdf"]);
    assert_eq!(
        fs::read(v.folder(&v.note).join("k3f9x2-Invoice-March.pdf")).unwrap(),
        b"pdf-bytes"
    );
    // The wire shape of `AttachmentRenameResult`.
    let wire = serde_json::to_value(&renamed).unwrap();
    assert_eq!(wire["storedFilename"], "k3f9x2-Invoice-March.pdf");
}

#[test]
fn a_legacy_name_renames_to_whole_graphemes_without_overwriting_a_collision() {
    let v = Vault::new();
    let legacy = format!("abc123-{}.pdf", "a".repeat(180));
    v.attach(&v.note, &legacy, b"original");
    let url = format!("../attachments/{}/{legacy}", v.note);
    let original = attachments::existing(&v.open, &v.note, &url).unwrap();
    assert_eq!(fs::read(original).unwrap(), b"original");
    let stem = "領".repeat(49);
    let taken = v.attach(&v.note, &format!("abc123-{stem}.pdf"), b"taken");
    let requested = format!("{stem}e\u{301}\u{301}.PDF");
    let renamed = v.rename(&url, &requested).unwrap();
    assert_eq!(renamed.name, requested);
    assert_eq!(renamed.stored_filename, format!("abc123-{stem}-2.pdf"));
    assert_eq!(
        fs::read(v.e.vault.join("notes").join(renamed.url)).unwrap(),
        b"original"
    );
    assert_eq!(fs::read(taken).unwrap(), b"taken");
}

#[test]
fn collision_suffix_and_long_extension_share_the_component_budget() {
    let v = Vault::new();
    let ext = "x".repeat(42);
    let old = format!("abc123-old.{ext}");
    v.attach(&v.note, &old, b"original");
    let stem = "領".repeat(50);
    v.attach(&v.note, &format!("abc123-{stem}.{ext}"), b"taken");
    let renamed = v
        .rename(&format!("../attachments/{}/{old}", v.note), &stem)
        .unwrap();
    assert_eq!(
        renamed.stored_filename,
        format!("abc123-{}-2.{ext}", "領".repeat(49))
    );
}

#[test]
fn every_url_shape_names_the_file_a_stale_one_through_self_heal() {
    let v = Vault::new();
    let disk = v.attach(&v.note, "k3f9x2-a.pdf", b"x");
    let folder = v.folder(&v.note);
    let vault_url = |file: &Path| {
        let path = file.to_string_lossy().replace('\\', "/");
        format!("memry-file://local/{}", path.trim_start_matches('/'))
    };
    let shapes = [
        // Mobile's root-relative ref, a percent-encoded one, the legacy absolute URL of this
        // vault, and the one another device wrote for its own vault.
        format!("attachments/{}/k3f9x2-a.pdf", v.note),
        format!("..%2Fattachments/{}/k3f9x2-%61.pdf", v.note),
        vault_url(&disk),
        format!(
            "memry-file://local/Users/else/Vault/attachments/{}/k3f9x2-a.pdf",
            v.note
        ),
    ];
    for (n, url) in shapes.iter().enumerate() {
        let name = format!("v{n}");
        let renamed = v.rename(url, &name).unwrap();
        assert_eq!(
            renamed.stored_filename,
            format!("k3f9x2-{name}.pdf"),
            "{url}"
        );
        assert_eq!(
            names(&folder),
            std::slice::from_ref(&renamed.stored_filename),
            "{url}"
        );
        // Back, for the next shape.
        fs::rename(folder.join(&renamed.stored_filename), &disk).unwrap();
    }

    // Renamed by hand: the block still names the old file, self-heal finds it by its prefix.
    fs::rename(&disk, folder.join("k3f9x2-renamed-by-hand.pdf")).unwrap();
    let renamed = v
        .rename(
            &format!("../attachments/{}/k3f9x2-a.pdf", v.note),
            "invoice",
        )
        .unwrap();
    assert_eq!(renamed.stored_filename, "k3f9x2-invoice.pdf");
    assert_eq!(names(&folder), ["k3f9x2-invoice.pdf"]);
}

#[test]
fn an_extensionless_file_takes_the_candidate_extension_after_a_collision() {
    let v = Vault::new();
    v.attach(&v.note, "abc123-noext", b"original");
    let occupied = v.attach(&v.note, "abc123-report.pdf", b"occupied");
    let url = format!("../attachments/{}/abc123-noext", v.note);
    let renamed = v.rename(&url, "report.pdf").unwrap();

    assert_eq!(fs::read(occupied).unwrap(), b"occupied");
    assert_eq!(renamed.stored_filename, "abc123-report-2.pdf");
    assert_eq!(renamed.name, "report.pdf");
    let moved = attachments::existing(&v.open, &v.note, &renamed.url).unwrap();
    assert_eq!(fs::read(moved).unwrap(), b"original");
}

#[test]
fn a_taken_name_gets_a_suffix_and_the_same_name_changes_nothing() {
    let v = Vault::new();
    let folder = v.folder(&v.note);
    let url = |file: &str| format!("../attachments/{}/{file}", v.note);
    v.attach(&v.note, "one.pdf", b"one");
    v.attach(&v.note, "invoice.pdf", b"kept");
    v.attach(&v.note, "invoice-2.pdf", b"kept too");
    assert_eq!(
        v.rename(&url("one.pdf"), "invoice")
            .unwrap()
            .stored_filename,
        "invoice-3.pdf"
    );
    assert_eq!(fs::read(folder.join("invoice.pdf")).unwrap(), b"kept");
    assert_eq!(fs::read(folder.join("invoice-2.pdf")).unwrap(), b"kept too");
    assert_eq!(fs::read(folder.join("invoice-3.pdf")).unwrap(), b"one");

    // The name it has: no `-2`, nothing moves.
    v.attach(&v.note, "k3f9x2-same.pdf", b"s");
    let renamed = v.rename(&url("k3f9x2-same.pdf"), "same.pdf").unwrap();
    assert_eq!(renamed.stored_filename, "k3f9x2-same.pdf");
    assert_eq!(renamed.name, "same.pdf");
    assert_eq!(
        names(&folder),
        [
            "invoice-2.pdf",
            "invoice-3.pdf",
            "invoice.pdf",
            "k3f9x2-same.pdf"
        ]
    );
}

/// What a refused rename must answer.
type Expected = fn(&AttachmentError) -> bool;

#[test]
fn a_refused_rename_leaves_the_disk_alone() {
    let v = Vault::new();
    v.attach(&v.note, "k3f9x2-scan.pdf", b"x");
    v.attach(&v.other, "k3f9x2-report.pdf", b"y");
    let own = format!("../attachments/{}/k3f9x2-scan.pdf", v.note);
    let long = "n".repeat(201);
    let refused: Vec<(String, &str, Expected)> = vec![
        // Another note's file, through this note's block.
        (
            format!("../attachments/{}/k3f9x2-report.pdf", v.other),
            "x",
            |e| matches!(e, AttachmentError::NotOwned),
        ),
        // A file of the vault outside any attachments folder.
        ("../Other.md".into(), "x", |e| {
            matches!(e, AttachmentError::NotOwned)
        }),
        (
            format!("../attachments/{}/zzzzzz-gone.pdf", v.note),
            "x",
            |e| matches!(e, AttachmentError::FileNotFound),
        ),
        (own.clone(), "   ", |e| {
            matches!(e, AttachmentError::BadName)
        }),
        (own.clone(), &long, |e| {
            matches!(e, AttachmentError::BadName)
        }),
        ("https://example.test/a.pdf".into(), "x", |e| {
            matches!(e, AttachmentError::NotVaultRelative)
        }),
        ("/etc/hosts".into(), "x", |e| {
            matches!(e, AttachmentError::NotVaultRelative)
        }),
        ("\\\\server\\share\\a.pdf".into(), "x", |e| {
            matches!(e, AttachmentError::NotVaultRelative)
        }),
        ("C:/Windows/a.pdf".into(), "x", |e| {
            matches!(e, AttachmentError::NotVaultRelative)
        }),
        ("../../../outside.pdf".into(), "x", |e| {
            matches!(e, AttachmentError::OutsideVault)
        }),
        ("..%2F..%2F..%2Foutside.pdf".into(), "x", |e| {
            matches!(e, AttachmentError::OutsideVault)
        }),
        ("memry-file://local/etc/hosts".into(), "x", |e| {
            matches!(e, AttachmentError::OutsideVault)
        }),
    ];
    for (url, name, expected) in refused {
        let outcome = v.rename(&url, name);
        assert!(
            outcome.as_ref().is_err_and(expected),
            "{url:?} {name:?}: {outcome:?}"
        );
    }
    let unknown = attachments::rename(&v.open, "not-indexed", &own, "x");
    assert!(
        matches!(unknown, Err(AttachmentError::NoteNotFound(_))),
        "{unknown:?}"
    );
    assert_eq!(names(&v.folder(&v.note)), ["k3f9x2-scan.pdf"]);
    assert_eq!(names(&v.folder(&v.other)), ["k3f9x2-report.pdf"]);
}

#[cfg(unix)]
#[test]
fn a_link_out_of_the_vault_is_never_renamed_through() {
    use std::os::unix::fs::symlink;

    let v = Vault::new();
    let outside = tempfile::Builder::new()
        .prefix("memry-outside-")
        .tempdir()
        .unwrap();
    let secret = outside.path().join("k3f9x2-secret.pdf");
    fs::write(&secret, b"secret").unwrap();

    // The file is a link out of the vault.
    fs::create_dir_all(v.folder(&v.note)).unwrap();
    symlink(&secret, v.folder(&v.note).join("k3f9x2-evil.pdf")).unwrap();
    let url = format!("../attachments/{}/k3f9x2-evil.pdf", v.note);
    let outcome = v.rename(&url, "x");
    assert!(
        matches!(outcome, Err(AttachmentError::OutsideVault)),
        "{outcome:?}"
    );

    // A link that stays in the vault is not one of the note's files either.
    let inside = v.attach(&v.other, "k3f9x2-inside.pdf", b"in");
    symlink(&inside, v.folder(&v.note).join("k3f9x2-alias.pdf")).unwrap();
    let url = format!("../attachments/{}/k3f9x2-alias.pdf", v.note);
    let outcome = v.rename(&url, "x");
    assert!(
        matches!(outcome, Err(AttachmentError::FileNotFound)),
        "{outcome:?}"
    );

    // The note's folder is a link out of the vault.
    fs::remove_dir_all(v.folder(&v.note)).unwrap();
    symlink(outside.path(), v.folder(&v.note)).unwrap();
    let url = format!("../attachments/{}/k3f9x2-secret.pdf", v.note);
    let outcome = v.rename(&url, "x");
    assert!(
        matches!(outcome, Err(AttachmentError::OutsideVault)),
        "{outcome:?}"
    );

    assert_eq!(names(outside.path()), ["k3f9x2-secret.pdf"]);
    assert_eq!(names(&v.folder(&v.other)), ["k3f9x2-inside.pdf"]);
}

/// The checks pass, then the note's folder moves out of the vault and a link to it takes its
/// place right before the rename: the recheck refuses it, and the file out there keeps its name
/// (without the recheck the rename goes through the link).
#[cfg(unix)]
#[test]
fn a_link_swapped_in_before_the_rename_is_refused() {
    use std::os::unix::fs::symlink;

    let v = Vault::new();
    let outside = tempfile::Builder::new()
        .prefix("memry-outside-")
        .tempdir()
        .unwrap();
    let moved = outside.path().join("folder");
    v.attach(&v.note, "k3f9x2-scan.pdf", b"x");
    let url = format!("../attachments/{}/k3f9x2-scan.pdf", v.note);
    let folder = v.folder(&v.note);
    let mut swapped = false;
    let outcome = attachments::rename_checked(&v.open, &v.note, &url, "invoice", &mut |_| {
        if !swapped {
            fs::rename(&folder, &moved).unwrap();
            symlink(&moved, &folder).unwrap();
            swapped = true;
        }
    });
    assert!(swapped);
    assert!(outcome.is_err(), "{outcome:?}");
    assert_eq!(names(&moved), ["k3f9x2-scan.pdf"]);
}

#[test]
fn the_rename_never_replaces_a_file_that_appears_at_its_target() {
    let v = Vault::new();
    v.attach(&v.note, "k3f9x2-scan.pdf", b"mine");
    let url = format!("../attachments/{}/k3f9x2-scan.pdf", v.note);
    let mut planted = None;
    let renamed = attachments::rename_checked(&v.open, &v.note, &url, "invoice", &mut |target| {
        if planted.is_none() {
            fs::write(target, b"theirs").unwrap();
            planted = Some(target.to_path_buf());
        }
    })
    .unwrap();
    let planted = planted.unwrap();
    assert_eq!(planted.file_name().unwrap(), "k3f9x2-invoice.pdf");
    assert_eq!(fs::read(&planted).unwrap(), b"theirs");
    assert_eq!(renamed.stored_filename, "k3f9x2-invoice-2.pdf");
    assert_eq!(
        fs::read(v.folder(&v.note).join("k3f9x2-invoice-2.pdf")).unwrap(),
        b"mine"
    );
}

/// Self-heal by the name's end finds another block's file (`bbbbbb-report.pdf` missing, its
/// download pending, `aaaaaa-report.pdf` there): reading it is harmless, renaming it would take
/// the other block's bytes for good. A write follows only a file that kept the url's prefix.
#[test]
fn a_stale_url_renames_only_a_file_that_kept_its_prefix() {
    let v = Vault::new();
    v.attach(&v.note, "aaaaaa-report.pdf", b"a");
    let outcome = v.rename(
        &format!("../attachments/{}/bbbbbb-report.pdf", v.note),
        "mine",
    );
    assert!(
        matches!(outcome, Err(AttachmentError::FileNotFound)),
        "{outcome:?}"
    );
    // A url without a prefix heals by its name only, so it renames nothing either.
    let outcome = v.rename(&format!("../attachments/{}/report.pdf", v.note), "mine");
    assert!(
        matches!(outcome, Err(AttachmentError::FileNotFound)),
        "{outcome:?}"
    );
    assert_eq!(names(&v.folder(&v.note)), ["aaaaaa-report.pdf"]);
}

/// `attachments/<note>` linked to another note's folder inside the vault: the url names this
/// note's folder, the rename would act on the other note's file.
#[cfg(unix)]
#[test]
fn a_folder_that_is_a_link_even_inside_the_vault_is_refused() {
    use std::os::unix::fs::symlink;

    let v = Vault::new();
    v.attach(&v.other, "k3f9x2-report.pdf", b"theirs");
    symlink(v.folder(&v.other), v.folder(&v.note)).unwrap();
    let url = format!("../attachments/{}/k3f9x2-report.pdf", v.note);
    let outcome = v.rename(&url, "stolen");
    assert!(
        matches!(outcome, Err(AttachmentError::NotAFolder)),
        "{outcome:?}"
    );
    assert_eq!(names(&v.folder(&v.other)), ["k3f9x2-report.pdf"]);

    // The attachments folder itself a link to a folder of the vault.
    fs::remove_file(v.folder(&v.note)).unwrap();
    let root = v.e.vault.join("attachments");
    let moved = v.e.vault.join("kept");
    fs::rename(&root, &moved).unwrap();
    symlink(&moved, &root).unwrap();
    let url = format!("attachments/{}/k3f9x2-report.pdf", v.other);
    let outcome = attachments::rename(&v.open, &v.other, &url, "x");
    assert!(
        matches!(outcome, Err(AttachmentError::NotAFolder)),
        "{outcome:?}"
    );
    assert_eq!(names(&moved.join(&v.other)), ["k3f9x2-report.pdf"]);
}

/// On a volume that ignores case the url's `K3F9X2-UPPER.pdf` opens `k3f9x2-upper.pdf`; the
/// rename keeps the prefix the disk has, which self-heal and sync key on.
#[test]
fn the_name_on_disk_not_the_urls_spelling_keeps_its_prefix() {
    let v = Vault::new();
    v.attach(&v.note, "k3f9x2-upper.pdf", b"x");
    if !v.folder(&v.note).join("K3F9X2-UPPER.pdf").exists() {
        return; // A case-sensitive volume: the url names no file.
    }
    let url = format!("../attachments/{}/K3F9X2-UPPER.pdf", v.note);
    let renamed = v.rename(&url, "low").unwrap();
    assert_eq!(renamed.stored_filename, "k3f9x2-low.pdf");
    assert_eq!(names(&v.folder(&v.note)), ["k3f9x2-low.pdf"]);
}

/// Windows drops a trailing dot, so `...pdf.` opens the `.pdf` file; the rename keeps its
/// extension or refuses and leaves the file as it was, and never makes a name without one.
#[cfg(windows)]
#[test]
fn a_trailing_dot_never_drops_the_extension() {
    let v = Vault::new();
    v.attach(&v.note, "k3f9x2-a.pdf", b"x");
    let url = format!("../attachments/{}/k3f9x2-a.pdf.", v.note);
    match v.rename(&url, "b") {
        Ok(renamed) => {
            assert_eq!(renamed.stored_filename, "k3f9x2-b.pdf");
            assert_eq!(names(&v.folder(&v.note)), ["k3f9x2-b.pdf"]);
        }
        Err(error) => {
            assert!(
                matches!(
                    error,
                    AttachmentError::FileNotFound
                        | AttachmentError::OutsideVault
                        | AttachmentError::NotOwned
                ),
                "{error:?}"
            );
            assert_eq!(names(&v.folder(&v.note)), ["k3f9x2-a.pdf"]);
        }
    }
}

/// A link in the note's folder is not the file, even to a sibling there: renaming through it
/// would take another block's file, with another prefix.
#[cfg(unix)]
#[test]
fn a_link_to_a_sibling_in_the_folder_is_refused() {
    let v = Vault::new();
    let real = v.attach(&v.note, "aaaaaa-real.pdf", b"real");
    std::os::unix::fs::symlink(&real, v.folder(&v.note).join("k3f9x2-link.pdf")).unwrap();
    let url = format!("../attachments/{}/k3f9x2-link.pdf", v.note);
    assert!(matches!(
        v.rename(&url, "renamed"),
        Err(AttachmentError::FileNotFound)
    ));
    assert_eq!(
        names(&v.folder(&v.note)),
        ["aaaaaa-real.pdf", "k3f9x2-link.pdf"]
    );
}

/// A FIFO is not a file: opening one to read its identity would wait for a writer forever.
#[cfg(unix)]
#[test]
fn a_fifo_is_refused_without_waiting_on_it() {
    let v = Vault::new();
    let fifo = v.folder(&v.note).join("k3f9x2-pipe.pdf");
    fs::create_dir_all(v.folder(&v.note)).unwrap();
    let made = std::process::Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap();
    assert!(made.success());
    let url = format!("../attachments/{}/k3f9x2-pipe.pdf", v.note);
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = send.send(v.rename(&url, "renamed").map(|_| ()));
    });
    let result = receive
        .recv_timeout(std::time::Duration::from_secs(10))
        .expect("the rename waited on the FIFO");
    assert!(
        matches!(result, Err(AttachmentError::FileNotFound)),
        "{result:?}"
    );
}
