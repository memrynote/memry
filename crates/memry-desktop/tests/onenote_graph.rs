//! The OneNote importer's Graph client against a fake Graph (`onenote-graph.test.ts`): paging,
//! the section-group tree and its depth bound, 429 backoff, the 401 refresh, 5xx retries, the
//! host and size bounds, and cancellation. The keychain is a fake holding a refresh token; no
//! real account is used.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use memry_desktop::import::onenote::error::OneNoteError;
use memry_desktop::import::onenote::graph::{
    GraphClient, MAX_BACKOFF_ROUNDS, MAX_GROUP_DEPTH, MAX_LIST_BODY, MAX_LIST_PAGES,
    MAX_TRANSIENT_RETRIES, OneNoteSectionSummaryDto,
};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::caldav_server::{Reply, Seen};
use crate::onenote_auth::{Fake, reply, url_of};

const G: &str = "https://graph.microsoft.com/v1.0";

/// A Graph whose token endpoint mints `acc-<n>` and whose other paths `respond` answers.
async fn graph(respond: impl Fn(&Seen) -> Reply + Send + Sync + 'static) -> (Fake, GraphClient) {
    let minted = AtomicUsize::new(0);
    let fake = Fake::new(move |seen: &Seen| {
        if url_of(seen).path().ends_with("/token") {
            let n = minted.fetch_add(1, Ordering::SeqCst) + 1;
            return reply(
                200,
                json!({"access_token": format!("acc-{n}"), "expires_in": 3600}),
            );
        }
        respond(seen)
    })
    .await;
    fake.seed("refresh-token", "ref");
    let client = GraphClient::new(fake.auth.clone(), CancellationToken::new());
    (fake, client)
}

fn graph_calls(fake: &Fake) -> Vec<Seen> {
    fake.harness
        .seen()
        .into_iter()
        .filter(|s| s.host == "graph.microsoft.com")
        .collect()
}

fn list(value: Value, next: Option<&str>) -> Reply {
    let mut body = json!({ "value": value });
    if let Some(next) = next {
        body["@odata.nextLink"] = json!(next);
    }
    reply(200, body)
}

#[tokio::test]
async fn the_tree_follows_next_links_and_names_untitled_items() {
    let (fake, client) = graph(|seen| {
        let path = url_of(seen).path().to_owned();
        let query = url_of(seen).query().unwrap_or_default().to_owned();
        match path.as_str() {
            "/v1.0/me/onenote/notebooks" if query.contains("skip") => {
                list(json!([{"id": "nb2", "displayName": null}]), None)
            }
            "/v1.0/me/onenote/notebooks" => list(
                json!([{"id": "nb 1", "displayName": "Work"}]),
                Some(&format!("{G}/me/onenote/notebooks?skip=1")),
            ),
            "/v1.0/me/onenote/notebooks/nb%201/sections" => {
                list(json!([{"id": "s1", "displayName": "Plans"}]), None)
            }
            "/v1.0/me/onenote/notebooks/nb%201/sectionGroups" => list(json!([{"id": "g1"}]), None),
            "/v1.0/me/onenote/sectionGroups/g1/sections" => list(json!([{"id": "s2"}]), None),
            "/v1.0/me/onenote/notebooks/nb2/sections" => reply(200, json!({"value": null})),
            _ => list(json!([]), None),
        }
    })
    .await;
    let trees = client.notebook_trees().await.unwrap();
    let names: Vec<(&str, &str)> = trees
        .iter()
        .map(|t| (t.id.as_str(), t.display_name.as_str()))
        .collect();
    assert_eq!(names, [("nb 1", "Work"), ("nb2", "Untitled Notebook")]);
    assert_eq!(trees[0].sections[0].display_name, "Plans");
    let group = &trees[0].section_groups[0];
    assert_eq!(group.display_name, "Untitled Group");
    assert_eq!(
        group.sections,
        [OneNoteSectionSummaryDto {
            id: "s2".into(),
            display_name: "Untitled Section".into()
        }]
    );
    assert!(trees[1].sections.is_empty());
    let first = &graph_calls(&fake)[0];
    assert_eq!(first.authorization.as_deref(), Some("Bearer acc-1"));
    assert!(
        first.target.ends_with("?$select=id,displayName"),
        "{}",
        first.target
    );
}

