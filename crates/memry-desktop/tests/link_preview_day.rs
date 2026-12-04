//! A wiki link to a journal day shows the day's hover card (`notes:preview-by-title` of
//! desktop `ipc/notes-handlers.ts`, which reads days from `note_cache` as it reads notes),
//! through `notes::link_preview`, the service the `notes_preview_by_title` command calls, over
//! a real session: records, rows, files and the note index in a temp vault.

#[allow(unused_imports)]
use crate::index_support;

use index_support::until;
use memry_core::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};
use memry_desktop::journal::write::NewDay;
use memry_desktop::notes::link_preview::{PreviewTagView, preview_by_title};
use serde_json::json;

#[test]
fn a_journal_day_link_has_a_hover_card() {
    let (mut e, notes, _) = crate::notes_link_rewrite::opened(&[("Plan.md", "# Plan\n")]);
    let record = InboundRecord {
        item_type: "tag_definition".to_owned(),
        item_id: "work".to_owned(),
        payload_json: json!({ "name": "work", "color": "teal" }).to_string(),
        server_cursor: Some(1),
        signer_device_id: Some("device-b".to_owned()),
        updated_at: 1_760_000_000_000,
        deleted_at: None,
    };
    let outcome = e
        .core()
        .db_handle()
        .call_blocking(move |data| sync_items::apply_remote(data, &record, 1_760_000_000_000))
        .unwrap();
    assert!(!matches!(outcome, ApplyOutcome::Corrupt { .. }));
    let open = e.session.current().unwrap();
    let day = notes
        .create_day(
            &open,
            NewDay {
                date: "2025-03-05".into(),
                content: "Met **Ada** today.".into(),
                tags: vec!["work".into()],
                ..NewDay::default()
            },
        )
        .unwrap();

    until("the day's card with its tags", || {
        preview_by_title(&open, "2025-03-05")
            .unwrap()
            .is_some_and(|card| !card.tags.is_empty())
    });
    let card = preview_by_title(&open, "2025-03-05").unwrap().unwrap();
    assert_eq!(
        (card.id.as_str(), card.title.as_str(), card.path.as_str()),
        (day.id.as_str(), "2025-03-05", "journal/2025-03-05.md")
    );
    assert_eq!(
        card.tags,
        [PreviewTagView {
            name: "work".to_owned(),
            color: "teal".to_owned()
        }]
    );
    assert_eq!(card.matched_name, None);
    assert_eq!(card.description, None);
    assert_eq!(card.snippet.as_deref(), Some("Met Ada today."));
    assert_eq!(
        card.body.as_deref().map(str::trim),
        Some("Met **Ada** today.")
    );
    assert_eq!(card.created_at, day.created_at);
    drop(open);
    e.close();
}
