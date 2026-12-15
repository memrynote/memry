//! `notes exists|local-only-count` over notes the headless writer made in a real vault: the
//! golden scenarios cannot make one until `notes create` is ported. Also the app reader's size cap
//! on `notes get|list|update`.

use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::api::auth::LocalDevice;
use memry_core::crypto::sodium;
use memry_core::domain::note_files::NoteFileStat;
use memry_core::domain::notes::identity::Adopted;
use memry_core::domain::notes::journal_day::FileDay;
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::local_only;
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use memry_desktop::session::{HeadlessWriterOpen, open_headless_writer_with_trash};
use memry_desktop::vault::note_file::MAX_NOTE_BYTES;
use memrynote_cli::{CliDeps, CliIo, run_cli};
use serde_json::Value;

/// The device `device-id.pub` names: the public half of the app's key.
fn device() -> LocalDevice {
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    LocalDevice::from_public_key(&public).unwrap()
}

fn remove(path: &Path) -> Result<(), String> {
    std::fs::remove_file(path).map_err(|error| error.to_string())
}

#[derive(Default)]
struct Captured(String);

impl CliIo for Captured {
    fn out(&mut self, line: &str) {
        self.0.push_str(line);
    }
    fn err(&mut self, line: &str) {
        panic!("stderr: {line}");
    }
}

fn cli(deps: &CliDeps, vault: &Path, words: &[&str]) -> String {
    let mut argv = vec!["--json".to_owned(), "--vault".to_owned()];
    argv.push(vault.to_str().unwrap().to_owned());
    argv.extend(words.iter().map(|word| (*word).to_owned()));
    let mut io = Captured::default();
    assert_eq!(run_cli(&argv, &mut io, deps), 0, "{words:?}");
    io.0
}

