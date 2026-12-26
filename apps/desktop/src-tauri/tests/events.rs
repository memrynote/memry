use std::sync::{Arc, Mutex};

use memry_desktop::bookmarks::{BookmarkItemInput, BookmarkWrites};
use memry_desktop::locale::LocaleService;
use memry_desktop::notes::index::LinkChanges;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::sync::events::{
    AttachmentDirection, ItemOperation, PulledItem, SyncEvent, TransferPhase, TransferStep,
};
use memry_desktop::tasks::service::{TaskEvent, TaskWritten};
use memry_tauri::commands::sticky_send;
use memry_tauri::commands::tasks::announce;
use memry_tauri::events::{
    BookmarkCreatedEvent, BookmarkDeletedEvent, BookmarksReorderedEvent, CalendarChangedEvent,
    HomePageCreatedEvent, HomePageDeletedEvent, HomePageUpdatedEvent, InboxArchivedEvent,
    InboxCapturedEvent, InboxUpdatedEvent, NoteLinksChangedEvent, NoteTagsChangedEvent,
    PortalsUsageChangedEvent, ProjectCreatedEvent, ProjectDeletedEvent, ProjectUpdatedEvent,
    StickyDraftsChangedEvent, SyncAttachmentUploadFailedEvent, SyncDownloadProgressEvent,
    SyncItemSyncedEvent, SyncUploadProgressEvent, TaskActivityCreatedEvent, TaskCompletedEvent,
    TaskCreatedEvent, TaskDeletedEvent, TaskMovedEvent, TaskReorderedEvent, TaskUpdatedEvent,
    announce_links, broadcast, broadcast_sync_event, send_to,
};
use serde::{Deserialize, Serialize};
use tauri::test::{MockRuntime, mock_app};
use tauri::{Listener, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_specta::Event;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, Event)]
struct TestPingEvent {
    n: u32,
}

#[test]
fn events_broadcast_survives_a_closed_window_and_reaches_the_other() {
    let app = mock_app();
    let first = WebviewWindowBuilder::new(&app, "first", WebviewUrl::App("index.html".into()))
        .build()
        .expect("first window");
    let second = WebviewWindowBuilder::new(&app, "second", WebviewUrl::App("index.html".into()))
        .build()
        .expect("second window");
    let received = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&received);
    second.listen(TestPingEvent::NAME, move |event| {
        sink.lock().expect("lock").push(event.payload().to_owned());
    });

    first.destroy().expect("destroy first window");
    broadcast(app.handle(), TestPingEvent { n: 7 });

    assert_eq!(received.lock().expect("lock").as_slice(), ["{\"n\":7}"]);
}

#[test]
fn events_send_to_targets_one_label_and_never_errors() {
    let app = mock_app();
    let target = WebviewWindowBuilder::new(&app, "target", WebviewUrl::App("index.html".into()))
        .build()
        .expect("target window");
    let other = WebviewWindowBuilder::new(&app, "other", WebviewUrl::App("index.html".into()))
        .build()
        .expect("other window");
    let hits = Arc::new(Mutex::new((0, 0)));
    let target_hits = Arc::clone(&hits);
    target.listen(TestPingEvent::NAME, move |_| {
        target_hits.lock().expect("lock").0 += 1
    });
    let other_hits = Arc::clone(&hits);
    other.listen(TestPingEvent::NAME, move |_| {
        other_hits.lock().expect("lock").1 += 1
    });

    send_to(app.handle(), "target", TestPingEvent { n: 1 });
    send_to(app.handle(), "missing", TestPingEvent { n: 2 });

    assert_eq!(*hits.lock().expect("lock"), (1, 0));
}

