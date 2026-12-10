//! A Markdown import killed between two syncs of its new files (`CoreSink`, #7373): a child
//! process imports a folder through the production sink and aborts once 40 notes are done,
//! before the first batch of their files was synced. The next open finds every note the import
//! finished whole, with its image, and the vault's notes and the index's rows are the same.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::import::core_sink::{CoreSink, ImportInbox};
use memry_desktop::import::markdown::MarkdownImporter;
use memry_desktop::import::task_writes::ImportTaskWrites;
use memry_desktop::import::{ImportContext, ImportInput, ImportSink as _, Importer};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, OpenVault, Session};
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
    let sink = core_sink(session.current().unwrap(), &tier, store);
    import(
        &sink,
        Path::new(&std::env::var(SOURCE).unwrap()),
        |completed| {
            if completed == DONE {
                std::process::abort();
            }
        },
    );
    panic!("the import finished before the abort");
}

/// The production sink of `open`, as `import_start` builds it.
fn core_sink(open: OpenVault, tier: &Arc<VaultTier>, store: Arc<dyn SecureStore>) -> CoreSink {
    let writes = ImportTaskWrites::new(
        TasksService::open(&open, store.clone()).unwrap(),
        ReminderService::open(&open, store.clone()),
        |_| {},
    );
    let inbox = ImportInbox {
        inbox: open.vault.inbox(store.clone()).unwrap(),
        jobs: None,
    };
    CoreSink::new(NotesService::new(tier.clone(), store), open, writes, inbox)
}

/// Imports the Markdown folder `source` through `sink`, telling `done` each count of notes
/// completed. The sink's `finish` is the caller's.
fn import(sink: &CoreSink, source: &Path, done: impl Fn(usize) + Send + Sync + 'static) {
    let input = ImportInput {
        source_paths: vec![source.to_string_lossy().into_owned()],
        options: None,
    };
    let mut ctx = ImportContext::new(
        "import-crash",
        CancellationToken::new(),
        Box::new(move |snapshot| done(snapshot.completed)),
    );
    MarkdownImporter.run(&input, &mut ctx, sink).unwrap();
}

/// A power cut before an import's batch was synced: the database kept every row and the files
/// did not all reach the disk. Simulated by removing one new file and emptying another before
/// the flush and never letting the import finish. The next open keeps both notes and their
/// bodies, and queues no delete and no body update for either. Unix only: Windows syncs each
/// new file at once and defers nothing.
#[cfg(unix)]
#[test]
fn a_new_file_lost_before_its_batch_synced_deletes_and_erases_nothing() {
    /// The queued pushes of `id`, as `op` per row.
    fn queued(e: &crate::vault_env::Env, id: &str) -> Vec<String> {
        let id = id.to_owned();
        e.core()
            .db_handle()
            .call_blocking(move |conn| {
                let mut ops = conn
                    .prepare("SELECT op FROM outbox WHERE item_id = ?1 ORDER BY id")
                    .unwrap();
                Ok(ops
                    .query_map([id], |row| row.get(0))
                    .unwrap()
                    .collect::<Result<Vec<String>, _>>()
                    .unwrap())
            })
            .unwrap()
    }
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    let store = kept.unwrap();
    e.open();
    e.facts_until(indexed);
    let source = tempfile::tempdir().unwrap();
    write_source(source.path());
    let sink = core_sink(e.session.current().unwrap(), &e.tier, store.clone());
    import(&sink, source.path(), |_| {});

    let rows = e.rows();
    let id_of = |n: usize| {
        let (id, path) = rows
            .iter()
            .find(|(_, path)| e.read(path).contains(&format!("# Note {n}\n")))
            .unwrap();
        (id.clone(), path.clone())
    };
    let ((lost, lost_path), (emptied, emptied_path)) = (id_of(0), id_of(1));
    let unsettled = e.core().note_files().by_id(&lost).unwrap().unwrap();
    let unsettled = (unsettled.content_hash, unsettled.file_hash);
    let body = e.body(&emptied);
    assert!(body.contains("The last line of 1."), "{body:?}");
    let before = (queued(&e, &lost), queued(&e, &emptied), body);
    // The power cut: the app stops with its rows and queue as they are. A drop syncs the
    // files left, and nothing settles the rows.
    drop(sink);
    e.close();
    // What the disk kept of two files the batch had not synced, seen first by the next open.
    std::fs::remove_file(e.vault.join(&lost_path)).unwrap();
    std::fs::write(e.vault.join(&emptied_path), "").unwrap();

    e.open();
    e.facts_until(indexed);
    std::thread::sleep(memry_desktop::vault::consumer::EMPTIED_SETTLE + crate::vault_env::QUIET);
    e.after_reconcile();
    let after = (queued(&e, &lost), queued(&e, &emptied), e.body(&emptied));
    assert_eq!(after, before, "the next open pushed a delete or an erase");
    assert!(
        e.core().note_files().by_id(&lost).unwrap().is_some(),
        "the lost file's note is gone"
    );
    // The walk names the files the disk kept.
    for (id, path) in e.rows() {
        if id == lost || id == emptied {
            continue;
        }
        let row = e.core().note_files().by_id(&id).unwrap().unwrap();
        let hash = Some(content_hash(&e.read(&path)));
        assert_eq!(
            (row.content_hash, row.file_hash),
            (hash.clone(), hash),
            "{path}"
        );
    }
    assert_eq!(
        unsettled,
        (None, None),
        "a row named its file before the file was synced"
    );
}

/// A batch whose flush could not sync a file writes no hashes: its files are not known to be
/// on disk. Here one file cannot be opened for its sync.
#[cfg(unix)]
#[test]
fn a_batch_that_did_not_sync_names_no_files() {
    use std::os::unix::fs::PermissionsExt as _;

    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    let store = kept.unwrap();
    e.open();
    e.facts_until(indexed);
    let source = tempfile::tempdir().unwrap();
    write_source(source.path());
    let sink = core_sink(e.session.current().unwrap(), &e.tier, store);
    import(&sink, source.path(), |_| {});
    let rows = e.rows();
    let unreadable = e.vault.join(&rows[0].1);
    std::fs::set_permissions(&unreadable, std::fs::Permissions::from_mode(0o000)).unwrap();
    sink.finish();

    for (id, path) in rows {
        let row = e.core().note_files().by_id(&id).unwrap().unwrap();
        assert_eq!((row.content_hash, row.file_hash), (None, None), "{path}");
    }
    std::fs::set_permissions(&unreadable, std::fs::Permissions::from_mode(0o644)).unwrap();
}

#[test]
fn a_flushed_batch_names_its_files() {
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    let store = kept.unwrap();
    e.open();
    e.facts_until(indexed);
    let source = tempfile::tempdir().unwrap();
    write_source(source.path());
    let sink = core_sink(e.session.current().unwrap(), &e.tier, store);
    import(&sink, source.path(), |_| {});
    sink.finish();

    let core = e.core();
    let rows = e.rows();
    assert_eq!(rows.len(), NOTES);
    for (id, path) in rows {
        let row = core.note_files().by_id(&id).unwrap().unwrap();
        let hash = Some(content_hash(&e.read(&path)));
        assert_eq!(
            (row.content_hash, row.file_hash),
            (hash.clone(), hash),
            "{path}"
        );
    }
}
