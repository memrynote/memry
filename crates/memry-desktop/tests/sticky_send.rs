//! The sticky's send and undo (Step 31c, #3548) on a real vault: `StickySend`, the whole of
//! `sendSticky` and `undoStickySend`, over the notes service, core tasks, the settings and the
//! drafts the app's own commands use. `commands/sticky_send.rs` only tells the windows.
//!
//! | Test                                                        | Rule (`stickies/send.ts`)           |
//! | ----------------------------------------------------------- | ----------------------------------- |
//! | a note send makes the Sticky folder and deletes the draft   | `sendToNote`, draft after the send  |
//! | a first line past 200 units is the whole title               | `sendToNote`, #6294                 |
//! | a note send uses the folder as the disk spells it           | REVIEW-5092 5                       |
//! | an excluded Sticky folder refuses and keeps the draft       | REVIEW-5092 5                       |
//! | a kind turned off refuses and keeps the draft               | `assertKindEnabled`                 |
//! | a task send lands in the inbox and remembers the kind       | `sendToTask`, `rememberStickyKind`  |
//! | a task send and its undo list the task events               | `publisher.ts` via `tasksDomain()`  |
//! | an undo whose task is gone restores the draft and tells it  | `deleteTask` on a missing task      |
//! | a task send with no inbox project is refused                | `PROJECT_MISSING_ERROR`             |
//! | a task send keeps a body longer than `tasks:create` takes    | `sendToTask` calls `createTask`     |
//! | an undo restores the draft and deletes the task             | `undoStickySend`                    |
//! | an undo whose note is gone keeps no restored draft          | REVIEW-5092 7                       |
//! | an undo whose draft cannot be saved keeps the note and token | Low n11.1, n11.2                    |
//! | a journal send appends a paragraph to the day               | `appendToJournalEntry`              |
//! | a journal send to a day with no file makes the day          | `updateJournalEntry` makes the day  |
//! | journal sends at once each keep their paragraph             | REVIEW-5092 2                       |

#[allow(unused_imports)]
use crate::device_key;
#[allow(unused_imports)]
use crate::vault_env;

use std::fs;
use std::sync::Arc;

use memry_core::domain::calendar::LocalDateTime;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::error::NotesError;
use memry_desktop::notes::service::NotesService;
use memry_desktop::registry::AppConfig;
use memry_desktop::session::OpenVault;
use memry_desktop::settings::SettingsService;
use memry_desktop::sticky::drafts::{self, StickyKind, StickyStore};
use memry_desktop::sticky::send::{
    Landed, STICKY_FOLDER, SendError, SendInput, StickySend, UndoLedger,
};
use memry_desktop::tasks::service::TaskEvent;
use serde_json::{Map, json};

use crate::journal_folder::{daily, make_day};
use crate::vault_settings::opened_keeping;
use vault_env::Env;

const DAY: &str = "2025-01-02";

struct World {
    e: Env,
    open: OpenVault,
    store: Arc<dyn SecureStore>,
    notes: Arc<NotesService>,
    settings: SettingsService,
    drafts: StickyStore,
    ledger: UndoLedger,
    _app: tempfile::TempDir,
}

fn world() -> World {
    let (e, store) = opened_keeping(daily("journal"), &[]);
    let notes = NotesService::new(e.tier.clone(), store.clone());
    let app = tempfile::tempdir().unwrap();
    let config = Arc::new(AppConfig::load(app.path().join("memry-config.json")));
    let open = e.session.current().unwrap();
    World {
        drafts: drafts::open(&open, store.clone()).unwrap(),
        settings: SettingsService::new(store.clone(), config),
        ledger: UndoLedger::default(),
        notes,
        open,
        store,
        e,
        _app: app,
    }
}

impl World {
    fn flow(&self) -> StickySend<'_> {
        StickySend {
            notes: &self.notes,
            store: self.store.clone(),
            open: &self.open,
            settings: &self.settings,
            drafts: &self.drafts,
            ledger: &self.ledger,
        }
    }

    /// A draft of `content`, sent as `kind`.
    fn send(&self, content: &str, kind: StickyKind) -> (String, Result<Landed, SendError>) {
        let draft = self.drafts.save(None, content.to_owned(), kind).unwrap();
        let input = SendInput {
            draft_id: Some(draft.id.clone()),
            content: content.to_owned(),
            kind,
        };
        (draft.id, self.flow().send(input, now(), 1_000))
    }

    fn has_draft(&self, id: &str) -> bool {
        self.drafts
            .list()
            .unwrap()
            .iter()
            .any(|draft| draft.id == id)
    }

    fn set(&self, group: &str, patch: serde_json::Value) {
        let patch: Map<String, serde_json::Value> = serde_json::from_value(patch).unwrap();
        self.settings
            .write_group(Some(&self.open), group, patch)
            .unwrap();
    }

    fn file(&self, path: &str) -> String {
        fs::read_to_string(self.e.vault.join(path)).unwrap()
    }
}