#[test]
fn a_reindex_that_moved_only_portal_usage_sends_no_links_event() {
    let app = mock_app();
    let heard = Arc::new(Mutex::new(Vec::new()));
    for name in [NoteLinksChangedEvent::NAME, PortalsUsageChangedEvent::NAME] {
        let sink = Arc::clone(&heard);
        app.listen_any(name, move |_| sink.lock().expect("lock").push(name));
    }
    let ids = |list: &[&str]| list.iter().map(|id| (*id).to_owned()).collect();
    let sent = |links: LinkChanges| {
        announce_links(app.handle(), links);
        std::mem::take(&mut *heard.lock().expect("lock"))
    };

    let usage = LinkChanges {
        usage: ids(&["src"]),
        ..LinkChanges::default()
    };
    assert_eq!(sent(usage), [PortalsUsageChangedEvent::NAME]);
    let links = LinkChanges {
        targets: ids(&["b"]),
        ..LinkChanges::default()
    };
    assert_eq!(sent(links), [NoteLinksChangedEvent::NAME]);
    let both = LinkChanges {
        sources: ids(&["a"]),
        targets: ids(&["b"]),
        usage: ids(&["b"]),
    };
    assert_eq!(
        sent(both),
        [PortalsUsageChangedEvent::NAME, NoteLinksChangedEvent::NAME]
    );
}

#[test]
fn a_pulled_page_reaches_the_renderer_as_one_item_synced_event() {
    let app = mock_app();
    let heard = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&heard);
    app.listen_any(SyncItemSyncedEvent::NAME, move |event| {
        sink.lock().expect("lock").push(event.payload().to_owned());
    });
    let item = |item_type: &str, item_id: &str, operation| PulledItem {
        item_type: item_type.into(),
        item_id: item_id.into(),
        operation,
    };

    broadcast_sync_event(
        app.handle(),
        &SyncEvent::Pulled(vec![
            item("task", "t1", ItemOperation::Create),
            item("project", "p1", ItemOperation::Update),
            item("task", "t2", ItemOperation::Delete),
        ]),
    );

    let heard = heard.lock().expect("lock");
    assert_eq!(heard.len(), 1, "{heard:?}");
    let payload: serde_json::Value = serde_json::from_str(&heard[0]).expect("json");
    assert_eq!(
        payload,
        serde_json::json!({
            "operation": "pull",
            "items": [
                { "itemId": "t1", "type": "task", "itemOperation": "create" },
                { "itemId": "p1", "type": "project", "itemOperation": "update" },
                { "itemId": "t2", "type": "task", "itemOperation": "delete" },
            ]
        })
    );
}

/// `sync-attachment-handlers.ts:242-258`: a transfer's step reaches the renderer in Electron's
/// `UploadProgressEvent` and `DownloadProgressEvent`, plus the file it moves as `diskPath`, which
/// a file block matches (#3535); a step with no file sends none.
#[test]
fn a_transfer_step_reaches_the_renderer_in_electrons_progress_payload() {
    let app = mock_app();
    let names = [
        SyncUploadProgressEvent::NAME,
        SyncDownloadProgressEvent::NAME,
    ];
    let heard = hear(app.handle(), &names);
    let step = |progress, status| TransferStep {
        attachment_id: "a1".into(),
        disk_path: (progress < 100).then(|| "attachments/n1/report.pdf".into()),
        progress,
        status,
    };

    broadcast_sync_event(
        app.handle(),
        &SyncEvent::UploadProgress(step(33, TransferPhase::Encrypting)),
    );
    broadcast_sync_event(
        app.handle(),
        &SyncEvent::DownloadProgress(step(100, TransferPhase::Completed)),
    );

    let progress = |progress, status| serde_json::json!({ "attachmentId": "a1", "progress": progress, "status": status });
    let mut upload = progress(33, "encrypting");
    upload["sessionId"] = "".into();
    upload["diskPath"] = "attachments/n1/report.pdf".into();
    assert_eq!(
        *heard.lock().expect("lock"),
        [
            (SyncUploadProgressEvent::NAME, upload),
            (SyncDownloadProgressEvent::NAME, progress(100, "completed")),
        ]
    );
}

