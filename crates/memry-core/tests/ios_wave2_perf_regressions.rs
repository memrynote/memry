//! Differential equivalence and step-count regression tests for:
//! 1. `Notes::open_bundle` + `Notes::block_inline` + resident read cache
//! 2. `Notes::wiki_link_candidates` vault-backed suggestion index
//! 3. `Tasks::snapshot` single-pass load/refresh

use std::collections::HashMap;
use std::sync::Arc;

use memry_core::api::content_admin::TemplateDraft;
use memry_core::api::notes::wiki_link_candidates;
use memry_core::api::projects::ProjectDraft;
use memry_core::api::tasks::TaskViewQuery;
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::api::vault::Vault;
use memry_core::crdt::body_edit::BlockEdit;
use memry_core::crdt::read_replays;
use memry_core::crypto::sodium;
use memry_core::domain::task_records::all_scans;
use memry_core::domain::wiki_suggest_index::suggest_index_rebuilds;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use tempfile::Builder;

use crate::http_fakes::FakeSecureStore;

fn signed_store() -> Arc<dyn SecureStore> {
    let (_public, secret) = sodium::sign_seed_keypair(&[7u8; 32]).expect("keypair");
    let store: Arc<dyn SecureStore> = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("store signing key");
    store
}

fn open_temp_vault(prefix: &str) -> (tempfile::TempDir, Vault) {
    let dir = Builder::new().prefix(prefix).tempdir().expect("tempdir");
    let vault = Vault::open(prefix.to_owned(), dir.path().display().to_string()).expect("open");
    (dir, vault)
}

