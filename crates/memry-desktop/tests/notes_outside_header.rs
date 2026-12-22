//! Outside edits to a note or journal header push the right record (`note` for notes, `journal`
//! for journals), handle fast reverts before the index catches up, stay quiet on body-only edits
//! and YAML formatting drift (including app-created and peer-created notes), and avoid echo
//! writes (#6766).

use std::sync::Arc;

use memry_core::seams::secure_store::SecureStore;
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::service::NotesService;
use memry_desktop::notes::update::NoteUpdateInput;
use memry_desktop::vault::consumer::Applied;
use serde_json::{Map, Value, json};

use crate::index_support::until;
use crate::notes_outside_tags::{clear_outbox, edited_outside, measured, opened};
use crate::vault_env::{Env, QUIET, WAIT, indexed};

/// Queued record pushes (`op = 'upsert'`) as `(item_type, item_id)` after the last `clear_outbox`.
fn queued_upserts(e: &Env) -> Vec<(String, String)> {
    e.core()
        .db_handle()
        .call_blocking(|conn| {
            let mut stmt = conn
                .prepare("SELECT item_type, item_id FROM outbox WHERE op = 'upsert' ORDER BY id")
                .unwrap();
            let rows = stmt
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            Ok(rows)
        })
        .unwrap()
}

fn record_payload(e: &Env, item_type: &'static str, id: &str) -> Value {
    let id = id.to_owned();
    let raw: String = e
        .core()
        .db_handle()
        .call_blocking(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT payload FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
                    [item_type, &id],
                    |row| row.get(0),
                )
                .unwrap())
        })
        .unwrap();
    serde_json::from_str(&raw).unwrap()
}

fn indexed_note(e: &mut Env, store: &Arc<dyn SecureStore>, title: &str) -> (String, String) {
    let notes = NotesService::new(e.tier.clone(), store.clone());
    let open = e.session.current().unwrap();
    let mut properties = Map::new();
    properties.insert("status".into(), json!("draft"));
    let created = notes
        .create(
            &open,
            NewNoteFile {
                title: title.into(),
                folder: Some("notes".into()),
                content: "Body".into(),
                tags: vec!["alpha".into()],
                properties,
                ..NewNoteFile::default()
            },
        )
        .unwrap();
    measured(e, &created.id);
    std::thread::sleep(QUIET);
    e.drain();
    clear_outbox(e);
    (created.id, created.path)
}

#[test]
fn pushes_a_cover_and_cover_focus_changed_on_disk_without_echo_writes() {
    let (mut e, store) = opened();
    e.watcher_live();
    let (id, rel) = indexed_note(&mut e, &store, "covered");

    let with_cover = "---\ntags:\n  - alpha\nstatus: draft\ncover: https://example.com/a.jpg\ncoverFocus: 30\n---\n\nBody\n";
    edited_outside(&mut e, &id, &rel, with_cover);
    assert_eq!(queued_upserts(&e), vec![("note".into(), id.clone())]);
    assert_eq!(
        record_payload(&e, "note", &id)["cover"],
        json!({
            "ref": "https://example.com/a.jpg",
            "focus": 30,
            "focusX": 50,
            "zoom": 1,
            "height": 200
        })
    );
    assert!(e.tier.flush(WAIT));
    assert_eq!(e.read(&rel), with_cover, "no echo write back to disk");

    clear_outbox(&e);
    let refocused = with_cover.replace("coverFocus: 30", "coverFocus: 70");
    edited_outside(&mut e, &id, &rel, &refocused);
    assert_eq!(queued_upserts(&e), vec![("note".into(), id.clone())]);
    assert_eq!(record_payload(&e, "note", &id)["cover"]["focus"], json!(70));
    assert!(e.tier.flush(WAIT));
    assert_eq!(e.read(&rel), refocused, "no echo write back to disk");
}

#[test]
fn pushes_a_tag_and_a_custom_property_changed_on_disk() {
    let (mut e, store) = opened();
    e.watcher_live();
    let (id, rel) = indexed_note(&mut e, &store, "tagged");

    edited_outside(
        &mut e,
        &id,
        &rel,
        "---\ntags:\n  - alpha\n  - beta\nstatus: draft\n---\n\nBody\n",
    );
    assert_eq!(queued_upserts(&e), vec![("note".into(), id.clone())]);
    assert_eq!(
        record_payload(&e, "note", &id)["tags"],
        json!(["alpha", "beta"])
    );

    clear_outbox(&e);
    edited_outside(
        &mut e,
        &id,
        &rel,
        "---\ntags:\n  - alpha\n  - beta\nstatus: done\n---\n\nBody\n",
    );
    assert_eq!(queued_upserts(&e), vec![("note".into(), id.clone())]);
    assert_eq!(
        record_payload(&e, "note", &id)["properties"]["status"],
        json!("done")
    );
}

