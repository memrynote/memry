//! `notes exists|local-only-count` over notes the headless writer made in a real vault: the
//! golden scenarios cannot make one until `notes create` is ported.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use memry_core::api::errors::SecureStoreError;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::journal::write::NewDay;
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::local_only;
use memry_desktop::session::{HeadlessWriterOpen, open_headless_writer_with_trash};
use memrynote_cli::{CliDeps, CliIo, run_cli};

#[derive(Default)]
struct MemoryStore(Mutex<HashMap<SecureStoreKey, Vec<u8>>>);

impl SecureStore for MemoryStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        Ok(self.0.lock().unwrap().get(&key).cloned())
    }
    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().insert(key, value);
        Ok(())
    }
    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().remove(&key);
        Ok(())
    }
    fn clear(&self) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().clear();
        Ok(())
    }
}

fn with_device_key() -> Arc<dyn SecureStore> {
    let store = MemoryStore::default();
    let (_, secret) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    Arc::new(store)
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
            open_headless_writer_with_trash(&vault, with_device_key(), remove).unwrap()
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
        let day = NewDay {
            date: "2026-01-02".into(),
            content: "day\n".into(),
            ..NewDay::default()
        };
        let day = w.notes.create_day(&w.open, day).unwrap();
        (alpha.id, beta.id, day.id)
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