#[test]
fn open_bundle_matches_individual_reads_and_reuses_resident_doc() {
    let (_dir, vault) = open_temp_vault("wave2-bundle-");
    let store = signed_store();
    let notes = vault.notes();
    let writer = vault.notes_writer(Arc::clone(&store)).expect("writer");
    let tasks = vault.tasks(Arc::clone(&store)).expect("tasks");

    assert!(notes.open_bundle("missing-note".into()).unwrap().is_none());

    // Unpulled/empty-log note created without body updates
    let empty_id = writer.create("Empty Note".into(), None).expect("create");
    let empty_bundle = notes
        .open_bundle(empty_id.clone())
        .expect("bundle")
        .expect("some");
    assert_eq!(
        empty_bundle.detail,
        notes.read(empty_id.clone()).unwrap().unwrap()
    );
    assert_eq!(
        empty_bundle.blocks,
        notes.blocks(empty_id.clone()).unwrap().unwrap()
    );
    assert_eq!(empty_bundle.file, notes.file(empty_id.clone()).unwrap());
    assert_eq!(
        empty_bundle.metadata,
        notes.metadata(empty_id.clone()).unwrap()
    );

    // Rich note with headings, paragraphs, 2 tables, and tags/aliases
    let tpl = tasks.create_template("RichTpl".into()).expect("tpl");
    let md = "# Title Heading\n\n\
              First paragraph with [[Empty Note]] link.\n\n\
              | A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\n\
              - Bullet item\n\n\
              | X | Y | Z |\n| --- | --- | --- |\n| a | b | c |\n";
    tasks
        .update_template(
            tpl.clone(),
            TemplateDraft {
                name: "RichTpl".into(),
                description: None,
                icon: None,
                tags: vec!["alpha".into(), "beta".into()],
                content: md.into(),
            },
        )
        .expect("update tpl");
    let note_id = writer
        .create_from_template(tpl, "Rich Note".into(), Some("Work".into()))
        .expect("create");
    writer
        .set_aliases(note_id.clone(), vec!["RN".into(), "RichAlias".into()])
        .expect("aliases");

    // Reopen vault on a fresh handle so the resident cache starts cold.
    let vault_cold = Vault::open(
        "wave2-bundle-cold".into(),
        _dir.path().display().to_string(),
    )
    .expect("reopen");
    let cold_notes = vault_cold.notes();
    let cold_writer = vault_cold
        .notes_writer(Arc::clone(&store))
        .expect("cold writer");

    // Cold open_bundle must do exactly 1 CRDT replay (not 3 + 2 tables = 5).
    let replays_before = read_replays();
    let bundle = cold_notes
        .open_bundle(note_id.clone())
        .expect("bundle")
        .expect("some");
    assert_eq!(
        read_replays() - replays_before,
        1,
        "cold open_bundle must replay the CRDT log exactly once"
    );

    // Compare bundle field-for-field against individual reads.
    let expected_detail = cold_notes.read(note_id.clone()).unwrap().unwrap();
    let expected_file = cold_notes.file(note_id.clone()).unwrap();
    let expected_blocks = cold_notes.blocks(note_id.clone()).unwrap().unwrap();
    let mut expected_tables = HashMap::new();
    for b in &expected_blocks {
        if b.kind == "table"
            && let Some(tid) = &b.id
            && let Some(t) = cold_notes.table(note_id.clone(), tid.clone()).unwrap()
        {
            expected_tables.insert(tid.clone(), t);
        }
    }
    let expected_comments = cold_notes.comments(note_id.clone()).unwrap();
    let expected_metadata = cold_notes.metadata(note_id.clone()).unwrap();

    assert_eq!(bundle.detail, expected_detail);
    assert_eq!(bundle.file, expected_file);
    assert_eq!(bundle.blocks, expected_blocks);
    assert_eq!(bundle.tables, expected_tables);
    assert_eq!(bundle.tables.len(), 2);
    assert_eq!(bundle.comments, expected_comments);
    assert_eq!(bundle.metadata, expected_metadata);

    // Every individual read above hit the resident cache (0 extra replays!).
    assert_eq!(
        read_replays() - replays_before,
        1,
        "warm reads must reuse the resident decoded document"
    );

    // After edit_block, both block_inline and open_bundle reuse the writer's
    // resident document with 0 read replays and observe the new text.
    let first_para_id = bundle
        .blocks
        .iter()
        .find(|b| b.kind == "paragraph" && b.id.is_some())
        .and_then(|b| b.id.clone())
        .expect("paragraph block");
    let edited = cold_writer
        .edit_block(
            note_id.clone(),
            BlockEdit::ReplaceText {
                block_id: first_para_id.clone(),
                text: "Updated via resident write".into(),
                base: None,
            },
        )
        .expect("edit");
    assert!(edited);

    let replays_after_edit = read_replays();
    let inline = cold_notes
        .block_inline(note_id.clone(), first_para_id.clone())
        .expect("block_inline")
        .expect("some");
    assert_eq!(
        inline.iter().map(|r| r.text.as_str()).collect::<String>(),
        "Updated via resident write"
    );
    let refreshed = cold_notes
        .open_bundle(note_id.clone())
        .expect("refreshed bundle")
        .expect("some");
    assert_eq!(
        read_replays() - replays_after_edit,
        0,
        "block_inline and open_bundle after edit_block must hit the resident cache with 0 replays"
    );
    assert!(
        refreshed
            .detail
            .body
            .text
            .contains("Updated via resident write")
    );
    assert_eq!(
        refreshed
            .blocks
            .iter()
            .find(|b| b.id.as_deref() == Some(first_para_id.as_str()))
            .map(|b| b.inline.clone()),
        Some(inline)
    );

    // An external write on a second Vault handle must invalidate the cache so
    // `cold_notes` never returns stale content.
    let writer_other = vault
        .notes_writer(Arc::clone(&store))
        .expect("other handle writer");
    writer_other
        .edit_block(
            note_id.clone(),
            BlockEdit::ReplaceText {
                block_id: first_para_id,
                text: "Written by another handle".into(),
                base: None,
            },
        )
        .expect("other edit");
    let after_external = cold_notes
        .open_bundle(note_id)
        .expect("after external")
        .expect("some");
    assert!(
        after_external
            .detail
            .body
            .text
            .contains("Written by another handle"),
        "resident cache must invalidate when the durable log moves"
    );
}

#[test]
fn open_bundle_degrades_gracefully_on_malformed_metadata_payload() {
    let (dir, vault) = open_temp_vault("wave2-malformed-meta-");
    let store = signed_store();
    let notes = vault.notes();
    let writer = vault.notes_writer(Arc::clone(&store)).expect("writer");

    let note_id = writer
        .create("Resilient Note".into(), None)
        .expect("create");
    writer
        .edit_block(
            note_id.clone(),
            BlockEdit::InsertParagraph {
                after_block_id: None,
                text: "Body survives malformed metadata".into(),
                new_block_id: "b-survive".into(),
            },
        )
        .expect("insert paragraph");

    // Corrupt `tags` in `sync_items.payload` to a non-array so `note_meta::metadata`
    // fails, matching a malformed synced payload from another client.
    let raw_conn =
        rusqlite::Connection::open(dir.path().join("data.db")).expect("open raw data.db");
    let updated = raw_conn
        .execute(
            "UPDATE sync_items SET payload = '{\"title\":\"Resilient Note\",\"tags\":\"not-an-array\"}' \
             WHERE item_id = ?1 AND item_type = 'note'",
            rusqlite::params![note_id],
        )
        .expect("corrupt payload");
    assert_eq!(updated, 1);
    drop(raw_conn);

    assert!(
        notes.metadata(note_id.clone()).is_err(),
        "direct metadata read must fail on malformed tags payload"
    );

    let bundle = notes
        .open_bundle(note_id)
        .expect("open_bundle must degrade gracefully instead of failing")
        .expect("note still exists");
    assert!(
        bundle.metadata.is_none(),
        "malformed metadata degrades to None rather than empty metadata"
    );
    assert!(bundle.detail.body.present);
    assert!(
        bundle
            .detail
            .body
            .text
            .contains("Body survives malformed metadata")
    );
    assert!(
        bundle
            .blocks
            .iter()
            .any(|b| b.id.as_deref() == Some("b-survive")),
        "body blocks stay intact when metadata fails"
    );
}

