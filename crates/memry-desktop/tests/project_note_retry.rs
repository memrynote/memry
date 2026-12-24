//! A project rename's or delete's later tries of a note whose file refused the names, on the
//! retry thread (#6618): one thread retries an owed note, later commands' edits land in order,
//! and a closed vault ends the tries. The folder is locked with chmod, so the file is unix only.
#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::ThreadId;

use crate::{index_support, vault_env};
use index_support::until;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::index::NoteIndex;
use memry_desktop::notes::service::NotesService;
use memry_desktop::session::OpenVault;
use memry_desktop::tasks::project_contract::{ProjectMutation, ProjectWithStatusesView};
use memry_desktop::tasks::project_notes::{ProjectWrite, RETRY_THREAD};
use memry_desktop::tasks::service::TasksService;
use serde_json::{Value, json};
use tracing::Level;
use vault_env::{Env, env, indexed};

const REL: &str = "Locked/Plan.md";
const PLAN: &str = "---\nstage: Draft\n---\n# Plan\n";

struct Fixture {
    e: Env,
    open: OpenVault,
    notes: Arc<NotesService>,
    tasks: TasksService,
    _index: Arc<NoteIndex>,
    id: String,
    folder: PathBuf,
}

/// A vault whose `Locked/Plan.md` is linked to project `Garden`, whose id is answered too.
fn opened() -> (Fixture, String) {
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    e.write(REL, PLAN);
    let index = NoteIndex::new(e.tier.clone(), |_| {}, |_| {}, |_| {});
    index.register(&e.session);
    e.open();
    e.facts_until(indexed);
    let store = kept.expect("the store");
    let notes = NotesService::new(e.tier.clone(), store.clone());
    let open = e.session.current().unwrap();
    let tasks = TasksService::open(&open, store).unwrap();
    let id = e.rows().into_iter().find(|(_, p)| p == REL).unwrap().0;
    until("every file read", || index_support::all_indexed(&e));
    let folder = open.path.join("Locked");
    let f = Fixture {
        e,
        open,
        notes,
        tasks,
        _index: index,
        id,
        folder,
    };
    let garden = f.project("Garden");
    assert!(f.link(&garden).success);
    (f, garden)
}

fn input<T: serde::de::DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).unwrap()
}

impl Fixture {
    fn finish(&self, write: ProjectWrite) -> ProjectMutation {
        write.finish(&self.notes, &self.open, |_| {})
    }

    fn project(&self, name: &str) -> String {
        let created = self
            .tasks
            .create_project(input(json!({ "name": name })))
            .unwrap();
        let project: ProjectWithStatusesView = created.mutation.project.unwrap();
        project.project.id
    }

    fn link(&self, project: &str) -> ProjectMutation {
        let link = input(json!({ "projectId": project, "itemType": "note", "itemId": self.id }));
        self.finish(self.tasks.link_project_item(link).unwrap())
    }

    fn rename(&self, project: &str, name: &str) {
        let rename = input(json!({ "id": project, "name": name }));
        let renamed = self.finish(self.tasks.update_project(rename).unwrap());
        assert!(renamed.success, "{renamed:?}");
    }

    fn delete(&self, project: &str) {
        let deleted = self.finish(self.tasks.delete_project(project).unwrap());
        assert!(deleted.success, "{deleted:?}");
    }

    fn links(&self, project: &str) -> usize {
        self.tasks.project_links(project).unwrap().len()
    }

    fn record_names(&self) -> Option<Value> {
        let files = self.e.core().note_files();
        let listed = files.listed_by_id(&self.id).unwrap().unwrap();
        listed.properties.get("project").cloned()
    }

    fn lock(&self) -> Locked {
        Locked::set(&self.folder, 0o555);
        Locked(self.folder.clone())
    }
}

/// The note's folder, which takes no write until the drop.
struct Locked(PathBuf);

impl Locked {
    fn set(folder: &Path, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(folder, std::fs::Permissions::from_mode(mode)).unwrap();
    }
}

impl Drop for Locked {
    fn drop(&mut self) {
        Self::set(&self.0, 0o755);
    }
}

