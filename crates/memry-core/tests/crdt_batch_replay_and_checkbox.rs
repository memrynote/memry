//! Regression tests for:
//! 1. Linear-time batch durable CRDT replay (`Document::apply_durable_updates`)
//!    and lazy `observe_update_v1` attachment.
//! 2. Resident checkbox flip detection (`extract_block`, `checkbox_flip_in_doc`,
//!    `NotesWriter::edit_block`, `Journal::edit_day`) and single `load_plan`
//!    in `reads::note`.
//!
//! All complexity assertions count deterministic operations (durable
//! transactions and SQLite `yjs_updates` scans), never wall-clock time.

use std::cell::Cell;
use std::sync::{Arc, Mutex};

thread_local! {
    static YJS_UPDATE_QUERIES: Cell<usize> = const { Cell::new(0) };
    static YJS_UPDATE_RANGE_SCANS: Cell<usize> = const { Cell::new(0) };
}

fn trace_yjs_queries(ev: rusqlite::trace::TraceEvent<'_>) {
    if let rusqlite::trace::TraceEvent::Stmt(_, sql) = ev
        && sql.contains("FROM yjs_updates")
    {
        YJS_UPDATE_QUERIES.with(|c| c.set(c.get() + 1));
        if sql.contains("seq >") {
            YJS_UPDATE_RANGE_SCANS.with(|c| c.set(c.get() + 1));
        }
    }
}

use memry_core::api::projects::ProjectDraft;
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::api::vault::Vault;
use memry_core::crdt::blocks::{extract_block, extract_blocks};
use memry_core::crdt::body_edit::BlockEdit;
use memry_core::crdt::errors::CrdtError;
use memry_core::crdt::registry::{Document, DocumentRegistry, UpdateSink, durable_txn_count};
use memry_core::crdt::text_extract::{BODY_FRAGMENT, extract_text};
use memry_core::crdt::update_log::{self, Namespace};
use memry_core::crypto::sodium;
use memry_core::domain::note_tasks::{self, TaskCheckboxFlip};
use memry_core::domain::notes::{self, NewNote};
use memry_core::domain::reads;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::storage::{Db, nested_tx, open_data};
use rusqlite::trace::TraceEventCodes;
use yrs::updates::decoder::Decode as _;
use yrs::{
    Any, Doc, ReadTxn as _, StateVector, Text as _, Transact as _, Update, Xml as _,
    XmlElementPrelim, XmlFragment as _, XmlOut, XmlTextPrelim,
};

use crate::http_fakes::FakeSecureStore;

const NOW: i64 = 1_760_000_000_000;

type SeenUpdates = Arc<Mutex<Vec<Vec<u8>>>>;

fn open_doc(device: &str, doc_id: &str) -> (Arc<Document>, SeenUpdates) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink_seen = Arc::clone(&seen);
    let sink: UpdateSink = Arc::new(move |_, bytes: &[u8]| {
        sink_seen.lock().unwrap().push(bytes.to_vec());
    });
    let doc = DocumentRegistry::new(device, sink)
        .get_or_open(doc_id)
        .expect("open");
    (doc, seen)
}