#[test]
fn vault_wiki_link_candidates_matches_stateless_rank_and_caches_across_keystrokes() {
    let (_dir, vault) = open_temp_vault("wave2-wiki-");
    let store = signed_store();
    let notes = vault.notes();
    let writer = vault.notes_writer(Arc::clone(&store)).expect("writer");

    let fixtures: [(&str, Option<&str>, &[&str]); 12] = [
        ("Artificial Intelligence", None, &["AI", "Yapay Zeka"]),
        ("Reading list", Some("Books"), &["RL"]),
        ("Plan", Some("Work"), &["Roadmap"]),
        ("plan", None, &["Q4 Plan"]),
        ("Roadmap", Some("Product"), &[]),
        ("Machine Learning", Some("Tech"), &["ML", "AI"]),
        ("Markup Language", None, &["ml"]),
        ("Café Notes", Some("Travel"), &["Ünal", "Cafe"]),
        ("CAFÉ NOTES", Some("Food"), &["ünal"]),
        ("Sprint #4", Some("Eng"), &["S4"]),
        ("Architecture Decisions", Some("Eng/Core"), &["ADR"]),
        ("Empty Aliases Note", None, &[]),
    ];

    let mut ids = Vec::new();
    for (title, folder, aliases) in fixtures {
        let id = writer
            .create(title.into(), folder.map(str::to_owned))
            .expect("create");
        if !aliases.is_empty() {
            writer
                .set_aliases(
                    id.clone(),
                    aliases.iter().map(|s| (*s).to_owned()).collect(),
                )
                .expect("aliases");
        }
        ids.push(id);
    }

    let queries = [
        "",
        "   ",
        "plan",
        "Plan",
        "roadmap",
        "ai",
        "ML",
        "ml",
        "rl",
        "yapay",
        "café",
        "ünal",
        "ÜNAL",
        "adr",
        "arcdec",
        "Sprint",
        "no-match-xyz",
    ];
    let limits = [0u32, 1, 2, 5, 10, 50];

    let check_all = |label: &str| {
        let all = notes.list().expect("list");
        for query in queries {
            for limit in limits {
                let expected = wiki_link_candidates(query.into(), all.clone(), limit);
                let actual = notes
                    .wiki_link_candidates(query.into(), limit)
                    .expect("vault candidates");
                assert_eq!(actual, expected, "{label}: query={query:?}, limit={limit}");
            }
        }
    };

    let builds_before = suggest_index_rebuilds();
    check_all("initial");
    assert_eq!(
        suggest_index_rebuilds() - builds_before,
        1,
        "repeated queries over unchanged notes must build the index exactly once"
    );

    // Body-only edit must NOT rebuild the title/alias index.
    let builds_before_body = suggest_index_rebuilds();
    writer
        .edit_block(
            ids[0].clone(),
            BlockEdit::InsertParagraph {
                after_block_id: None,
                text: "body edit only".into(),
                new_block_id: "b-body-only".into(),
            },
        )
        .expect("body edit");
    let _ = notes.wiki_link_candidates("ai".into(), 10).expect("query");
    assert_eq!(
        suggest_index_rebuilds() - builds_before_body,
        0,
        "body-only edit must not invalidate the wiki suggestion index"
    );

    // Rename & new note & delete must invalidate and keep exact parity.
    let builds_before_rename = suggest_index_rebuilds();
    writer
        .rename(ids[11].clone(), "Zebra Roadmap".into())
        .expect("rename");
    check_all("after rename");
    assert_eq!(suggest_index_rebuilds() - builds_before_rename, 1);

    let extra_id = writer
        .create("Zebra Roadmap".into(), Some("Archive".into()))
        .expect("create duplicate");
    check_all("after create duplicate");

    writer.delete(extra_id).expect("delete");
    check_all("after delete");
}

