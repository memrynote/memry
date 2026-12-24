use super::*;

const NOW: i64 = 1_790_251_200_000;

fn record(id: &str, item_type: &str, created_at_ms: i64) -> InboxItemRecord {
    InboxItemRecord {
        id: id.to_owned(),
        item_type: item_type.to_owned(),
        title: format!("title {id}"),
        content: Some("body".to_owned()),
        metadata_json: None,
        filed_at_ms: None,
        filed_to: None,
        filed_action: None,
        snoozed_until_ms: None,
        snooze_reason: None,
        archived_at_ms: None,
        viewed_at_ms: None,
        source_url: None,
        source_title: None,
        capture_source: Some("api".to_owned()),
        processing_status: None,
        transcription: None,
        transcription_status: None,
        processing_error: None,
        attachment_path: None,
        thumbnail_path: None,
        attachment_id: None,
        created_at_ms,
        modified_at_ms: None,
        tags: vec!["work".to_owned()],
        is_note_only: false,
        is_binary: false,
    }
}

fn shape(vault: &Path) -> ItemShape<'_> {
    ItemShape {
        vault,
        now_ms: NOW,
        stale_days: 7,
    }
}

/// `toInboxItem`: ISO dates, `complete` for an empty status, `modifiedAt` falling back to the
/// creation, a file URL only for a file inside the vault that exists.
#[test]
fn an_item_has_desktops_shape() {
    let vault = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(vault.path().join("attachments/inbox/a")).unwrap();
    std::fs::write(vault.path().join("attachments/inbox/a/x.png"), b"png").unwrap();
    let mut row = record("a", "image", NOW - 8 * DAY_MS);
    row.attachment_path = Some("attachments/inbox/a/x.png".to_owned());
    row.thumbnail_path = Some("../outside.png".to_owned());
    row.metadata_json = Some(r#"{"width":2}"#.to_owned());
    row.snoozed_until_ms = Some(NOW);

    let item = shape(vault.path()).item(row);

    assert_eq!(item.created_at, "2026-09-16T12:00:00.000Z");
    assert_eq!(item.modified_at, item.created_at);
    assert_eq!(
        item.snoozed_until.as_deref(),
        Some("2026-09-24T12:00:00.000Z")
    );
    assert_eq!(item.processing_status, "complete");
    assert!(
        item.attachment_url
            .unwrap()
            .starts_with("memry-file://local/")
    );
    assert_eq!(item.thumbnail_url, None);
    assert_eq!(item.metadata, Some(serde_json::json!({ "width": 2 })));
    assert!(item.is_stale);
}

/// `isStale` is strict: a capture exactly the threshold old is not stale yet.
#[test]
fn staleness_starts_after_the_threshold() {
    let vault = tempfile::tempdir().unwrap();
    let shape = shape(vault.path());
    assert!(
        !shape
            .list_item(record("a", "note", NOW - 7 * DAY_MS))
            .is_stale
    );
    assert!(
        shape
            .list_item(record("b", "note", NOW - 7 * DAY_MS - 1))
            .is_stale
    );
}

/// `toListItem`: the snooze fields are absent when unset, metadata only for a reminder.
#[test]
fn a_list_item_leaves_out_what_the_row_has_not() {
    let vault = tempfile::tempdir().unwrap();
    let shape = shape(vault.path());
    let mut note = record("a", "note", NOW);
    note.metadata_json = Some(r#"{"excerpt":"short","duration":3}"#.to_owned());
    let json = serde_json::to_value(shape.list_item(note)).unwrap();
    assert_eq!(json["excerpt"], "short");
    assert_eq!(json["duration"], 3.0);
    for absent in [
        "snoozedUntil",
        "snoozeReason",
        "viewedAt",
        "metadata",
        "pageCount",
    ] {
        assert!(json.get(absent).is_none(), "{absent} is absent");
    }
    assert_eq!(json["captureSource"], "api");

    let mut reminder = record("b", "reminder", NOW);
    reminder.metadata_json = Some(r#"{"remindAt":"x"}"#.to_owned());
    let json = serde_json::to_value(shape.list_item(reminder)).unwrap();
    assert_eq!(json["metadata"], serde_json::json!({ "remindAt": "x" }));
}

/// `CaptureTextSchema`: zod counts UTF-16 units, and every bound refuses one past it.
#[test]
fn the_capture_schema_refuses_what_zod_refuses() {
    let ok = CaptureTextInput {
        content: "x".to_owned(),
        ..CaptureTextInput::default()
    };
    assert!(check_capture_text(&ok).is_ok());
    let refused = |input: CaptureTextInput| check_capture_text(&input).is_err();
    assert!(refused(CaptureTextInput {
        content: String::new(),
        ..ok.clone()
    }));
    // 25,000 astral characters are 50,000 units: at the bound. One more is past it.
    assert!(!refused(CaptureTextInput {
        content: "😀".repeat(25_000),
        ..ok.clone()
    }));
    assert!(refused(CaptureTextInput {
        content: format!("{}x", "😀".repeat(25_000)),
        ..ok.clone()
    }));
    assert!(refused(CaptureTextInput {
        title: Some(String::new()),
        ..ok.clone()
    }));
    assert!(refused(CaptureTextInput {
        title: Some("t".repeat(201)),
        ..ok.clone()
    }));
    assert!(refused(CaptureTextInput {
        tags: Some(vec!["t".to_owned(); 21]),
        ..ok.clone()
    }));
    assert!(refused(CaptureTextInput {
        tags: Some(vec!["t".repeat(51)]),
        ..ok.clone()
    }));
    assert!(refused(CaptureTextInput {
        source: Some("cli".to_owned()),
        ..ok.clone()
    }));
    assert!(!refused(CaptureTextInput {
        title: Some("t".repeat(200)),
        tags: Some(vec!["t".repeat(50); 20]),
        source: Some("quick-capture".to_owned()),
        ..ok
    }));
}

/// A bulk tag announces only the captures it wrote: a refused id gets an error and no
/// `inbox:updated`, so the renderer never shows tags that were not written.
#[test]
fn bulk_tag_announces_only_written_items() {
    use crate::registry::{AppConfig, VaultRegistry};
    use crate::session::{OpenSource, Session};
    use crate::vault::consumer::test_device::with_device_key;

    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("vault");
    std::fs::create_dir_all(dir.path().join("app")).unwrap();
    std::fs::create_dir_all(&vault).unwrap();
    let config = AppConfig::load(dir.path().join("app/memry-config.json"));
    let session = Session::new(VaultRegistry::new(Arc::new(config)));
    let open = session.open(&vault, OpenSource::Select).unwrap().vault;
    let items = InboxItems::open(&open, with_device_key()).unwrap();
    let real = items
        .capture_text(CaptureTextInput {
            content: "real".to_owned(),
            ..CaptureTextInput::default()
        })
        .item
        .unwrap()
        .id;
    let tags = vec!["idea".to_owned()];

    let written = items.bulk_tag(BulkTagInput {
        item_ids: vec![real.clone(), "missing".to_owned()],
        tags: tags.clone(),
    });

    assert_eq!(written.wrote, [Wrote::Tagged { id: real, tags }]);
    assert_eq!(written.response.processed_count, 1);
    assert_eq!(
        written.response.errors,
        [BulkItemError {
            item_id: "missing".to_owned(),
            error: "Item not found".to_owned(),
        }]
    );
    session.close();
}