#[test]
fn pushes_no_note_record_for_a_body_only_edit_or_formatting_drift() {
    let (mut e, store) = opened();
    e.watcher_live();
    let (id, rel) = indexed_note(&mut e, &store, "body-only");

    edited_outside(
        &mut e,
        &id,
        &rel,
        "---\ntags:\n  - alpha\nstatus: draft\n---\n\nBody edited outside\n",
    );
    assert_eq!(e.body(&id), "Body edited outside");
    assert!(queued_upserts(&e).is_empty());

    // Formatting-only YAML drift (flow list, comments, quotes) parses identically.
    measured(&e, &id);
    edited_outside(
        &mut e,
        &id,
        &rel,
        "---\n# comment\ntags: [alpha]\nstatus: \"draft\"\n---\n\nBody edited again\n",
    );
    assert_eq!(e.body(&id), "Body edited again");
    assert!(queued_upserts(&e).is_empty());
}

#[test]
fn pushes_a_journal_header_edit_as_the_journal_record_never_as_a_note_item() {
    let (mut e, _store) = opened();
    e.watcher_live();
    let date = "2026-05-11";
    let (id, rel) = (format!("j{date}"), format!("journal/{date}.md"));
    e.write(&rel, "---\ntags:\n  - daily\n---\n\nBody\n");
    e.facts_until(|f| matches!(f, Applied::Added { note_id, .. } if note_id == &id));
    measured(&e, &id);
    std::thread::sleep(QUIET);
    e.drain();
    clear_outbox(&e);

    edited_outside(
        &mut e,
        &id,
        &rel,
        "---\ntags:\n  - daily\n  - travel\ncover: https://example.com/day.jpg\n---\n\nBody\n",
    );
    assert_eq!(queued_upserts(&e), vec![("journal".into(), id.clone())]);
    assert_eq!(
        record_payload(&e, "journal", &id)["tags"],
        json!(["daily", "travel"])
    );
}