fn build_multi_client_history(edits: usize, include_init: bool) -> Vec<Vec<u8>> {
    let doc_a = Doc::with_client_id(101);
    let doc_b = Doc::with_client_id(202);
    let doc_c = Doc::with_client_id(303);
    {
        let frag = doc_a.get_or_insert_xml_fragment(BODY_FRAGMENT);
        let mut txn = doc_a.transact_mut();
        let group = frag.push_back(&mut txn, XmlElementPrelim::empty("blockGroup"));
        let container = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        container.insert_attribute(&mut txn, "id", "p0");
        let para = container.push_back(&mut txn, XmlElementPrelim::empty("paragraph"));
        para.push_back(&mut txn, XmlTextPrelim::new("Seed content. "));
    }
    let init = doc_a
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    for peer in [&doc_b, &doc_c] {
        peer.transact_mut()
            .apply_update(Update::decode_v1(&init).unwrap())
            .unwrap();
    }

    let mut updates = Vec::with_capacity(edits + usize::from(include_init));
    if include_init {
        updates.push(init);
    }

    let docs = [&doc_a, &doc_b, &doc_c];
    for step in 0..edits {
        let src = docs[step % 3];
        let upd = {
            let frag = src.get_or_insert_xml_fragment(BODY_FRAGMENT);
            let mut txn = src.transact_mut();
            let XmlOut::Element(g) = frag.get(&txn, 0).unwrap() else {
                panic!()
            };
            let XmlOut::Element(c) = g.get(&txn, 0).unwrap() else {
                panic!()
            };
            let XmlOut::Element(p) = c.get(&txn, 0).unwrap() else {
                panic!()
            };
            let XmlOut::Text(t) = p.get(&txn, 0).unwrap() else {
                panic!()
            };
            let len = t.len(&txn);
            let pos = (step as u32 * 5) % len.max(1);
            t.insert(&mut txn, pos, "abc ");
            if step % 3 == 0 && len > 24 {
                t.remove_range(&mut txn, pos, 3);
            }
            txn.encode_update_v1()
        };
        for (idx, peer) in docs.iter().enumerate() {
            if idx != step % 3 {
                peer.transact_mut()
                    .apply_update(Update::decode_v1(&upd).unwrap())
                    .unwrap();
            }
        }
        updates.push(upd);
    }
    updates
}

fn assert_docs_equivalent(label: &str, sequential: &Document, batched: &Document) {
    assert_eq!(
        sequential.state_vector().unwrap(),
        batched.state_vector().unwrap(),
        "{label}: state vector mismatch"
    );
    assert_eq!(
        sequential.has_missing_updates().unwrap(),
        batched.has_missing_updates().unwrap(),
        "{label}: has_missing_updates mismatch"
    );
    assert_eq!(
        sequential.encode_state().unwrap(),
        batched.encode_state().unwrap(),
        "{label}: encoded state mismatch"
    );
    assert_eq!(
        extract_text(sequential).unwrap(),
        extract_text(batched).unwrap(),
        "{label}: extracted text mismatch"
    );
    assert_eq!(
        extract_blocks(sequential).unwrap(),
        extract_blocks(batched).unwrap(),
        "{label}: extracted blocks mismatch"
    );
}