/// A refused upload's reason reaches the renderer in the app's language, as Electron's
/// `reportRefusedUpload` sends `errors:attachment.textInMediaFile` localized
/// (`sync-activity.ts:56-66`); any other failure sends no `reason`. Each says which way the file
/// was going, so a failed download does not read as an upload (#3535).
#[test]
fn an_upload_refusal_tells_its_reason_in_the_apps_language() {
    let app = mock_app();
    app.manage(Arc::new(LocaleService::new("de")));
    let heard = hear(&app, &[SyncAttachmentUploadFailedEvent::NAME]);
    let failed = |reason: Option<&str>, direction| SyncEvent::AttachmentFailed {
        note_id: "n1".into(),
        disk_path: "attachments/n1/photo.png".into(),
        error: "errors:attachment.textInMediaFile".into(),
        direction,
        category: None,
        reason: reason.map(str::to_owned),
    };

    broadcast_sync_event(
        app.handle(),
        &failed(
            Some("errors:attachment.textInMediaFile"),
            AttachmentDirection::Upload,
        ),
    );
    broadcast_sync_event(app.handle(), &failed(None, AttachmentDirection::Upload));
    broadcast_sync_event(app.handle(), &failed(None, AttachmentDirection::Download));

    let payload = serde_json::json!({
        "noteId": "n1",
        "diskPath": "attachments/n1/photo.png",
        "error": "errors:attachment.textInMediaFile",
        "direction": "upload",
    });
    let mut refused = payload.clone();
    refused["reason"] = "Diese Datei enthält Text statt der Medien, die ihr Name angibt".into();
    let mut download = payload.clone();
    download["direction"] = "download".into();
    assert_eq!(
        *heard.lock().expect("lock"),
        [
            (SyncAttachmentUploadFailedEvent::NAME, refused),
            (SyncAttachmentUploadFailedEvent::NAME, payload),
            (SyncAttachmentUploadFailedEvent::NAME, download),
        ]
    );
}

/// Every payload heard on `names`, as `(name, json)`, in delivery order.
fn hear(
    app: &impl Listener<MockRuntime>,
    names: &[&'static str],
) -> Arc<Mutex<Vec<(&'static str, serde_json::Value)>>> {
    let heard = Arc::new(Mutex::new(Vec::new()));
    for &name in names {
        let sink = Arc::clone(&heard);
        app.listen_any(name, move |event| {
            let payload = serde_json::from_str(event.payload()).expect("json");
            sink.lock().expect("lock").push((name, payload));
        });
    }
    heard
}

/// `sticky-draft-handler.ts:94-98`: a page that changed a sticky draft tells every window once,
/// so the sticky's list and the edge tab follow a draft written on another device; a page with
/// none tells nothing.
#[test]
fn a_pulled_sticky_draft_page_tells_the_windows_drafts_changed_once() {
    let app = mock_app();
    let heard = hear(app.handle(), &[StickyDraftsChangedEvent::NAME]);
    let item = |item_type: &str, item_id: &str, operation| PulledItem {
        item_type: item_type.into(),
        item_id: item_id.into(),
        operation,
    };

    broadcast_sync_event(
        app.handle(),
        &SyncEvent::Pulled(vec![item("task", "t1", ItemOperation::Update)]),
    );
    assert!(heard.lock().expect("lock").is_empty());

    broadcast_sync_event(
        app.handle(),
        &SyncEvent::Pulled(vec![
            item("sticky_draft", "d1", ItemOperation::Create),
            item("task", "t1", ItemOperation::Update),
            item("sticky_draft", "d2", ItemOperation::Delete),
        ]),
    );
    assert_eq!(heard.lock().expect("lock").len(), 1);
}

/// `send.ts:130,134` and `:167,169`: a sticky task send and its undo tell the task views before
/// the draft list, so a drafts-changed listener reads the task as it is now.
#[test]
fn a_sticky_task_send_and_undo_tell_the_task_before_the_drafts() {
    let app = mock_app();
    let names = [
        TaskCreatedEvent::NAME,
        TaskDeletedEvent::NAME,
        NoteTagsChangedEvent::NAME,
        StickyDraftsChangedEvent::NAME,
    ];
    let heard = hear(app.handle(), &names);
    let told = || -> Vec<&'static str> {
        heard
            .lock()
            .expect("lock")
            .drain(..)
            .map(|(name, _)| name)
            .collect()
    };

    let created = [TaskEvent::Created("t1".into()), TaskEvent::TagsChanged];
    sticky_send::announce(app.handle(), &created, true);
    assert_eq!(
        told(),
        [
            TaskCreatedEvent::NAME,
            NoteTagsChangedEvent::NAME,
            StickyDraftsChangedEvent::NAME
        ]
    );

    sticky_send::announce(app.handle(), &[TaskEvent::Deleted("t1".into())], true);
    assert_eq!(
        told(),
        [TaskDeletedEvent::NAME, StickyDraftsChangedEvent::NAME]
    );

    // A send whose draft stayed tells only the task.
    sticky_send::announce(app.handle(), &[TaskEvent::Created("t2".into())], false);
    assert_eq!(told(), [TaskCreatedEvent::NAME]);
}

