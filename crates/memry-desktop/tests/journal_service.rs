//! The journal service's day writes (Step 13m-2, #3530) under the running vault tier: a day's
//! first write makes the record, the row, then the file Electron's `createJournalEntry` writes
//! (`tests/fixtures/electron-journal`, from `scripts/electron-fixtures/capture-journal.mjs`),
//! and seeds the day's body from it; a day that has a file is never written over; a failure
//! takes back what the create made; a read takes the day's row and record; a delete removes the
//! file, then tombstones the day.

#[allow(unused_imports)]
use crate::device_key;
#[allow(unused_imports)]
use crate::vault_env;

use std::path::Path;
use std::sync::Arc;

use memry_core::crdt::body_edit::BlockEdit;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::journal::update::DayUpdate;
use memry_desktop::journal::write::NewDay;
use memry_desktop::journal::{JournalEntryView, entry};
use memry_desktop::notes::error::NotesError;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::vault::consumer::rows::RowStat;
use memry_desktop::vault::consumer::{Applied, ChangeSource};
use memry_desktop::vault::file_types::FileType;
use memry_desktop::vault::hash::content_hash;
use serde_json::json;
use vault_env::{Env, env, indexed};

const NEW_FILE: &str = include_str!("fixtures/electron-journal/new.md");
const BARE_FILE: &str = include_str!("fixtures/electron-journal/bare.md");
const DAY: &str = "2025-01-17";
const DAY_FILE: &str = "journal/2025-01-17.md";

fn opened() -> (Env, Arc<NotesService>, Arc<dyn SecureStore>) {
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    e.open();
    e.facts_until(indexed);
    let store = kept.expect("the store");
    let notes = NotesService::with_trash(e.tier.clone(), store.clone(), bin);
    (e, notes, store)
}

/// The test's trash: the file moves beside itself as `<name>.trashed`, which no day reads.
fn bin(path: &Path) -> Result<(), String> {
    std::fs::rename(path, path.with_extension("trashed")).map_err(|error| error.to_string())
}

/// The input `new.md` was written from.
fn new_day() -> NewDay {
    NewDay {
        date: DAY.into(),
        content: "Morning pages.\n\n- [ ] call Ann".into(),
        tags: vec!["work".into(), "Ideas".into()],
        properties: json!({ "mood": "calm", "rating": 4 })
            .as_object()
            .unwrap()
            .clone(),
    }
}

/// `(deleted, tags, properties)` of the day's record, `None` without one.
fn record(e: &Env, id: &str) -> Option<(bool, String, Option<String>)> {
    let id = id.to_owned();
    e.core()
        .db_handle()
        .call_blocking(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT deleted_at IS NOT NULL, json_extract(payload, '$.tags'),
                            json_extract(payload, '$.properties')
                       FROM sync_items WHERE item_type = 'journal' AND item_id = ?1",
                    [id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .ok())
        })
        .unwrap()
}

/// The outbox operations queued for `id`.
fn queued(e: &Env, id: &str) -> Vec<String> {
    let id = id.to_owned();
    e.core()
        .db_handle()
        .call_blocking(move |conn| {
            let mut statement = conn
                .prepare("SELECT op FROM outbox WHERE item_type = 'journal' AND item_id = ?1")
                .unwrap();
            Ok(statement
                .query_map([id], |row| row.get(0))
                .unwrap()
                .collect::<Result<Vec<String>, _>>()
                .unwrap())
        })
        .unwrap()
}

/// The row's content hash for `id`.
fn row_hash(e: &Env, id: &str) -> Option<String> {
    e.core()
        .note_files()
        .by_id(id)
        .unwrap()
        .and_then(|row| row.content_hash)
}

/// What the watcher reported once things went quiet: anything but the app's own facts.
fn outside_facts(e: &mut Env) -> Vec<Applied> {
    std::thread::sleep(vault_env::QUIET);
    e.drain()
        .into_iter()
        .filter(|fact| match fact {
            Applied::Added { source, .. }
            | Applied::Changed { source, .. }
            | Applied::Removed { source, .. } => *source != ChangeSource::App,
            _ => false,
        })
        .collect()
}

fn read(e: &Env, journal: &memry_core::api::journal::Journal) -> Option<JournalEntryView> {
    entry(&e.session.current().unwrap(), journal, DAY).unwrap()
}

