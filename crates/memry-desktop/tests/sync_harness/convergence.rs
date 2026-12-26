//! Two desktop vaults converge through the real Worker (Step 17, #3534): on notes, tasks, projects
//! and the six Step 16 (#3533) record types, and on the seat-dependent ties of chapter 06 §6.5.1
//! cases 3c and 3d, which the merge rule alone does not converge (§6.5.2 P1-P3 do). A third
//! device that signs in afterwards pulls the server's rows, so "holds what both hold" is the
//! server's row too.
//!
//! Core proves the same rules over an in-process relay (`memry-core/tests/
//! desktop_record_convergence.rs`, `sync_requeue_convergence.rs`); these prove them through the
//! Worker's D1 upsert, replay check and feed, with the driver the supervisor runs.

use memry_core::api::projects::ProjectDraft;
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::domain::agent_conversation::{
    self, Conversation, ConversationPatch, NewConversation,
};
use memry_core::domain::agent_message::{self, Message, NewMessage};
use memry_core::domain::agent_queue::Queue;
use memry_core::domain::canvas_folder;
use memry_core::domain::home_page::{self, HomePagePatch, NewHomePage};
use memry_core::domain::sticky_draft::{self, StickyKind};
use memry_core::domain::vault_locks::{self, TargetKind};
use memry_core::protocol::envelope::SyncOperation;
use memry_core::storage::repositories::sync_items;
use memry_core::sync::clock::{ClockOrder, VectorClock, compare};
use serde_json::{Value, json};

use super::Server;
use super::peers::{ElectronPeer, Peer, SERVER_VAULT, failed, now_ms, settle};

/// The record types compared row for row; the two agent types are sealed at rest per device, so
/// they are compared by what the domain reads back.
const PLAIN_TYPES: [&str; 7] = [
    "note",
    "task",
    "project",
    "sticky_draft",
    "vault_lock",
    "canvas_folder",
    "home_page",
];

fn new_task(title: &str, project_id: &str) -> NewTaskInput {
    NewTaskInput {
        title: title.into(),
        project_id: project_id.into(),
        status_id: None,
        parent_id: None,
        priority: 1,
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
    }
}

fn project(name: &str) -> ProjectDraft {
    ProjectDraft {
        name: name.into(),
        description: None,
        color: None,
        icon: None,
        statuses: None,
    }
}

/// The conversation `id` and its messages, as `peer`'s domain reads them.
fn agent_view(peer: &Peer, id: &str) -> (Conversation, Vec<Message>) {
    let key = peer.vault.at_rest_key();
    let id = id.to_owned();
    peer.db()
        .call_blocking(move |conn| {
            let conversation = agent_conversation::get(conn, &key, &id).map_err(failed)?;
            let messages = agent_message::get_by_conversation(conn, &key, &id).map_err(failed)?;
            Ok((conversation.expect("a live conversation"), messages))
        })
        .expect("the agent records")
}

/// A conversation with one message, a sticky draft, a folder lock, a canvas folder and a home
/// board, written as the app writes them. Returns the conversation's id and the board's.
fn create_desktop_records(peer: &Peer) -> (String, String) {
    let (key, who) = (peer.vault.at_rest_key(), peer.clock_id());
    peer.db()
        .call_blocking(move |conn| {
            let at = now_ms();
            let new = NewConversation {
                vault_id: SERVER_VAULT,
                title: "Plan",
                backend: "local",
                backend_model: None,
            };
            let conversation =
                agent_conversation::create(conn, &key, &new, Queue::Outbox, &who, at)
                    .map_err(failed)?;
            let content = json!({"role": "user", "data": {"text": "what is due"}});
            let attachments = json!([]);
            let message = NewMessage {
                id: Some("m1"),
                conversation_id: &conversation.id,
                role: "user",
                content: &content,
                attachments: &attachments,
                tool_call_id: None,
                status: "completed",
            };
            agent_message::append(conn, &key, &message, Queue::Outbox, &who, at).map_err(failed)?;
            sticky_draft::upsert(conn, None, "start", StickyKind::Note, &who, at)?;
            vault_locks::set(conn, TargetKind::Folder, "Projects", true, &who, at)?;
            canvas_folder::upsert(conn, SERVER_VAULT, "Work", Some(Some("star")), &who, at)?;
            let board = NewHomePage {
                name: "Home",
                icon: None,
                position: 0.0,
                widgets: "[]",
                cover: None,
            };
            let board = home_page::create(conn, &board, &who, at)?.id;
            Ok((conversation.id, board))
        })
        .expect("the desktop records")
}

