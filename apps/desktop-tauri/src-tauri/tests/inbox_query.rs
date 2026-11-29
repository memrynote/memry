//! The inbox read commands of `inbox-query-handlers.ts` through the IPC a renderer calls, over a
//! real vault: jobs, tags, stats, patterns, the stale threshold, the archive and the filing
//! history, each answering as desktop's handler does.

use std::sync::Arc;

use memry_core::api::inbox::Inbox;
use memry_core::domain::inbox::jobs::InboxJobType;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use serde_json::{Value, json};
use tauri::Manager;

use crate::inbox::{Fixture, opened};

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

fn capture(f: &Fixture, title: &str, tags: &[&str]) -> String {
    let answer =
        f.capture(json!({ "content": format!("{title} body"), "title": title, "tags": tags }));
    f.heard();
    answer["item"]["id"].as_str().unwrap().to_owned()
}

fn link(f: &Fixture, url: &str) -> String {
    inbox(f)
        .capture_link(url.to_owned(), None, true)
        .unwrap()
        .item
        .id
}

fn ids(list: &Value, key: &str) -> Vec<String> {
    list[key]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap().to_owned())
        .collect()
}

fn local_text(f: &Fixture) -> Option<String> {
    let open = f.mocked.session().current().unwrap();
    open.vault
        .app_settings(store(f))
        .unwrap()
        .get_local_text("inbox.staleThresholdDays")
        .unwrap()
}

#[test]
fn the_stale_threshold_is_the_device_local_setting_electron_keeps() {
    let f = opened();
    assert_eq!(f.ok("inbox_get_stale_threshold", json!({})), 7);
    assert_eq!(local_text(&f), None);

    assert_eq!(
        f.ok("inbox_set_stale_threshold", json!({ "days": 30 })),
        json!({ "success": true })
    );
    assert_eq!(local_text(&f).as_deref(), Some("30"));
    assert_eq!(f.ok("inbox_get_stale_threshold", json!({})), 30);

    f.ok("inbox_set_stale_threshold", json!({ "days": 0 }));
    assert_eq!(local_text(&f).as_deref(), Some("1"));
    f.ok("inbox_set_stale_threshold", json!({ "days": 999 }));
    assert_eq!(f.ok("inbox_get_stale_threshold", json!({})), 365);

    // Never written to the synced settings: Electron keeps the key on this device only.
    let open = f.mocked.session().current().unwrap();
    let synced = open.vault.settings(store(&f)).unwrap();
    assert_eq!(
        synced.get("inbox.staleThresholdDays".to_owned()).unwrap(),
        None
    );

    // A row an Electron import copied verbatim reads as `parseInt` reads it.
    let settings = open.vault.app_settings(store(&f)).unwrap();
    settings
        .set_local_text("inbox.staleThresholdDays", "14 days")
        .unwrap();
    assert_eq!(f.ok("inbox_get_stale_threshold", json!({})), 14);
    settings
        .set_local_text("inbox.staleThresholdDays", "0")
        .unwrap();
    assert_eq!(f.ok("inbox_get_stale_threshold", json!({})), 7);
}

#[test]
fn tags_count_each_tag_most_used_first() {
    let f = opened();
    capture(&f, "One", &["work", "later"]);
    capture(&f, "Two", &["work"]);
    assert_eq!(
        f.ok("inbox_get_tags", json!({})),
        json!([{ "tag": "work", "count": 2 }, { "tag": "later", "count": 1 }])
    );
}