#[test]
fn batch_durable_replay_matches_sequential_for_empty_single_many_and_missing_antecedent() {
    // 0 updates
    let (seq0, seen0) = open_doc("dev-seq", "d0");
    let (bat0, bseen0) = open_doc("dev-bat", "d0");
    let txns_before = durable_txn_count();
    bat0.apply_durable_updates(std::iter::empty::<&[u8]>())
        .unwrap();
    assert_eq!(
        durable_txn_count() - txns_before,
        0,
        "empty batch opens no transaction"
    );
    assert_docs_equivalent("0-updates", &seq0, &bat0);
    assert!(seen0.lock().unwrap().is_empty());
    assert!(bseen0.lock().unwrap().is_empty());

    // 1 update
    let one = build_multi_client_history(0, true);
    let (seq1, _) = open_doc("dev-seq", "d1");
    let (bat1, _) = open_doc("dev-bat", "d1");
    seq1.apply_durable_update(&one[0]).unwrap();
    bat1.apply_durable_updates(one.iter().map(Vec::as_slice))
        .unwrap();
    assert_docs_equivalent("1-update", &seq1, &bat1);

    // 500 in-order updates across 3 concurrent clients: single durable txn!
    let history = build_multi_client_history(500, true);
    let (seq500, _) = open_doc("dev-seq", "d500");
    for blob in &history {
        seq500.apply_durable_update(blob).unwrap();
    }
    let (bat500, bseen500) = open_doc("dev-bat", "d500");
    let txns_before = durable_txn_count();
    bat500
        .apply_durable_updates(history.iter().map(Vec::as_slice))
        .unwrap();
    assert_eq!(
        durable_txn_count() - txns_before,
        1,
        "batch replay of 500 in-order updates must use 1 transaction"
    );
    assert!(bseen500.lock().unwrap().is_empty());
    assert_docs_equivalent("500-inorder", &seq500, &bat500);

    // 500 missing-antecedent updates (init omitted): single durable txn + balanced merge!
    let missing = build_multi_client_history(500, false);
    let (seq_m, _) = open_doc("dev-seq", "dm");
    for blob in &missing {
        seq_m.apply_durable_update(blob).unwrap();
    }
    let (bat_m, bseen_m) = open_doc("dev-bat", "dm");
    let txns_before = durable_txn_count();
    bat_m
        .apply_durable_updates(missing.iter().map(Vec::as_slice))
        .unwrap();
    assert_eq!(
        durable_txn_count() - txns_before,
        1,
        "batch replay of 500 missing-antecedent updates must use 1 transaction"
    );
    assert!(bseen_m.lock().unwrap().is_empty());
    assert!(bat_m.has_missing_updates().unwrap());
    assert_docs_equivalent("500-missing-antecedent", &seq_m, &bat_m);

    // Out-of-order: missing antecedent arrives at the END of the batch!
    let mut ooo = history[1..].to_vec();
    ooo.push(history[0].clone());
    let (seq_o, _) = open_doc("dev-seq", "do");
    for blob in &ooo {
        seq_o.apply_durable_update(blob).unwrap();
    }
    let (bat_o, _) = open_doc("dev-bat", "do");
    bat_o
        .apply_durable_updates(ooo.iter().map(Vec::as_slice))
        .unwrap();
    assert!(!bat_o.has_missing_updates().unwrap());
    assert_docs_equivalent("500-out-of-order-resolved", &seq_o, &bat_o);
}

#[test]
fn batch_durable_replay_errors_on_corrupt_blob_and_lazy_observer_fires_on_local_writes() {
    let history = build_multi_client_history(20, true);
    for bad_idx in [0usize, 10, history.len() - 1] {
        let mut corrupt = history.clone();
        corrupt[bad_idx] = vec![0xff, 0xff, 0xff, 0xff];
        let (doc, seen) = open_doc("dev-corrupt", "dcor");
        let err = doc
            .apply_durable_updates(corrupt.iter().map(Vec::as_slice))
            .expect_err("corrupt blob must fail");
        assert!(
            matches!(err, CrdtError::Undecodable { .. }),
            "bad_idx={bad_idx}: expected Undecodable, got {err:?}"
        );
        assert!(seen.lock().unwrap().is_empty());
    }

    // Corrupt blob inside the deferred missing-antecedent path as well.
    let mut corrupt_missing = build_multi_client_history(20, false);
    corrupt_missing[10] = vec![0xff, 0xff, 0xff, 0xff];
    let (doc_cm, _) = open_doc("dev-corrupt-m", "dcorm");
    let err = doc_cm
        .apply_durable_updates(corrupt_missing.iter().map(Vec::as_slice))
        .expect_err("corrupt deferred blob must fail");
    assert!(matches!(err, CrdtError::Undecodable { .. }));

    // Verify lazy observer: silent during durable replay, fires on write() and
    // apply_local_update(), and remains silent on durable updates afterwards.
    let (doc, seen) = open_doc("dev-obs", "dobs");
    doc.apply_durable_updates(history.iter().map(Vec::as_slice))
        .unwrap();
    assert!(seen.lock().unwrap().is_empty());

    doc.write(|txn| {
        let frag = txn.get_xml_fragment(BODY_FRAGMENT).unwrap();
        frag.push_back(txn, XmlTextPrelim::new("local"));
    })
    .unwrap();
    assert_eq!(seen.lock().unwrap().len(), 1);

    let fresh = Doc::with_client_id(999);
    {
        let frag = fresh.get_or_insert_xml_fragment(BODY_FRAGMENT);
        let mut txn = fresh.transact_mut();
        frag.push_back(&mut txn, XmlTextPrelim::new("remote-local"));
    }
    let extra = fresh
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    doc.apply_local_update(&extra).unwrap();
    assert_eq!(seen.lock().unwrap().len(), 2);

    doc.apply_durable_update(&history[0]).unwrap();
    assert_eq!(
        seen.lock().unwrap().len(),
        2,
        "durable updates after local writes must stay silent"
    );
}

