//! The exported `Journal` surface end to end (spec 005-journal JP028).
//!
//! Real SQLite and a real in-memory secure store, driven only through
//! `Vault::journal` and the other exported objects, plus inbound records the
//! way a pull applies them: an older desktop payload (no tags, no
//! properties) and a newer one (unknown keys) whose extra keys survive the
//! next phone edit.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use memry_core::api::errors::{SecureStoreError, StorageError};
use memry_core::api::journal::{Journal, SeedOutcome};
use memry_core::api::journal_records::{JournalBody, JournalTemplateStrings};
use memry_core::api::vault::Vault;
use memry_core::crdt::DocumentRegistry;
use memry_core::crdt::body_edit::BlockEdit;
use memry_core::crdt::text_extract::extract_text;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::storage::repositories::sync_items;
use memry_core::storage::{Db, open_data};
use rusqlite::Connection;
use serde_json::{Value, json};
use yrs::updates::decoder::Decode as _;
use yrs::{ReadTxn as _, Transact as _};

const TODAY: &str = "2099-06-15";

struct MemoryStore(Mutex<HashMap<String, Vec<u8>>>);

impl MemoryStore {
    fn registered() -> Arc<dyn SecureStore> {
        let mut secret = vec![7u8; 32];
        secret.extend_from_slice(&[9u8; 32]);
        Arc::new(Self(Mutex::new(HashMap::from([(
            format!("{:?}", SecureStoreKey::DeviceSigningKey),
            secret,
        )]))))
    }
}

impl SecureStore for MemoryStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        Ok(self
            .0
            .lock()
            .expect("lock")
            .get(&format!("{key:?}"))
            .cloned())
    }
    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.0
            .lock()
            .expect("lock")
            .insert(format!("{key:?}"), value);
        Ok(())
    }
    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.0.lock().expect("lock").remove(&format!("{key:?}"));
        Ok(())
    }
    fn clear(&self) -> Result<(), SecureStoreError> {
        self.0.lock().expect("lock").clear();
        Ok(())
    }
}

fn open(label: &str) -> (PathBuf, Vault, Arc<Journal>) {
    let dir = tempfile::Builder::new()
        .prefix(&format!("memry-api-journal-{label}-"))
        .tempdir()
        .expect("the scratch directory")
        .keep();
    std::fs::create_dir_all(&dir).expect("scratch dir");
    let vault = Vault::open("vault-1".to_string(), dir.display().to_string()).expect("open");
    let journal = vault.journal(MemoryStore::registered()).expect("journal");
    (dir, vault, journal)
}

fn behind(dir: &Path) -> Db {
    open_data(&dir.join("data.db")).expect("second open")
}

fn payload(db: &Db, id: &str) -> Value {
    let id = id.to_owned();
    let raw = db
        .call_blocking(move |conn: &mut Connection| sync_items::push_payload(conn, "journal", &id))
        .expect("read")
        .expect("a payload");
    serde_json::from_str(&raw).expect("json")
}

fn count(db: &Db, sql: &'static str) -> i64 {
    db.call_blocking(move |conn: &mut Connection| {
        conn.query_row(sql, [], |row| row.get::<_, i64>(0))
            .map_err(|error| StorageError::Failed {
                what: error.to_string(),
            })
    })
    .expect("count")
}

fn inbound(db: &Db, item_type: &'static str, id: &'static str, body: Value) {
    db.call_blocking(move |conn: &mut Connection| {
        sync_items::apply_remote(
            conn,
            &sync_items::InboundRecord {
                item_type: item_type.to_owned(),
                item_id: id.to_owned(),
                payload_json: body.to_string(),
                server_cursor: Some(5),
                signer_device_id: Some("desktop".to_owned()),
                updated_at: 1_760_000_000_000,
                deleted_at: None,
            },
            1_760_000_000_000,
        )?;
        Ok(())
    })
    .expect("apply inbound");
}

fn text_of(block: &memry_core::crdt::blocks::Block) -> String {
    block.inline.iter().map(|run| run.text.as_str()).collect()
}