#[tokio::test]
async fn nested_section_groups_stop_at_the_depth_bound() {
    let (fake, client) = graph(|seen| {
        let path = url_of(seen).path().to_owned();
        if path == "/v1.0/me/onenote/notebooks" {
            return list(json!([{"id": "nb"}]), None);
        }
        if path.ends_with("/sectionGroups") {
            // Every group holds one more: a cycle in Graph's answers.
            return list(json!([{"id": "loop"}]), None);
        }
        list(json!([]), None)
    })
    .await;
    let trees = client.notebook_trees().await.unwrap();
    let mut depth = 0;
    let mut group = trees[0].section_groups.first();
    while let Some(g) = group {
        depth += 1;
        group = g.section_groups.first();
    }
    assert_eq!(depth, MAX_GROUP_DEPTH);
    let group_listings = graph_calls(&fake)
        .iter()
        .filter(|s| url_of(s).path().ends_with("/sectionGroups"))
        .count();
    assert_eq!(
        group_listings, MAX_GROUP_DEPTH,
        "the notebook's and nine groups'"
    );
}

#[tokio::test]
async fn pages_carry_their_section_and_graphs_query() {
    let (fake, client) = graph(|_| {
        list(
            json!([
                {"id": "p1", "title": "One", "createdDateTime": "2024-01-01T00:00:00Z", "level": 1},
                {"id": "p2", "title": null}
            ]),
            None,
        )
    })
    .await;
    let pages = client.pages("sec!1").await.unwrap();
    assert_eq!(pages[0].title, "One");
    assert_eq!(pages[0].level, Some(1.0));
    assert_eq!(pages[0].section_id, "sec!1");
    assert_eq!(pages[1].title, "Untitled");
    assert_eq!(
        graph_calls(&fake)[0].target,
        "/v1.0/me/onenote/sections/sec!1/pages?%24select=id%2Ctitle%2CcreatedDateTime%2ClastModifiedDateTime%2Clevel&%24orderby=order&pagelevel=true"
    );
}

#[tokio::test]
async fn a_429_is_waited_out_and_gives_up_after_ten_rounds() {
    let calls = Arc::new(AtomicUsize::new(0));
    let counter = calls.clone();
    let (_fake, client) = graph(move |seen| {
        let n = counter.fetch_add(1, Ordering::SeqCst);
        if url_of(seen).path().ends_with("/content") && n == 0 {
            return reply(429, json!({})).with_header("retry-after", "0");
        }
        if url_of(seen).path().ends_with("/content") {
            return Reply::Ok {
                status: 200,
                headers: vec![],
                body: b"<html>page</html>".to_vec(),
            };
        }
        reply(429, json!({})).with_header("retry-after", "0")
    })
    .await;
    assert_eq!(client.page_content("p").await.unwrap(), "<html>page</html>");

    calls.store(1, Ordering::SeqCst);
    let error = client.notebooks().await.unwrap_err();
    assert!(matches!(error, OneNoteError::RateLimited), "{error:?}");
    assert_eq!(
        calls.load(Ordering::SeqCst) - 1,
        MAX_BACKOFF_ROUNDS as usize + 1
    );
}

