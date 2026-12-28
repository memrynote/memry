//! `notes_rename`, `notes_move`, `notes_reorder` and `notes_get_all_positions` through their
//! commands on a mock app over a real vault, vault tier and note index (#3530 13g), and the
//! events a rename or move sends through the shell's note events: `NoteRenamedEvent` or
//! `NoteMovedEvent` for the note, and an outside edit's `NoteUpdatedEvent` for each file whose
//! links followed it (13g-2) or, on a move, for the note whose relative embeds did (13g-3);
//! `notes_update` (#3530 13f-3c) and the `notes:updated` and `notes:tags-changed` it sends;
//! `notes_create` from a template (13l-3), with the icon left out or cleared;
//! `notes_apply_template` (13l-4) and the events it sends.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use memry_core::api::errors::SecureStoreError;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::notes::apply_template::{ApplyTemplateInput, TemplateMode};
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::index::NoteIndex;
use memry_desktop::notes::links::NoteLinks;
use memry_desktop::notes::read;
use memry_desktop::notes::service::NotesService;
use memry_desktop::notes::update::{HeaderTagEditInput, NoteUpdateInput};
use memry_desktop::notes::view::NoteCreateInput;
use memry_desktop::notes::view::RefsKept;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, Session};
use memry_desktop::vault::consumer::{Applied, VaultTier};
use memry_tauri::commands::folders::notes_rename_folder;
use memry_tauri::commands::notes::{
    notes_apply_template, notes_create, notes_get_all_positions, notes_move, notes_rename,
    notes_reorder, notes_update,
};
use memry_tauri::events::{
    NoteMovedEvent, NoteRenamedEvent, NoteTagsChangedEvent, NoteUpdatedEvent,
};
use memry_tauri::shell::note_events;
use serde_json::{Value, json};
use tauri::test::{MockRuntime, mock_app};
use tauri::{App, Listener, Manager};
use tauri_specta::Event;

const WAIT: Duration = Duration::from_secs(25);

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

struct Fixture {
    _dir: tempfile::TempDir,
    vault: PathBuf,
    app: App<MockRuntime>,
    notes: Arc<NotesService>,
    renamed: Arc<Mutex<Vec<Value>>>,
    moved: Arc<Mutex<Vec<Value>>>,
    updated: Arc<Mutex<Vec<Value>>>,
    /// `(event name, payload)` of every `NoteUpdatedEvent` and `NoteTagsChangedEvent`.
    edited: Arc<Mutex<Vec<(&'static str, Value)>>>,
}

/// Every payload of `event` heard on `app`.
fn heard(app: &App<MockRuntime>, event: &str) -> Arc<Mutex<Vec<Value>>> {
    let payloads = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&payloads);
    app.listen_any(event, move |event| {
        let payload = serde_json::from_str(event.payload()).unwrap();
        sink.lock().unwrap().push(payload);
    });
    payloads
}

/// An open vault with its first walk and index pass done, its tier's note events forwarded,
/// and every `NoteRenamedEvent` and `NoteUpdatedEvent` heard.
fn opened() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    fs::create_dir_all(&vault).unwrap();
    fs::create_dir_all(dir.path().join("app")).unwrap();
    let store: Arc<dyn SecureStore> = Arc::new(MemoryStore::default());
    let (_, secret) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    let config = AppConfig::load(dir.path().join("app/memry-config.json"));
    let session = Session::new(VaultRegistry::new(Arc::new(config)));
    let tier = VaultTier::new(store.clone());
    tier.set_identity(NotesIdentity::new(store.clone()));
    tier.register(&session);
    NoteIndex::new(tier.clone(), |_| {}, |_| {}, |_| {}).register(&session);
    let mut facts = tier.subscribe();
    session.open(&vault, OpenSource::Select).unwrap();
    let deadline = Instant::now() + WAIT;
    while !matches!(facts.try_recv(), Ok(Applied::Indexed { .. })) {
        assert!(Instant::now() < deadline, "the open walk did not end");
        std::thread::sleep(Duration::from_millis(20));
    }

    let app = mock_app();
    app.manage(session);
    let notes = NotesService::new(tier.clone(), store);
    app.manage(notes.clone());
    note_events::forward(app.handle().clone(), tier.subscribe());
    let renamed = heard(&app, NoteRenamedEvent::NAME);
    let moved = heard(&app, NoteMovedEvent::NAME);
    let updated = heard(&app, NoteUpdatedEvent::NAME);
    let edited = Arc::new(Mutex::new(Vec::new()));
    for name in [NoteUpdatedEvent::NAME, NoteTagsChangedEvent::NAME] {
        let sink = Arc::clone(&edited);
        app.listen_any(name, move |event| {
            let payload = serde_json::from_str(event.payload()).unwrap();
            sink.lock().unwrap().push((name, payload));
        });
    }
    Fixture {
        _dir: dir,
        vault,
        app,
        notes,
        renamed,
        moved,
        updated,
        edited,
    }
}

