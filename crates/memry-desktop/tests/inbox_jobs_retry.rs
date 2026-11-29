//! `inbox:retry-metadata` and `inbox:preview-link` over the real runner and a local server: a
//! failed link retried is fetched again with fresh attempts, and a preview reads the page the
//! metadata job reads without writing anything.

use memry_desktop::services::inbox_jobs::{InboxJobNotice, InboxJobType};

use crate::inbox_jobs::world;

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