fn now() -> LocalDateTime {
    LocalDateTime::parse("2025-01-02T09:00:00").unwrap()
}

#[test]
fn a_note_send_makes_the_sticky_folder_and_deletes_the_draft() {
    let w = world();
    let (draft, landed) = w.send("  Milk\noat, 2 l\n", StickyKind::Note);
    let landed = landed.unwrap();
    assert_eq!(landed.sent.title, "Milk");
    assert!(landed.draft_deleted && !w.has_draft(&draft));
    assert!(landed.undo_token.is_some());
    assert!(landed.tasks.is_empty());
    assert!(w.file("Sticky/Milk.md").contains("oat, 2 l"));
    // A second send reuses the folder.
    w.send("Bread", StickyKind::Note).1.unwrap();
    assert!(w.e.vault.join("Sticky/Bread.md").exists());
}

#[test]
fn a_first_line_past_200_units_is_the_whole_title() {
    let w = world();
    // 249 units, then an emoji of two: the title keeps all of it, the file name stops at 200.
    let line = format!("{}\u{1F600}", "a".repeat(249));
    assert_eq!(line.encode_utf16().count(), 251);
    let landed = w
        .send(&format!("{line}\nsecond"), StickyKind::Note)
        .1
        .unwrap();
    assert_eq!(landed.sent.title, line);
    let file = w.file(&format!("Sticky/{}.md", "a".repeat(200)));
    assert!(file.contains("second"), "{file}");
    assert!(
        !file.contains("aaaa"),
        "the first line is not repeated in the body: {file}"
    );
}

#[test]
fn a_note_send_uses_the_folder_as_the_disk_spells_it() {
    let w = world();
    fs::create_dir(w.e.vault.join("sticky")).unwrap();
    w.send("Milk", StickyKind::Note).1.unwrap();
    let names: Vec<String> = fs::read_dir(&w.e.vault)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| name.eq_ignore_ascii_case(STICKY_FOLDER))
        .collect();
    assert_eq!(names, vec!["sticky".to_owned()]);
    assert!(w.e.vault.join("sticky").join("Milk.md").exists());
}

#[test]
fn an_excluded_sticky_folder_refuses_and_keeps_the_draft() {
    let w = world();
    w.open
        .vault
        .excluded()
        .set(|path| path == STICKY_FOLDER || path.starts_with("Sticky/"));
    let (draft, landed) = w.send("Milk", StickyKind::Note);
    assert!(
        matches!(landed, Err(SendError::FolderExcluded)),
        "{landed:?}"
    );
    assert!(w.has_draft(&draft));
    assert!(!w.e.vault.join(STICKY_FOLDER).exists());
}

#[test]
fn a_kind_turned_off_refuses_and_keeps_the_draft() {
    let w = world();
    w.set("features", json!({ "tasks": false, "journal": false }));
    let (task, landed) = w.send("Milk", StickyKind::Task);
    assert!(matches!(landed, Err(SendError::TasksOff)), "{landed:?}");
    let (day, landed) = w.send("Milk", StickyKind::Journal);
    assert!(matches!(landed, Err(SendError::JournalOff)), "{landed:?}");
    assert!(w.has_draft(&task) && w.has_draft(&day));
    assert!(
        w.e.vault
            .join("journal")
            .read_dir()
            .map_or(true, |mut d| d.next().is_none())
    );
}