#[test]
fn tasks_snapshot_matches_individual_calls_and_scans_once() {
    let (_dir, vault) = open_temp_vault("wave2-tasks-");
    let store = signed_store();
    let writer = vault.notes_writer(Arc::clone(&store)).expect("writer");
    let tasks = vault.tasks(Arc::clone(&store)).expect("tasks");

    let note_a = writer
        .create("Alpha Note".into(), Some("Work/Alpha".into()))
        .expect("note a");
    let note_b = writer
        .create("Beta Note".into(), Some("Personal".into()))
        .expect("note b");

    tasks.ensure_inbox().expect("ensure inbox");
    let p1 = tasks
        .create_project(ProjectDraft {
            name: "Core".into(),
            description: Some("Core tasks".into()),
            color: Some("#6366f1".into()),
            icon: None,
            statuses: None,
        })
        .expect("p1");
    let _ = tasks
        .create_saved_filter(
            "High Priority".into(),
            format!(r#"{{"filters":{{"priorities":["high","urgent"],"projectIds":["{p1}"]}}}}"#),
            None,
        )
        .expect("sf");

    let parent = tasks
        .create(NewTaskInput {
            title: "Parent task".into(),
            project_id: p1.clone(),
            status_id: None,
            parent_id: None,
            priority: 3,
            description: Some("desc".into()),
            due_date: Some("2026-12-26".into()),
            due_time: Some("10:00".into()),
            start_date: None,
            repeat: None,
            repeat_from: None,
            tags: vec!["work".into()],
            linked_note_ids: vec![note_a.clone()],
            linked_canvas_ids: vec![],
            source_note_id: Some(note_a.clone()),
            position: Some(0),
        })
        .expect("parent")
        .created[0]
        .clone();

    let _child = tasks
        .create(NewTaskInput {
            title: "Child task".into(),
            project_id: p1.clone(),
            status_id: None,
            parent_id: Some(parent),
            priority: 2,
            description: None,
            due_date: Some("2026-12-27".into()),
            due_time: None,
            start_date: None,
            repeat: None,
            repeat_from: None,
            tags: vec![],
            linked_note_ids: vec![],
            linked_canvas_ids: vec![],
            source_note_id: Some(note_b),
            position: Some(1),
        })
        .expect("child");

    let done_id = tasks
        .create(NewTaskInput {
            title: "Completed task".into(),
            project_id: p1,
            status_id: None,
            parent_id: None,
            priority: 1,
            description: None,
            due_date: Some("2026-12-26".into()),
            due_time: None,
            start_date: None,
            repeat: None,
            repeat_from: None,
            tags: vec![],
            linked_note_ids: vec![],
            linked_canvas_ids: vec![],
            source_note_id: None,
            position: Some(2),
        })
        .expect("done")
        .created[0]
        .clone();
    tasks
        .complete(done_id, "2026-12-26T12:00:00".into())
        .expect("complete");

    let queries = [
        TaskViewQuery {
            tab: "today".into(),
            project_id: None,
            filters_json: None,
            sort_json: None,
            now: "2026-12-26T12:00:00".into(),
            today_bounds: None,
            week_starts_on: 1,
        },
        TaskViewQuery {
            tab: "all".into(),
            project_id: None,
            filters_json: None,
            sort_json: Some(r#"{"field":"folder","direction":"asc"}"#.into()),
            now: "2026-12-26T12:00:00".into(),
            today_bounds: None,
            week_starts_on: 1,
        },
        TaskViewQuery {
            tab: "all".into(),
            project_id: None,
            filters_json: Some(format!(r#"{{"noteIds":["{note_a}"]}}"#)),
            sort_json: Some(r#"{"field":"note","direction":"asc"}"#.into()),
            now: "2026-12-26T12:00:00".into(),
            today_bounds: None,
            week_starts_on: 1,
        },
    ];

    for query in queries {
        let scans_before = all_scans();
        let snap = tasks.snapshot(query.clone()).expect("snapshot");
        assert_eq!(
            all_scans() - scans_before,
            1,
            "Tasks::snapshot must scan task payloads exactly once"
        );

        assert_eq!(snap.tasks, tasks.all().expect("all"));
        assert_eq!(snap.projects, tasks.projects(true).expect("projects"));
        assert_eq!(
            snap.saved_filters,
            tasks.saved_filters().expect("saved_filters")
        );
        assert_eq!(snap.settings, tasks.task_settings().expect("settings"));
        assert_eq!(snap.tree, tasks.tree().expect("tree"));
        assert_eq!(snap.view, tasks.view(query).expect("view"));
    }
}