#[test]
fn exists_and_the_local_only_count_read_the_notes_the_writer_made() {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    let deps = CliDeps {
        data_dir: Some(dir.path().join("appdata")),
        cwd: dir.path().to_path_buf(),
        home: None,
        electron_profile: None,
        version: String::new(),
    };
    // The command line's own open initialises the vault.
    assert_eq!(
        cli(&deps, &vault, &["notes", "local-only-count"]),
        r#"{"count":0}"#
    );

    let ids = {
        let HeadlessWriterOpen::Opened(w) =
            open_headless_writer_with_trash(&vault, device(), remove).unwrap()
        else {
            panic!("the open was refused");
        };
        let note = |title: &str, folder: &str| NewNoteFile {
            title: title.into(),
            content: "body\n".into(),
            folder: Some(folder.into()),
            ..NewNoteFile::default()
        };
        let alpha = w.notes.create(&w.open, note("Alpha", "projects")).unwrap();
        let beta = w.notes.create(&w.open, note("Beta", "notes")).unwrap();
        assert_eq!(alpha.path, "projects/Alpha.md");
        assert_eq!(beta.path, "notes/Beta.md");
        local_only::set(&w.open, &alpha.id, true, None).unwrap();
        // A day as the app's open walk takes its file (adopted, then its file row): the
        // headless writer creates no day (`create_day` takes its writers from the store, which
        // holds no key there).
        std::fs::create_dir_all(vault.join("journal")).unwrap();
        std::fs::write(vault.join("journal/2026-01-02.md"), "day\n").unwrap();
        let day = FileDay {
            path: "journal/2026-01-02.md",
            date: "2026-01-02",
            title: "2026-01-02",
            folder_path: Some("journal"),
            body: "day\n",
            tags: &[],
            properties: None,
            aliases: None,
            created_ms: 0,
            modified_ms: 0,
            electron_db_beside: false,
        };
        let writer = w.open.vault.notes_writer_for(&device());
        let Adopted::Created(day) = writer.adopt_day(day, None, None).unwrap() else {
            panic!("no day created");
        };
        let stat = NoteFileStat {
            note_id: day.clone(),
            path: "journal/2026-01-02.md".into(),
            file_type: "markdown".into(),
            mime_type: None,
            file_size: None,
            content_hash: None,
            file_hash: None,
            indexed_at: 0,
        };
        w.open.vault.note_files().upsert_stat(stat).unwrap();
        (alpha.id, beta.id, day)
    };

    // `getMetadata`: the id, then the path as given (normalized), with `.md`, under `notes/`
    // and under `journal/`. A title is not a path.
    for (query, exists) in [
        (ids.0.as_str(), true),
        (ids.1.as_str(), true),
        // A journal day is in `noteMetadata` too, by id and by path.
        (ids.2.as_str(), true),
        ("journal/2026-01-02.md", true),
        ("journal/2026-01-02", true),
        ("2026-01-02.md", true),
        // `journal/2026-01-02`: the `journal/` candidate is not given `.md`.
        ("2026-01-02", false),
        ("projects/Alpha.md", true),
        ("projects/Alpha", true),
        ("\\projects\\Alpha.md/", true),
        ("Beta.md", true),
        // `notes/Beta`: the `notes/` candidate is not given `.md`.
        ("Beta", false),
        ("Alpha", false),
        ("projects/alpha.md", false),
    ] {
        assert_eq!(
            cli(&deps, &vault, &["notes", "exists", query]),
            format!(r#"{{"exists":{exists}}}"#),
            "{query}"
        );
    }
    assert_eq!(
        cli(&deps, &vault, &["notes", "local-only-count"]),
        r#"{"count":1}"#
    );
}

#[derive(Default)]
struct Failed {
    out: String,
    err: String,
}

impl CliIo for Failed {
    fn out(&mut self, line: &str) {
        self.out.push_str(line);
    }
    fn err(&mut self, line: &str) {
        self.err.push_str(line);
    }
}

/// A vault the command line can write in: `device-id.pub` is where the app leaves it.
fn writable(dir: &Path) -> (std::path::PathBuf, CliDeps) {
    let app_data = dir.join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    std::fs::write(
        app_data.join(DEVICE_PUBLIC_FILE),
        format!("{}\n", STANDARD.encode(public)),
    )
    .unwrap();
    let deps = CliDeps {
        data_dir: Some(app_data),
        cwd: dir.to_path_buf(),
        home: None,
        electron_profile: None,
        version: String::new(),
    };
    (dir.join("vault"), deps)
}

/// `notes create <title>`: the note's id and its file.
fn create(deps: &CliDeps, vault: &Path, title: &str) -> (String, std::path::PathBuf) {
    let created: Value = serde_json::from_str(&cli(
        deps,
        vault,
        &["notes", "create", title, "--content", "body"],
    ))
    .unwrap();
    (
        created["id"].as_str().unwrap().to_owned(),
        vault.join(created["path"].as_str().unwrap()),
    )
}

/// The command exits 1, prints nothing and says `message` on stderr.
fn refused(deps: &CliDeps, vault: &Path, words: &[&str], message: &str) {
    let mut argv = vec!["--json".to_owned(), "--vault".to_owned()];
    argv.push(vault.to_str().unwrap().to_owned());
    argv.extend(words.iter().map(|word| (*word).to_owned()));
    let mut io = Failed::default();
    assert_eq!(run_cli(&argv, &mut io, deps), 1, "{words:?}");
    assert!(io.err.contains(message), "{words:?}: {}", io.err);
    assert_eq!(io.out, "", "{words:?}");
}

/// A note file over the app's cap is refused by the app's reader before a byte of it is read:
/// `notes get`, `notes list` and `notes update` exit 1 with an error that names the cap and the
/// remedy, and an update that also renames refuses before the rename.
#[test]
fn a_note_file_over_the_cap_is_refused_before_it_is_read() {
    let dir = tempfile::tempdir().unwrap();
    let (vault, deps) = writable(dir.path());
    let (id, file) = create(&deps, &vault, "Big");
    std::fs::OpenOptions::new()
        .write(true)
        .open(&file)
        .unwrap()
        .set_len(MAX_NOTE_BYTES + 1)
        .unwrap();

    let message = format!(
        "note file is larger than {MAX_NOTE_BYTES} bytes, which MemryNote does not open; split it into smaller notes to use it"
    );
    let id = id.as_str();
    for words in [
        &["notes", "get", id][..],
        &["notes", "list"],
        &["notes", "update", id, "--append", "more"],
        &[
            "notes", "update", id, "--title", "Renamed", "--append", "more",
        ],
    ] {
        refused(&deps, &vault, words, &message);
    }
    assert_eq!(std::fs::metadata(&file).unwrap().len(), MAX_NOTE_BYTES + 1);
    assert!(!file.with_file_name("Renamed.md").exists(), "not renamed");
}

/// A note file with a second hard link is refused as the app refuses it (an app save would cut
/// the link): `notes get` and `notes update` exit 1 and say to copy the file, and the update
/// renames and writes nothing.
#[test]
fn a_hard_linked_note_file_is_refused_with_its_remedy() {
    let dir = tempfile::tempdir().unwrap();
    let (vault, deps) = writable(dir.path());
    let (id, file) = create(&deps, &vault, "Linked");
    let before = std::fs::read(&file).unwrap();
    std::fs::hard_link(&file, dir.path().join("elsewhere.md")).unwrap();

    let message = "note file has another hard link, which MemryNote does not open; copy it to a new file to use it";
    let id = id.as_str();
    for words in [
        &["notes", "get", id][..],
        &["notes", "list"],
        &[
            "notes", "update", id, "--title", "Renamed", "--append", "more",
        ],
    ] {
        refused(&deps, &vault, words, message);
    }
    assert_eq!(std::fs::read(&file).unwrap(), before, "nothing written");
    assert!(!file.with_file_name("Renamed.md").exists(), "not renamed");
}

/// A note file that is a symbolic link to a file outside the vault is not read: `notes get`
/// and `notes update` exit 1 and say to move the file into the vault, and the update renames
/// and writes nothing.
#[cfg(unix)]
#[test]
fn a_note_file_linked_out_of_the_vault_is_refused_with_its_remedy() {
    let dir = tempfile::tempdir().unwrap();
    let (vault, deps) = writable(dir.path());
    let (id, file) = create(&deps, &vault, "Away");
    let outside = dir.path().join("outside.md");
    std::fs::write(&outside, "secret\n").unwrap();
    std::fs::remove_file(&file).unwrap();
    std::os::unix::fs::symlink(&outside, &file).unwrap();

    let message = "note file resolves outside the vault, which MemryNote does not open; move the file into the vault to use it";
    let id = id.as_str();
    for words in [
        &["notes", "get", id][..],
        &["notes", "list"],
        &[
            "notes", "update", id, "--title", "Renamed", "--append", "more",
        ],
    ] {
        refused(&deps, &vault, words, message);
    }
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "secret\n");
    assert!(std::fs::symlink_metadata(&file).unwrap().is_symlink());
    assert!(!file.with_file_name("Renamed.md").exists(), "not renamed");
}