/// A property a pull set on the day's record shows before the file has it (#5509), as Electron
/// shows it once its pull writes it into the file (`journal-handler.ts`
/// `buildJournalEntryWrite`); a value the record and the file agree on keeps the file's
/// spelling, and a key only the file holds stays.
#[test]
fn a_pulled_property_the_file_does_not_have_yet_is_in_the_entry() {
    let (e, notes, store) = opened();
    let open = e.session.current().unwrap();
    let journal = open.vault.journal(store).unwrap();
    let day = NewDay {
        properties: json!({ "mood": "calm", "topics": ["a", "b"] })
            .as_object()
            .unwrap()
            .clone(),
        ..new_day()
    };
    notes.create_day(&open, day).unwrap();
    journal
        .set_property(DAY.into(), "p3c".into(), r#""c-val""#.into())
        .unwrap();
    journal
        .set_property(DAY.into(), "mood".into(), r#""happy""#.into())
        .unwrap();

    let read = notes
        .day_entry(&open, &journal, DAY)
        .unwrap()
        .expect("the day");
    assert_eq!(
        read.properties,
        json!({ "mood": "happy", "topics": ["a", "b"], "p3c": "c-val" })
            .as_object()
            .cloned()
    );
    assert!(!e.read(DAY_FILE).contains("p3c"), "the file is not written");
}

/// A value the file spells otherwise than the record stores it, but reads as the record's,
/// keeps the file's spelling in the entry (`with_record`'s keep branch, REVIEW-5517R2).
#[test]
fn a_value_the_file_and_the_record_agree_on_keeps_the_files_spelling() {
    let (e, notes, store) = opened();
    let open = e.session.current().unwrap();
    let journal = open.vault.journal(store).unwrap();
    notes.create_day(&open, new_day()).unwrap();
    journal
        .set_property(DAY.into(), "due".into(), r#""2025-02-01""#.into())
        .unwrap();
    e.write(
        DAY_FILE,
        &NEW_FILE.replacen("rating: 4\n", "rating: 4\ndue: 2025-02-01\n", 1),
    );

    let file = entry(&open, &journal, DAY).unwrap().expect("the day");
    let record = journal.day_properties("j2025-01-17").unwrap();
    let file_due = file.properties.as_ref().and_then(|p| p.get("due")).cloned();
    assert_ne!(
        file_due.as_ref(),
        record.get("due"),
        "the file spells it otherwise"
    );
    let read = notes
        .day_entry(&open, &journal, DAY)
        .unwrap()
        .expect("the day");
    assert_eq!(
        read.properties.as_ref().and_then(|p| p.get("due")).cloned(),
        file_due
    );
}

/// A record whose property payload does not read leaves the file's properties in the entry and
/// the Properties panel, with a warning, instead of failing the read (REVIEW-5517R2).
#[test]
fn a_record_whose_properties_do_not_read_shows_the_files() {
    let (e, notes, store) = opened();
    let open = e.session.current().unwrap();
    let journal = open.vault.journal(store).unwrap();
    notes.create_day(&open, new_day()).unwrap();
    e.core()
        .db_handle()
        .call_blocking(|conn| {
            conn.execute(
                "UPDATE sync_items SET payload = json_set(payload, '$.properties', 'not a map')
                  WHERE item_type = 'journal' AND item_id = 'j2025-01-17'",
                [],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    assert!(
        journal.day_properties("j2025-01-17").is_err(),
        "the payload does not read"
    );

    let read = notes
        .day_entry(&open, &journal, DAY)
        .unwrap()
        .expect("the day");
    assert_eq!(
        read.properties,
        json!({ "mood": "calm", "rating": 4 }).as_object().cloned()
    );
    let panel: Vec<(String, serde_json::Value)> = notes
        .properties(&open, "j2025-01-17")
        .unwrap()
        .into_iter()
        .map(|p| (p.name, p.value))
        .collect();
    assert_eq!(
        panel,
        [
            ("date".to_owned(), json!(DAY)),
            ("mood".to_owned(), json!("calm")),
            ("rating".to_owned(), json!(4)),
        ]
    );
}

/// The Properties panel of a day shows a pulled value its file does not have yet, as the page's
/// read does (#5509): Electron's panel reads the file its pull already wrote.
#[test]
fn the_properties_panel_of_a_day_shows_a_pulled_value() {
    let (e, notes, store) = opened();
    let open = e.session.current().unwrap();
    let journal = open.vault.journal(store).unwrap();
    notes.create_day(&open, new_day()).unwrap();
    journal
        .set_property(DAY.into(), "p3c".into(), r#""c-val""#.into())
        .unwrap();
    journal
        .set_property(DAY.into(), "mood".into(), r#""happy""#.into())
        .unwrap();
    assert!(!e.read(DAY_FILE).contains("p3c"), "the file is behind");

    let panel: Vec<(String, serde_json::Value)> = notes
        .properties(&open, "j2025-01-17")
        .unwrap()
        .into_iter()
        .map(|p| (p.name, p.value))
        .collect();
    assert_eq!(
        panel,
        [
            ("date".to_owned(), json!(DAY)),
            ("mood".to_owned(), json!("happy")),
            ("rating".to_owned(), json!(4)),
            ("p3c".to_owned(), json!("c-val")),
        ]
    );
}

/// An update answers the day as the page reads it: a pulled value the file does not say yet is
/// in its answer, as in the journal events' (REVIEW-5517R2).
#[test]
fn an_update_answers_with_the_records_values_over_the_files() {
    let (e, notes, store) = opened();
    let open = e.session.current().unwrap();
    let journal = open.vault.journal(store).unwrap();
    notes.create_day(&open, new_day()).unwrap();
    journal
        .set_property(DAY.into(), "p3c".into(), r#""c-val""#.into())
        .unwrap();
    let updated = notes
        .update_day(
            &open,
            DayUpdate {
                date: DAY.into(),
                content: Some("Other words.".into()),
                ..DayUpdate::default()
            },
        )
        .unwrap();
    assert_eq!(
        updated.entry.properties,
        json!({ "mood": "calm", "rating": 4, "p3c": "c-val" })
            .as_object()
            .cloned()
    );
}

/// Keys the record never holds (`aliases`, a cover) and one an outside edit added that the
/// record has not taken stay in the entry as the file says them.
#[test]
fn keys_only_the_file_holds_stay_in_the_entry() {
    let (e, notes, store) = opened();
    let open = e.session.current().unwrap();
    let journal = open.vault.journal(store).unwrap();
    notes.create_day(&open, new_day()).unwrap();
    // Written straight to the bytes the next read takes, before any feed of them.
    let file = NEW_FILE.replacen(
        "mood: calm\n",
        "mood: calm\naliases:\n  - Morning\ncover: covers/a.png\noutside: yes\n",
        1,
    );
    assert_ne!(file, NEW_FILE);
    e.write(DAY_FILE, &file);

    let read = notes
        .day_entry(&open, &journal, DAY)
        .unwrap()
        .expect("the day");
    let properties = read.properties.expect("properties");
    assert_eq!(properties.get("aliases"), Some(&json!(["Morning"])));
    assert_eq!(properties.get("cover"), Some(&json!("covers/a.png")));
    assert_eq!(properties.get("outside"), Some(&json!("yes")));
    assert_eq!(properties.get("rating"), Some(&json!(4)));
}

#[test]
fn a_new_day_writes_the_file_electron_writes_then_seeds_its_body_from_it() {
    let (mut e, notes, store) = opened();
    let open = e.session.current().unwrap();
    let journal = open.vault.journal(store).unwrap();
    assert_eq!(read(&e, &journal), None, "browsing a day makes nothing");

    let made = notes.create_day(&open, new_day()).unwrap();
    assert_eq!(e.read(DAY_FILE), NEW_FILE, "the bytes Electron writes");
    assert_eq!(made.id, "j2025-01-17");
    assert_eq!(made.content, "Morning pages.\n\n- [ ] call Ann");
    assert_eq!(made.tags, ["work", "Ideas"]);
    assert_eq!(
        made.properties,
        json!({ "mood": "calm", "rating": 4 }).as_object().cloned()
    );
    assert_eq!((made.word_count, made.character_count), (7, 30));
    assert_eq!(
        record(&e, "j2025-01-17"),
        Some((
            false,
            r#"["work","Ideas"]"#.to_owned(),
            Some(r#"{"mood":"calm","rating":4}"#.to_owned())
        ))
    );
    assert_eq!(
        queued(&e, "j2025-01-17"),
        ["upsert", "crdt-update"],
        "the record and the body it took from the file"
    );
    assert_eq!(
        row_hash(&e, "j2025-01-17"),
        Some(content_hash(NEW_FILE)),
        "the row names the bytes its body took"
    );
    assert_eq!(e.body("j2025-01-17"), "Morning pages.\ncall Ann");
    assert_eq!(
        read(&e, &journal),
        Some(made),
        "a read answers as the create did"
    );
    // The create holds the rows' lane until the row names the file's hash, so the watcher's
    // read of the file finds it unchanged with or without the own-write record: this does not
    // test `EchoGuard::will_write`, which tells the watcher the write is the app's own.
    assert_eq!(
        outside_facts(&mut e),
        [],
        "the watcher reports no outside change"
    );
    assert_eq!(
        e.read(DAY_FILE),
        NEW_FILE,
        "and the write-back leaves the file as it is"
    );
}

#[test]
fn an_empty_day_writes_only_its_date() {
    let (e, notes, _) = opened();
    let open = e.session.current().unwrap();
    let day = NewDay {
        date: "2025-01-18".into(),
        ..NewDay::default()
    };
    let made = notes.create_day(&open, day).unwrap();
    assert_eq!(e.read("journal/2025-01-18.md"), BARE_FILE);
    assert_eq!((made.content.as_str(), made.properties), ("", None));
}

#[test]
fn a_day_that_has_a_file_is_never_written_over() {
    let (mut e, notes, _) = opened();
    let open = e.session.current().unwrap();
    e.write(DAY_FILE, "Written elsewhere.\n");
    e.facts_until(|fact| matches!(fact, Applied::Added { path, .. } if path == DAY_FILE));
    let before = queued(&e, "j2025-01-17");
    let row_before = row_hash(&e, "j2025-01-17");
    assert!(row_before.is_some());

    let answered = notes.create_day(&open, new_day()).unwrap();
    assert_eq!(e.read(DAY_FILE), "Written elsewhere.\n");
    assert_eq!(answered.id, "j2025-01-17");
    assert_eq!(answered.content, "Written elsewhere.");
    assert_eq!(
        answered.tags,
        Vec::<String>::new(),
        "the record's tags, not the input's"
    );
    assert_eq!(
        queued(&e, "j2025-01-17"),
        before,
        "the create wrote nothing"
    );
    assert_eq!(
        (e.rows(), row_hash(&e, "j2025-01-17")),
        (
            vec![("j2025-01-17".to_owned(), DAY_FILE.to_owned())],
            row_before
        ),
        "and left the day's row as it was"
    );
}

#[test]
fn a_file_no_row_names_yet_is_answered_and_left_to_the_identity() {
    let (mut e, notes, _) = opened();
    let open = e.session.current().unwrap();
    // Written right before the create: the watcher may not have reported it yet.
    e.write(DAY_FILE, "Raced in.\n");
    let answered = notes.create_day(&open, new_day()).unwrap();
    assert_eq!(e.read(DAY_FILE), "Raced in.\n");
    assert_eq!(answered.content, "Raced in.");
    e.facts_until(|fact| matches!(fact, Applied::Added { path, .. } if path == DAY_FILE));
    assert_eq!(
        e.rows(),
        [("j2025-01-17".to_owned(), DAY_FILE.to_owned())],
        "the identity makes the file the day"
    );
    assert_eq!(e.body("j2025-01-17"), "Raced in.");
}

#[test]
fn a_failure_after_the_file_takes_back_the_file_the_row_and_the_record() {
    let (mut e, notes, _) = opened();
    let open = e.session.current().unwrap();
    let failed = notes.create_day_checked(&open, new_day(), &mut || {
        Err(NotesError::NotFound("seed".into()))
    });
    assert!(matches!(failed, Err(NotesError::NotFound(_))), "{failed:?}");
    assert!(!e.vault.join(DAY_FILE).exists(), "the file is taken back");
    assert_eq!(e.rows(), [], "and the row");
    assert_eq!(
        record(&e, "j2025-01-17").map(|r| r.0),
        Some(true),
        "and the record"
    );
    assert_eq!(queued(&e, "j2025-01-17"), ["delete"]);
    assert_eq!(outside_facts(&mut e), []);
}

#[test]
fn a_read_takes_the_days_row_and_its_records_tags() {
    let (e, notes, store) = opened();
    let open = e.session.current().unwrap();
    notes.create_day(&open, new_day()).unwrap();
    let journal = open.vault.journal(store).unwrap();
    journal
        .set_tags(DAY.into(), vec!["moved-on".into()])
        .unwrap();
    // The config now names another path; the day's file is where its row says.
    e.write(
        ".memry/config.json",
        r#"{"journalFolder":"daily","journalDateFormat":"YYYY-MM-DD"}"#,
    );
    let day = read(&e, &journal).expect("the day");
    assert_eq!(day.tags, ["moved-on"]);
    assert_eq!(day.content, "Morning pages.\n\n- [ ] call Ann");
    assert_eq!(
        e.read(DAY_FILE),
        NEW_FILE,
        "a tag edit never reaches the file"
    );
}

#[test]
fn a_delete_removes_the_file_then_tombstones_the_day() {
    let (mut e, notes, store) = opened();
    let open = e.session.current().unwrap();
    notes.create_day(&open, new_day()).unwrap();
    e.drain();

    assert!(notes.delete_day(&open, DAY, false).unwrap());
    assert!(!e.vault.join(DAY_FILE).exists());
    assert_eq!(e.rows(), []);
    assert_eq!(record(&e, "j2025-01-17").map(|r| r.0), Some(true));
    assert_eq!(queued(&e, "j2025-01-17"), ["crdt-update", "delete"]);
    let journal = open.vault.journal(store).unwrap();
    assert_eq!(read(&e, &journal), None);
    assert_eq!(outside_facts(&mut e), [], "the removal is the app's");
    assert!(
        !notes.delete_day(&open, DAY, false).unwrap(),
        "a day with none has nothing to delete"
    );

    let again = notes.create_day(&open, new_day()).unwrap();
    assert_eq!(
        again.id, "j2025-01-17",
        "a deleted day comes back under its id"
    );
    assert_eq!(e.read(DAY_FILE), NEW_FILE);
}

/// The version a delete keeps is local: it queues nothing, and a day deleted, made again with the
/// same text and deleted again holds that text once.
#[test]
fn a_day_deleted_twice_with_the_same_text_keeps_one_version_and_queues_no_extra_record() {
    let (mut e, notes, _) = opened();
    let open = e.session.current().unwrap();
    let kept = |e: &Env| {
        e.versions("j2025-01-17")
            .iter()
            .filter(|version| version.contains("Morning pages."))
            .count()
    };
    notes.create_day(&open, new_day()).unwrap();
    assert!(notes.delete_day(&open, DAY, false).unwrap());
    e.drain();
    assert_eq!(queued(&e, "j2025-01-17"), ["crdt-update", "delete"]);
    assert_eq!(kept(&e), 1);
    assert!(!notes.delete_day(&open, DAY, false).unwrap());
    assert_eq!(kept(&e), 1, "a delete of a deleted day keeps nothing");

    notes.create_day(&open, new_day()).unwrap();
    let others = |e: &Env| {
        e.core()
            .db_handle()
            .call_blocking(|conn| {
                Ok(conn
                    .query_row(
                        "SELECT count(*) FROM outbox WHERE item_type != 'journal'",
                        [],
                        |row| row.get::<_, i64>(0),
                    )
                    .unwrap())
            })
            .unwrap()
    };
    let before = others(&e);
    assert!(notes.delete_day(&open, DAY, false).unwrap());
    e.drain();
    assert_eq!(kept(&e), 1, "the same text is not kept twice");
    assert_eq!(others(&e), before, "the kept version queues no record");
    let after = queued(&e, "j2025-01-17");
    assert_eq!(
        after.last().map(String::as_str),
        Some("delete"),
        "{after:?}"
    );
}

/// The file a create of `DAY` writes for `text` with no tags or properties.
fn plain_file(text: &str) -> String {
    format!("---\ndate: '{DAY}'\n---\n{text}\n")
}

#[test]
fn a_deleted_day_made_again_takes_the_new_text_and_keeps_the_old_as_a_version() {
    let (mut e, notes, _) = opened();
    let open = e.session.current().unwrap();
    notes.create_day(&open, new_day()).unwrap();
    assert!(notes.delete_day(&open, DAY, false).unwrap());
    e.drain();

    let fresh = NewDay {
        date: DAY.into(),
        content: "A fresh template.".into(),
        ..NewDay::default()
    };
    let made = notes.create_day(&open, fresh).unwrap();
    assert_eq!(made.id, "j2025-01-17");
    assert_eq!(made.content, "A fresh template.");
    let file = plain_file("A fresh template.");
    assert_eq!(e.read(DAY_FILE), file);
    assert_eq!(
        e.body("j2025-01-17"),
        "A fresh template.",
        "the revived day's body is the file's, not the deleted text"
    );
    assert_eq!(row_hash(&e, "j2025-01-17"), Some(content_hash(&file)));
    assert!(
        e.versions("j2025-01-17")
            .iter()
            .any(|version| version.contains("Morning pages.")),
        "the deleted body is kept as a version"
    );
    assert_eq!(outside_facts(&mut e), []);
    assert_eq!(e.read(DAY_FILE), file, "and the write-back agrees");
}

#[test]
fn a_live_day_with_a_body_and_no_file_gets_its_file_from_the_body() {
    let (mut e, notes, store) = opened();
    let open = e.session.current().unwrap();
    let journal = open.vault.journal(store).unwrap();
    // A day that came from another device: a record and a body, no file here yet.
    let edit = BlockEdit::InsertParagraph {
        after_block_id: None,
        text: "Synced in.".into(),
        new_block_id: "b-synced".into(),
    };
    journal.edit_day(DAY.into(), edit).unwrap();
    assert_eq!(read(&e, &journal), None);

    let made = notes.create_day(&open, new_day()).unwrap();
    assert_eq!(
        made.content, "Synced in.",
        "the day's text, not the template"
    );
    let file = plain_file("Synced in.");
    assert_eq!(e.read(DAY_FILE), file);
    assert_eq!(e.body("j2025-01-17"), "Synced in.");
    assert_eq!(row_hash(&e, "j2025-01-17"), Some(content_hash(&file)));
    assert_eq!(e.versions("j2025-01-17"), Vec::<String>::new());
    assert_eq!(outside_facts(&mut e), []);
    assert_eq!(e.read(DAY_FILE), file);
}

#[test]
fn a_row_left_without_its_file_is_finished_by_the_next_create() {
    let (mut e, notes, store) = opened();
    let open = e.session.current().unwrap();
    let journal = open.vault.journal(store).unwrap();
    // A create that stopped between its row and its file.
    let day = new_day();
    journal.open_with(DAY, &day.tags, &day.properties).unwrap();
    let rows = e.tier.rows();
    let session = rows.session_for(&open.vault).unwrap();
    let unseeded = RowStat {
        file_type: FileType::Markdown,
        size: 0,
        content_hash: None,
        file_hash: None,
    };
    rows.reserve(session, "j2025-01-17", DAY_FILE, unseeded)
        .unwrap();
    e.drain();

    let made = notes.create_day(&open, new_day()).unwrap();
    assert_eq!(e.read(DAY_FILE), NEW_FILE);
    assert_eq!(made.content, "Morning pages.\n\n- [ ] call Ann");
    assert_eq!(e.body("j2025-01-17"), "Morning pages.\ncall Ann");
    assert_eq!(row_hash(&e, "j2025-01-17"), Some(content_hash(NEW_FILE)));
    assert_eq!(read(&e, &journal), Some(made));
    assert_eq!(outside_facts(&mut e), []);
}

#[test]
fn a_day_file_past_the_ceiling_fails_the_read_and_is_never_cut() {
    let (e, _, store) = opened();
    let open = e.session.current().unwrap();
    let journal = open.vault.journal(store).unwrap();
    e.write(
        DAY_FILE,
        &format!("{}\nThe end.\n", "x".repeat(1024 * 1024)),
    );

    let read = entry(&open, &journal, DAY);
    assert!(matches!(read, Err(NotesError::TooLarge(_))), "{read:?}");
}

#[test]
fn a_delete_takes_a_file_no_row_names_at_the_days_path_to_the_trash() {
    let (mut e, notes, store) = opened();
    let open = e.session.current().unwrap();
    notes.create_day(&open, new_day()).unwrap();
    assert!(notes.delete_day(&open, DAY, false).unwrap());
    // Text the deleted day never held: the identity leaves the file unclaimed.
    e.write(DAY_FILE, "Written elsewhere.\n");
    std::thread::sleep(vault_env::QUIET);
    e.drain();
    assert_eq!(e.rows(), [], "no row names the file");
    let journal = open.vault.journal(store).unwrap();
    assert!(read(&e, &journal).is_some(), "the page shows the file");

    assert!(notes.delete_day(&open, DAY, false).unwrap());
    assert!(!e.vault.join(DAY_FILE).exists(), "the file is gone");
    assert_eq!(
        e.read("journal/2025-01-17.trashed"),
        "Written elsewhere.\n",
        "to the trash"
    );
    assert_eq!(read(&e, &journal), None);
    assert_eq!(outside_facts(&mut e), [], "the removal is the app's");
}

#[test]
fn a_note_at_the_days_path_refuses_the_create_and_reads_under_the_notes_id() {
    let (mut e, notes, store) = opened();
    let open = e.session.current().unwrap();
    e.write("inbox/2025-01-17.md", "A note.\n");
    e.facts_until(
        |fact| matches!(fact, Applied::Added { path, .. } if path == "inbox/2025-01-17.md"),
    );
    let note_rows = e.rows();
    let [(note_id, _)] = note_rows.as_slice() else {
        panic!("one note: {note_rows:?}")
    };
    // The journal folder is now where the note is.
    e.write(
        ".memry/config.json",
        r#"{"journalFolder":"inbox","journalDateFormat":"YYYY-MM-DD"}"#,
    );

    let created = notes.create_day(&open, new_day());
    assert!(
        matches!(created, Err(NotesError::NameConflict)),
        "{created:?}"
    );
    assert_eq!(e.read("inbox/2025-01-17.md"), "A note.\n");
    assert_eq!(e.rows(), note_rows, "the note's row is as it was");
    assert_eq!(record(&e, "j2025-01-17"), None, "and no day was made");

    let journal = open.vault.journal(store).unwrap();
    let read = entry(&open, &journal, DAY).unwrap().expect("the file");
    assert_eq!(
        read.id, *note_id,
        "the id the file has, as Electron answers"
    );
    assert_eq!(read.content, "A note.");
}

#[test]
fn a_deleted_day_whose_text_its_body_cannot_take_is_not_made_again() {
    let (mut e, notes, _) = opened();
    let open = e.session.current().unwrap();
    notes.create_day(&open, new_day()).unwrap();
    assert!(notes.delete_day(&open, DAY, false).unwrap());
    e.drain();

    // Past the large-file class: the document keeps the deleted body.
    let large = NewDay {
        date: DAY.into(),
        content: "x".repeat(1024 * 1024 + 1),
        ..NewDay::default()
    };
    let made = notes.create_day(&open, large);
    assert!(
        matches!(made, Err(NotesError::DayTextUnwritable(_))),
        "{:?}",
        made.map(|day| day.id)
    );
    assert!(!e.vault.join(DAY_FILE).exists(), "the file is taken back");
    assert_eq!(e.rows(), []);
    assert_eq!(
        record(&e, "j2025-01-17").map(|r| r.0),
        Some(true),
        "and the day is deleted again"
    );
}

/// A day whose file went while its row and record stayed (an earlier build's notes-path delete
/// of a day, #3517) is deleted at the next open: the unlinked file held the text its row names.
#[test]
fn a_day_whose_file_went_with_its_row_left_is_deleted_at_the_next_open() {
    let (mut e, notes, store) = opened();
    let open = e.session.current().unwrap();
    let id = notes.create_day(&open, new_day()).unwrap().id;
    e.drain();
    drop(open);
    e.close();
    std::fs::remove_file(e.vault.join(DAY_FILE)).unwrap();

    e.open();
    e.facts_until(indexed);

    let open = e.session.current().unwrap();
    let journal = open.vault.journal(store).unwrap();
    assert_eq!(e.rows(), []);
    assert_eq!(journal.stamp(DAY).unwrap(), None);
    assert_eq!(queued(&e, &id), ["crdt-update", "delete"]);
}
