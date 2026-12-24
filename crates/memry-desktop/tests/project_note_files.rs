//! A project link, unlink, rename or delete reaches a linked markdown note's file (#5348
//! REVIEW-5348), over a real session, tier, watcher and index task. The panel reads the file, so
//! a file that kept the old names showed none, and the next panel edit of `project` unlinked
//! the note (`writeNames`, `propagateProjectRename`, `propagateProjectDelete`).

#[allow(unused_imports)]
use crate::device_key;
#[allow(unused_imports)]
use crate::index_support;
#[allow(unused_imports)]
use crate::vault_env;

#[path = "project_note_files/rename_order.rs"]
mod rename_order;

use std::sync::Arc;

use index_support::until;
use memry_core::domain::projects::{self, LinkItemType};
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::error::NotesError;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::index::NoteIndex;
use memry_desktop::notes::project_links::{Repaired, repair};
use memry_desktop::notes::service::NotesService;
use memry_desktop::notes::write_order::WriteOrder;
use memry_desktop::session::OpenVault;
use memry_desktop::tasks::project_contract::ProjectRefView;
use memry_desktop::tasks::project_contract::{ProjectMutation, ProjectWithStatusesView};
use memry_desktop::tasks::project_notes::ProjectWrite;
use memry_desktop::tasks::service::{TaskEvent, TasksService};
use memry_desktop::vault::app_edit::{AppEdit, Edited, Precondition};
use memry_desktop::vault::consumer::ChangeSource;
use memry_desktop::vault::hash::content_hash;
use serde_json::{Map, Value, json};
use vault_env::{Env, env, indexed};

struct Fixture {
    e: Env,
    open: OpenVault,
    notes: Arc<NotesService>,
    tasks: TasksService,
    _index: Arc<NoteIndex>,
    id: String,
}

fn opened(rel: &str, text: &str) -> Fixture {
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    e.write(rel, text);
    let index = NoteIndex::new(e.tier.clone(), |_| {}, |_| {}, |_| {});
    index.register(&e.session);
    e.open();
    e.facts_until(indexed);
    let store = kept.expect("the store");
    let notes = NotesService::new(e.tier.clone(), store.clone());
    let open = e.session.current().unwrap();
    let tasks = TasksService::open(&open, store).unwrap();
    let id = e.rows().into_iter().find(|(_, p)| p == rel).unwrap().0;
    until("every file read", || index_support::all_indexed(&e));
    Fixture {
        e,
        open,
        notes,
        tasks,
        _index: index,
        id,
    }
}

fn input<T: serde::de::DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).unwrap()
}

impl Fixture {
    /// Runs the command's write as the shell does; answers the envelope and the events sent.
    fn finish(&self, write: ProjectWrite) -> (ProjectMutation, Vec<TaskEvent>) {
        let mut events = Vec::new();
        let mutation = write.finish(&self.notes, &self.open, |written| {
            events.extend(written.events.clone());
        });
        (mutation, events)
    }

    fn project(&self, name: &str) -> String {
        let created = self
            .tasks
            .create_project(input(json!({ "name": name })))
            .unwrap();
        let project: ProjectWithStatusesView = created.mutation.project.unwrap();
        project.project.id
    }

    fn link(&self, project: &str) -> (ProjectMutation, Vec<TaskEvent>) {
        let link = input(json!({ "projectId": project, "itemType": "note", "itemId": self.id }));
        self.finish(self.tasks.link_project_item(link).unwrap())
    }

    /// The `project` names the panel shows: the file's.
    fn shown(&self) -> Map<String, Value> {
        self.notes
            .properties(&self.open, &self.id)
            .unwrap()
            .into_iter()
            .map(|p| (p.name, p.value))
            .collect()
    }

    /// The user adds `name` to the `project` the panel shows.
    fn add_in_panel(&self, name: &str) {
        let base = self.shown();
        let mut next = base.clone();
        let mut names = next
            .get("project")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        names.push(json!(name));
        next.insert("project".into(), Value::Array(names));
        self.notes
            .set_properties(&self.open, &self.id, next, base)
            .unwrap();
    }

    fn links(&self, project: &str) -> usize {
        self.tasks.project_links(project).unwrap().len()
    }