#[test]
fn a_pulled_inbox_update_tells_the_renderer_inbox_updated_and_a_page_without_one_tells_none() {
    let fixture = crate::inbox::opened();
    let app = fixture.mocked.webview.app_handle();
    let heard = hear(app, &[InboxUpdatedEvent::NAME]);
    let item = |item_type: &str, item_id: &str, operation| PulledItem {
        item_type: item_type.into(),
        item_id: item_id.into(),
        operation,
    };

    broadcast_sync_event(
        app,
        &SyncEvent::Pulled(vec![
            item("task", "t1", ItemOperation::Update),
            item("inbox", "i2", ItemOperation::Create),
            item("inbox", "i3", ItemOperation::Delete),
        ]),
    );
    assert!(heard.lock().expect("lock").is_empty());

    broadcast_sync_event(
        app,
        &SyncEvent::Pulled(vec![
            item("inbox", "i1", ItemOperation::Update),
            item("task", "t1", ItemOperation::Update),
            item("inbox", "i4", ItemOperation::Update),
        ]),
    );

    let heard = heard.lock().expect("lock");
    assert_eq!(
        *heard,
        [
            (
                InboxUpdatedEvent::NAME,
                serde_json::json!({ "id": "i1", "changes": {} })
            ),
            (
                InboxUpdatedEvent::NAME,
                serde_json::json!({ "id": "i4", "changes": {} })
            ),
        ]
    );
}