/// `notes list` reads its files on several threads (#7503) and still prints the rows last
/// modified first, as a single reader does, and, when more than one file is refused, fails with
/// the error of the first one listed: here the newest is linked out of the vault and the oldest
/// is over the cap.
#[cfg(unix)]
#[test]
fn a_long_list_keeps_its_order_and_fails_on_its_first_refused_file() {
    let dir = tempfile::tempdir().unwrap();
    let (vault, deps) = writable(dir.path());
    let files: std::collections::HashMap<String, std::path::PathBuf> = (0..40)
        .map(|n| create(&deps, &vault, &format!("Note {n}")))
        .collect();
    let notes: Value = serde_json::from_str(&cli(&deps, &vault, &["notes", "list"])).unwrap();
    let listed: Vec<(String, String)> = notes
        .as_array()
        .unwrap()
        .iter()
        .map(|note| {
            let field = |name: &str| note[name].as_str().unwrap().to_owned();
            (field("modifiedAt"), field("id"))
        })
        .collect();
    let mut newest_first = listed.clone();
    newest_first.sort_by(|a, b| b.cmp(a));
    assert_eq!(listed.len(), 40);
    assert_eq!(listed, newest_first, "last modified first");

    let outside = dir.path().join("outside.md");
    std::fs::write(&outside, "secret\n").unwrap();
    let newest = &files[&newest_first[0].1];
    std::fs::remove_file(newest).unwrap();
    std::os::unix::fs::symlink(&outside, newest).unwrap();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&files[&newest_first[39].1])
        .unwrap()
        .set_len(MAX_NOTE_BYTES + 1)
        .unwrap();
    refused(
        &deps,
        &vault,
        &["notes", "list"],
        "note file resolves outside the vault",
    );
}