    /// Takes every queued outbox row, as a push would, and answers them as
    /// `(item_type, item_id, op)`.
    fn drain_outbox(&self) -> Vec<(String, String, String)> {
        self.open
            .vault
            .db_handle()
            .call_blocking(|conn| {
                let mut statement = conn
                    .prepare("SELECT item_type, item_id, op FROM outbox ORDER BY rowid")
                    .unwrap();
                let rows: Vec<(String, String, String)> = statement
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                    .unwrap()
                    .map(Result::unwrap)
                    .collect();
                conn.execute("DELETE FROM outbox", []).unwrap();
                Ok(rows)
            })
            .unwrap()
    }

    fn record_names(&self) -> Option<Value> {
        let files = self.e.core().note_files();
        let listed = files.listed_by_id(&self.id).unwrap().unwrap();
        listed.properties.get("project").cloned()
    }

    /// An outside edit of the body, which the index reads (a reindex of the note).
    fn reindex(&self, rel: &str) {
        let text = self.e.read(rel).replace("# Plan", "# Plan\n\nMore.");
        self.outside(rel, &text);
    }

    /// Writes `rel` outside the app and waits until the index read it.
    fn outside(&self, rel: &str, text: &str) {
        self.e.write(rel, text);
        let search = self.open.search.clone();
        until("the outside edit read", || {
            search
                .note_stats(&self.id)
                .unwrap()
                .and_then(|stored| stored.file_hash)
                == Some(content_hash(text))
        });
    }
}

const PLAN: &str = "---\nstage: Draft\n---\n# Plan\n";

#[test]
fn a_link_and_an_unlink_reach_the_file_and_a_later_panel_edit_keeps_the_link() {
    let f = opened("Plan.md", PLAN);
    let garden = f.project("Garden");

    let (linked, events) = f.link(&garden);
    assert!(linked.success, "{linked:?}");
    assert_eq!(events, [TaskEvent::ProjectUpdated(garden.clone())]);
    let text = f.e.read("Plan.md");
    assert!(text.contains("stage: Draft"), "{text}");
    assert!(
        text.contains("Garden"),
        "the file names the project: {text}"
    );
    assert_eq!(f.shown().get("project"), Some(&json!(["Garden"])));
    assert_eq!(f.links(&garden), 1);

    f.add_in_panel("Other");
    assert_eq!(f.links(&garden), 1, "the panel edit keeps the link");
    f.reindex("Plan.md");
    assert_eq!(f.record_names(), Some(json!(["Garden", "Other"])));
    assert_eq!(f.links(&garden), 1);

    let unlink = input(json!({ "projectId": garden, "itemType": "note", "itemId": f.id }));
    let (unlinked, _) = f.finish(f.tasks.unlink_project_item(unlink).unwrap());
    assert!(unlinked.success);
    assert_eq!(f.shown().get("project"), Some(&json!(["Other"])));
    assert_eq!(f.links(&garden), 0);
}

#[test]
fn a_link_of_a_note_whose_file_already_names_the_project_links_it() {
    // The project is created after the note names it, and creating one links no note (#6866).
    let rel = "Plan.md";
    let text = "---\nstage: Draft\nproject:\n  - Garden\n---\n# Plan\n";
    let f = opened(rel, text);
    let garden = f.project("Garden");
    assert_eq!(f.links(&garden), 0);
    f.drain_outbox();

    let (linked, events) = f.link(&garden);
    assert!(linked.success, "{linked:?}");
    assert_eq!(events, [TaskEvent::ProjectUpdated(garden.clone())]);
    assert_eq!(f.links(&garden), 1, "the hub shows the note");
    assert_eq!(
        f.drain_outbox(),
        [("project".into(), garden.clone(), "upsert".into())],
        "the link reaches other devices"
    );
    assert_eq!(f.e.read(rel), text, "the file already says it");
}

#[test]
fn an_unlink_of_a_note_whose_file_no_longer_names_the_project_drops_the_link() {
    // A hub import before #7535 held a markdown note as `file`; its file never names the project.
    let f = opened("Plan.md", PLAN);
    let garden = f.project("Garden");
    let (project, note) = (garden.clone(), f.id.clone());
    f.open
        .vault
        .db_handle()
        .call_blocking(move |conn| {
            projects::link(conn, &project, LinkItemType::File, &note, "legacy", 1)?
                .expect("a new link")
                .acknowledge();
            Ok(())
        })
        .unwrap();
    assert_eq!(f.links(&garden), 1);
    f.drain_outbox();

    let unlink = input(json!({ "projectId": garden, "itemType": "note", "itemId": f.id }));
    let (unlinked, _) = f.finish(f.tasks.unlink_project_item(unlink).unwrap());
    assert!(unlinked.success, "{unlinked:?}");
    assert_eq!(f.links(&garden), 0, "the stale entry leaves the hub");
    assert_eq!(
        f.drain_outbox(),
        [("project".into(), garden.clone(), "upsert".into())]
    );
    assert_eq!(f.e.read("Plan.md"), PLAN);
}