/// `inbox-handler.ts:97,131,152`: each pulled capture tells an open inbox per record, a new one
/// `inbox:captured` with the item as the list shows it, an edit `inbox:updated`, a delete
/// `inbox:archived` with its id; a page without captures tells none of them.
#[test]
fn a_pulled_page_tells_the_renderer_each_capture_it_created_updated_or_deleted() {
    let fixture = crate::inbox::opened();
    let created = fixture.capture(serde_json::json!({ "content": "From the phone", "title": "Remote" }))
        ["item"]["id"]
        .as_str()
        .expect("id")
        .to_owned();
    let app = fixture.mocked.webview.app_handle();
    let heard = hear(
        app,
        &[
            InboxCapturedEvent::NAME,
            InboxUpdatedEvent::NAME,
            InboxArchivedEvent::NAME,
        ],
    );
    let item = |item_type: &str, item_id: &str, operation| PulledItem {
        item_type: item_type.into(),
        item_id: item_id.into(),
        operation,
    };

    broadcast_sync_event(
        app,
        &SyncEvent::Pulled(vec![
            item("task", "t1", ItemOperation::Create),
            item("project", "p1", ItemOperation::Delete),
        ]),
    );
    assert!(heard.lock().expect("lock").is_empty());

    broadcast_sync_event(
        app,
        &SyncEvent::Pulled(vec![
            item("inbox", "gone", ItemOperation::Delete),
            item("task", "t1", ItemOperation::Delete),
            item("inbox", &created, ItemOperation::Create),
            item("inbox", "edited", ItemOperation::Update),
        ]),
    );

    let heard = heard.lock().expect("lock");
    let names: Vec<&str> = heard.iter().map(|(name, _)| *name).collect();
    assert_eq!(
        names,
        [
            InboxArchivedEvent::NAME,
            InboxCapturedEvent::NAME,
            InboxUpdatedEvent::NAME,
        ],
        "one event per capture, in the page's order: {heard:?}"
    );
    assert_eq!(heard[0].1, serde_json::json!({ "id": "gone" }));
    assert_eq!(heard[1].1["item"]["id"], created.as_str());
    assert_eq!(heard[1].1["item"]["title"], "Remote");
    assert_eq!(
        heard[2].1,
        serde_json::json!({ "id": "edited", "changes": {} })
    );
}

/// Electron's upload tells `syncInboxUpdate`'s calendar projection change and then
/// `inbox:updated` (`inbox/attachment-sync.ts:153-154`); a landed file tells `inbox:updated` (:215).
#[test]
fn an_inbox_pass_tells_the_calendar_of_each_upload_and_the_inbox_of_every_file() {
    let app = mock_app();
    let heard = hear(&app, &[CalendarChangedEvent::NAME, InboxUpdatedEvent::NAME]);

    broadcast_sync_event(
        app.handle(),
        &SyncEvent::InboxAttachments {
            uploaded: vec!["up".into()],
            downloaded: vec!["down".into()],
        },
    );

    assert_eq!(
        *heard.lock().expect("lock"),
        [
            (
                CalendarChangedEvent::NAME,
                serde_json::json!({ "entityType": "projection", "id": "inbox:up" })
            ),
            (
                InboxUpdatedEvent::NAME,
                serde_json::json!({ "id": "up", "changes": {} })
            ),
            (
                InboxUpdatedEvent::NAME,
                serde_json::json!({ "id": "down", "changes": {} })
            ),
        ]
    );
}

#[test]
fn a_task_activity_page_tells_the_renderer_each_task_and_a_task_update_alone_tells_none() {
    let app = mock_app();
    let heard = hear(&app, &[TaskActivityCreatedEvent::NAME]);

    broadcast_sync_event(
        app.handle(),
        &SyncEvent::Pulled(vec![PulledItem {
            item_type: "task".into(),
            item_id: "t1".into(),
            operation: ItemOperation::Update,
        }]),
    );
    broadcast_sync_event(
        app.handle(),
        &SyncEvent::TaskActivityCreated(vec!["t1".into(), "t2".into()]),
    );

    let heard = heard.lock().expect("lock");
    assert_eq!(
        *heard,
        [
            (
                TaskActivityCreatedEvent::NAME,
                serde_json::json!({ "taskId": "t1" })
            ),
            (
                TaskActivityCreatedEvent::NAME,
                serde_json::json!({ "taskId": "t2" })
            ),
        ]
    );
}