#[test]
fn reads_note_loads_update_log_only_once_and_replays_in_one_transaction() {
    let dir = tempfile::Builder::new()
        .prefix("reads-1lp-")
        .tempdir()
        .unwrap();
    let db = open_data(&dir.path().join("data.db")).unwrap();
    let updates = build_multi_client_history(50, true);
    db.call_blocking(move |conn| {
        let note = NewNote {
            id: "note-single-plan",
            title: "Single Plan",
            folder_path: None,
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        };
        let _ = notes::create(conn, &note, "dev-a", NOW)?.acknowledge();
        let tx = nested_tx::begin(conn).unwrap();
        let row_id = Namespace::Local.row_id("note-single-plan");
        for (i, blob) in updates.iter().enumerate() {
            tx.execute(
                "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![row_id, (i + 1) as i64, blob, NOW + i as i64],
            )
            .unwrap();
        }
        tx.commit().unwrap();

        YJS_UPDATE_QUERIES.with(|c| c.set(0));
        conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(trace_yjs_queries));

        let txns_before = durable_txn_count();
        let detail = reads::note(conn, "note-single-plan")
            .unwrap()
            .expect("note exists");
        let txns_used = durable_txn_count() - txns_before;
        conn.trace_v2(TraceEventCodes::empty(), None);

        assert!(detail.body.present);
        assert!(!detail.body.text.is_empty());
        assert_eq!(
            txns_used, 1,
            "reads::note must replay 50 updates in 1 durable transaction"
        );
        // One `load_plan` queries server + local namespaces once each (= 2).
        // Before eliminating the duplicate `load_plan` in `reads::body`, this was 4.
        assert_eq!(
            YJS_UPDATE_QUERIES.with(Cell::get),
            2,
            "reads::note must call load_plan once (2 namespace queries, not 4)"
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn extract_block_matches_extract_blocks_across_nested_columns_and_task_forms() {
    let raw = Doc::with_client_id(42);
    let frag = raw.get_or_insert_xml_fragment(BODY_FRAGMENT);
    {
        let mut txn = raw.transact_mut();
        let group = frag.push_back(&mut txn, XmlElementPrelim::empty("blockGroup"));

        // Top-level taskBlock with a nested subtaskBlock
        let c1 = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        c1.insert_attribute(&mut txn, "id", "b-top-task");
        let tb1 = c1.push_back(&mut txn, XmlElementPrelim::empty("taskBlock"));
        tb1.insert_attribute(&mut txn, "taskId", "t-top");
        tb1.insert_attribute(&mut txn, "title", "Parent task");
        tb1.insert_attribute(&mut txn, "checked", Any::Bool(false));
        tb1.insert_attribute(&mut txn, "parentTaskId", "");

        let nested_group = c1.push_back(&mut txn, XmlElementPrelim::empty("blockGroup"));
        let c2 = nested_group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        c2.insert_attribute(&mut txn, "id", "b-subtask");
        let tb2 = c2.push_back(&mut txn, XmlElementPrelim::empty("taskBlock"));
        tb2.insert_attribute(&mut txn, "taskId", "t-sub");
        tb2.insert_attribute(&mut txn, "title", "Child task");
        tb2.insert_attribute(&mut txn, "checked", Any::Bool(true));
        tb2.insert_attribute(&mut txn, "parentTaskId", "t-top");

        // Legacy checkListItem with inline node + {task:id} suffix
        let c3 = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        c3.insert_attribute(&mut txn, "id", "b-legacy");
        let cli = c3.push_back(&mut txn, XmlElementPrelim::empty("checkListItem"));
        cli.insert_attribute(&mut txn, "checked", Any::Bool(false));
        cli.push_back(&mut txn, XmlTextPrelim::new("Buy "));
        let wiki = cli.push_back(&mut txn, XmlElementPrelim::empty("wikiLink"));
        wiki.insert_attribute(&mut txn, "target", "Store");
        wiki.push_back(&mut txn, XmlTextPrelim::new("Store"));
        cli.push_back(&mut txn, XmlTextPrelim::new(" milk {task:t-leg}"));

        // Plain checkListItem (no task)
        let c4 = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        c4.insert_attribute(&mut txn, "id", "b-plain");
        let plain = c4.push_back(&mut txn, XmlElementPrelim::empty("checkListItem"));
        plain.insert_attribute(&mut txn, "checked", Any::Bool(false));
        plain.push_back(&mut txn, XmlTextPrelim::new("Just a checkbox"));

        // Draft taskBlock (empty taskId)
        let c5 = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        c5.insert_attribute(&mut txn, "id", "b-draft");
        let draft = c5.push_back(&mut txn, XmlElementPrelim::empty("taskBlock"));
        draft.insert_attribute(&mut txn, "taskId", "");
        draft.insert_attribute(&mut txn, "title", "Draft");
        draft.insert_attribute(&mut txn, "checked", Any::Bool(false));

        // Task inside a columnList > column > blockContainer
        let cl = group.push_back(&mut txn, XmlElementPrelim::empty("columnList"));
        cl.insert_attribute(&mut txn, "id", "cl-1");
        let col = cl.push_back(&mut txn, XmlElementPrelim::empty("column"));
        col.insert_attribute(&mut txn, "id", "col-1");
        let c6 = col.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        c6.insert_attribute(&mut txn, "id", "b-in-col");
        let col_tb = c6.push_back(&mut txn, XmlElementPrelim::empty("taskBlock"));
        col_tb.insert_attribute(&mut txn, "taskId", "t-col");
        col_tb.insert_attribute(&mut txn, "title", "Column task");
        col_tb.insert_attribute(&mut txn, "checked", Any::Bool(false));
    }
    let state = raw
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    let (doc, _) = open_doc("dev-extract", "dext");
    doc.apply_durable_update(&state).unwrap();

    let all = extract_blocks(&doc).unwrap();
    for id in [
        "b-top-task",
        "b-subtask",
        "b-legacy",
        "b-plain",
        "b-draft",
        "b-in-col",
        "nonexistent",
    ] {
        let expected = all.iter().find(|b| b.id.as_deref() == Some(id)).cloned();
        let actual = extract_block(&doc, id).unwrap();
        assert_eq!(actual, expected, "extract_block mismatch for {id}");

        for val in ["true", "false"] {
            let edit = BlockEdit::SetProp {
                block_id: id.to_owned(),
                name: "checked".to_owned(),
                value: val.to_owned(),
            };
            assert_eq!(
                note_tasks::checkbox_flip_in_doc(&doc, &edit).unwrap(),
                note_tasks::checkbox_flip(&all, &edit),
                "checkbox_flip_in_doc mismatch for {id} -> {val}"
            );
        }
    }
}

fn seed_updates(db: &Db, doc_id: &str, updates: &[Vec<u8>]) {
    let doc_id = doc_id.to_owned();
    let updates = updates.to_vec();
    db.call_blocking(move |conn| {
        let tx = nested_tx::begin(conn).unwrap();
        let row_id = Namespace::Local.row_id(&doc_id);
        for (i, blob) in updates.iter().enumerate() {
            tx.execute(
                "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![row_id, (i + 1) as i64, blob, NOW + i as i64],
            )
            .unwrap();
        }
        tx.commit().unwrap();
        Ok(())
    })
    .unwrap();
}

#[test]
fn resident_checkbox_toggle_syncs_tasks_and_skips_log_replay_when_warm() {
    let dir = tempfile::Builder::new()
        .prefix("res-cb-")
        .tempdir()
        .unwrap();
    let vault = Vault::open("v1".into(), dir.path().display().to_string()).unwrap();
    let (_pub, secret) = sodium::sign_seed_keypair(&[19u8; 32]).unwrap();
    let store: Arc<dyn SecureStore> = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();

    let writer = vault.notes_writer(Arc::clone(&store)).unwrap();
    let tasks = vault.tasks(Arc::clone(&store)).unwrap();
    let note_id = writer.create("Tasks Note".into(), None).unwrap();
    let project = tasks
        .create_project(ProjectDraft {
            name: "Inbox".into(),
            description: None,
            color: None,
            icon: None,
            statuses: None,
        })
        .unwrap();
    let make_task = |title: &str| {
        tasks
            .create(NewTaskInput {
                title: title.into(),
                project_id: project.clone(),
                status_id: None,
                parent_id: None,
                priority: 0,
                description: None,
                due_date: None,
                due_time: None,
                start_date: None,
                repeat: None,
                repeat_from: None,
                tags: Vec::new(),
                linked_note_ids: Vec::new(),
                linked_canvas_ids: Vec::new(),
                source_note_id: None,
                position: None,
            })
            .unwrap()
            .created[0]
            .clone()
    };
    let t_top = make_task("Top");
    let t_sub = make_task("Sub");
    let t_leg = make_task("Legacy");

    let seed = Doc::with_client_id(77);
    let frag = seed.get_or_insert_xml_fragment(BODY_FRAGMENT);
    {
        let mut txn = seed.transact_mut();
        let group = frag.push_back(&mut txn, XmlElementPrelim::empty("blockGroup"));

        let c1 = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        c1.insert_attribute(&mut txn, "id", "b-top");
        let tb1 = c1.push_back(&mut txn, XmlElementPrelim::empty("taskBlock"));
        tb1.insert_attribute(&mut txn, "taskId", t_top.as_str());
        tb1.insert_attribute(&mut txn, "title", "Top");
        tb1.insert_attribute(&mut txn, "checked", Any::Bool(false));
        tb1.insert_attribute(&mut txn, "parentTaskId", "");

        let ng = c1.push_back(&mut txn, XmlElementPrelim::empty("blockGroup"));
        let c2 = ng.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        c2.insert_attribute(&mut txn, "id", "b-sub");
        let tb2 = c2.push_back(&mut txn, XmlElementPrelim::empty("taskBlock"));
        tb2.insert_attribute(&mut txn, "taskId", t_sub.as_str());
        tb2.insert_attribute(&mut txn, "title", "Sub");
        tb2.insert_attribute(&mut txn, "checked", Any::Bool(false));
        tb2.insert_attribute(&mut txn, "parentTaskId", t_top.as_str());

        let c3 = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        c3.insert_attribute(&mut txn, "id", "b-leg");
        let leg = c3.push_back(&mut txn, XmlElementPrelim::empty("checkListItem"));
        leg.insert_attribute(&mut txn, "checked", Any::Bool(false));
        leg.push_back(
            &mut txn,
            XmlTextPrelim::new(format!("Legacy {{task:{t_leg}}}")),
        );

        let c4 = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        c4.insert_attribute(&mut txn, "id", "b-plain");
        let pl = c4.push_back(&mut txn, XmlElementPrelim::empty("checkListItem"));
        pl.insert_attribute(&mut txn, "checked", Any::Bool(false));
        pl.push_back(&mut txn, XmlTextPrelim::new("Plain item"));
    }
    let mut updates = vec![
        seed.transact()
            .encode_state_as_update_v1(&StateVector::default()),
    ];
    for i in 1..200 {
        let mut txn = seed.transact_mut();
        let XmlOut::Element(g) = frag.get(&txn, 0).unwrap() else {
            unreachable!()
        };
        let XmlOut::Element(c4) = g.get(&txn, 2).unwrap() else {
            unreachable!()
        };
        let XmlOut::Element(pl) = c4.get(&txn, 0).unwrap() else {
            unreachable!()
        };
        let XmlOut::Text(t) = pl.get(&txn, 0).unwrap() else {
            unreachable!()
        };
        let len = t.len(&txn);
        t.insert(&mut txn, len, if i % 2 == 0 { "a" } else { "b" });
        updates.push(txn.encode_update_v1());
    }
    seed_updates(&vault.db_handle(), &note_id, &updates);

    let is_done = |task_id: &str| {
        let task_id = task_id.to_owned();
        vault
            .db_handle()
            .read_blocking(move |conn| Ok(reads::task_card(conn, &task_id)?.unwrap().is_done))
            .unwrap()
    };

    // Warm resident body with a non-checkbox edit.
    assert!(
        writer
            .edit_block(
                note_id.clone(),
                BlockEdit::SetProp {
                    block_id: "b-top".into(),
                    name: "title".into(),
                    value: "Top warm".into(),
                },
            )
            .unwrap()
    );

    // Warm toggle must perform ZERO durable replays on the writer thread!
    // Verify via SQLite trace on the writer connection that `yjs_updates` is
    // NOT full-scanned by `load_plan` during `edit_block(SetProp("checked"))`.
    let range_scans = || {
        vault
            .db_handle()
            .call_blocking(|_| Ok(YJS_UPDATE_RANGE_SCANS.with(Cell::get)))
            .unwrap()
    };
    vault
        .db_handle()
        .call_blocking(|conn| {
            YJS_UPDATE_RANGE_SCANS.with(|c| c.set(0));
            conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(trace_yjs_queries));
            Ok(())
        })
        .unwrap();

    // 1. Top-level taskBlock: false -> true completes task
    assert!(
        writer
            .edit_block(
                note_id.clone(),
                BlockEdit::SetProp {
                    block_id: "b-top".into(),
                    name: "checked".into(),
                    value: "true".into(),
                },
            )
            .unwrap()
    );
    assert!(is_done(&t_top));
    assert_eq!(
        range_scans(),
        0,
        "warm checkbox toggle must not replay yjs_updates"
    );

    // 2. No-op same value: true -> true does not reopen or replay
    assert!(
        writer
            .edit_block(
                note_id.clone(),
                BlockEdit::SetProp {
                    block_id: "b-top".into(),
                    name: "checked".into(),
                    value: "true".into(),
                },
            )
            .unwrap()
    );
    assert!(is_done(&t_top));

    // 3. Reopen: true -> false
    assert!(
        writer
            .edit_block(
                note_id.clone(),
                BlockEdit::SetProp {
                    block_id: "b-top".into(),
                    name: "checked".into(),
                    value: "false".into(),
                },
            )
            .unwrap()
    );
    assert!(!is_done(&t_top));

    // 4. Nested subtask: false -> true
    assert!(
        writer
            .edit_block(
                note_id.clone(),
                BlockEdit::SetProp {
                    block_id: "b-sub".into(),
                    name: "checked".into(),
                    value: "true".into(),
                },
            )
            .unwrap()
    );
    assert!(is_done(&t_sub));

    // 5. Legacy suffix checkListItem: false -> true
    assert!(
        writer
            .edit_block(
                note_id.clone(),
                BlockEdit::SetProp {
                    block_id: "b-leg".into(),
                    name: "checked".into(),
                    value: "true".into(),
                },
            )
            .unwrap()
    );
    assert!(is_done(&t_leg));

    // 6. Plain checkListItem: leaves all tasks untouched
    assert!(
        writer
            .edit_block(
                note_id.clone(),
                BlockEdit::SetProp {
                    block_id: "b-plain".into(),
                    name: "checked".into(),
                    value: "true".into(),
                },
            )
            .unwrap()
    );
    assert!(!is_done(&t_top));
    assert!(is_done(&t_sub));
    assert!(is_done(&t_leg));
    assert_eq!(
        range_scans(),
        0,
        "all warm toggles must reuse the resident document without load_plan"
    );

    // 7. After an external update invalidates resident cache, toggle replays once and still flips task
    let ext_upd = {
        let mut txn = seed.transact_mut();
        let XmlOut::Element(g) = frag.get(&txn, 0).unwrap() else {
            unreachable!()
        };
        let XmlOut::Element(c4) = g.get(&txn, 2).unwrap() else {
            unreachable!()
        };
        let XmlOut::Element(pl) = c4.get(&txn, 0).unwrap() else {
            unreachable!()
        };
        let XmlOut::Text(t) = pl.get(&txn, 0).unwrap() else {
            unreachable!()
        };
        let len = t.len(&txn);
        t.insert(&mut txn, len, " ext");
        txn.encode_update_v1()
    };
    vault
        .db_handle()
        .call_blocking({
            let note_id = note_id.clone();
            move |conn| {
                update_log::append_local_update(conn, &note_id, &ext_upd, NOW + 999).unwrap();
                Ok(())
            }
        })
        .unwrap();
    assert!(
        writer
            .edit_block(
                note_id.clone(),
                BlockEdit::SetProp {
                    block_id: "b-top".into(),
                    name: "checked".into(),
                    value: "true".into(),
                },
            )
            .unwrap()
    );
    assert!(is_done(&t_top));
    // Replayed once (2 namespace queries for server + local), NOT twice!
    assert_eq!(
        range_scans(),
        2,
        "cold toggle after external update must replay once (2 namespace queries), not twice"
    );

    // 8. Missing block returns Undecodable error without modifying tasks
    let missing_err = writer
        .edit_block(
            note_id.clone(),
            BlockEdit::SetProp {
                block_id: "does-not-exist".into(),
                name: "checked".into(),
                value: "false".into(),
            },
        )
        .expect_err("missing block must fail");
    assert!(matches!(missing_err, CrdtError::Undecodable { .. }));
    assert!(is_done(&t_top));

    // Clean up trace callback.
    vault
        .db_handle()
        .call_blocking(|conn| {
            conn.trace_v2(TraceEventCodes::empty(), None);
            Ok(())
        })
        .unwrap();

    // 9. Journal day checkbox flip parity
    let journal = vault.journal(Arc::clone(&store)).unwrap();
    let date = "2026-04-16".to_string();
    let day_edit = journal
        .edit_day(
            date.clone(),
            BlockEdit::InsertBlock {
                kind: "taskBlock".into(),
                after_block_id: None,
                text: "Day task".into(),
                new_block_id: "jb-1".into(),
            },
        )
        .unwrap();
    let t_day = make_task("Day task");
    let _ = journal
        .edit_day(
            date.clone(),
            BlockEdit::SetProp {
                block_id: "jb-1".into(),
                name: "taskId".into(),
                value: t_day.clone(),
            },
        )
        .unwrap();
    assert!(!is_done(&t_day));
    let flipped = journal
        .edit_day(
            date.clone(),
            BlockEdit::SetProp {
                block_id: "jb-1".into(),
                name: "checked".into(),
                value: "true".into(),
            },
        )
        .unwrap();
    assert_eq!(flipped.id, day_edit.id);
    assert!(flipped.changed);
    assert!(is_done(&t_day));

    // Also keep `TaskCheckboxFlip` referenced cleanly
    let flip = vault
        .db_handle()
        .read_blocking(|conn| {
            Ok(note_tasks::detect_checkbox_flip(
                conn,
                &flipped.id,
                &BlockEdit::SetProp {
                    block_id: "jb-1".into(),
                    name: "checked".into(),
                    value: "false".into(),
                },
            )
            .unwrap())
        })
        .unwrap();
    assert_eq!(
        flip,
        Some(TaskCheckboxFlip {
            task_id: t_day,
            block_id: "jb-1".into(),
            checked: false,
        })
    );
}