#[test]
fn a_task_send_lands_in_the_inbox_and_remembers_the_kind() {
    let w = world();
    let tasks = w.open.vault.tasks(w.store.clone()).unwrap();
    tasks.ensure_inbox().unwrap();
    w.set("tasks", json!({ "defaultProjectId": "gone" }));
    let (draft, landed) = w.send(
        "Call Ana @tomorrow !high\nabout the lease",
        StickyKind::Task,
    );
    let landed = landed.unwrap();
    assert!(!w.has_draft(&draft));
    let task = tasks
        .all()
        .unwrap()
        .into_iter()
        .find(|task| task.id == landed.sent.target_id)
        .unwrap();
    assert_eq!(task.title, "Call Ana");
    assert_eq!(task.description.as_deref(), Some("about the lease"));
    assert_eq!(task.priority, 3);
    // The default project is gone, so the task lands in the inbox.
    assert_eq!(task.project_id, "inbox");
    assert!(landed.remembered.is_some());
    let sticky = w
        .settings
        .read_group(Some(&w.open), "sticky")
        .unwrap()
        .value;
    assert_eq!(sticky["lastKind"], "task");
    // The same kind again writes nothing.
    assert!(
        w.send("Bread", StickyKind::Task)
            .1
            .unwrap()
            .remembered
            .is_none()
    );
}

/// `send.ts:67,95,167`: Electron's sends go through `createTasksPublisher()`, so the task views
/// hear the task come and go without a reload.
#[test]
fn a_task_send_and_its_undo_list_the_task_events() {
    let w = world();
    w.open
        .vault
        .tasks(w.store.clone())
        .unwrap()
        .ensure_inbox()
        .unwrap();
    let plain = w.send("Milk", StickyKind::Task).1.unwrap();
    let id = plain.sent.target_id.clone();
    assert_eq!(plain.tasks, vec![TaskEvent::Created(id.clone())]);
    let undone = w
        .flow()
        .undo(plain.undo_token.as_deref().unwrap(), 2_000)
        .unwrap();
    assert_eq!(undone.tasks, vec![TaskEvent::Deleted(id)]);

    let tagged = w.send("Bread #shop", StickyKind::Task).1.unwrap();
    let id = tagged.sent.target_id.clone();
    assert_eq!(
        tagged.tasks,
        vec![TaskEvent::Created(id.clone()), TaskEvent::TagsChanged]
    );
    let undone = w
        .flow()
        .undo(tagged.undo_token.as_deref().unwrap(), 2_000)
        .unwrap();
    assert_eq!(
        undone.tasks,
        vec![TaskEvent::Deleted(id), TaskEvent::TagsChanged]
    );
}

/// `commands.ts:431-450`: Electron's `deleteTask` succeeds on a task deleted elsewhere and still
/// publishes `taskDeleted`, so the undo brings the draft back.
#[test]
fn an_undo_whose_task_is_gone_restores_the_draft_and_tells_it() {
    let w = world();
    let tasks = w.open.vault.tasks(w.store.clone()).unwrap();
    tasks.ensure_inbox().unwrap();
    let landed = w.send("Milk", StickyKind::Task).1.unwrap();
    let id = landed.sent.target_id.clone();
    tasks.delete(id.clone(), false).unwrap();
    let undone = w
        .flow()
        .undo(landed.undo_token.as_deref().unwrap(), 2_000)
        .unwrap();
    assert_eq!(undone.tasks, vec![TaskEvent::Deleted(id)]);
    assert!(w.has_draft(&undone.draft.id));
}

#[test]
fn a_task_send_with_no_inbox_project_is_refused() {
    let w = world();
    let (draft, landed) = w.send("Milk", StickyKind::Task);
    assert!(
        matches!(landed, Err(SendError::ProjectMissing)),
        "{landed:?}"
    );
    assert!(w.has_draft(&draft));
    let tasks = w.open.vault.tasks(w.store.clone()).unwrap();
    assert!(tasks.all().unwrap().is_empty());
}

#[test]
fn a_task_send_keeps_a_body_longer_than_tasks_create_takes() {
    let w = world();
    let tasks = w.open.vault.tasks(w.store.clone()).unwrap();
    tasks.ensure_inbox().unwrap();
    // `TaskCreateSchema` caps a description at 10000 units; the sticky send has no such cap.
    let body = "d".repeat(10_001);
    let landed = w
        .send(&format!("Milk\n{body}"), StickyKind::Task)
        .1
        .unwrap();
    let task = tasks.get(landed.sent.target_id).unwrap().unwrap();
    assert_eq!(task.description, Some(body));
}

