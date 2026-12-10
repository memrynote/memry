//! A Markdown import killed between two syncs of its new files (`CoreSink`, #7373): a child
//! process imports a folder through the production sink and aborts once 40 notes are done,
//! before the first batch of their files was synced. The next open finds every note the import
//! finished whole, with its image, and the vault's notes and the index's rows are the same.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use memry_desktop::import::core_sink::{CoreSink, ImportInbox};
use memry_desktop::import::markdown::MarkdownImporter;
use memry_desktop::import::task_writes::ImportTaskWrites;
use memry_desktop::import::{ImportContext, ImportInput, Importer};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, Session};
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::TasksService;
use memry_desktop::vault::consumer::{Applied, VaultTier};
use memry_desktop::vault::hash::content_hash;
use tokio_util::sync::CancellationToken;

use crate::device_key;
use crate::vault_env::{WAIT, env, indexed};

const VAULT: &str = "MEMRY_IMPORT_CRASH_VAULT";
const APP: &str = "MEMRY_IMPORT_CRASH_APP";
const SOURCE: &str = "MEMRY_IMPORT_CRASH_SOURCE";
const CHILD: &str = "import_crash::the_child_imports_and_aborts_mid_batch";
const NOTES: usize = 60;
/// Notes the child finishes before it aborts: 80 new files, fewer than one batch holds
/// (`core_sink::FLUSH_AFTER`), so none of them was synced.
const DONE: usize = 40;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n not decoded by the import";

fn write_source(root: &Path) {
    std::fs::create_dir_all(root.join("images")).unwrap();
    for n in 0..NOTES {
        std::fs::write(root.join(format!("images/image-{n:02}.png")), PNG).unwrap();
        std::fs::write(
            root.join(format!("note-{n:02}.md")),
            format!("# Note {n}\n\n![figure](images/image-{n:02}.png)\n\nThe last line of {n}.\n"),
        )
        .unwrap();
    }
}

/// The vault's files under `dir`, outside dot folders, by vault-relative path.
fn files(root: &Path, dir: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.file_name().unwrap().to_string_lossy().starts_with('.') {
            continue;
        }
        if path.is_dir() {
            files(root, &path, out);
        } else {
            let rel = path.strip_prefix(root).unwrap().to_string_lossy();
            out.insert(rel.replace('\\', "/"), std::fs::read(&path).unwrap());
        }
    }
}

#[test]
fn notes_an_import_finished_before_a_crash_are_whole_and_indexed() {
    let mut e = env(|store| Some(NotesIdentity::new(store)));
    e.open();
    e.facts_until(indexed);
    e.close();
    let source = tempfile::tempdir().unwrap();
    write_source(source.path());

    let status = Command::new(std::env::current_exe().unwrap())
        .args(["--ignored", "--exact", CHILD, "--nocapture"])
        .env(VAULT, &e.vault)
        .env(APP, e.vault.parent().unwrap().join("app"))
        .env(SOURCE, source.path())
        .status()
        .unwrap();
    assert!(!status.success(), "the child did not abort: {status}");

    e.open();
    e.facts_until(indexed);
    let mut on_disk = BTreeMap::new();
    files(&e.vault, &e.vault, &mut on_disk);
    let notes: BTreeMap<&str, &str> = on_disk
        .iter()
        .filter(|(path, _)| path.ends_with(".md"))
        .map(|(path, bytes)| (path.as_str(), std::str::from_utf8(bytes).unwrap()))
        .collect();
    assert!(notes.len() < NOTES, "the import was not cut short");
    let rows = e.rows();
    assert_eq!(
        rows.iter()
            .map(|(_, path)| path.as_str())
            .collect::<Vec<_>>(),
        notes.keys().copied().collect::<Vec<_>>(),
        "the vault's notes and the index's rows differ"
    );
    let core = e.core();
    for n in 0..DONE {
        let heading = format!("# Note {n}\n");
        let (path, text) = notes
            .iter()
            .find(|(_, text)| text.contains(&heading))
            .unwrap_or_else(|| panic!("note {n} was finished and is not in the vault"));
        assert!(
            text.ends_with(&format!("The last line of {n}.\n")),
            "note {n} is not whole: {text:?}"
        );
        let id = &rows.iter().find(|(_, row)| row == path).unwrap().0;
        let row = core.note_files().by_id(id).unwrap().unwrap();
        assert_eq!(
            row.content_hash,
            Some(content_hash(text)),
            "note {n}'s row does not name its file"
        );
        let images: Vec<_> = on_disk
            .iter()
            .filter(|(path, _)| path.starts_with(&format!("attachments/{id}/")))
            .collect();
        assert_eq!(images.len(), 1, "note {n}'s image: {images:?}");
        assert_eq!(images[0].1, PNG, "note {n}'s image is not whole");
    }
}

/// The child half: run only by the test above, in its own process.
#[test]
#[ignore = "the crash test runs it in a child process"]
fn the_child_imports_and_aborts_mid_batch() {
    let vault = PathBuf::from(std::env::var(VAULT).unwrap());
    let app = PathBuf::from(std::env::var(APP).unwrap());
    let store = device_key::with_device_key();
    let session = Session::new(VaultRegistry::new(Arc::new(AppConfig::load(
        app.join("memry-config.json"),
    ))));
    let tier = VaultTier::new(store.clone());
    tier.set_identity(NotesIdentity::new(store.clone()));
    tier.register(&session);
    let mut facts = tier.subscribe();
    session.open(&vault, OpenSource::Select).unwrap();
    let deadline = Instant::now() + WAIT;
    while !matches!(facts.try_recv(), Ok(Applied::Indexed { .. })) {
        assert!(Instant::now() < deadline, "the vault never indexed");
        std::thread::sleep(Duration::from_millis(20));
    }
    let open = session.current().unwrap();
    let writes = ImportTaskWrites::new(
        TasksService::open(&open, store.clone()).unwrap(),
        ReminderService::open(&open, store.clone()),
        |_| {},
    );
    let inbox = ImportInbox {
        inbox: open.vault.inbox(store.clone()).unwrap(),
        jobs: None,
    };
    let sink = CoreSink::new(NotesService::new(tier.clone(), store), open, writes, inbox);
    let input = ImportInput {
        source_paths: vec![std::env::var(SOURCE).unwrap()],
        options: None,
    };
    let mut ctx = ImportContext::new(
        "import-crash",
        CancellationToken::new(),
        Box::new(|snapshot| {
            if snapshot.completed == DONE {
                std::process::abort();
            }
        }),
    );
    MarkdownImporter.run(&input, &mut ctx, &sink).unwrap();
    panic!("the import finished before the abort");
}