#[test]
fn a_rename_reaches_the_file_and_a_later_panel_edit_keeps_the_link() {
    let f = opened("Plan.md", PLAN);
    let garden = f.project("Garden");
    f.link(&garden);

    let rename = input(json!({ "id": garden, "name": "Orchard" }));
    let (renamed, events) = f.finish(f.tasks.update_project(rename).unwrap());
    assert!(renamed.success);
    assert_eq!(events, [TaskEvent::ProjectUpdated(garden.clone())]);
    let text = f.e.read("Plan.md");
    assert!(
        text.contains("Orchard") && !text.contains("Garden"),
        "{text}"
    );
    assert_eq!(f.shown().get("project"), Some(&json!(["Orchard"])));

    f.add_in_panel("Other");
    f.reindex("Plan.md");
    assert_eq!(f.record_names(), Some(json!(["Orchard", "Other"])));
    assert_eq!(f.links(&garden), 1, "the renamed project keeps its note");
}

#[test]
fn a_delete_takes_the_name_out_of_the_file() {
    let rel = "Plan.md";
    let f = opened(rel, PLAN);
    let garden = f.project("Garden");
    f.outside(
        rel,
        "---\nstage: Draft\nproject:\n  - Garden\n---\n# Plan\n",
    );
    until("the file's name linked the note", || f.links(&garden) == 1);

    let (deleted, events) = f.finish(f.tasks.delete_project(&garden).unwrap());
    assert!(deleted.success);
    assert_eq!(events, [TaskEvent::ProjectDeleted(garden.clone())]);
    let text = f.e.read(rel);
    assert!(!text.contains("Garden"), "{text}");
    assert_eq!(f.shown().get("project"), Some(&json!([])));

    // A later project of the same name does not take the note back.
    let again = f.project("Garden");
    f.add_in_panel("Other");
    f.reindex(rel);
    assert_eq!(f.record_names(), Some(json!(["Other"])));
    assert_eq!(f.links(&again), 0);
}

/// A folder its notes cannot be written in, until [`Locked::open`] or the drop.
#[cfg(unix)]
struct Locked(std::path::PathBuf);

#[cfg(unix)]
impl Locked {
    fn new(folder: std::path::PathBuf) -> Self {
        Self::set(&folder, 0o555);
        Self(folder)
    }

    fn open(folder: &std::path::Path) {
        Self::set(folder, 0o755);
    }

    fn set(folder: &std::path::Path, mode: u32) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(folder, std::fs::Permissions::from_mode(mode)).unwrap();
    }
}

#[cfg(unix)]
impl Drop for Locked {
    fn drop(&mut self) {
        Self::open(&self.0);
    }
}

/// One event of `project_notes`: the thread it was logged on, its level, its message up to the
/// error, and its `tries` and `failed` fields.
#[cfg(unix)]
#[derive(Debug, Default)]
struct Logged {
    thread: Option<std::thread::ThreadId>,
    thread_name: Option<String>,
    level: Option<tracing::Level>,
    message: String,
    tries: Option<u64>,
    failed: Option<u64>,
}

/// A test's action, run once on the first warning `when` picks.
#[cfg(unix)]
type Act = (fn(&Logged) -> bool, Box<dyn FnOnce() + Send>);

/// What `project_notes` logged under the subscriber of [`Captured::run`], on every thread that
/// subscriber reaches; the action runs on the thread of the warning it waits for.
#[cfg(unix)]
#[derive(Clone, Default)]
struct Captured {
    lines: Arc<std::sync::Mutex<Vec<Logged>>>,
    act: Arc<std::sync::Mutex<Option<Act>>>,
}

#[cfg(unix)]
impl Captured {
    fn at_first_warning(self, act: impl FnOnce() + Send + 'static) -> Self {
        *self.act.lock().unwrap() = Some((|_| true, Box::new(act)));
        self
    }

    fn at_first_retry_warning(self, act: impl FnOnce() + Send + 'static) -> Self {
        use memry_desktop::tasks::project_notes::RETRY_THREAD;
        let when = |line: &Logged| line.thread_name.as_deref() == Some(RETRY_THREAD);
        *self.act.lock().unwrap() = Some((when, Box::new(act)));
        self
    }