impl Fixture {
    fn create(&self, title: &str, folder: &str) -> String {
        self.create_with(title, folder, &format!("About {title}"))
    }

    fn create_with(&self, title: &str, folder: &str, content: &str) -> String {
        let open = self.app.state::<Session>().current().unwrap();
        let note = NewNoteFile {
            title: title.into(),
            content: content.into(),
            folder: Some(folder.into()),
            ..NewNoteFile::default()
        };
        self.notes.create(&open, note).unwrap().id
    }

    fn rename(&self, id: &str, title: &str) -> Result<(String, String), String> {
        let call = notes_rename(self.app.handle().clone(), id.into(), title.into());
        tauri::async_runtime::block_on(call)
            .map(|note| (note.path, note.title))
            .map_err(|error| error.code)
    }

    fn move_to(&self, id: &str, folder: &str) -> Result<String, String> {
        let call = notes_move(self.app.handle().clone(), id.into(), folder.into());
        tauri::async_runtime::block_on(call)
            .map(|moved| moved.note.path)
            .map_err(|error| error.code)
    }

    fn reorder(&self, folder: &str, paths: &[&str]) {
        let paths = paths.iter().map(|path| (*path).to_owned()).collect();
        let call = notes_reorder(self.app.handle().clone(), folder.into(), paths);
        tauri::async_runtime::block_on(call).unwrap();
    }

    fn positions(&self) -> BTreeMap<String, i64> {
        tauri::async_runtime::block_on(notes_get_all_positions(self.app.handle().clone())).unwrap()
    }

