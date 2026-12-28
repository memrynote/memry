//! The task detail's related-item search and linked-item resolution (spec 004
//! TP027), against real SQLite seeded through the real apply path.
//!
//! | Test                                                  | Desktop reference                   |
//! | ----------------------------------------------------- | ----------------------------------- |
//! | the empty query lists recent notes and files          | `notesService.list` modified desc   |
//! | a typed query ranks title prefix, words, path, substr | FTS prefix + title weight + fuzzy   |
//! | every term must match, case-insensitively             | FTS implicit AND                    |
//! | a query with no match or only syntax is empty         | `buildPrefixQuery` -> no results    |
//! | linked note ids resolve like open-related-vault-item  | `openRelatedVaultItem`              |
//! | a linked canvas is not on this device                 | core does not subscribe to `canvas` |

use std::collections::HashMap;
use std::sync::mpsc;

use crate::http_fakes::FakeSecureStore;
use memry_core::api::task_extras::RelatedItemRecord;
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::domain::related_items::{
    self, LinkState, LinkedField, LinkedItem, RECENT_LIMIT, RelatedItem, RelatedKind, SEARCH_LIMIT,
};
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};
use memry_core::storage::migrations::{self, DATA_MIGRATIONS};
use memry_core::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tempfile::Builder;

const NOW: i64 = 1_760_000_000_000;

fn data() -> Connection {
    let mut conn = Connection::open_in_memory().expect("data.db");
    migrations::run(&mut conn, DATA_MIGRATIONS).expect("data migrations");
    conn
}

fn record(item_type: &str, id: &str, payload: &Value) -> InboundRecord {
    InboundRecord {
        item_type: item_type.to_owned(),
        item_id: id.to_owned(),
        payload_json: serde_json::to_string(payload).expect("serialise"),
        server_cursor: None,
        signer_device_id: None,
        updated_at: NOW,
        deleted_at: None,
    }
}

fn apply(conn: &Connection, item_type: &str, id: &str, payload: Value) {
    let outcome =
        sync_items::apply_remote(conn, &record(item_type, id, &payload), NOW).expect("apply");
    assert_eq!(outcome, ApplyOutcome::Applied, "{id}");
}

/// A markdown note modified `minutes` after NOW.
fn note(conn: &Connection, id: &str, title: &str, folder: Option<&str>, minutes: i64) {
    apply(
        conn,
        "note",
        id,
        json!({
            "title": title,
            "folderPath": folder,
            "modifiedAt": NOW + minutes * 60_000,
            "clock": {"device-b": 1}
        }),
    );
}

fn tombstone(conn: &Connection, item_type: &str, id: &str) {
    let mut gone = record(item_type, id, &json!({}));
    gone.deleted_at = Some(NOW + 1);
    sync_items::apply_remote(conn, &gone, NOW + 1).expect("apply the tombstone");
}

fn ids(items: &[RelatedItem]) -> Vec<&str> {
    items.iter().map(|item| item.id.as_str()).collect()
}

fn search(conn: &Connection, query: &str) -> Vec<RelatedItem> {
    related_items::search(conn, query, SEARCH_LIMIT).expect("search")
}

#[test]
fn the_empty_query_lists_recent_notes_and_files_newest_first() {
    let conn = data();
    note(&conn, "old", "Old note", None, 1);
    note(&conn, "new", "New note", Some("Work"), 3);
    apply(
        &conn,
        "note",
        "pdf",
        json!({"title": "Scan", "fileType": "pdf", "mimeType": "application/pdf", "modifiedAt": NOW + 2 * 60_000}),
    );
    note(&conn, "gone", "Deleted note", None, 4);
    tombstone(&conn, "note", "gone");
    apply(
        &conn,
        "journal",
        "j2026-04-16",
        json!({"date": "2026-04-16"}),
    );

    let recent = related_items::search(&conn, "   ", RECENT_LIMIT).expect("search");
    assert_eq!(ids(&recent), ["new", "pdf", "old"]);
    assert_eq!(
        recent[0],
        RelatedItem {
            kind: RelatedKind::Note,
            id: "new".to_owned(),
            title: "New note".to_owned(),
            folder_path: Some("Work".to_owned()),
            emoji: None,
            icon_color: None,
            file_type: "markdown".to_owned(),
            modified_at: Some(NOW + 3 * 60_000),
            journal_date: None,
        }
    );
    assert_eq!(recent[1].kind, RelatedKind::File);
    assert_eq!(recent[1].file_type, "pdf");

    let limited = related_items::search(&conn, "", 2).expect("search");
    assert_eq!(ids(&limited), ["new", "pdf"]);
    assert!(
        related_items::search(&conn, "", 0)
            .expect("search")
            .is_empty()
    );
}