#[test]
fn an_undo_restores_the_draft_and_deletes_the_task() {
    let w = world();
    let tasks = w.open.vault.tasks(w.store.clone()).unwrap();
    tasks.ensure_inbox().unwrap();
    let landed = w.send("Milk", StickyKind::Task).1.unwrap();
    let draft = w
        .flow()
        .undo(landed.undo_token.as_deref().unwrap(), 2_000)
        .unwrap()
        .draft;
    assert_eq!(
        (draft.content.as_str(), draft.kind.as_str()),
        ("Milk", "task")
    );
    assert!(w.has_draft(&draft.id));
    assert!(
        tasks
            .all()
            .unwrap()
            .iter()
            .all(|task| task.id != landed.sent.target_id)
    );
    // A token is taken once.
    let again = w.flow().undo(landed.undo_token.as_deref().unwrap(), 2_000);
    assert!(matches!(again, Err(SendError::UndoExpired)), "{again:?}");
}

#[test]
fn an_undo_whose_note_is_gone_keeps_no_restored_draft() {
    let w = world();
    let landed = w.send("Milk", StickyKind::Note).1.unwrap();
    w.notes
        .delete(&w.open, &landed.sent.target_id, false)
        .unwrap();
    let undone = w.flow().undo(landed.undo_token.as_deref().unwrap(), 2_000);
    assert!(
        matches!(undone, Err(SendError::Notes(NotesError::NotFound(_)))),
        "{undone:?}"
    );
    assert!(w.drafts.list().unwrap().is_empty());
}

/// Makes the vault's data.db refuse every new sticky draft, as a full disk would, or lets it
/// take them again.
fn refuse_draft_saves(w: &World, refuse: bool) {
    let db = rusqlite::Connection::open(w.e.vault.join(".memry/core/data.db")).unwrap();
    db.execute_batch(if refuse {
        "CREATE TRIGGER refuse_drafts BEFORE INSERT ON sticky_drafts \
         BEGIN SELECT RAISE(ABORT, 'disk full'); END;"
    } else {
        "DROP TRIGGER refuse_drafts;"
    })
    .unwrap();
}

#[test]
fn an_undo_whose_draft_cannot_be_saved_keeps_the_note_and_its_token() {
    let w = world();
    let landed = w.send("Milk", StickyKind::Note).1.unwrap();
    let token = landed.undo_token.unwrap();
    refuse_draft_saves(&w, true);
    let undone = w.flow().undo(&token, 2_000);
    assert!(undone.is_err(), "{undone:?}");
    // The draft comes back before the note goes: the text is still in the note.
    assert!(w.e.vault.join("Sticky/Milk.md").exists());
    assert!(w.drafts.list().unwrap().is_empty());
    // The failed undo kept its token, so Undo works once the draft can be saved.
    refuse_draft_saves(&w, false);
    let undone = w.flow().undo(&token, 2_000).unwrap();
    assert!(undone.tasks.is_empty());
    let draft = undone.draft;
    assert_eq!(draft.content, "Milk");
    assert!(w.has_draft(&draft.id));
    assert!(!w.e.vault.join("Sticky/Milk.md").exists());
}

#[test]
fn a_journal_send_appends_a_paragraph_to_the_day() {
    let w = world();
    make_day(&w.notes, &w.e, DAY);
    let landed = w.send("  Called Ana\n", StickyKind::Journal).1.unwrap();
    assert_eq!(landed.sent.target_id, DAY);
    assert!(landed.undo_token.is_none());
    let day = landed.day.unwrap();
    assert!(!day.created);
    assert_eq!(day.entry.content, "Later\n\nCalled Ana");
    let file = w.file(&format!("journal/{DAY}.md"));
    assert!(file.trim_end().ends_with("Later\n\nCalled Ana"), "{file}");
}

#[test]
fn a_journal_send_to_a_day_with_no_file_makes_the_day() {
    let w = world();
    let day = w
        .send("Called Ana", StickyKind::Journal)
        .1
        .unwrap()
        .day
        .unwrap();
    assert!(day.created);
    let file = w.file(&format!("journal/{DAY}.md"));
    assert!(file.trim_end().ends_with("Called Ana"), "{file}");
}

#[test]
fn journal_sends_at_once_each_keep_their_paragraph() {
    let w = world();
    make_day(&w.notes, &w.e, DAY);
    std::thread::scope(|scope| {
        for thread in 0..2 {
            let w = &w;
            scope.spawn(move || {
                for round in 0..5 {
                    w.notes
                        .append_to_day(&w.open, DAY, &format!("t{thread} r{round}"), None)
                        .unwrap();
                }
            });
        }
    });
    let file = w.file(&format!("journal/{DAY}.md"));
    for thread in 0..2 {
        for round in 0..5 {
            assert!(
                file.contains(&format!("t{thread} r{round}")),
                "t{thread} r{round} lost: {file}"
            );
        }
    }
}