fn paragraph(text: &str, id: &str) -> BlockEdit {
    BlockEdit::InsertParagraph {
        after_block_id: None,
        text: text.to_owned(),
        new_block_id: id.to_owned(),
    }
}

#[test]
fn reading_a_day_writes_nothing_and_the_first_edit_creates_it() {
    let (dir, vault, journal) = open("first-edit");
    assert_eq!(journal.day(TODAY.into()).expect("day"), None);
    assert!(
        journal
            .month(2099, 6, TODAY.into())
            .expect("month")
            .days
            .len()
            == 30
    );
    assert_eq!(count(&behind(&dir), "SELECT COUNT(*) FROM outbox"), 0);

    let edit = journal
        .edit_day(TODAY.into(), paragraph("Walked to the lake.", "b1"))
        .expect("edit");
    assert!(edit.created && edit.changed);
    assert_eq!(edit.id, "j2099-06-15");

    let day = journal.day(TODAY.into()).expect("day").expect("a day now");
    assert_eq!(day.body, JournalBody::Present);
    assert_eq!(day.word_count, 4);
    let blocks = vault
        .notes()
        .blocks(day.id.clone())
        .expect("blocks")
        .expect("some");
    assert!(
        blocks
            .iter()
            .any(|block| text_of(block).contains("Walked to the lake."))
    );

    let month = journal.month(2099, 6, TODAY.into()).expect("month");
    assert_eq!(month.entry_count, 1);
    let today = month
        .days
        .iter()
        .find(|d| d.date == TODAY)
        .expect("today row");
    assert!(today.is_today && today.has_entry && today.level == 1);
    assert_eq!(today.preview, "Walked to the lake.");
    assert_eq!(journal.streak(TODAY.into()).expect("streak").current, 1);
    let year = journal.year(2099, TODAY.into()).expect("year");
    assert_eq!(year.days_with_entries, 1);
    assert_eq!(year.months[5].entry_count, 1);
}

#[test]
fn tags_properties_and_reminders_go_through_the_api() {
    let (dir, _vault, journal) = open("meta");
    journal
        .set_tags(TODAY.into(), vec!["calm".into(), "lake".into()])
        .expect("tags");
    journal
        .set_property(TODAY.into(), "mood".into(), "\"calm\"".into())
        .expect("property");
    assert!(
        journal
            .set_property(TODAY.into(), "date".into(), "\"2000-01-01\"".into())
            .is_err(),
        "the date property is reserved"
    );

    let stored = payload(&behind(&dir), "j2099-06-15");
    assert_eq!(
        stored["content"],
        Value::Null,
        "an update carries content: null"
    );
    assert_eq!(stored["tags"], json!(["calm", "lake"]));
    assert_eq!(stored["properties"]["mood"], json!("calm"));
    let day = journal.day(TODAY.into()).expect("day").expect("day");
    assert!(day.properties.iter().all(|p| p.name != "date"));

    let first = journal
        .set_reminder(TODAY.into(), "2099-06-22T09:00:00.000Z".into(), None)
        .expect("remind");
    let moved = journal
        .set_reminder(
            TODAY.into(),
            "2099-07-15T09:00:00.000Z".into(),
            Some("look back".into()),
        )
        .expect("move");
    assert_eq!(first, moved, "set-or-replace moves the active reminder");
    let listed = journal.reminders(TODAY.into()).expect("list");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].date, TODAY);
    assert_eq!(listed[0].note.as_deref(), Some("look back"));
    journal.dismiss_reminder(moved).expect("dismiss");
    assert!(!journal.reminders(TODAY.into()).expect("list")[0].is_active);
}