    fn run<T>(&self, body: impl FnOnce() -> T) -> T {
        use tracing_subscriber::layer::SubscriberExt;
        let subscriber = tracing_subscriber::registry().with(self.clone());
        tracing::subscriber::with_default(subscriber, body)
    }

    fn lines(&self) -> std::sync::MutexGuard<'_, Vec<Logged>> {
        self.lines.lock().unwrap()
    }
}

#[cfg(unix)]
impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for Captured {
    fn on_event(&self, event: &tracing::Event<'_>, _: tracing_subscriber::layer::Context<'_, S>) {
        let meta = event.metadata();
        if meta.target() != "memry_desktop_kernel::tasks::project_notes" {
            return;
        }
        let thread = std::thread::current();
        let mut logged = Logged {
            thread: Some(thread.id()),
            thread_name: thread.name().map(str::to_owned),
            level: Some(*meta.level()),
            ..Logged::default()
        };
        event.record(&mut logged);
        let act = match *meta.level() == tracing::Level::WARN {
            true => {
                let mut act = self.act.lock().unwrap();
                act.take_if(|(when, _)| when(&logged))
            }
            false => None,
        };
        self.lines.lock().unwrap().push(logged);
        if let Some((_, act)) = act {
            act();
        }
    }
}

#[cfg(unix)]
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

/// A rename whose note file will not write answers after the note's first try. The note gets
/// its second and third tries on the retry thread, each after the write-back's debounce, and
/// that thread logs `propagate_failed` once the third try is refused (#5348.1, #5348.2;
/// Electron logs `propagate_failed` and answers, `project-name-propagation.ts:86`).
#[cfg(unix)]
#[test]
fn a_rename_answers_after_the_first_try_and_logs_propagate_failed_after_the_third() {
    use memry_desktop::tasks::project_notes::RETRY_THREAD;

    let rel = "Locked/Plan.md";
    let f = opened(rel, PLAN);
    let garden = f.project("Garden");
    assert!(f.link(&garden).0.success);
    let _locked = Locked::new(f.open.path.join("Locked"));

    let captured = Captured::default();
    let rename = input(json!({ "id": garden, "name": "Orchard" }));
    let (renamed, events) = captured.run(|| f.finish(f.tasks.update_project(rename).unwrap()));
    assert!(renamed.success, "{renamed:?}");
    assert_eq!(events, [TaskEvent::ProjectUpdated(garden.clone())]);

    until("propagate_failed", || {
        captured
            .lines()
            .iter()
            .any(|line| line.message == "propagate_failed")
    });
    let lines = captured.lines();
    let command = std::thread::current().id();
    let seen: Vec<_> = lines
        .iter()
        .map(|line| {
            let on = match (line.thread == Some(command), line.thread_name.as_deref()) {
                (true, _) => "command",
                (false, Some(RETRY_THREAD)) => "retry",
                (false, _) => "other",
            };
            (
                on,
                line.level,
                line.message.as_str(),
                line.tries,
                line.failed,
            )
        })
        .collect();
    let (warn, error) = (Some(tracing::Level::WARN), Some(tracing::Level::ERROR));
    let wait = "a note's project names wait for another try";
    let last = "a project write did not reach the note's file";
    assert_eq!(
        seen,
        [
            ("command", warn, wait, Some(1), None),
            ("retry", warn, wait, Some(2), None),
            ("retry", error, last, Some(3), None),
            ("retry", error, "propagate_failed", None, Some(1)),
        ],
        "{lines:?}"
    );
    assert!(f.e.read(rel).contains("Garden"), "no try wrote the file");
}

/// A note file that takes a later try gets the rename's names, with no `propagate_failed`.
#[cfg(unix)]
#[test]
fn a_note_file_that_takes_a_later_try_gets_the_renamed_names() {
    let rel = "Locked/Plan.md";
    let f = opened(rel, PLAN);
    let garden = f.project("Garden");
    assert!(f.link(&garden).0.success);
    let folder = f.open.path.join("Locked");
    let _locked = Locked::new(folder.clone());

    // The folder opens on the first try's warning, before any later try.
    let captured = Captured::default().at_first_warning(move || Locked::open(&folder));
    let rename = input(json!({ "id": garden, "name": "Orchard" }));
    let (renamed, _) = captured.run(|| f.finish(f.tasks.update_project(rename).unwrap()));
    assert!(renamed.success, "{renamed:?}");

    until("a later try wrote the note", || {
        f.record_names() == Some(json!(["Orchard"]))
    });
    let text = f.e.read(rel);
    assert!(
        text.contains("Orchard") && !text.contains("Garden"),
        "{text}"
    );
    let lines = captured.lines();
    assert_eq!(lines.len(), 1, "one warning, no failure: {lines:?}");
    assert_eq!(lines[0].level, Some(tracing::Level::WARN), "{lines:?}");
}