#[test]
fn pushes_a_header_reverted_before_the_index_row_caught_up() {
    let (mut e, store) = opened();
    e.watcher_live();
    let (id, rel) = indexed_note(&mut e, &store, "reverted");
    let search = e.session.current().unwrap().search;
    let before_hash = search
        .note_stats(&id)
        .unwrap()
        .unwrap()
        .stats
        .frontmatter_hash
        .expect("indexed hash");

    edited_outside(
        &mut e,
        &id,
        &rel,
        "---\ntags:\n  - alpha\nstatus: draft\ncover: https://example.com/a.jpg\n---\n\nBody\n",
    );
    assert_eq!(queued_upserts(&e), vec![("note".into(), id.clone())]);

    // Reset the index's frontmatter hash back to the first header, as before the index caught up.
    measured(&e, &id);
    let note_id = id.clone();
    search
        .index_handle()
        .call_blocking(move |conn| {
            conn.execute(
                "UPDATE note_frontmatter_hashes SET frontmatter_hash = ?2 WHERE note_id = ?1",
                rusqlite::params![note_id, before_hash],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

    clear_outbox(&e);
    edited_outside(
        &mut e,
        &id,
        &rel,
        "---\ntags:\n  - alpha\nstatus: draft\n---\n\nBody\n",
    );
    assert_eq!(queued_upserts(&e), vec![("note".into(), id.clone())]);
    assert_eq!(record_payload(&e, "note", &id)["cover"], Value::Null);
}

#[test]
fn pushes_no_note_record_for_a_body_only_edit_of_a_note_created_in_the_app() {
    let (mut e, store) = opened();
    e.watcher_live();
    let notes = NotesService::new(e.tier.clone(), store);
    let open = e.session.current().unwrap();
    let mut properties = Map::new();
    properties.insert("status".into(), json!("draft"));
    properties.insert("due".into(), json!("2026-05-11"));
    let created = notes
        .create(
            &open,
            NewNoteFile {
                title: "made-here".into(),
                content: "Body".into(),
                properties,
                ..NewNoteFile::default()
            },
        )
        .unwrap();
    measured(&e, &created.id);
    std::thread::sleep(QUIET);
    e.drain();
    clear_outbox(&e);

    let on_disk = e.read(&created.path);
    let body_changed = on_disk.replace("Body", "Body edited outside");
    edited_outside(&mut e, &created.id, &created.path, &body_changed);
    assert_eq!(e.body(&created.id), "Body edited outside");
    assert!(queued_upserts(&e).is_empty());
}

#[test]
fn pushes_no_note_record_for_a_body_only_edit_of_a_note_created_by_a_peer() {
    let (mut e, _store) = opened();
    e.watcher_live();
    let record = InboundRecord {
        item_type: "note".to_owned(),
        item_id: "remote-made".to_owned(),
        payload_json: json!({
            "title": "remote-made",
            "content": "Body",
            "fileType": "markdown",
            "folderPath": "notes",
            "tags": ["alpha"],
            "properties": { "status": "draft", "due": "2026-05-11" },
            "cover": { "ref": "https://example.com/a.jpg", "focus": 30, "focusX": 50, "zoom": 1, "height": 200 },
            "clock": { "device-remote": 1 },
            "createdAt": "2026-05-11T00:00:00.000Z",
            "modifiedAt": "2026-05-11T00:00:00.000Z",
        })
        .to_string(),
        server_cursor: Some(1),
        signer_device_id: Some("device-remote".to_owned()),
        updated_at: 1_760_000_000_000,
        deleted_at: None,
    };
    e.core()
        .db_handle()
        .call_blocking(move |conn| {
            sync_items::apply_remote(conn, &record, 1_760_000_000_000).map(drop)
        })
        .unwrap();
    e.tier.schedule("remote-made");
    assert!(e.tier.flush(WAIT));
    until("peer note filed on disk", || {
        e.rows().iter().any(|(id, _)| id == "remote-made")
    });
    let rel = e
        .rows()
        .into_iter()
        .find(|(id, _)| id == "remote-made")
        .unwrap()
        .1;
    measured(&e, "remote-made");
    std::thread::sleep(QUIET);
    e.drain();
    clear_outbox(&e);

    let on_disk = e.read(&rel);
    assert!(on_disk.contains("https://example.com/a.jpg"), "{on_disk}");
    let body_changed = format!("{on_disk}\nBody edited outside\n");
    edited_outside(&mut e, "remote-made", &rel, &body_changed);
    assert_eq!(e.body("remote-made"), "Body edited outside");
    assert!(queued_upserts(&e).is_empty());
}

#[test]
fn pushes_no_extra_record_for_the_apps_own_write() {
    let (mut e, store) = opened();
    e.watcher_live();
    let notes = NotesService::new(e.tier.clone(), store);
    let open = e.session.current().unwrap();
    let created = notes
        .create(
            &open,
            NewNoteFile {
                title: "own-write".into(),
                content: "Body".into(),
                ..NewNoteFile::default()
            },
        )
        .unwrap();
    measured(&e, &created.id);
    std::thread::sleep(QUIET);
    e.drain();
    clear_outbox(&e);

    let mut fm = Map::new();
    fm.insert("cover".into(), json!("https://example.com/b.jpg"));
    notes
        .update(
            &open,
            NoteUpdateInput {
                id: created.id.clone(),
                frontmatter: Some(fm),
                ..NoteUpdateInput::default()
            },
        )
        .unwrap();
    assert_eq!(
        queued_upserts(&e),
        vec![("note".into(), created.id.clone())]
    );
    clear_outbox(&e);
    std::thread::sleep(QUIET);
    e.drain();
    assert!(
        queued_upserts(&e).is_empty(),
        "the watcher absorbs the app's own write with no second push"
    );
}

#[test]
fn ticks_a_closed_app_journal_header_edit_with_null_frontmatter_hash_once_as_journal() {
    let (mut e, _store) = opened();
    let date = "2026-05-12";
    let (id, rel) = (format!("j{date}"), format!("journal/{date}.md"));
    e.write(&rel, "---\ntags:\n  - daily\n---\n\nMorning.\n");
    e.facts_until(|f| matches!(f, Applied::Added { note_id, .. } if note_id == &id));
    measured(&e, &id);
    // Simulate a row indexed before `note_frontmatter_hashes` existed (`frontmatter_hash` NULL).
    let search = e.session.current().unwrap().search;
    let day_id = id.clone();
    search
        .index_handle()
        .call_blocking(move |conn| {
            conn.execute(
                "DELETE FROM note_frontmatter_hashes WHERE note_id = ?1",
                [day_id],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    assert_eq!(
        search
            .note_stats(&id)
            .unwrap()
            .unwrap()
            .stats
            .frontmatter_hash,
        None
    );
    drop(search);
    std::thread::sleep(QUIET);
    clear_outbox(&e);
    e.close();
    e.drain();

    e.write(&rel, "---\ntags:\n  - daily\n  - train\n---\n\nMorning.\n");
    e.open();
    e.facts_until(indexed);
    assert_eq!(queued_upserts(&e), vec![("journal".into(), id.clone())]);
    assert_eq!(
        record_payload(&e, "journal", &id)["tags"],
        json!(["daily", "train"])
    );
}