/// One `project_notes` event: its thread, level, message up to the error, `tries` and `failed`.
#[derive(Debug, Default)]
struct Logged {
    thread: Option<ThreadId>,
    on_retry: bool,
    level: Option<Level>,
    message: String,
    tries: Option<u64>,
    failed: Option<u64>,
}

/// What `project_notes` logged on every thread [`Captured::run`]'s subscriber reaches. The first
/// warning on the retry thread parks that thread until the test lets it go ([`parked`]).
#[derive(Clone)]
struct Captured {
    lines: Arc<Mutex<Vec<Logged>>>,
    park: Arc<Mutex<Option<Park>>>,
}

/// The parked thread's signal that it is parked, and its release.
type Park = (Sender<()>, Receiver<()>);

/// A [`Captured`], the signal that the retry thread is parked, and its release.
fn parked() -> (Captured, Receiver<()>, Sender<()>) {
    let (at, at_retry) = channel();
    let (go, release) = channel();
    let captured = Captured {
        lines: Arc::default(),
        park: Arc::new(Mutex::new(Some((at, release)))),
    };
    (captured, at_retry, go)
}

impl Captured {
    fn run<T>(&self, body: impl FnOnce() -> T) -> T {
        use tracing_subscriber::layer::SubscriberExt;
        let subscriber = tracing_subscriber::registry().with(self.clone());
        tracing::subscriber::with_default(subscriber, body)
    }

    fn lines(&self) -> MutexGuard<'_, Vec<Logged>> {
        self.lines.lock().unwrap()
    }

    fn logged(&self, message: &str) -> bool {
        self.lines().iter().any(|line| line.message == message)
    }

    fn errors(&self) -> usize {
        let lines = self.lines();
        lines
            .iter()
            .filter(|l| l.level == Some(Level::ERROR))
            .count()
    }
}

impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for Captured {
    fn on_event(&self, event: &tracing::Event<'_>, _: tracing_subscriber::layer::Context<'_, S>) {
        let meta = event.metadata();
        if meta.target() != "memry_desktop_kernel::tasks::project_notes" {
            return;
        }
        let thread = std::thread::current();
        let mut logged = Logged {
            thread: Some(thread.id()),
            on_retry: thread.name() == Some(RETRY_THREAD),
            level: Some(*meta.level()),
            ..Logged::default()
        };
        event.record(&mut logged);
        let park = match logged.on_retry && logged.level == Some(Level::WARN) {
            true => self.park.lock().unwrap().take(),
            false => None,
        };
        self.lines.lock().unwrap().push(logged);
        if let Some((at, release)) = park {
            at.send(()).unwrap();
            release.recv().unwrap();
        }
    }
}

impl tracing::field::Visit for Logged {
    fn record_u64(&mut self, field: &tracing::field::Field, value: u64) {
        match field.name() {
            "tries" => self.tries = Some(value),
            "failed" => self.failed = Some(value),
            _ => {}
        }
    }

    fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
        if field.name() == "message" {
            let message = format!("{value:?}");
            self.message = message.split(':').next().unwrap().to_owned();
        }
    }
}

const LATER_WRITE: &str = "a later write took a note's owed project names";

/// A rename refused, a link that takes its owed edit while its retry thread waits, then a
/// second rename refused: the note is owed again and gets one retrier, the second rename's
/// thread. The first rename's thread, whose note a later write took, tries it no more, so the
/// note's tries 2 and 3 and `propagate_failed` come from one thread (#6618 Low 1).
#[test]
fn a_note_owed_again_after_a_later_write_has_one_retry_thread() {
    let (f, garden) = opened();
    let shed = f.project("Shed");
    let locked = f.lock();
    let (captured, at_retry, go) = parked();

    captured.run(|| f.rename(&garden, "Orchard"));
    at_retry.recv().unwrap();
    drop(locked);
    assert!(f.link(&shed).success);
    assert_eq!(f.record_names(), Some(json!(["Orchard", "Shed"])));
    let _locked = f.lock();
    let from = captured.lines().len();
    captured.run(|| f.rename(&garden, "Grove"));
    go.send(()).unwrap();

    until("propagate_failed", || captured.logged("propagate_failed"));
    until("the first retry thread ended", || {
        captured.logged(LATER_WRITE)
    });
    let lines = captured.lines();
    let later = &lines[from..];
    let tried: Vec<_> = later
        .iter()
        .filter(|line| line.on_retry && line.tries.is_some())
        .map(|line| (line.thread, line.tries))
        .collect();
    let owner = tried.first().and_then(|(thread, _)| *thread);
    assert_eq!(
        tried,
        [(owner, Some(2)), (owner, Some(3))],
        "one thread's tries: {later:?}"
    );
    let failed = later.iter().find(|line| line.message == "propagate_failed");
    assert_eq!(
        failed.map(|line| (line.thread, line.failed)),
        Some((owner, Some(1)))
    );
    assert!(f.e.read(REL).contains("Orchard"), "no try wrote the file");
}