/// A second rename while the first one's later try waits: the note's file goes from the first
/// name to the last, never through the middle one, whose write would unlink the note (#6618).
/// The retry thread is held at its first warning until the second rename answered and the
/// folder opened.
#[cfg(unix)]
#[test]
fn a_rename_while_an_earlier_rename_waits_for_its_retry_keeps_the_note_linked() {
    use std::sync::mpsc::channel;

    let rel = "Locked/Plan.md";
    let f = opened(rel, PLAN);
    let garden = f.project("Garden");
    assert!(f.link(&garden).0.success);
    let folder = f.open.path.join("Locked");
    let locked = Locked::new(folder.clone());

    let (parked, at_retry) = channel();
    let (go, release) = channel::<()>();
    let captured = Captured::default().at_first_retry_warning(move || {
        parked.send(()).unwrap();
        release.recv().unwrap();
    });
    let rename = |name: &str| {
        let rename = input(json!({ "id": garden, "name": name }));
        let (renamed, _) = captured.run(|| f.finish(f.tasks.update_project(rename).unwrap()));
        assert!(renamed.success, "{renamed:?}");
    };
    rename("Orchard");
    at_retry.recv().unwrap();
    rename("Grove");
    drop(locked);
    go.send(()).unwrap();

    until("a later try wrote the note", || {
        f.record_names() != Some(json!(["Garden"]))
    });
    let text = f.e.read(rel);
    assert!(
        text.contains("Grove") && !text.contains("Orchard") && !text.contains("Garden"),
        "{text}"
    );
    assert_eq!(f.record_names(), Some(json!(["Grove"])));
    assert_eq!(f.links(&garden), 1, "the note keeps its project");
}

/// A rename whose note file cannot be written: the project write and its events stand, the
/// note keeps its file and record together, and the failure is logged after the retries.
#[cfg(unix)]
#[test]
fn a_rename_whose_note_file_will_not_write_still_lands() {
    let rel = "Locked/Plan.md";
    let f = opened(rel, PLAN);
    let garden = f.project("Garden");
    assert!(f.link(&garden).0.success);
    // Locked until the end: the later tries run beside the asserts.
    let _locked = Locked::new(f.open.path.join("Locked"));

    let rename = input(json!({ "id": garden, "name": "Orchard" }));
    let (renamed, events) = f.finish(f.tasks.update_project(rename).unwrap());

    assert!(renamed.success, "{renamed:?}");
    assert_eq!(renamed.project.unwrap().project.name, "Orchard");
    assert_eq!(events, [TaskEvent::ProjectUpdated(garden.clone())]);
    let text = f.e.read(rel);
    assert!(text.contains("Garden"), "the file was not written: {text}");
    assert_eq!(
        f.record_names(),
        Some(json!(["Garden"])),
        "the record follows its file"
    );
}

/// A vault an older build left after a crash: a property edit wrote the note's file and its row,
/// and the process died before the record took the edit (#5348.3). The row names the file, so
/// no walk takes it again. The file names the live `Garden` and the deleted `Old`.
struct Crashed {
    e: Env,
    id: String,
    garden: String,
    old: String,
    written: String,
}

