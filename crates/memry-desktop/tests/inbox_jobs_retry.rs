//! `inbox:retry-metadata` and `inbox:preview-link` over the real runner and a local server: a
//! failed link retried is fetched again with fresh attempts, and a preview reads the page the
//! metadata job reads without writing anything.

use memry_core::domain::inbox::urls::title_from_url;
use memry_desktop::services::inbox_jobs::{InboxJobNotice, InboxJobType};
use serde_json::{Value, json};

use crate::inbox_jobs::{metadata, pushed, view, world};

fn failed_twice(w: &crate::inbox_jobs::World, id: &str) {
    let InboxJobNotice::Updated { changes, .. } = w.next() else {
        panic!("the failure's update");
    };
    assert_eq!(changes.processing_status.as_deref(), Some("failed"));
    assert!(matches!(
        w.next(),
        InboxJobNotice::ProcessingError { ref item_id, .. } if item_id == id
    ));
}

#[test]
fn a_retried_link_is_pending_again_and_fetched_with_fresh_attempts() {
    let w = world();
    let open = w.open();
    let id = w.capture(&open, "/down");
    w.jobs
        .enqueue(&open, &id, InboxJobType::MetadataScrape)
        .expect("enqueue");
    failed_twice(&w, &id);
    assert_eq!(w.server.hits("/down"), 2);

    let item = w.jobs.requeue_link(&open, &id).expect("retry");
    assert_eq!(item.processing_status.as_deref(), Some("pending"));
    failed_twice(&w, &id);
    assert_eq!(w.server.hits("/down"), 4, "two more attempts");
    assert_eq!(
        w.item(&open, &id).processing_status.as_deref(),
        Some("failed")
    );
}

/// Electron's retry (`markMetadataPending`, inbox/domain.ts:498-520) writes only the status, so
/// the failure's metadata stays until the refetch replaces it with the preview (jobs.ts:247-262).
#[test]
fn a_retried_link_keeps_its_failure_until_the_refetch_replaces_it() {
    let w = world();
    let open = w.open();
    let id = w.capture(&open, "/flaky");
    w.jobs
        .enqueue(&open, &id, InboxJobType::MetadataScrape)
        .expect("enqueue");
    failed_twice(&w, &id);
    let failure =
        json!({ "url": w.server.url("/flaky"), "fetchStatus": "failed", "error": "HTTP 500" });
    assert_eq!(metadata(&w.item(&open, &id)), failure);

    let item = w.jobs.requeue_link(&open, &id).expect("retry");
    assert_eq!(item.processing_status.as_deref(), Some("pending"));
    assert_eq!(metadata(&item), failure);
    assert!(matches!(w.next(), InboxJobNotice::Updated { .. }));
    assert!(matches!(w.next(), InboxJobNotice::MetadataComplete { .. }));

    let item = w.item(&open, &id);
    assert_eq!(item.processing_status.as_deref(), Some("complete"));
    let meta = metadata(&item);
    assert_eq!(meta["fetchStatus"], "complete");
    assert_eq!(meta["siteName"], "Linear");
    assert_eq!(meta.get("error"), None, "no stale error: {meta}");
    assert_eq!(pushed(&open, &id)["processingError"], Value::Null);
}

/// Electron's last failure replaces `metadata` with `{url, fetchStatus, error}`, so a retried
/// link that fails again shows the new error (jobs.ts:295-305).
#[test]
fn a_retried_link_that_fails_again_shows_the_new_error() {
    let w = world();
    let open = w.open();
    let id = w.capture(&open, "/worsening");
    w.jobs
        .enqueue(&open, &id, InboxJobType::MetadataScrape)
        .expect("enqueue");
    failed_twice(&w, &id);
    assert_eq!(metadata(&w.item(&open, &id))["error"], "HTTP 500");

    w.jobs.requeue_link(&open, &id).expect("retry");
    failed_twice(&w, &id);
    let url = w.server.url("/worsening");
    assert_eq!(
        metadata(&w.item(&open, &id)),
        json!({ "url": url, "fetchStatus": "failed", "error": "HTTP 503" })
    );
    assert_eq!(pushed(&open, &id)["processingError"], "HTTP 503");
}

/// Electron retries a link whatever its status (commands.ts:357-380), and the refetch's last
/// failure writes only `{url, fetchStatus, error}` and the URL-derived title, even over a full
/// preview (jobs.ts:295-305). Content and thumbnail are not part of that write.
#[test]
fn a_retried_complete_link_whose_refetch_fails_keeps_only_the_failure() {
    let w = world();
    let open = w.open();
    let id = w.capture(&open, "/down");
    let url = w.server.url("/down");
    let preview = json!({
        "url": url,
        "fetchStatus": "complete",
        "siteName": "Linear",
        "description": "How small teams build.",
        "heroImage": w.server.url("/hero.png"),
        "favicon": w.server.url("/favicon.ico"),
        "author": "Kaan",
    });
    w.inbox(&open)
        .complete_link_with_thumbnail(
            id.clone(),
            Some("Linear Method".into()),
            Some("How small teams build.".into()),
            preview.to_string(),
            None,
        )
        .expect("complete");
    assert_eq!(w.item(&open, &id).title, "Linear Method");

    w.jobs.requeue_link(&open, &id).expect("retry");
    failed_twice(&w, &id);
    let item = w.item(&open, &id);
    assert_eq!(item.processing_status.as_deref(), Some("failed"));
    assert_eq!(item.title, title_from_url(&url));
    assert_eq!(item.content.as_deref(), Some("How small teams build."));
    assert_eq!(
        metadata(&item),
        json!({ "url": url, "fetchStatus": "failed", "error": "HTTP 500" })
    );
    assert_eq!(pushed(&open, &id)["processingError"], "HTTP 500");
}

/// `inbox:get` answers why a link failed, the reason Electron's `toInboxItem` reads from the row
/// (inbox/domain.ts:93), and none once a retry marks it pending (domain.ts:498-520).
#[test]
fn a_failed_link_answers_why_until_it_is_retried() {
    let w = world();
    let open = w.open();
    let id = w.capture(&open, "/down");
    w.jobs
        .enqueue(&open, &id, InboxJobType::MetadataScrape)
        .expect("enqueue");
    failed_twice(&w, &id);
    let item = view(&open, &id);
    assert_eq!(item.processing_status, "failed");
    assert_eq!(item.processing_error.as_deref(), Some("HTTP 500"));

    w.jobs.requeue_link(&open, &id).expect("retry");
    assert_eq!(view(&open, &id).processing_error, None);
}

#[test]
fn a_preview_reads_the_page_and_writes_nothing() {
    let w = world();
    let open = w.open();
    let url = w.server.url("/post");
    let metadata = w
        .runtime
        .block_on(w.jobs.url_metadata(&url))
        .expect("metadata");
    assert_eq!(metadata.title.as_deref(), Some("Linear Method"));
    assert_eq!(
        metadata.description.as_deref(),
        Some("How small teams build.")
    );
    assert_eq!(metadata.publisher.as_deref(), Some("Linear"));
    assert_eq!(
        metadata.image.as_deref(),
        Some(w.server.url("/hero.png").as_str())
    );
    let down = w
        .runtime
        .block_on(w.jobs.url_metadata(&w.server.url("/down")));
    assert_eq!(down, Err("HTTP 500".to_owned()));
    let inbox = open
        .vault
        .inbox(crate::device_key::with_device_key())
        .expect("inbox");
    assert!(inbox.list(true).expect("list").is_empty());
    assert_eq!(w.server.hits("/hero.png"), 0, "no hero download");
}
