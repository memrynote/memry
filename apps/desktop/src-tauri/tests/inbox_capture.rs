//! The link, pdf and clip capture commands through the IPC a renderer calls, over a real vault
//! (Electron's `inbox:capture-link`, `inbox:preview-link`, `inbox:retry-metadata`,
//! `inbox:capture-pdf` and `inbox:capture-clip`): a link lands `pending` before anything is
//! fetched and queues its fetch, a post lands complete, a refusal writes nothing, a retry puts a
//! failed link back in the queue, and a preview that cannot fetch answers what the URL gives.

use std::sync::{Arc, Mutex};

use memry_core::api::inbox::Inbox;
use memry_core::domain::inbox::jobs::{InboxJobStatus, InboxJobType};
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::services::inbox_jobs::InboxJobs;
use memry_desktop::services::web_fetch::{Limits, WebFetch};
use memry_tauri::events::{InboxMetadataCompleteEvent, InboxUpdatedEvent};
use serde_json::{Value, json};
use tauri::{Listener, Manager};
use tauri_specta::Event;

use crate::inbox::{Fixture, opened};

/// The fixture with the job queue's entry point and no runner, so a queued job stays queued.
fn with_jobs() -> Fixture {
    let f = opened();
    let app = f.mocked.webview.app_handle().clone();
    let store = store(&f);
    let web = WebFetch::for_tests(Limits::default(), &[]).unwrap();
    let runtime = tauri::async_runtime::handle().inner().clone();
    app.manage(InboxJobs::new(web, runtime, store, Box::new(|_| {})));
    f
}

fn store(f: &Fixture) -> Arc<dyn SecureStore> {
    f.mocked
        .webview
        .app_handle()
        .state::<Arc<DeviceIdentityStore>>()
        .inner()
        .clone()
}

fn inbox(f: &Fixture) -> Arc<Inbox> {
    let open = f.mocked.session().current().unwrap();
    open.vault.inbox(store(f)).unwrap()
}

fn listen(f: &Fixture, name: &str) -> Arc<Mutex<Vec<Value>>> {
    let heard: Arc<Mutex<Vec<Value>>> = Arc::default();
    let sink = Arc::clone(&heard);
    f.mocked
        .webview
        .app_handle()
        .listen_any(name, move |event| {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str(event.payload()).unwrap());
        });
    heard
}

fn link(f: &Fixture, input: Value) -> Result<Value, Value> {
    f.invoke("inbox_capture_link", json!({ "input": input }))
}

fn metadata_jobs(f: &Fixture, id: &str) -> Vec<(InboxJobStatus, i64)> {
    inbox(f)
        .jobs(vec![id.to_owned()], Vec::new())
        .unwrap()
        .into_iter()
        .filter(|job| job.job_type == InboxJobType::MetadataScrape)
        .map(|job| (job.status, job.attempts))
        .collect()
}

#[test]
fn a_link_lands_pending_with_its_tags_is_announced_and_queues_its_fetch() {
    let f = with_jobs();
    let url = "https://example.com/blog/the-linear-method";
    let answer = link(
        &f,
        json!({ "url": url, "tags": ["read", "later"], "source": "quick-capture" }),
    )
    .unwrap();
    assert_eq!(answer["success"], true);
    let item = &answer["item"];
    let id = item["id"].as_str().unwrap().to_owned();
    assert_eq!(item["type"], "link");
    assert_eq!(item["title"], "The Linear Method");
    assert_eq!(item["sourceUrl"], url);
    assert_eq!(item["processingStatus"], "pending");
    assert_eq!(item["captureSource"], "quick-capture");
    assert_eq!(item["metadata"]["fetchStatus"], "pending");
    let mut tags: Vec<&str> = item["tags"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tag| tag.as_str().unwrap())
        .collect();
    tags.sort_unstable();
    assert_eq!(tags, ["later", "read"]);

    let heard = f.heard();
    assert_eq!(heard.len(), 1);
    assert_eq!(heard[0]["item"]["id"], id.as_str());
    assert_eq!(metadata_jobs(&f, &id), [(InboxJobStatus::Pending, 0)]);
    assert_eq!(f.ok("inbox_get", json!({ "id": id })), *item);
}

#[test]
fn a_link_lands_pending_with_no_runner_for_the_next_open_to_queue() {
    let f = opened();
    let answer = link(&f, json!({ "url": "https://example.com/a" })).unwrap();
    assert_eq!(answer["success"], true);
    let id = answer["item"]["id"].as_str().unwrap().to_owned();
    assert_eq!(answer["item"]["processingStatus"], "pending");
    assert_eq!(metadata_jobs(&f, &id), []);
    assert_eq!(f.list(json!({}))["total"], 1);
}

#[test]
fn a_duplicate_link_answers_the_live_capture_unless_forced() {
    let f = with_jobs();
    let url = "https://example.com/post";
    let first = link(&f, json!({ "url": url })).unwrap();
    f.heard();
    let again = link(&f, json!({ "url": url })).unwrap();
    assert_eq!(again["success"], true);
    assert_eq!(again["item"], Value::Null);
    assert_eq!(again["duplicate"], true);
    assert_eq!(again["existingItem"]["id"], first["item"]["id"]);
    assert!(f.heard().is_empty());

    let forced = link(&f, json!({ "url": url, "force": true })).unwrap();
    assert_ne!(forced["item"]["id"], first["item"]["id"]);
    assert_eq!(f.list(json!({}))["total"], 2);
}