#[test]
fn a_task_write_reaches_the_renderer_as_the_publishers_events_in_order() {
    let app = mock_app();
    let names = [
        TaskUpdatedEvent::NAME,
        TaskCreatedEvent::NAME,
        TaskDeletedEvent::NAME,
        TaskCompletedEvent::NAME,
        TaskMovedEvent::NAME,
        NoteTagsChangedEvent::NAME,
    ];
    let heard = hear(&app, &names);
    let id = |id: &str| id.to_owned();
    let written = TaskWritten {
        mutation: (),
        events: vec![
            TaskEvent::Completed(id("t1")),
            TaskEvent::Created(id("t2")),
            TaskEvent::TagsChanged,
            TaskEvent::Moved(id("t3")),
            TaskEvent::Deleted(id("t4")),
            TaskEvent::Updated(id("t5")),
        ],
    };

    announce(app.handle(), &written);
    announce(app.handle(), &TaskWritten::quiet(()));

    let heard = heard.lock().expect("lock");
    assert_eq!(
        *heard,
        [
            (TaskCompletedEvent::NAME, serde_json::json!({ "id": "t1" })),
            (TaskCreatedEvent::NAME, serde_json::json!({ "id": "t2" })),
            (NoteTagsChangedEvent::NAME, serde_json::Value::Null),
            (TaskMovedEvent::NAME, serde_json::json!({ "id": "t3" })),
            (TaskDeletedEvent::NAME, serde_json::json!({ "id": "t4" })),
            (TaskUpdatedEvent::NAME, serde_json::json!({ "id": "t5" })),
        ],
        "each event once, in the write's order; a refusal sends nothing"
    );
}

#[test]
fn a_task_reorder_reaches_the_renderer_as_one_event_naming_every_task() {
    let app = mock_app();
    let heard = hear(&app, &[TaskReorderedEvent::NAME, TaskUpdatedEvent::NAME]);
    let written = TaskWritten {
        mutation: (),
        events: vec![TaskEvent::Reordered(vec!["t1".into(), "t2".into()])],
    };

    announce(app.handle(), &written);

    let heard = heard.lock().expect("lock");
    assert_eq!(
        *heard,
        [(
            TaskReorderedEvent::NAME,
            serde_json::json!({ "taskIds": ["t1", "t2"] })
        )],
        "one event for the whole reorder, not one per task"
    );
}

#[test]
fn a_project_write_reaches_the_renderer_before_the_tasks_it_took() {
    let app = mock_app();
    let names = [
        ProjectCreatedEvent::NAME,
        ProjectUpdatedEvent::NAME,
        ProjectDeletedEvent::NAME,
        TaskDeletedEvent::NAME,
        NoteTagsChangedEvent::NAME,
    ];
    let heard = hear(&app, &names);
    let id = |id: &str| id.to_owned();
    let deleted = TaskWritten {
        mutation: (),
        events: vec![
            TaskEvent::ProjectDeleted(id("p1")),
            TaskEvent::Deleted(id("t1")),
            TaskEvent::TagsChanged,
            TaskEvent::Deleted(id("t2")),
        ],
    };
    let created = TaskWritten {
        mutation: (),
        events: vec![
            TaskEvent::ProjectCreated(id("p2")),
            TaskEvent::ProjectUpdated(id("p2")),
        ],
    };

    announce(app.handle(), &deleted);
    announce(app.handle(), &created);
    announce(app.handle(), &TaskWritten::quiet(()));

    let heard = heard.lock().expect("lock");
    assert_eq!(
        *heard,
        [
            (ProjectDeletedEvent::NAME, serde_json::json!({ "id": "p1" })),
            (TaskDeletedEvent::NAME, serde_json::json!({ "id": "t1" })),
            (NoteTagsChangedEvent::NAME, serde_json::Value::Null),
            (TaskDeletedEvent::NAME, serde_json::json!({ "id": "t2" })),
            (ProjectCreatedEvent::NAME, serde_json::json!({ "id": "p2" })),
            (ProjectUpdatedEvent::NAME, serde_json::json!({ "id": "p2" })),
        ],
        "the project's event, then each task's, in the write's order; a refusal sends nothing"
    );
}