#[test]
fn jobs_answer_desktop_job_shape_filtered_by_capture_and_status() {
    let f = opened();
    let first = capture(&f, "First", &[]);
    let second = capture(&f, "Second", &[]);
    let core = inbox(&f);
    core.enqueue_job(first.clone(), InboxJobType::MetadataScrape)
        .unwrap();
    core.enqueue_job(second.clone(), InboxJobType::ArticleExtract)
        .unwrap();

    let all = f.ok("inbox_get_jobs", json!({}));
    assert_eq!(all["jobs"].as_array().unwrap().len(), 2);
    let job = all["jobs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|job| job["itemId"] == first.as_str())
        .unwrap();
    assert_eq!(job["type"], "metadata-scrape");
    assert_eq!(job["status"], "pending");
    assert_eq!(job["attempts"], 0);
    assert!(job["runAt"].as_str().unwrap().ends_with('Z'));
    assert!(job["createdAt"].is_string() && job["updatedAt"].is_string());
    assert_eq!(job["startedAt"], Value::Null);
    assert_eq!(job["completedAt"], Value::Null);
    assert_eq!(job["lastError"], Value::Null);
    assert_eq!(job["payload"], Value::Null);
    assert_eq!(job["result"], Value::Null);

    let mine = f.ok(
        "inbox_get_jobs",
        json!({ "input": { "itemIds": [second] } }),
    );
    assert_eq!(mine["jobs"][0]["type"], "article-extract");
    assert_eq!(mine["jobs"].as_array().unwrap().len(), 1);
    let failed = f.ok(
        "inbox_get_jobs",
        json!({ "input": { "statuses": ["failed"] } }),
    );
    assert_eq!(failed["jobs"], json!([]));

    assert!(
        f.invoke(
            "inbox_get_jobs",
            json!({ "input": { "statuses": ["done"] } })
        )
        .is_err()
    );
}

#[test]
fn stats_count_the_live_inbox_by_type() {
    let f = opened();
    capture(&f, "Kept", &[]);
    let archived = capture(&f, "Archived", &[]);
    let snoozed = capture(&f, "Snoozed", &[]);
    link(&f, "https://example.com/a");
    f.ok("inbox_archive", json!({ "id": archived }));
    inbox(&f).snooze(snoozed, 4_102_444_800_000, None).unwrap();

    let stats = f.ok("inbox_get_stats", json!({}));
    assert_eq!(stats["totalItems"], 2);
    assert_eq!(
        stats["itemsByType"],
        json!({ "link": 1, "note": 1, "image": 0, "voice": 0, "clip": 0, "pdf": 0, "social": 0 })
    );
    assert_eq!(stats["snoozedCount"], 1);
    assert_eq!(stats["staleCount"], 0);
    assert_eq!(stats["capturedToday"], 4);
    assert_eq!(stats["processedToday"], 0);
    assert_eq!(stats["capturedThisWeek"], 4);
    assert_eq!(stats["captureProcessRatio"], 4.0);
    assert_eq!(
        stats["ageDistribution"],
        json!({ "fresh": 2, "aging": 0, "stale": 0 })
    );
    assert_eq!(stats["oldestItemDays"], 0);
    assert_eq!(stats["currentStreak"], 0);
    assert_eq!(stats["avgTimeToProcess"], 0);
}

#[test]
fn patterns_hold_the_heatmap_types_domains_and_tags() {
    let f = opened();
    capture(&f, "Note", &["read"]);
    link(&f, "https://www.example.com/a");
    link(&f, "https://example.com/b");
    link(&f, "https://Docs.rs/serde");

    let patterns = f.ok("inbox_get_patterns", json!({}));
    let heatmap = patterns["timeHeatmap"].as_array().unwrap();
    assert_eq!(heatmap.len(), 24);
    assert!(heatmap.iter().all(|row| row.as_array().unwrap().len() == 7));
    let cells: i64 = heatmap
        .iter()
        .flat_map(|row| row.as_array().unwrap())
        .map(|cell| cell.as_i64().unwrap())
        .sum();
    assert_eq!(cells, 4);
    assert_eq!(
        patterns["typeDistribution"],
        json!([
            { "type": "link", "count": 3, "percentage": 75, "trend": "stable" },
            { "type": "note", "count": 1, "percentage": 25, "trend": "stable" },
        ])
    );
    assert_eq!(
        patterns["topDomains"],
        json!([{ "domain": "example.com", "count": 2 }, { "domain": "docs.rs", "count": 1 }])
    );
    assert_eq!(patterns["topTags"], json!([{ "tag": "read", "count": 1 }]));
}

#[test]
fn patterns_answer_the_empty_pattern_when_the_inbox_cannot_open() {
    let f = opened();
    capture(&f, "Note", &["read"]);
    store(&f).delete(SecureStoreKey::DeviceSigningKey).unwrap();

    let patterns = f.ok("inbox_get_patterns", json!({}));
    assert_eq!(patterns["typeDistribution"], json!([]));
    assert_eq!(patterns["topTags"], json!([]));
    assert_eq!(patterns["timeHeatmap"].as_array().unwrap().len(), 24);
}

#[test]
fn the_archive_lists_searches_and_pages_archived_captures() {
    let f = opened();
    let walrus = capture(&f, "Walrus", &[]);
    let narwhal = capture(&f, "Narwhal", &[]);
    capture(&f, "Kept", &[]);
    f.ok("inbox_archive", json!({ "id": walrus }));
    f.ok("inbox_archive", json!({ "id": narwhal }));

    let all = f.ok("inbox_list_archived", json!({}));
    assert_eq!(all["total"], 2);
    assert_eq!(all["hasMore"], false);
    let mut archived = ids(&all, "items");
    archived.sort();
    let mut expected = vec![walrus.clone(), narwhal.clone()];
    expected.sort();
    assert_eq!(archived, expected);

    let found = f.ok(
        "inbox_list_archived",
        json!({ "input": { "search": "walrus" } }),
    );
    assert_eq!(ids(&found, "items"), [walrus]);
    assert_eq!(found["total"], 1);

    // Electron's `'%' + search + '%'`, untrimmed: the bodies hold single spaces and end in "body".
    for search in ["  ", "body "] {
        let none = f.ok(
            "inbox_list_archived",
            json!({ "input": { "search": search } }),
        );
        assert_eq!(none["total"], 0, "{search:?}");
        assert_eq!(none["items"], json!([]), "{search:?}");
    }
    let spaced = f.ok("inbox_list_archived", json!({ "input": { "search": " " } }));
    assert_eq!(spaced["total"], 2);

    let page = f.ok("inbox_list_archived", json!({ "input": { "limit": 1 } }));
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["total"], 2);
    assert_eq!(page["hasMore"], true);
    let rest = f.ok(
        "inbox_list_archived",
        json!({ "input": { "limit": 1, "offset": 1 } }),
    );
    assert_eq!(rest["hasMore"], false);
    assert_ne!(rest["items"][0]["id"], page["items"][0]["id"]);

    assert!(
        f.invoke("inbox_list_archived", json!({ "input": { "limit": 0 } }))
            .is_err()
    );
}

#[test]
fn the_filing_history_lists_filed_captures_newest_first() {
    let f = opened();
    let filed = capture(&f, "Filed", &["work"]);
    capture(&f, "Open", &[]);
    inbox(&f)
        .mark_filed(
            filed.clone(),
            "Notes/Filed.md".to_owned(),
            "folder".to_owned(),
        )
        .unwrap();

    let history = f.ok("inbox_get_filing_history", json!({}));
    let entries = history["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    let entry = &entries[0];
    assert_eq!(entry["id"], filed.as_str());
    assert_eq!(entry["itemId"], filed.as_str());
    assert_eq!(entry["itemType"], "note");
    assert_eq!(entry["itemTitle"], "Filed");
    assert_eq!(entry["filedTo"], "Notes/Filed.md");
    assert_eq!(entry["filedAction"], "folder");
    assert!(entry["filedAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(entry["tags"], json!(["work"]));

    assert!(
        f.invoke(
            "inbox_get_filing_history",
            json!({ "input": { "limit": 101 } })
        )
        .is_err()
    );
}