#[test]
fn a_post_lands_complete_with_no_fetch_and_sends_its_metadata() {
    let f = with_jobs();
    let completed = listen(&f, InboxMetadataCompleteEvent::NAME);
    let answer = link(&f, json!({ "url": "https://x.com/memry/status/123" })).unwrap();
    let item = &answer["item"];
    let id = item["id"].as_str().unwrap().to_owned();
    assert_eq!(item["type"], "social");
    assert_eq!(item["title"], "Tweet by @memry");
    assert_eq!(item["processingStatus"], "complete");
    assert_eq!(metadata_jobs(&f, &id), []);
    let completed = completed.lock().unwrap();
    assert_eq!(completed.len(), 1);
    assert_eq!(completed[0]["id"], id.as_str());
    assert_eq!(completed[0]["metadata"]["title"], "Tweet by @memry");
}

#[test]
fn a_refused_link_writes_nothing() {
    let f = with_jobs();
    let long = format!("https://example.com/{}", "a".repeat(2000));
    assert!(link(&f, json!({ "url": long })).is_err());
    let source = json!({ "url": "https://example.com", "source": "fax" });
    assert!(link(&f, source).is_err());
    let tags: Vec<String> = (0..21).map(|n| format!("t{n}")).collect();
    assert!(link(&f, json!({ "url": "https://example.com", "tags": tags })).is_err());

    let answer = link(&f, json!({ "url": "not a web address" })).unwrap();
    assert_eq!(answer["success"], false);
    assert_eq!(answer["item"], Value::Null);
    assert!(answer["error"].as_str().is_some());
    assert!(f.heard().is_empty());
    assert_eq!(f.list(json!({}))["total"], 0);
}

#[test]
fn a_retry_puts_a_failed_link_back_in_the_queue_with_its_attempts_reset() {
    let f = with_jobs();
    let updated = listen(&f, InboxUpdatedEvent::NAME);
    let id = link(&f, json!({ "url": "https://example.com/down" })).unwrap()["item"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let inbox = inbox(&f);
    for _ in 0..2 {
        let job = inbox.claim_next_job().unwrap().unwrap();
        inbox
            .fail_job(job.id, job.run_id.unwrap(), "HTTP 500".into(), 0)
            .unwrap();
    }
    let failure = json!({ "url": "https://example.com/down", "fetchStatus": "failed" });
    inbox
        .complete_link(id.clone(), None, None, failure.to_string())
        .unwrap();
    assert_eq!(metadata_jobs(&f, &id), [(InboxJobStatus::Failed, 2)]);

    let answer = f.ok("inbox_retry_metadata", json!({ "itemId": id }));
    assert_eq!(answer, json!({ "success": true }));
    assert_eq!(metadata_jobs(&f, &id), [(InboxJobStatus::Pending, 0)]);
    let item = f.ok("inbox_get", json!({ "id": id }));
    assert_eq!(item["processingStatus"], "pending");
    let updated = updated.lock().unwrap();
    assert_eq!(
        *updated,
        [json!({ "id": id, "changes": { "processingStatus": "pending" } })]
    );
}

#[test]
fn a_retry_of_a_capture_that_is_not_a_link_answers_electrons_refusal() {
    let f = with_jobs();
    let missing = f.ok("inbox_retry_metadata", json!({ "itemId": "missing" }));
    assert_eq!(
        missing,
        json!({ "success": false, "error": "Item not found" })
    );
    let note = f.capture(json!({ "content": "a note" }))["item"]["id"].clone();
    let answer = f.ok("inbox_retry_metadata", json!({ "itemId": note }));
    assert_eq!(
        answer,
        json!({ "success": false, "error": "Item is not a link" })
    );
    let post = link(&f, json!({ "url": "https://x.com/memry/status/1" })).unwrap();
    let answer = f.ok(
        "inbox_retry_metadata",
        json!({ "itemId": post["item"]["id"] }),
    );
    assert_eq!(answer["error"], "Item is not a link");
}

#[test]
fn a_preview_that_cannot_fetch_answers_the_title_and_domain_of_the_url() {
    let f = with_jobs();
    // Port 9 (discard) on loopback: the fetch is refused at once.
    let url = "http://127.0.0.1:9/notes/weekly-review-2.html";
    let answer = f.ok("inbox_preview_link", json!({ "url": url }));
    assert_eq!(
        answer,
        json!({ "title": "Weekly Review", "domain": "127.0.0.1" })
    );
    let bare = opened();
    let answer = bare.ok(
        "inbox_preview_link",
        json!({ "url": "https://example.com/" }),
    );
    assert_eq!(
        answer,
        json!({ "title": "example.com", "domain": "example.com" })
    );
}

#[test]
fn pdf_and_clip_answer_electrons_stub_and_write_nothing() {
    let f = with_jobs();
    for cmd in ["inbox_capture_pdf", "inbox_capture_clip"] {
        let answer = f.ok(
            cmd,
            json!({ "input": { "url": "https://example.com/a.pdf" } }),
        );
        assert_eq!(
            answer,
            json!({ "success": false, "item": null, "error": "Not implemented yet" })
        );
    }
    assert!(f.heard().is_empty());
    assert_eq!(f.list(json!({}))["total"], 0);
}