#[test]
fn a_template_seeds_an_empty_day_once() {
    let (dir, vault, journal) = open("seed");
    inbound(
        &behind(&dir),
        "template",
        "tpl-daily",
        json!({
            "name": "Agent Test Daily",
            "content": "# {{date}}\n\n## Morning\n- [ ] \n",
            "tags": ["daily"],
            "properties": [{"name": "mood", "type": "text", "value": "calm"}],
            "clock": {"desktop": 1},
            "createdAt": "2099-01-01T00:00:00.000Z",
            "modifiedAt": "2099-01-01T00:00:00.000Z"
        }),
    );
    journal
        .set_default_template(Some("tpl-daily".into()))
        .expect("default");
    assert_eq!(
        journal.template_for(TODAY.into()).expect("resolve"),
        Some("tpl-daily".into())
    );

    let strings = JournalTemplateStrings {
        long_date: "Monday, June 15, 2099".into(),
        time: "9:05 AM".into(),
        day_of_week: "Monday".into(),
    };
    let seeded = journal
        .seed_from_template(TODAY.into(), "tpl-daily".into(), strings.clone())
        .expect("seed");
    assert_eq!(
        seeded,
        SeedOutcome::Seeded {
            id: "j2099-06-15".into()
        }
    );
    let again = journal
        .seed_from_template(TODAY.into(), "tpl-daily".into(), strings.clone())
        .expect("seed again");
    assert_eq!(
        again,
        SeedOutcome::AlreadyExists {
            id: "j2099-06-15".into()
        }
    );

    let blocks = vault
        .notes()
        .blocks("j2099-06-15".into())
        .expect("blocks")
        .expect("some");
    assert!(
        blocks
            .iter()
            .any(|b| text_of(b).contains("Monday, June 15, 2099"))
    );
    let stored = payload(&behind(&dir), "j2099-06-15");
    assert_eq!(stored["tags"], json!(["daily"]));
    assert_eq!(stored["properties"]["mood"], json!("calm"));

    assert!(matches!(
        journal.seed_from_template("2099-06-16".into(), "not-here".into(), strings),
        Err(StorageError::NotFound { .. })
    ));
    assert_eq!(journal.day("2099-06-16".into()).expect("day"), None);
}

#[test]
fn an_older_desktop_payload_is_edited_under_its_own_id() {
    let (dir, _vault, journal) = open("older");
    inbound(
        &behind(&dir),
        "journal",
        "legacy-day-id",
        json!({"date": TODAY, "clock": {"desktop": 3}}),
    );
    journal
        .set_tags(TODAY.into(), vec!["phone".into()])
        .expect("tags on an older payload");
    let stored = payload(&behind(&dir), "legacy-day-id");
    assert_eq!(stored["tags"], json!(["phone"]));
    assert_eq!(stored["clock"]["desktop"], json!(3));
    assert_eq!(
        journal.entry_id(TODAY.into()).expect("id"),
        Some("legacy-day-id".into())
    );
}

#[test]
fn a_newer_payload_keeps_its_unknown_keys_through_a_phone_edit() {
    let (dir, _vault, journal) = open("newer");
    inbound(
        &behind(&dir),
        "journal",
        "j2099-06-15",
        json!({
            "date": TODAY,
            "content": "",
            "tags": ["desk"],
            "properties": {"mood": "busy"},
            "futureField": {"kept": true},
            "clock": {"desktop": 2},
            "createdAt": "2099-06-15T08:00:00.000Z",
            "modifiedAt": "2099-06-15T08:00:00.000Z"
        }),
    );
    journal
        .set_property(TODAY.into(), "mood".into(), "\"calm\"".into())
        .expect("edit");
    let stored = payload(&behind(&dir), "j2099-06-15");
    assert_eq!(stored["futureField"], json!({"kept": true}));
    assert_eq!(stored["properties"]["mood"], json!("calm"));
    assert_eq!(stored["tags"], json!(["desk"]));
}

#[test]
fn settings_round_trip_per_weekday() {
    let (_dir, _vault, journal) = open("settings");
    let set = journal
        .set_weekday_template(6, Some("tpl-sat".into()))
        .expect("saturday");
    assert_eq!(set.weekday_templates.len(), 7);
    assert_eq!(set.weekday_templates[6].as_deref(), Some("tpl-sat"));
    let cleared = journal.set_weekday_template(6, None).expect("clear");
    assert_eq!(cleared.weekday_templates[6], None);
    assert!(journal.set_weekday_template(7, None).is_err());
}