#[tokio::test]
async fn a_refused_token_is_refreshed_once() {
    let (fake, client) = graph(|seen| match seen.authorization.as_deref() {
        Some("Bearer acc-1") => reply(401, json!({})),
        _ => list(json!([{"id": "nb"}]), None),
    })
    .await;
    assert_eq!(client.notebooks().await.unwrap()[0].id, "nb");
    let tokens: Vec<_> = graph_calls(&fake)
        .into_iter()
        .map(|s| s.authorization.unwrap())
        .collect();
    assert_eq!(tokens, ["Bearer acc-1", "Bearer acc-2"]);

    let (fake, client) = graph(|_| reply(401, json!({"error": "nope"}))).await;
    let error = client.notebooks().await.unwrap_err();
    assert!(
        matches!(error, OneNoteError::Http { status: 401, .. }),
        "{error:?}"
    );
    assert_eq!(
        error.to_string(),
        r#"Graph request failed (401): {"error":"nope"}"#
    );
    assert_eq!(graph_calls(&fake).len(), 2);
}

#[tokio::test]
async fn a_server_error_is_retried_four_times() {
    let (fake, client) = graph(|_| reply(503, json!({"m": "x".repeat(500)}))).await;
    let error = client
        .binary(&format!("{G}/me/onenote/resources/r/$value"))
        .await
        .unwrap_err();
    let OneNoteError::Http { what, status, body } = &error else {
        panic!("{error:?}")
    };
    assert_eq!((*what, *status), ("Downloading attachment", 503));
    assert_eq!(body.chars().count(), 200);
    assert_eq!(graph_calls(&fake).len(), MAX_TRANSIENT_RETRIES as usize + 1);
}

#[tokio::test]
async fn the_token_never_leaves_graph() {
    let (fake, client) = graph(|seen| {
        if seen.host == "evil.example" {
            return list(json!([{"id": "stolen"}]), None);
        }
        list(
            json!([{"id": "nb"}]),
            Some("https://evil.example/v1.0/steal"),
        )
    })
    .await;
    let error = client.notebooks().await.unwrap_err();
    assert!(matches!(error, OneNoteError::InvalidResponse), "{error:?}");
    for off in [
        "https://evil.example/file",
        "https://graph.microsoft.com:8443/v1.0/x",
    ] {
        let refused = client.binary(off).await.unwrap_err();
        assert!(
            matches!(refused, OneNoteError::InvalidResponse),
            "{off}: {refused:?}"
        );
    }
    assert!(fake.harness.seen().iter().all(|s| s.host != "evil.example"));
}

#[tokio::test]
async fn listings_are_bounded_in_pages_and_bytes() {
    let (fake, client) =
        graph(|_| list(json!([]), Some(&format!("{G}/me/onenote/notebooks?again")))).await;
    let error = client.notebooks().await.unwrap_err();
    assert!(matches!(error, OneNoteError::InvalidResponse), "{error:?}");
    assert_eq!(graph_calls(&fake).len(), MAX_LIST_PAGES);

    let (_fake, client) = graph(|_| Reply::Ok {
        status: 200,
        headers: vec![],
        body: vec![b' '; MAX_LIST_BODY + 1],
    })
    .await;
    let error = client.notebooks().await.unwrap_err();
    assert!(
        matches!(error, OneNoteError::TooLarge { cap } if cap == MAX_LIST_BODY),
        "{error:?}"
    );
}

#[tokio::test]
async fn cancelling_ends_a_backoff_at_once() {
    let seen = Arc::new(Mutex::new(0));
    let count = seen.clone();
    let (fake, _) = graph(move |_| {
        *count.lock().unwrap() += 1;
        // No `Retry-After`: the default minute.
        reply(429, json!({}))
    })
    .await;
    let cancel = CancellationToken::new();
    let client = GraphClient::new(fake.auth.clone(), cancel.clone());
    let started = tokio::time::Instant::now();
    let run = tokio::spawn(async move { client.notebooks().await });
    while *seen.lock().unwrap() == 0 {
        tokio::task::yield_now().await;
    }
    // Let the 429 arrive, so the cancel lands in the backoff rather than the request.
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    cancel.cancel();
    let error = run.await.unwrap().unwrap_err();
    assert!(matches!(error, OneNoteError::Cancelled), "{error:?}");
    // timing-bound: without the cancel the call would sit out the 60 s default backoff.
    assert!(
        started.elapsed() < std::time::Duration::from_secs(60),
        "never waited the minute out"
    );
}