#[test]
fn a_typed_query_ranks_title_prefix_then_title_words_then_path_then_substring() {
    let conn = data();
    // Tier 4: "road" inside a word of the title.
    note(&conn, "substring", "Railroad history", None, 9);
    // Tier 3: only the folder path carries a word starting with "road".
    note(&conn, "path", "Q3 goals", Some("Roadmaps/2026"), 8);
    // Tier 2: a later title word starts with "road".
    note(&conn, "word-new", "Product roadmap", None, 7);
    note(&conn, "word-old", "The road ahead", None, 2);
    // Tier 1: the title starts with the query; the older one still leads the
    // lower tiers.
    note(&conn, "prefix-old", "Roadmap 2025", None, 1);
    note(&conn, "prefix-new", "road trip", None, 5);
    note(&conn, "unrelated", "Groceries", Some("Home"), 10);

    assert_eq!(
        ids(&search(&conn, "Road")),
        [
            "prefix-new",
            "prefix-old",
            "word-new",
            "word-old",
            "path",
            "substring"
        ]
    );
    assert_eq!(
        ids(&related_items::search(&conn, "road", 3).expect("search")),
        ["prefix-new", "prefix-old", "word-new"]
    );
}

#[test]
fn every_term_must_match_case_insensitively() {
    let conn = data();
    note(&conn, "both", "Weekly Planning Notes", None, 1);
    note(&conn, "one", "Weekly review", None, 2);
    note(&conn, "split", "Planning", Some("Weekly"), 3);

    assert_eq!(ids(&search(&conn, "PLAN week")), ["both", "split"]);
    assert_eq!(ids(&search(&conn, "weekly planning")), ["both", "split"]);
}

#[test]
fn a_query_with_no_match_or_only_syntax_is_empty_without_failing() {
    let conn = data();
    note(&conn, "n1", "Design review", None, 1);

    assert!(search(&conn, "zebra").is_empty());
    for hostile in ["\"", "*", "(a OR b", "%", "_", "'; DROP TABLE notes; --"] {
        assert!(search(&conn, hostile).is_empty(), "{hostile}");
    }
    assert_eq!(ids(&search(&conn, "design")), ["n1"]);
}

#[test]
fn linked_note_ids_resolve_like_open_related_vault_item() {
    let conn = data();
    note(&conn, "note-1", "Spec", Some("Work"), 1);
    apply(
        &conn,
        "note",
        "file-1",
        json!({"title": "Photo", "fileType": "image", "modifiedAt": NOW}),
    );
    apply(
        &conn,
        "journal",
        "legacy-journal-id",
        json!({"date": "2026-04-15"}),
    );
    note(&conn, "deleted", "Gone", None, 1);
    tombstone(&conn, "note", "deleted");

    let linked_notes: Vec<String> = [
        "note-1",
        "file-1",
        "legacy-journal-id",
        "j2026-04-16",
        "deleted",
        "never-existed",
    ]
    .map(str::to_owned)
    .to_vec();
    let linked_canvases = vec!["canvas-1".to_owned()];

    let resolved = related_items::resolve(&conn, &linked_notes, &linked_canvases).expect("resolve");

    let states: Vec<(&str, LinkedField, &LinkState)> = resolved
        .iter()
        .map(|LinkedItem { field, id, state }| (id.as_str(), *field, state))
        .collect();
    assert_eq!(states.len(), 7);

    let present = |index: usize| match states[index].2 {
        LinkState::Present(item) => item.clone(),
        other => panic!("{} resolved to {other:?}", states[index].0),
    };
    let spec = present(0);
    assert_eq!(
        (spec.kind, spec.title.as_str()),
        (RelatedKind::Note, "Spec")
    );
    assert_eq!(spec.folder_path.as_deref(), Some("Work"));
    let photo = present(1);
    assert_eq!(
        (photo.kind, photo.file_type.as_str()),
        (RelatedKind::File, "image")
    );

    // A journal entry found by id, and a `j<date>` id with no entry: desktop
    // opens the day by date, so neither is missing.
    let entry = present(2);
    assert_eq!(entry.kind, RelatedKind::Journal);
    assert_eq!(entry.journal_date.as_deref(), Some("2026-04-15"));
    let day = present(3);
    assert_eq!(day.kind, RelatedKind::Journal);
    assert_eq!(day.journal_date.as_deref(), Some("2026-04-16"));
    assert_eq!(day.title, "2026-04-16");

    assert_eq!(
        states[4],
        ("deleted", LinkedField::Note, &LinkState::Missing)
    );
    assert_eq!(
        states[5],
        ("never-existed", LinkedField::Note, &LinkState::Missing)
    );
    for (id, field, _) in &states[..6] {
        assert_eq!(*field, LinkedField::Note, "{id}");
    }
    assert_eq!(
        states[6],
        ("canvas-1", LinkedField::Canvas, &LinkState::NotOnDevice)
    );
}