#[test]
fn deleting_a_day_tombstones_it_and_an_edit_revives_it() {
    let (dir, _vault, journal) = open("delete-day");
    assert!(!journal.delete_day(TODAY.into()).expect("no entry"));
    journal
        .edit_day(TODAY.into(), paragraph("Walked to the lake.", "b1"))
        .expect("edit");

    assert!(journal.delete_day(TODAY.into()).expect("delete"));
    assert_eq!(journal.day(TODAY.into()).expect("day"), None);
    assert_eq!(
        count(
            &behind(&dir),
            "SELECT COUNT(*) FROM outbox WHERE op = 'delete' AND item_type = 'journal'"
        ),
        1
    );

    let edit = journal
        .edit_day(TODAY.into(), paragraph("Back again.", "b2"))
        .expect("edit");
    assert!(edit.changed);
    assert!(journal.day(TODAY.into()).expect("day").is_some());
}

/// A tag view block lists a tagged day as desktop does: one row titled by
/// its date, under its record id. Notes stay out of this read, and a deleted
/// day drops out.
#[test]
fn a_tagged_day_is_listed_for_its_tag_and_a_deleted_one_is_not() {
    let (_dir, vault, journal) = open("tagged");
    journal
        .set_tags(TODAY.into(), vec!["Fitness".into(), "daily".into()])
        .expect("tags");
    journal
        .set_tags("2099-06-16".into(), vec!["other".into()])
        .expect("tags");

    let notes = vault.notes();
    let found = notes.journals_tagged("fitness".into()).expect("days");
    assert_eq!(found.len(), 1, "case-insensitive, one day: {found:?}");
    assert_eq!(found[0].id, "j2099-06-15");
    assert_eq!(found[0].title, TODAY);
    assert_eq!(found[0].folder_path, None);
    assert!(
        notes
            .notes_tagged("fitness".into())
            .expect("notes")
            .is_empty()
    );

    assert!(journal.delete_day(TODAY.into()).expect("delete"));
    assert!(
        notes
            .journals_tagged("fitness".into())
            .expect("days")
            .is_empty()
    );
}

/// A pulled day whose payload holds a `date` property (another build's) charts its other values
/// only: the day's own date is the row's, not a property (D5).
#[test]
fn a_days_values_leave_out_a_date_property_a_payload_carries() {
    let (dir, _vault, journal) = open("day-values-date");
    inbound(
        &behind(&dir),
        "journal",
        "j2099-06-15",
        json!({
            "date": TODAY,
            "properties": { "date": "2001-01-01", "mood": 3 },
            "clock": {"desktop": 1}
        }),
    );
    let days = journal.day_values().expect("values");
    assert_eq!(days.len(), 1);
    assert_eq!(days[0].date, TODAY);
    assert_eq!(Value::Object(days[0].values.clone()), json!({ "mood": 3 }));
}

/// #5351: a day deleted and written again here starts a new body. The server
/// purged the deleted body (chapter 07 §7.15), so a fresh device bootstraps
/// only what this device pushes after the delete, and that must integrate on
/// its own and read as the new text.
#[test]
fn a_revived_day_pushes_a_body_a_fresh_device_can_read_without_the_purged_one() {
    let (dir, _vault, journal) = open("revive-fresh-generation");
    let db = behind(&dir);
    let pushed = |db: &Db| {
        db.call_blocking(|conn: &mut Connection| {
            conn.execute("DELETE FROM outbox", [])
                .map_err(|error| StorageError::Failed {
                    what: error.to_string(),
                })
        })
        .expect("push");
    };
    journal
        .edit_day(TODAY.into(), paragraph("Deleted words.", "b1"))
        .expect("edit");
    pushed(&db);
    assert!(journal.delete_day(TODAY.into()).expect("delete"));
    pushed(&db);

    let revived = journal
        .edit_day(TODAY.into(), paragraph("Back again.", "b2"))
        .expect("revive");
    assert!(revived.revived && revived.changed);

    let server: Vec<Vec<u8>> = db
        .call_blocking(|conn: &mut Connection| {
            let mut read = conn
                .prepare("SELECT payload FROM outbox WHERE op = 'crdt-update' ORDER BY id")
                .expect("prepare");
            let rows = read
                .query_map([], |row| row.get::<_, Vec<u8>>(0))
                .expect("query")
                .map(|row| row.expect("row"))
                .collect();
            Ok::<_, StorageError>(rows)
        })
        .expect("read");
    assert!(!server.is_empty(), "the revive pushes its body");

    let fresh = yrs::Doc::new();
    {
        let mut txn = fresh.transact_mut();
        for update in &server {
            txn.apply_update(yrs::Update::decode_v1(update).expect("decode"))
                .expect("apply");
        }
        assert!(
            txn.store().pending_update().is_none(),
            "every pushed update integrates without the purged body"
        );
    }
    let reader = DocumentRegistry::new("fresh-device", Arc::new(|_, _| {}))
        .get_or_open("j2099-06-15")
        .expect("open");
    for update in &server {
        reader.apply_durable_update(update).expect("apply");
    }
    let text = extract_text(&reader).expect("text");
    assert!(text.contains("Back again."), "{text:?}");
    assert!(!text.contains("Deleted words."), "{text:?}");

    let local = journal.day(TODAY.into()).expect("day").expect("live");
    assert_eq!(local.id, "j2099-06-15");
}