/// Every plain record type is the same row on each peer, and `conversation` reads the same.
fn assert_converged(peers: &[&Peer], conversation: Option<&str>) {
    let (first, rest) = peers.split_first().unwrap();
    for item_type in PLAIN_TYPES {
        let want = first.records(item_type);
        for (at, peer) in rest.iter().enumerate() {
            assert_eq!(
                peer.records(item_type),
                want,
                "{item_type} on peer {}",
                at + 1
            );
        }
    }
    if let Some(id) = conversation {
        let want = agent_view(first, id);
        for peer in rest {
            assert_eq!(agent_view(peer, id), want);
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn two_vaults_converge_on_notes_tasks_projects_and_the_desktop_types() {
    let mut server = Server::start();
    let a = Peer::new(&server, &server.devices[0], "a").await;
    let b = Peer::new(&server, &server.devices[1], "b").await;

    let note = a.notes().create("Plans".into(), None).unwrap();
    let launch = a.tasks().create_project(project("Launch")).unwrap();
    let task = a.tasks().create(new_task("Ship", &launch)).unwrap().created[0].clone();
    let (conversation, board) = create_desktop_records(&a);
    let b_note = b.notes().create("Inbox zero".into(), None).unwrap();
    let b_project = b.tasks().create_project(project("Garden")).unwrap();
    settle(&[&a, &b]).await;
    assert!(b.records("note").contains_key(&note), "A's note reached B");
    assert!(
        a.records("note").contains_key(&b_note),
        "B's note reached A"
    );
    assert!(a.records("project").contains_key(&b_project));
    assert_converged(&[&a, &b], Some(&conversation));

    // Concurrent edits to other fields of the same records, and a removal on B. Tasks and
    // conversations merge per field; a note and a home board keep one whole record.
    a.notes()
        .rename(note.clone(), "Plans for Q3".into())
        .unwrap();
    b.notes()
        .set_tags(note.clone(), vec!["work".into()])
        .unwrap();
    a.tasks().set_title(task.clone(), "Ship it".into()).unwrap();
    b.tasks().set_priority(task.clone(), 3).unwrap();
    let (a_key, a_who) = (a.vault.at_rest_key(), a.clock_id());
    let (b_key, b_who) = (b.vault.at_rest_key(), b.clock_id());
    let (id, board_id) = (conversation.clone(), board.clone());
    a.db()
        .call_blocking(move |conn| {
            let title = ConversationPatch {
                title: Some("Plan for Q3"),
                ..ConversationPatch::default()
            };
            agent_conversation::update_fields(
                conn,
                &a_key,
                &id,
                &title,
                Queue::Outbox,
                &a_who,
                now_ms(),
            )
            .map_err(failed)?;
            let name = HomePagePatch {
                name: Some("Home A"),
                ..HomePagePatch::default()
            };
            home_page::update(conn, &board_id, &name, &a_who, now_ms()).map(drop)
        })
        .expect("A's edits");
    let id = conversation.clone();
    b.db()
        .call_blocking(move |conn| {
            let pin = ConversationPatch {
                pinned: Some(true),
                ..ConversationPatch::default()
            };
            agent_conversation::update_fields(
                conn,
                &b_key,
                &id,
                &pin,
                Queue::Outbox,
                &b_who,
                now_ms(),
            )
            .map_err(failed)?;
            vault_locks::set(
                conn,
                TargetKind::Folder,
                "Projects",
                false,
                &b_who,
                now_ms(),
            )
            .map(drop)
        })
        .expect("B's edits");
    settle(&[&a, &b]).await;

    let boot = server.register();
    let c = Peer::new(&server, &boot, "c").await;
    settle(&[&c]).await;
    assert_converged(&[&a, &b, &c], Some(&conversation));

    let notes = c.records("note");
    // A note takes the document-level resolver (chapter 06 §6.3.1, §6.8): A pushed first, so
    // B's pass merged A's record over its own and the whole record is A's on every device.
    assert_eq!(notes[&note].0["title"], json!("Plans for Q3"), "A's record");
    assert_eq!(
        notes[&note].0.get("tags"),
        None,
        "B's concurrent record lost whole"
    );
    let shipped = c.tasks().get(task).unwrap().expect("the task");
    assert_eq!((shipped.title.as_str(), shipped.priority), ("Ship it", 3));
    let (merged, messages) = agent_view(&c, &conversation);
    assert_eq!(
        (merged.title.as_str(), merged.pinned),
        ("Plan for Q3", true)
    );
    assert_eq!(messages.len(), 1);
    let locks = c
        .db()
        .call_blocking(|conn| vault_locks::list(conn))
        .unwrap();
    assert!(locks.folders.is_empty(), "B's unlock reached the server");
    assert_eq!(c.records("home_page")[&board].0["name"], json!("Home A"));
}

/// `(title, priority, clock)` of the stored task `id`.
fn task_view(peer: &Peer, id: &str) -> (Value, Value, Value) {
    let (payload, _) = peer.records("task").remove(id).expect("the task");
    (
        payload["title"].clone(),
        payload["priority"].clone(),
        payload["clock"].clone(),
    )
}

/// The stored `title` field clock of task `id`.
fn title_clock(peer: &Peer, id: &str) -> VectorClock {
    let id = id.to_owned();
    let row = peer
        .db()
        .call_blocking(move |c| sync_items::load(c, "task", &id))
        .unwrap()
        .expect("the row");
    let fields: Value = serde_json::from_str(&row.field_clocks.expect("field clocks")).unwrap();
    serde_json::from_value(fields["title"].clone()).expect("a title clock")
}

fn total(clock: &VectorClock) -> u64 {
    clock.values().sum()
}

/// §6.5.1 3c: A's `title` and B's are concurrent, tie on their totals and carry no `_offline`, so
/// the seat decides: A merges B's row and the remote wins there. A also won `priority`, so its
/// merge is a row nobody else holds until P3 re-queues it.
#[tokio::test(flavor = "multi_thread")]
async fn a_3c_tie_converges_on_both_vaults_and_the_server() {
    let mut server = Server::start();
    let a = Peer::new(&server, &server.devices[0], "a").await;
    let b = Peer::new(&server, &server.devices[1], "b").await;
    let launch = a.tasks().create_project(project("Launch")).unwrap();
    let task = a.tasks().create(new_task("Ship", &launch)).unwrap().created[0].clone();
    settle(&[&a, &b]).await;

    a.tasks().set_title(task.clone(), "From a".into()).unwrap();
    a.tasks().set_priority(task.clone(), 3).unwrap();
    b.tasks().set_title(task.clone(), "From b".into()).unwrap();
    let (on_a, on_b) = (title_clock(&a, &task), title_clock(&b, &task));
    assert_eq!(
        compare(&on_a, &on_b),
        ClockOrder::Concurrent,
        "{on_a:?} {on_b:?}"
    );
    assert_eq!(total(&on_a), total(&on_b), "a tie: {on_a:?} {on_b:?}");
    assert!(!on_a.contains_key("_offline") && !on_b.contains_key("_offline"));

    b.sync().await;
    a.sync().await;
    settle(&[&a, &b]).await;
    let boot = server.register();
    let c = Peer::new(&server, &boot, "c").await;
    settle(&[&c]).await;

    let expected = task_view(&a, &task);
    assert_eq!((&expected.0, &expected.1), (&json!("From b"), &json!(3)));
    assert_eq!(task_view(&b, &task), expected, "on b");
    assert_eq!(task_view(&c, &task), expected, "on the server");
}

/// §6.5.1 3d: an Electron peer's row carries `_offline`, and A's edit of it does too, so both
/// `title` clocks name `_offline` and tie: `{_offline:1, a:1}` against `{_offline:2}`. A merges at
/// its seat, and its push moves the `_offline` ticks onto its own id (§6.6); B, still on the
/// peer's first row, merges once more. Every device and the server end on one value that names
/// no `_offline`.
#[tokio::test(flavor = "multi_thread")]
async fn a_3d_tie_against_an_electron_peer_converges_on_both_vaults_and_the_server() {
    const TASK: &str = "task-3d";
    let mut server = Server::start();
    let boot = server.register();
    let electron = ElectronPeer::new(&server, &boot);
    let a = Peer::new(&server, &server.devices[0], "a").await;
    let b = Peer::new(&server, &server.devices[1], "b").await;
    let peer_row = |title: &str, offline: u64| {
        json!({
            "title": title, "projectId": "proj-1", "priority": 1,
            "clock": {"_offline": offline},
            "fieldClocks": {"title": {"_offline": offline}, "priority": {"_offline": 1}},
        })
    };
    electron
        .put("task", TASK, SyncOperation::Create, &peer_row("Ship", 1))
        .await;
    settle(&[&a, &b]).await;

    a.tasks().set_title(TASK.into(), "From a".into()).unwrap();
    a.tasks().set_priority(TASK.into(), 3).unwrap();
    electron
        .put(
            "task",
            TASK,
            SyncOperation::Update,
            &peer_row("From the peer", 2),
        )
        .await;
    let on_a = title_clock(&a, TASK);
    assert_eq!(on_a.get("_offline"), Some(&1), "{on_a:?}");
    assert_eq!(
        total(&on_a),
        2,
        "a tie with the peer's {{_offline: 2}}: {on_a:?}"
    );

    a.sync().await;
    settle(&[&a, &b]).await;
    let boot = server.register();
    let c = Peer::new(&server, &boot, "c").await;
    settle(&[&c]).await;

    let expected = task_view(&a, TASK);
    assert_eq!(
        (&expected.0, &expected.1),
        (&json!("From the peer"), &json!(3))
    );
    assert!(expected.2.get("_offline").is_none(), "{}", expected.2);
    assert_eq!(task_view(&b, TASK), expected, "on b");
    assert_eq!(task_view(&c, TASK), expected, "on the server");
}