#[test]
fn a_pulled_page_tells_the_renderer_each_home_page_it_created_updated_or_deleted() {
    let app = mock_app();
    let heard = hear(
        app.handle(),
        &[
            HomePageCreatedEvent::NAME,
            HomePageUpdatedEvent::NAME,
            HomePageDeletedEvent::NAME,
        ],
    );
    let item = |item_type: &str, item_id: &str, operation| PulledItem {
        item_type: item_type.into(),
        item_id: item_id.into(),
        operation,
    };

    broadcast_sync_event(
        app.handle(),
        &SyncEvent::Pulled(vec![
            item("task", "t1", ItemOperation::Create),
            item("project", "p1", ItemOperation::Update),
        ]),
    );
    assert!(heard.lock().expect("lock").is_empty());

    broadcast_sync_event(
        app.handle(),
        &SyncEvent::Pulled(vec![
            item("home_page", "hp1", ItemOperation::Create),
            item("task", "t1", ItemOperation::Update),
            item("home_page", "hp2", ItemOperation::Update),
            item("home_page", "hp3", ItemOperation::Delete),
        ]),
    );

    assert_eq!(
        *heard.lock().expect("lock"),
        [
            (
                HomePageCreatedEvent::NAME,
                serde_json::json!({ "id": "hp1" })
            ),
            (
                HomePageUpdatedEvent::NAME,
                serde_json::json!({ "id": "hp2" })
            ),
            (
                HomePageDeletedEvent::NAME,
                serde_json::json!({ "id": "hp3" })
            ),
        ]
    );
}

#[test]
fn a_pulled_page_tells_the_renderer_bookmark_creates_coalesced_reorders_and_deletes() {
    let fixture = crate::inbox::opened();
    let app = fixture.mocked.webview.app_handle();
    let open = fixture.mocked.session().current().expect("open vault");
    let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
    let writes = BookmarkWrites::open(&open, store).expect("bookmark writes");
    let first = writes
        .create(BookmarkItemInput {
            item_type: "note".into(),
            item_id: "n1".into(),
        })
        .expect("create first")
        .expect("first bookmark");
    let second = writes
        .create(BookmarkItemInput {
            item_type: "note".into(),
            item_id: "n2".into(),
        })
        .expect("create second")
        .expect("second bookmark");
    writes
        .reorder(vec![second.id.clone(), first.id.clone()])
        .expect("reorder");

    let heard = hear(
        app,
        &[
            BookmarkCreatedEvent::NAME,
            BookmarksReorderedEvent::NAME,
            BookmarkDeletedEvent::NAME,
        ],
    );
    let item = |item_type: &str, item_id: &str, operation| PulledItem {
        item_type: item_type.into(),
        item_id: item_id.into(),
        operation,
    };

    broadcast_sync_event(
        app,
        &SyncEvent::Pulled(vec![item("task", "t1", ItemOperation::Update)]),
    );
    assert!(heard.lock().expect("lock").is_empty());

    broadcast_sync_event(
        app,
        &SyncEvent::Pulled(vec![
            item("bookmark", &first.id, ItemOperation::Create),
            item("bookmark", "missing-bookmark", ItemOperation::Create),
            item("bookmark", &second.id, ItemOperation::Update),
            item("bookmark", &first.id, ItemOperation::Update),
            item("bookmark", "gone", ItemOperation::Delete),
        ]),
    );

    let heard = heard.lock().expect("lock");
    let names: Vec<&str> = heard.iter().map(|(name, _)| *name).collect();
    assert_eq!(
        names,
        [
            BookmarkCreatedEvent::NAME,
            BookmarkDeletedEvent::NAME,
            BookmarksReorderedEvent::NAME,
        ],
        "missing create skipped, multiple updates coalesced into one reorder: {heard:?}"
    );
    assert_eq!(heard[0].1["bookmark"]["id"], first.id.as_str());
    assert_eq!(heard[0].1["bookmark"]["itemId"], "n1");
    assert_eq!(
        heard[1].1,
        serde_json::json!({ "id": "gone", "itemType": "", "itemId": "" })
    );
    assert_eq!(
        heard[2].1,
        serde_json::json!({ "bookmarkIds": [second.id, first.id] })
    );
}