#[test]
fn nothing_linked_resolves_to_nothing() {
    let conn = data();
    assert!(
        related_items::resolve(&conn, &[], &[])
            .expect("resolve")
            .is_empty()
    );
    assert!(
        related_items::resolve_notes(&conn, &[])
            .expect("resolve_notes")
            .is_empty()
    );
}

#[test]
fn resolve_notes_matches_search_parity_across_notes_files_deleted_journals_canvases_and_missing() {
    let conn = data();
    note(&conn, "note-rich", "Design Spec", Some("Work/Specs"), 1);
    conn.execute(
        "UPDATE notes SET emoji = '📘' WHERE id = 'note-rich'",
        params![],
    )
    .expect("set emoji");
    conn.execute(
        "INSERT INTO item_icon_colors (item_type, item_id, icon_color) VALUES ('note', 'note-rich', 'indigo')",
        params![],
    )
    .expect("set icon color");
    apply(
        &conn,
        "note",
        "note-untitled",
        json!({"title": "", "modifiedAt": NOW + 2 * 60_000}),
    );
    // Filed binary WITHOUT attachment_id (must still resolve as File).
    apply(
        &conn,
        "note",
        "file-no-attach",
        json!({"title": "Contract", "fileType": "pdf", "modifiedAt": NOW + 3 * 60_000}),
    );
    // Filed binary WITH attachment_id.
    apply(
        &conn,
        "note",
        "file-with-attach",
        json!({"title": "Diagram", "fileType": "image", "attachmentId": "att-1", "modifiedAt": NOW + 4 * 60_000}),
    );
    note(&conn, "deleted-note", "Removed", None, 5);
    tombstone(&conn, "note", "deleted-note");

    // Journal day with a shadow notes row (attachments #5730) must stay excluded.
    apply(
        &conn,
        "journal",
        "j2026-04-16",
        json!({"date": "2026-04-16"}),
    );
    note(&conn, "j2026-04-16", "Shadow journal row", None, 6);

    // Legacy journal id (live and deleted) with a shadow notes row must stay excluded.
    apply(
        &conn,
        "journal",
        "legacy-journal-live",
        json!({"date": "2026-04-15"}),
    );
    note(&conn, "legacy-journal-live", "Shadow legacy live", None, 7);
    apply(
        &conn,
        "journal",
        "legacy-journal-deleted",
        json!({"date": "2026-04-14"}),
    );
    tombstone(&conn, "journal", "legacy-journal-deleted");
    note(
        &conn,
        "legacy-journal-deleted",
        "Shadow legacy deleted",
        None,
        8,
    );

    let requested: Vec<String> = [
        "file-no-attach",
        "note-rich",
        "deleted-note",
        "j2026-04-16",
        "j2026-04-17",
        "legacy-journal-live",
        "legacy-journal-deleted",
        "canvas-1",
        "event-1",
        "missing-id",
        "note-untitled",
        "file-with-attach",
        // Duplicate of an earlier live id must be deduplicated cleanly.
        "note-rich",
    ]
    .map(str::to_owned)
    .to_vec();

    let resolved = related_items::resolve_notes(&conn, &requested).expect("resolve_notes");
    assert_eq!(
        ids(&resolved),
        [
            "file-no-attach",
            "note-rich",
            "note-untitled",
            "file-with-attach"
        ]
    );
    assert_eq!(resolved[0].kind, RelatedKind::File);
    assert_eq!(resolved[0].file_type, "pdf");
    assert_eq!(resolved[1].kind, RelatedKind::Note);
    assert_eq!(resolved[1].emoji.as_deref(), Some("📘"));
    assert_eq!(resolved[1].icon_color.as_deref(), Some("indigo"));
    assert_eq!(resolved[1].folder_path.as_deref(), Some("Work/Specs"));
    assert_eq!(resolved[2].title, "");
    assert_eq!(resolved[3].kind, RelatedKind::File);
    assert_eq!(resolved[3].file_type, "image");

    // Exact record-for-record parity with full `search("", usize::MAX)` filtered to requested ids.
    let all_from_search: HashMap<String, RelatedItem> =
        related_items::search(&conn, "", usize::MAX)
            .expect("search all")
            .into_iter()
            .map(|item| (item.id.clone(), item))
            .collect();
    let expected: Vec<RelatedItem> = [
        "file-no-attach",
        "note-rich",
        "note-untitled",
        "file-with-attach",
    ]
    .into_iter()
    .map(|id| all_from_search[id].clone())
    .collect();
    assert_eq!(resolved, expected);
    for excluded in [
        "deleted-note",
        "j2026-04-16",
        "j2026-04-17",
        "legacy-journal-live",
        "legacy-journal-deleted",
        "canvas-1",
        "event-1",
        "missing-id",
    ] {
        assert!(!all_from_search.contains_key(excluded), "{excluded}");
    }
}