fn crashed() -> Crashed {
    let rel = "Plan.md";
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    e.write(rel, PLAN);
    e.open();
    e.facts_until(indexed);
    let store = kept.expect("the store");
    let open = e.session.current().unwrap();
    let notes = NotesService::new(e.tier.clone(), store.clone());
    let tasks = TasksService::open(&open, store).unwrap();
    let id = e.rows().into_iter().find(|(_, p)| p == rel).unwrap().0;
    let create = |name: &str| {
        let created = tasks
            .create_project(input(json!({ "name": name })))
            .unwrap();
        let project: ProjectWithStatusesView = created.mutation.project.unwrap();
        project.project.id
    };
    let garden = create("Garden");
    let old = create("Old");
    let deleted = tasks.delete_project(&old).unwrap();
    assert!(deleted.finish(&notes, &open, |_| {}).success);

    // The file and the row land; the record mirror never runs, as an older build's crash left it.
    let edit = AppEdit::new(&e.tier, &open).unwrap();
    let crashed = WriteOrder::default()
        .run(&id, |turn| {
            edit.run_then(
                turn,
                Precondition::Held,
                ChangeSource::AppEdit,
                |text| {
                    let named = "stage: Draft\nproject:\n  - Garden\n  - Old\n";
                    Ok::<_, NotesError>(Some(text.replace("stage: Draft\n", named)))
                },
                || Ok(false),
                &mut || {},
            )
        })
        .unwrap();
    assert!(
        matches!(crashed, Edited::Wrote { held: true, .. }),
        "{crashed:?}"
    );
    let written = e.read(rel);
    assert_eq!(
        listed(&e, &id).get("project"),
        None,
        "the record never took it"
    );
    assert!(tasks.project_links(&garden).unwrap().is_empty());
    Crashed {
        e,
        id,
        garden,
        old,
        written,
    }
}

fn listed(e: &Env, id: &str) -> Map<String, Value> {
    let files = e.core().note_files();
    files.listed_by_id(id).unwrap().unwrap().properties
}

/// A new run on the crashed vault, with the note index (and so the repair) registered.
fn restarted(e: Env) -> (Env, OpenVault, TasksService, Arc<dyn SecureStore>) {
    let mut again: Option<Arc<dyn SecureStore>> = None;
    let mut e = e.restart(|store| {
        again = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    let index = NoteIndex::new(e.tier.clone(), |_| {}, |_| {}, |_| {});
    index.register(&e.session);
    e.open();
    let open = e.session.current().unwrap();
    let store = again.expect("the store");
    let tasks = TasksService::open(&open, store.clone()).unwrap();
    assert!(index.wait_built(&|| false), "the open's build ended");
    (e, open, tasks, store)
}

/// The next start takes the file again once its index build ended: the note is linked to the
/// live project it names, the deleted one is not brought back, and the file is not written. A
/// second run reads nothing: the deleted name resolves to no project, and costs a count.
#[test]
fn a_start_restores_a_link_a_crash_lost_between_the_file_and_the_record() {
    let Crashed {
        e,
        id,
        garden,
        old,
        written,
    } = crashed();
    let (e, open, tasks, store) = restarted(e);
    until("the start linked the note again", || {
        tasks.project_links(&garden).unwrap().len() == 1
    });
    assert_eq!(
        listed(&e, &id).get("project"),
        Some(&json!(["Garden", "Old"]))
    );
    let linked: Vec<ProjectRefView> = tasks
        .projects_for_item(input(json!({ "itemType": "note", "itemId": id })))
        .unwrap();
    let names: Vec<&str> = linked.iter().map(|p| p.name.as_str()).collect();
    assert_eq!(names, ["Garden"], "the deleted project is not brought back");
    assert!(tasks.project(&old).unwrap().is_none());
    assert_eq!(e.read("Plan.md"), written, "the repair writes no note file");

    let task_store = open.vault.task_store(&store).unwrap();
    let rerun = repair(&e.tier, &open, &task_store, &|| false).unwrap();
    let reported = Repaired {
        unresolved: 1,
        ..Repaired::default()
    };
    assert_eq!(rerun, reported, "no candidate: nothing is read");
}

/// A note with no property baseline is left as it is: taking its whole file would put back a
/// key a pull removed from its record while the write-back had not written the file yet, and
/// push it (#6414 review). The file names `Garden` here, and the record does not.
#[test]
fn a_note_with_no_baseline_is_not_taken_again() {
    let Crashed { e, id, garden, .. } = crashed();
    let key = format!("note.file_properties:{id}");
    e.core()
        .db_handle()
        .call_blocking(move |conn| {
            conn.execute("DELETE FROM meta WHERE key = ?1", [key])
                .unwrap();
            Ok(())
        })
        .unwrap();
    let (e, open, tasks, store) = restarted(e);
    let task_store = open.vault.task_store(&store).unwrap();
    let skipped = Repaired {
        candidates: 1,
        no_baseline: 1,
        unresolved: 1,
        ..Repaired::default()
    };
    assert_eq!(
        repair(&e.tier, &open, &task_store, &|| false).unwrap(),
        skipped
    );
    assert_eq!(
        listed(&e, &id).get("project"),
        None,
        "the record is not filled"
    );
    assert!(tasks.project_links(&garden).unwrap().is_empty());
}