#[test]
fn moving_a_checklist_item_between_journal_days_preserves_props_and_children() {
    let (_dir, vault, journal) = open("move-checklist-day");
    let tomorrow = "2099-06-16";

    assert_eq!(
        journal
            .block_snapshot(TODAY.into(), "c1".into())
            .expect("empty day snapshot"),
        None,
        "reading a missing day's snapshot creates nothing"
    );
    assert_eq!(journal.day(TODAY.into()).expect("still none"), None);

    journal
        .edit_day(
            TODAY.into(),
            BlockEdit::InsertBlock {
                kind: "checkListItem".into(),
                after_block_id: None,
                text: "Call dentist".into(),
                new_block_id: "c1".into(),
            },
        )
        .expect("insert checkListItem");
    journal
        .edit_day(
            TODAY.into(),
            BlockEdit::SetProp {
                block_id: "c1".into(),
                name: "canceled".into(),
                value: "true".into(),
            },
        )
        .expect("cancel item");
    journal
        .edit_day(
            TODAY.into(),
            BlockEdit::InsertBlock {
                kind: "checkListItem".into(),
                after_block_id: Some("c1".into()),
                text: "Ask about Tuesday".into(),
                new_block_id: "c2".into(),
            },
        )
        .expect("insert child");
    journal
        .edit_day(
            TODAY.into(),
            BlockEdit::Indent {
                block_id: "c2".into(),
            },
        )
        .expect("indent child");

    let snapshot = journal
        .block_snapshot(TODAY.into(), "c1".into())
        .expect("snapshot")
        .expect("live day");
    let moved = journal
        .append_block_snapshot(tomorrow.into(), snapshot)
        .expect("append to tomorrow");
    assert!(moved.created && moved.changed);
    assert_eq!(moved.id, "j2099-06-16");

    journal
        .edit_day(
            TODAY.into(),
            BlockEdit::Delete {
                block_id: "c1".into(),
            },
        )
        .expect("delete from today");

    let source_blocks = vault
        .notes()
        .blocks("j2099-06-15".into())
        .expect("source blocks")
        .expect("some");
    assert!(
        source_blocks.is_empty(),
        "source block and child removed: {source_blocks:?}"
    );

    let target_blocks = vault
        .notes()
        .blocks(moved.id)
        .expect("target blocks")
        .expect("some");
    assert_eq!(target_blocks.len(), 2);
    assert_eq!(target_blocks[0].kind, "checkListItem");
    assert_eq!(text_of(&target_blocks[0]), "Call dentist");
    assert!(
        target_blocks[0]
            .props
            .iter()
            .any(|p| p.name == "canceled" && p.value == "true"),
        "canceled prop survives move: {:?}",
        target_blocks[0].props
    );
    assert_eq!(target_blocks[1].kind, "checkListItem");
    assert_eq!(target_blocks[1].depth, 1);
    assert_eq!(text_of(&target_blocks[1]), "Ask about Tuesday");
}