#[test]
fn resolve_notes_handles_batches_larger_than_sqlite_chunk_size() {
    let conn = data();
    let mut query_ids = Vec::with_capacity(525);
    for index in 0..525 {
        let id = format!("chunk-note-{index:04}");
        note(&conn, &id, &format!("Note {index}"), None, index);
        query_ids.push(id);
    }
    let resolved = related_items::resolve_notes(&conn, &query_ids).expect("resolve_notes");
    assert_eq!(resolved.len(), 525);
    assert_eq!(
        resolved
            .iter()
            .map(|item| item.id.as_str())
            .collect::<Vec<_>>(),
        query_ids.iter().map(String::as_str).collect::<Vec<_>>()
    );
}

#[test]
fn tasks_resolve_related_uses_reader_pool_and_matches_search_related() {
    let dir = Builder::new()
        .prefix("memry-resolve-related-")
        .tempdir()
        .expect("tempdir");
    let vault = Vault::open(
        "vault-resolve-related".to_owned(),
        dir.path().to_string_lossy().into_owned(),
    )
    .expect("open vault");
    let store = FakeSecureStore::new();
    let (_public, secret) = sodium::sign_seed_keypair(&[7u8; 32]).expect("keypair");
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("seed signing key");
    let tasks = vault.tasks(store).expect("tasks");

    // Empty input returns cleanly without touching SQLite.
    assert!(tasks.resolve_related(Vec::new()).expect("empty").is_empty());

    let db = vault.db_handle();
    db.call_blocking(|conn| {
        note(conn, "n1", "Project Brief", Some("Projects"), 1);
        apply(
            conn,
            "note",
            "f1",
            json!({"title": "Spec.pdf", "fileType": "pdf", "modifiedAt": NOW + 2 * 60_000}),
        );
        note(conn, "deleted", "Old", None, 3);
        tombstone(conn, "note", "deleted");
        apply(
            conn,
            "journal",
            "j2026-04-16",
            json!({"date": "2026-04-16"}),
        );
        note(conn, "j2026-04-16", "Journal shadow", None, 4);
        Ok(())
    })
    .expect("seed notes");

    let target = vec![
        "f1".to_owned(),
        "n1".to_owned(),
        "deleted".to_owned(),
        "j2026-04-16".to_owned(),
        "canvas-99".to_owned(),
        "missing".to_owned(),
    ];

    // Hold an exclusive write transaction on the writer while `resolve_related`
    // runs on another thread; because `resolve_related` uses `read_blocking`
    // (the reader pool), it completes without waiting for the writer.
    let (writer_entered_tx, writer_entered_rx) = mpsc::channel();
    let (release_writer_tx, release_writer_rx) = mpsc::channel();
    let writer = std::thread::spawn(move || {
        db.call_blocking(move |conn| {
            conn.execute_batch("BEGIN IMMEDIATE")
                .expect("begin immediate");
            writer_entered_tx.send(()).expect("signal entered");
            release_writer_rx.recv().expect("wait release");
            conn.execute_batch("ROLLBACK").expect("rollback");
            Ok(())
        })
        .expect("writer call");
    });

    writer_entered_rx.recv().expect("writer holds lock");
    let resolved = tasks
        .resolve_related(target.clone())
        .expect("resolve_related while writer held");
    let searched: HashMap<String, RelatedItemRecord> = tasks
        .search_related(String::new(), u32::MAX)
        .expect("search_related while writer held")
        .into_iter()
        .map(|item| (item.id.clone(), item))
        .collect();
    release_writer_tx.send(()).expect("release writer");
    writer.join().expect("join writer");

    let expected: Vec<RelatedItemRecord> = ["f1", "n1"]
        .into_iter()
        .map(|id| searched[id].clone())
        .collect();
    assert_eq!(resolved, expected);
}