/// The folder opens before a second rename while the first rename's retry waits: the second
/// rename writes the last name at once, and the waiting retry ends with no failure.
#[test]
fn a_second_rename_the_file_takes_ends_the_first_renames_retry() {
    let (f, garden) = opened();
    let locked = f.lock();
    let (captured, at_retry, go) = parked();

    captured.run(|| f.rename(&garden, "Orchard"));
    at_retry.recv().unwrap();
    drop(locked);
    captured.run(|| f.rename(&garden, "Grove"));
    assert_eq!(f.record_names(), Some(json!(["Grove"])));
    go.send(()).unwrap();

    until("the retry thread ended", || captured.logged(LATER_WRITE));
    let text = f.e.read(REL);
    assert!(
        text.contains("Grove") && !text.contains("Orchard"),
        "{text}"
    );
    assert_eq!(f.links(&garden), 1, "the note keeps its project");
    assert_eq!(captured.errors(), 0, "{:?}", captured.lines());
}

/// A rename and its rename back, both refused: the owed edits cancel, so the file keeps the
/// first name and the project its note.
#[test]
fn a_rename_and_its_rename_back_leave_the_note_as_it_was() {
    let (f, garden) = opened();
    let _locked = f.lock();
    let (captured, at_retry, go) = parked();

    captured.run(|| f.rename(&garden, "Orchard"));
    at_retry.recv().unwrap();
    captured.run(|| f.rename(&garden, "Garden"));
    go.send(()).unwrap();

    until("the retry thread ended", || captured.logged(LATER_WRITE));
    let text = f.e.read(REL);
    assert!(
        text.contains("Garden") && !text.contains("Orchard"),
        "{text}"
    );
    assert_eq!(f.record_names(), Some(json!(["Garden"])));
    assert_eq!(f.links(&garden), 1);
    assert_eq!(captured.errors(), 0, "{:?}", captured.lines());
}

/// A rename, then a delete of the renamed project, both refused: once the folder opens, the
/// file names neither the old nor the new name.
#[test]
fn a_rename_then_a_delete_take_the_name_out_of_the_file() {
    let (f, garden) = opened();
    let locked = f.lock();
    let (captured, at_retry, go) = parked();

    captured.run(|| f.rename(&garden, "Orchard"));
    at_retry.recv().unwrap();
    captured.run(|| f.delete(&garden));
    drop(locked);
    go.send(()).unwrap();

    until("a later try wrote the note", || {
        f.record_names() == Some(json!([]))
    });
    let text = f.e.read(REL);
    assert!(
        !text.contains("Garden") && !text.contains("Orchard"),
        "{text}"
    );
    assert_eq!(captured.errors(), 0, "{:?}", captured.lines());
}

/// The vault closes while a rename's retry waits: the retry ends with an info line, and no
/// `propagate_failed`.
#[test]
fn a_vault_that_closed_ends_the_retry_without_propagate_failed() {
    let (mut f, garden) = opened();
    let _locked = f.lock();
    let (captured, at_retry, go) = parked();

    captured.run(|| f.rename(&garden, "Orchard"));
    at_retry.recv().unwrap();
    f.e.close();
    go.send(()).unwrap();

    let closed = "the vault closed before a note took its project names";
    until("the retry thread ended", || {
        captured.logged(closed) || captured.logged("propagate_failed")
    });
    assert!(captured.logged(closed), "{:?}", captured.lines());
    assert_eq!(captured.errors(), 0, "{:?}", captured.lines());
}