    /// The next `count` events of an edit heard, taken.
    fn next_edited(&self, count: usize) -> Vec<(&'static str, Value)> {
        let deadline = Instant::now() + WAIT;
        loop {
            let mut edited = self.edited.lock().unwrap();
            if edited.len() >= count {
                return std::mem::take(&mut *edited);
            }
            drop(edited);
            assert!(Instant::now() < deadline, "no {count} edit events");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// The next `NoteRenamedEvent` heard.
    fn next_renamed(&self) -> Value {
        let deadline = Instant::now() + WAIT;
        loop {
            if let Some(event) = self.renamed.lock().unwrap().pop() {
                return event;
            }
            assert!(Instant::now() < deadline, "no NoteRenamedEvent");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// The next `NoteMovedEvent` heard.
    fn next_moved(&self) -> Value {
        let deadline = Instant::now() + WAIT;
        loop {
            if let Some(event) = self.moved.lock().unwrap().pop() {
                return event;
            }
            assert!(Instant::now() < deadline, "no NoteMovedEvent");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// The first `NoteUpdatedEvent` heard for `id`.
    fn updated_for(&self, id: &str) -> Value {
        let deadline = Instant::now() + WAIT;
        loop {
            let found = self
                .updated
                .lock()
                .unwrap()
                .iter()
                .find(|e| e["id"] == id)
                .cloned();
            if let Some(event) = found {
                return event;
            }
            assert!(Instant::now() < deadline, "no NoteUpdatedEvent for {id}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

#[test]
fn a_rename_rewrites_the_links_to_it_and_tells_the_renderer_as_an_outside_edit() {
    let f = opened();
    let plan = f.create("Plan", "work");
    let ideas = f.create_with(
        "Ideas",
        "",
        "See [[Plan]] and [[work/Plan#Goals|the goals]].",
    );
    let open = f.app.state::<Session>().current().unwrap();
    let links = NoteLinks::new(&open);
    let deadline = Instant::now() + WAIT;
    while links.get(&plan).unwrap().incoming.is_empty() {
        assert!(Instant::now() < deadline, "the link was not indexed");
        std::thread::sleep(Duration::from_millis(20));
    }
    let before = fs::read_to_string(f.vault.join("Ideas.md")).unwrap();

    assert_eq!(
        f.rename(&plan, "Roadmap"),
        Ok(("work/Roadmap.md".into(), "Roadmap".into()))
    );

    let after = before
        .replace("[[Plan]]", "[[Roadmap]]")
        .replace("[[work/Plan#", "[[work/Roadmap#");
    assert_ne!(after, before);
    assert_eq!(fs::read_to_string(f.vault.join("Ideas.md")).unwrap(), after);
    let event = f.updated_for(&ideas);
    assert_eq!(event["source"], "external");
    assert!(event["changes"].is_object(), "{event}");
}

/// The note `id`'s incoming links, once the index holds one.
fn linked(f: &Fixture, id: &str) {
    let open = f.app.state::<Session>().current().unwrap();
    let links = NoteLinks::new(&open);
    let deadline = Instant::now() + WAIT;
    while links.get(id).unwrap().incoming.is_empty() {
        assert!(Instant::now() < deadline, "the link was not indexed");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The id of the note `target` opens.
fn opens(f: &Fixture, target: &str) -> Option<String> {
    let open = f.app.state::<Session>().current().unwrap();
    let found = open.search.resolve_link_target(target).unwrap();
    found.map(|(target, _)| target.id)
}

#[test]
fn a_numbered_move_points_the_path_links_at_the_moved_note_not_the_one_holding_its_name() {
    let f = opened();
    let alpha = f.create("alpha", "Work");
    let other = f.create("alpha", "Shelf");
    f.create_with("linker", "", "See [[Work/alpha]] and [[alpha]].");
    linked(&f, &alpha);

    assert_eq!(f.move_to(&alpha, "Shelf"), Ok("Shelf/alpha 1.md".into()));

    // Electron's text (`noteLinkStem` of the new path); the title link names no new title.
    assert_eq!(
        fs::read_to_string(f.vault.join("linker.md")).unwrap(),
        "See [[Shelf/alpha 1]] and [[alpha]].\n"
    );
    assert_eq!(opens(&f, "Shelf/alpha 1"), Some(alpha));
    assert_eq!(opens(&f, "Shelf/alpha.md"), Some(other));
}

#[test]
fn a_numbered_rename_points_the_path_links_at_its_numbered_file() {
    let f = opened();
    let alpha = f.create("alpha", "Work");
    let beta = f.create("beta", "Work");
    f.create_with("linker", "", "See [[Work/alpha]] and [[alpha]].");
    linked(&f, &alpha);

    assert_eq!(
        f.rename(&alpha, "beta"),
        Ok(("Work/beta 1.md".into(), "beta".into()))
    );

    assert_eq!(
        fs::read_to_string(f.vault.join("linker.md")).unwrap(),
        "See [[Work/beta 1]] and [[beta]].\n"
    );
    assert_eq!(opens(&f, "Work/beta 1"), Some(alpha));
    assert_eq!(opens(&f, "Work/beta"), Some(beta));
}

/// `Shelf` holding `alpha.md` and the numbered `alpha 1.md` titled `alpha` too, `Other`
/// holding its own `alpha.md`, and a note linking both Shelf files by path: (Shelf's alpha, the
/// numbered one, Other's alpha).
fn numbered_beside_its_name(f: &Fixture) -> (String, String, String) {
    let shelf = f.create("alpha", "Shelf");
    let numbered = f.create("alpha", "Work");
    let other = f.create("alpha", "Other");
    assert_eq!(f.move_to(&numbered, "Shelf"), Ok("Shelf/alpha 1.md".into()));
    f.create_with("linker", "", "See [[Shelf/alpha]] and [[Shelf/alpha 1]].");
    linked(f, &numbered);
    (shelf, numbered, other)
}

#[test]
fn moving_a_numbered_note_follows_its_own_links_and_leaves_its_siblings() {
    let f = opened();
    let (shelf, numbered, other) = numbered_beside_its_name(&f);

    // The file keeps its name, `Other` holds the name its title makes: the links spell the file.
    assert_eq!(f.move_to(&numbered, "Other"), Ok("Other/alpha 1.md".into()));

    assert_eq!(
        fs::read_to_string(f.vault.join("linker.md")).unwrap(),
        "See [[Shelf/alpha]] and [[Other/alpha 1]].\n"
    );
    assert_eq!(opens(&f, "Shelf/alpha"), Some(shelf));
    assert_eq!(opens(&f, "Other/alpha 1"), Some(numbered));
    assert_eq!(opens(&f, "Other/alpha"), Some(other));
}

#[test]
fn renaming_a_numbered_note_follows_its_own_links_and_leaves_its_siblings() {
    let f = opened();
    let (shelf, numbered, _) = numbered_beside_its_name(&f);

    assert_eq!(
        f.rename(&numbered, "gamma"),
        Ok(("Shelf/gamma.md".into(), "gamma".into()))
    );

    assert_eq!(
        fs::read_to_string(f.vault.join("linker.md")).unwrap(),
        "See [[Shelf/alpha]] and [[Shelf/gamma]].\n"
    );
    assert_eq!(opens(&f, "Shelf/alpha"), Some(shelf));
    assert_eq!(opens(&f, "Shelf/gamma"), Some(numbered));
}

#[test]
fn a_folder_move_follows_the_links_to_a_numbered_note_in_it() {
    let f = opened();
    let (shelf, numbered, _) = numbered_beside_its_name(&f);

    let call = notes_rename_folder(f.app.handle().clone(), "Shelf".into(), "Box".into());
    tauri::async_runtime::block_on(call).unwrap();

    assert_eq!(
        fs::read_to_string(f.vault.join("linker.md")).unwrap(),
        "See [[Box/alpha]] and [[Box/alpha 1]].\n"
    );
    assert_eq!(opens(&f, "Box/alpha"), Some(shelf));
    assert_eq!(opens(&f, "Box/alpha 1"), Some(numbered));
}

/// `Work/What now.md` titled `What now?` (`?` is no file character), linked by its file and by
/// its title: (the note's id).
fn sanitized_title(f: &Fixture) -> String {
    let id = f.create("What now?", "Work");
    assert!(f.vault.join("Work/What now.md").exists());
    f.create_with("linker", "", "See [[Work/What now]] and [[What now?]].");
    linked(f, &id);
    id
}

#[test]
fn moving_a_note_whose_title_is_no_file_name_follows_its_file_path_links() {
    let f = opened();
    let id = sanitized_title(&f);

    assert_eq!(f.move_to(&id, "Shelf"), Ok("Shelf/What now.md".into()));

    // Electron's `noteLinkStem` of both paths; the title link names no new title.
    assert_eq!(
        fs::read_to_string(f.vault.join("linker.md")).unwrap(),
        "See [[Shelf/What now]] and [[What now?]].\n"
    );
    assert_eq!(opens(&f, "Shelf/What now"), Some(id));
}

#[test]
fn renaming_a_note_whose_title_is_no_file_name_follows_its_file_path_links() {
    let f = opened();
    let id = sanitized_title(&f);

    assert_eq!(
        f.rename(&id, "Later?"),
        Ok(("Work/Later.md".into(), "Later?".into()))
    );

    assert_eq!(
        fs::read_to_string(f.vault.join("linker.md")).unwrap(),
        "See [[Work/Later]] and [[Later?]].\n"
    );
    assert_eq!(opens(&f, "Work/Later"), Some(id));
}

#[test]
fn a_folder_move_follows_the_file_path_links_of_a_note_whose_title_is_no_file_name() {
    let f = opened();
    let id = sanitized_title(&f);

    let call = notes_rename_folder(f.app.handle().clone(), "Work".into(), "Box".into());
    tauri::async_runtime::block_on(call).unwrap();

    assert_eq!(
        fs::read_to_string(f.vault.join("linker.md")).unwrap(),
        "See [[Box/What now]] and [[What now?]].\n"
    );
    assert_eq!(opens(&f, "Box/What now"), Some(id));
}

#[test]
fn a_rename_answers_the_note_and_sends_notes_renamed_with_the_new_title() {
    let f = opened();
    let id = f.create("Plan", "work");

    // `:` is a character no file name holds; the title keeps it.
    assert_eq!(
        f.rename(&id, "Plan: Q3"),
        Ok(("work/Plan Q3.md".into(), "Plan: Q3".into()))
    );
    assert!(f.vault.join("work/Plan Q3.md").exists());
    let event = json!({
        "id": id, "oldPath": "work/Plan.md", "newPath": "work/Plan Q3.md",
        "oldTitle": "Plan", "newTitle": "Plan: Q3",
    });
    assert_eq!(f.next_renamed(), event);

    // A rename that changes only case respells the file in place; the renderer's tab title
    // follows the event.
    let lower = f.create("draft", "");
    assert_eq!(
        f.rename(&lower, "Draft"),
        Ok(("Draft.md".into(), "Draft".into()))
    );
    let event = json!({
        "id": lower, "oldPath": "draft.md", "newPath": "Draft.md",
        "oldTitle": "draft", "newTitle": "Draft",
    });
    assert_eq!(f.next_renamed(), event);

    // A title the file's name already says moves nothing, and still sends the new title.
    let ab = f.create("ab", "");
    assert_eq!(f.rename(&ab, "a/b"), Ok(("ab.md".into(), "a/b".into())));
    let event = json!({
        "id": ab, "oldPath": "ab.md", "newPath": "ab.md", "oldTitle": "ab", "newTitle": "a/b",
    });
    assert_eq!(f.next_renamed(), event);

    assert_eq!(f.rename(&ab, ""), Err("invalid_title".into()));
    assert_eq!(f.rename("missing", "X"), Err("note_not_found".into()));
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(*f.renamed.lock().unwrap(), Vec::<Value>::new());
}

#[test]
fn an_edit_answers_the_note_and_sends_internal_notes_updated_and_tags_changed() {
    let f = opened();
    let id = f.create("Plan", "");
    let edit = |input: NoteUpdateInput| {
        tauri::async_runtime::block_on(notes_update(f.app.handle().clone(), input))
            .unwrap()
            .note
    };
    let note = edit(NoteUpdateInput {
        id: id.clone(),
        header_tags: Some(HeaderTagEditInput {
            add: Some(vec!["idea".into()]),
            ..HeaderTagEditInput::default()
        }),
        ..NoteUpdateInput::default()
    });
    assert_eq!(note.header_tags, ["idea"]);
    let mut events = f.next_edited(2);
    events.sort_by_key(|(name, _)| *name);
    assert_eq!(events[0], (NoteTagsChangedEvent::NAME, Value::Null));
    assert_eq!(events[1].0, NoteUpdatedEvent::NAME);
    assert_eq!(events[1].1["source"], "internal");
    assert_eq!(events[1].1["changes"]["headerTags"], json!(["idea"]));
    assert_eq!(
        events[1].1["changes"]["frontmatter"]["tags"],
        json!(["idea"])
    );

    // A save that leaves the tags sends no `notes:tags-changed`. The command sends it before it
    // answers, so once a later tag edit answered, its own is the only one heard.
    edit(NoteUpdateInput {
        id: id.clone(),
        content: Some("About the plan".into()),
        ..NoteUpdateInput::default()
    });
    edit(NoteUpdateInput {
        id: id.clone(),
        header_tags: Some(HeaderTagEditInput {
            add: Some(vec!["later".into()]),
            ..HeaderTagEditInput::default()
        }),
        ..NoteUpdateInput::default()
    });
    let events = f.next_edited(3);
    let names: Vec<&str> = events.iter().map(|(name, _)| *name).collect();
    let tags_changed = names
        .iter()
        .filter(|name| **name == NoteTagsChangedEvent::NAME)
        .count();
    assert_eq!(tags_changed, 1, "{events:?}");
}

#[test]
fn a_move_re_points_the_note_s_embeds_and_sends_notes_moved() {
    let f = opened();
    // The document resolved the Obsidian embed from `work/`: from the new folder it names
    // another file, which must not read as a document ahead of its file.
    fs::create_dir_all(f.vault.join("work/img")).unwrap();
    fs::write(f.vault.join("work/img/photo.png"), b"png").unwrap();
    let id = f.create_with(
        "Plan",
        "work",
        "![[img/photo.png]]\n\n![photo](images/photo.png)\n\n![web](https://example.com/a.png)",
    );
    let before = fs::read_to_string(f.vault.join("work/Plan.md")).unwrap();

    assert_eq!(
        f.move_to(&id, "archive/2026"),
        Ok("archive/2026/Plan.md".into())
    );

    let after = before.replace("](images/photo.png)", "](../../work/images/photo.png)");
    assert_ne!(after, before);
    let moved = fs::read_to_string(f.vault.join("archive/2026/Plan.md")).unwrap();
    assert_eq!(moved, after);
    assert!(!f.vault.join("work/Plan.md").exists());
    let event = json!({
        "id": id, "oldPath": "work/Plan.md", "newPath": "archive/2026/Plan.md",
    });
    assert_eq!(f.next_moved(), event);
    assert_eq!(f.updated_for(&id)["source"], "external");

    // A move to the root takes the parents back off; to the same folder, nothing changes.
    assert_eq!(f.move_to(&id, ""), Ok("Plan.md".into()));
    assert!(
        fs::read_to_string(f.vault.join("Plan.md"))
            .unwrap()
            .contains("](work/images/photo.png)")
    );
    f.next_moved();
    assert_eq!(f.move_to(&id, ""), Ok("Plan.md".into()));
    assert_eq!(f.move_to(&id, ".git"), Err("invalid_folder".into()));
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(*f.moved.lock().unwrap(), Vec::<Value>::new());
    assert_eq!(*f.renamed.lock().unwrap(), Vec::<Value>::new());
}

/// A note changed outside the app and not read yet when it moves keeps its refs, which the
/// move's answer says, so the renderer tells the user; the outside edit stays in the file.
#[test]
fn a_move_of_a_note_changed_outside_answers_that_its_refs_stayed() {
    let f = opened();
    let id = f.create_with("Plan", "work", "![photo](images/photo.png)");
    let edited = format!(
        "{}\nEdited elsewhere\n",
        fs::read_to_string(f.vault.join("work/Plan.md")).unwrap()
    );
    fs::write(f.vault.join("work/Plan.md"), &edited).unwrap();

    let call = notes_move(f.app.handle().clone(), id.clone(), "archive".into());
    let moved = tauri::async_runtime::block_on(call).unwrap();

    assert_eq!(moved.note.path, "archive/Plan.md");
    assert_eq!(moved.refs_kept, Some(RefsKept::Changing));
    assert_eq!(
        fs::read_to_string(f.vault.join("archive/Plan.md")).unwrap(),
        edited
    );
    let taken = f.updated_for(&id);
    assert_eq!(taken["source"], "external");
    assert!(
        taken["changes"]["content"]
            .as_str()
            .is_some_and(|content| content.contains("Edited elsewhere")),
        "{taken}"
    );
}

#[test]
fn a_reorder_sets_the_slots_and_a_rename_carries_its_slot() {
    let f = opened();
    let a = f.create("A", "");
    f.create("B", "");
    f.create("C", "work");
    assert_eq!(f.positions(), BTreeMap::new());

    f.reorder("", &["B.md", "A.md"]);
    f.reorder("work", &["work/C.md"]);
    let slots = |pairs: &[(&str, i64)]| -> BTreeMap<String, i64> {
        pairs
            .iter()
            .map(|(path, slot)| ((*path).into(), *slot))
            .collect()
    };
    assert_eq!(
        f.positions(),
        slots(&[("A.md", 1), ("B.md", 0), ("work/C.md", 0)])
    );

    f.rename(&a, "Alpha").unwrap();
    assert_eq!(
        f.positions(),
        slots(&[("Alpha.md", 1), ("B.md", 0), ("work/C.md", 0)])
    );
}

#[test]
fn a_create_from_a_template_takes_its_icon_unless_the_input_clears_it() {
    let f = opened();
    let create = |input: Value| {
        let input: NoteCreateInput = serde_json::from_value(input).unwrap();
        tauri::async_runtime::block_on(notes_create(f.app.handle().clone(), input)).unwrap()
    };
    let absent = create(json!({ "title": "Absent", "template": "meeting-notes" }));
    assert_eq!(absent.emoji.as_deref(), Some("📝"));
    assert_eq!(absent.tags, ["meeting"]);
    let cleared = create(json!({ "title": "Cleared", "template": "meeting-notes", "emoji": null }));
    assert_eq!(cleared.emoji, None);
    assert_eq!(
        cleared.tags,
        ["meeting"],
        "the rest of the template still applies"
    );
}

#[test]
fn an_applied_template_answers_the_note_and_sends_an_external_notes_updated() {
    let f = opened();
    let id = f.create("Plan", "");
    let input = ApplyTemplateInput {
        note_id: id.clone(),
        template_id: "meeting-notes".into(),
        mode: TemplateMode::Full,
        plain_checklists: false,
    };
    let call = notes_apply_template(f.app.handle().clone(), input);
    let note = tauri::async_runtime::block_on(call).unwrap();
    assert_eq!(note.header_tags, ["meeting"]);
    assert_eq!(note.emoji.as_deref(), Some("📝"));
    assert!(note.content.starts_with("## Attendees"), "{}", note.content);

    let mut events = f.next_edited(2);
    events.sort_by_key(|(name, _)| *name);
    assert_eq!(events[0], (NoteTagsChangedEvent::NAME, Value::Null));
    assert_eq!(events[1].0, NoteUpdatedEvent::NAME);
    // An open editor takes the template's body, as it takes an outside edit; the note's query
    // refetches on it for the icon.
    assert_eq!(events[1].1["source"], "external");
    assert!(
        events[1].1["changes"]["content"]
            .as_str()
            .is_some_and(|content| content.starts_with("## Attendees"))
    );

    let gone = ApplyTemplateInput {
        note_id: id,
        template_id: "gone".into(),
        mode: TemplateMode::Body,
        plain_checklists: false,
    };
    let call = notes_apply_template(f.app.handle().clone(), gone);
    let error = tauri::async_runtime::block_on(call).unwrap_err();
    assert_eq!(error.code, "template_not_found");
}

/// `NoteCreateSchema` and `NoteRenameSchema` at the commands the renderer calls: a title of 201
/// UTF-16 units is refused with `invalid_title` (shown as `errors:note.invalidTitle`), one of
/// 200 is taken. The create's limit is the command's, not the create every importer calls
/// (#6292).
#[test]
fn the_create_and_rename_commands_refuse_a_title_over_200_units() {
    let f = opened();
    let create = |title: &str| {
        let input = NoteCreateInput {
            title: title.into(),
            ..NoteCreateInput::default()
        };
        tauri::async_runtime::block_on(notes_create(f.app.handle().clone(), input))
            .map(|note| note.title)
            .map_err(|error| error.code)
    };
    // `😀` is two UTF-16 units: 100 of them are the limit, one `x` more is past it.
    let at = "😀".repeat(100);
    let over = format!("{at}x");
    assert_eq!(create(&over), Err("invalid_title".into()));
    assert_eq!(create(""), Err("invalid_title".into()));
    assert_eq!(create(&at), Ok(at.clone()));

    let id = f.create("Short", "");
    assert_eq!(f.rename(&id, &over), Err("invalid_title".into()));
    let long = "y".repeat(200);
    assert_eq!(f.rename(&id, &long), Ok((format!("{long}.md"), long)));
}

/// `NoteCreateSchema`'s `tags`: at most 50, each at most 50 UTF-16 units. Electron checks it at
/// the `notes:create` handler alone, so the command refuses what an import keeps (#6294).
#[test]
fn the_create_command_refuses_more_than_50_tags_and_a_tag_past_50_units() {
    let f = opened();
    let create = |title: &str, tags: Vec<String>| {
        let input = NoteCreateInput {
            title: title.into(),
            tags: Some(tags),
            ..NoteCreateInput::default()
        };
        tauri::async_runtime::block_on(notes_create(f.app.handle().clone(), input))
            .map(|note| note.tags.len())
            .map_err(|error| error.code)
    };
    let fifty: Vec<String> = (0..50).map(|n| format!("t{n}")).collect();
    let mut fifty_one = fifty.clone();
    fifty_one.push("t50".into());
    // `😀` is two UTF-16 units: 25 of them are the limit, one `x` more is past it.
    let at = "😀".repeat(25);
    assert_eq!(create("Many", fifty_one), Err("invalid_tags".into()));
    assert_eq!(
        create("Long", vec![format!("{at}x")]),
        Err("invalid_tags".into())
    );
    assert_eq!(create("Fifty", fifty), Ok(50));
    assert_eq!(create("At", vec![at]), Ok(1));
}

#[test]
fn sync_update_meta_matches_full_read_changes_and_handles_missing_files() {
    let f = opened();
    let open = f.app.state::<Session>().current().unwrap();
    let mut properties = serde_json::Map::new();
    properties.insert("status".into(), json!("in-progress"));
    properties.insert("priority".into(), json!(2));
    properties.insert("cover".into(), json!("wash:sage"));

    let created = f
        .notes
        .create(
            &open,
            NewNoteFile {
                title: "Synced Spec".into(),
                content: "Alpha beta gamma delta epsilon.".into(),
                folder: Some("work".into()),
                tags: vec!["roadmap".into(), "q3".into()],
                properties,
                emoji: Some(Some("🧭".into())),
                icon_color: Some(Some("sage".into())),
                ..NewNoteFile::default()
            },
        )
        .unwrap();

    // Wait until the background index writes `note_stats` so `wordCount` is measured.
    let deadline = Instant::now() + WAIT;
    while open.search.note_stats(&created.id).unwrap().is_none() {
        assert!(Instant::now() < deadline, "note_stats was not indexed");
        std::thread::sleep(Duration::from_millis(20));
    }

    let full = read::get(&open, &created.id, None).unwrap().unwrap();
    let mut expected = full.changes();
    expected.remove("content");
    expected.remove("snippet");
    expected.insert("emoji".into(), json!(full.emoji));
    expected.insert("iconColor".into(), json!(full.icon_color));

    let meta = read::sync_update_meta(&open, &created.id).unwrap().unwrap();
    let actual = meta.changes();
    assert_eq!(actual, expected);
    assert!(!actual.contains_key("content"));
    assert!(!actual.contains_key("snippet"));
    assert_eq!(actual["wordCount"], json!(5));
    assert_eq!(actual["emoji"], json!("🧭"));
    assert_eq!(actual["iconColor"], json!("sage"));
    assert_eq!(
        actual["properties"],
        json!({ "status": "in-progress", "priority": 2 })
    );

    // When `note_stats` is stale (hash mismatch) or missing (background indexer has not caught up),
    // `sync_update_meta` must omit `wordCount` rather than emitting 0 or a pre-sync count.
    assert!(open.search.clear_note_stats_hash(&created.id).unwrap());
    let stale = read::sync_update_meta(&open, &created.id).unwrap().unwrap();
    assert_eq!(stale.word_count, None);
    assert!(!stale.changes().contains_key("wordCount"));
    assert_eq!(stale.changes()["tags"], expected["tags"]);

    assert!(open.search.forget_note_stats(&created.id).unwrap());
    let missing_stats = read::sync_update_meta(&open, &created.id).unwrap().unwrap();
    assert_eq!(missing_stats.word_count, None);
    assert!(!missing_stats.changes().contains_key("wordCount"));
    assert_eq!(missing_stats.changes()["tags"], expected["tags"]);

    // A missing file on disk returns None from both `read::get` and `sync_update_meta`.
    fs::remove_file(f.vault.join(&created.path)).unwrap();
    assert!(
        read::sync_update_meta(&open, &created.id)
            .unwrap()
            .is_none()
    );
    assert!(read::get(&open, &created.id, None).unwrap().is_none());
}
