//! `notes exists|local-only-count` over notes the headless writer made in a real vault: the
//! golden scenarios cannot make one until `notes create` is ported.

use std::path::Path;

use memry_core::api::auth::LocalDevice;
use memry_core::crypto::sodium;
use memry_core::domain::note_files::NoteFileStat;
use memry_core::domain::notes::identity::Adopted;
use memry_core::domain::notes::journal_day::FileDay;
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::local_only;
use memry_desktop::session::{HeadlessWriterOpen, open_headless_writer_with_trash};
use memrynote_cli::{CliDeps, CliIo, run_cli};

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
