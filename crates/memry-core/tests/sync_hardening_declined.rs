//! The manifest check skips the calendar sources Electron declined
//! (`sync::hardening::declined`, #3553 n34), as Electron's
//! `checkManifestIntegrity` does (`manifest-check.ts:184-185,262`), and drops
//! the ones a check listing every row no longer names (`:288`), so an id
//! listed again later is pulled again.
//!
//! Real `HttpClient`, SQLite and apply. The scripted transport panics on an
//! unscripted request, so a script without a `/sync/pull` proves no pull.

use std::collections::BTreeSet;
use std::sync::Arc;

use crate::http_fakes::{FakeTransport, body_json, response};
use crate::sync_hardening_repairs::{envelope, now_ms, pair, scratch_db};

use memry_core::protocol::envelope::{EnvelopeError, RecordEnvelope};
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::storage::Db;
use memry_core::sync::first_sync_store::read_meta;
use memry_core::sync::hardening::declined::{self, META_DECLINED_REFS};
use memry_core::sync::hardening::manifest::ManifestCheck;
use memry_core::sync::hardening::manifest_watermark::{META_MANIFEST_WATERMARK, Watermark};
use memry_core::sync::pull::{PullLoop, RecordCipher};
use serde_json::json;

const MINUTE_MS: i64 = 60_000;

struct Source;

impl RecordCipher for Source {
    fn open(&self, _envelope: &RecordEnvelope) -> Result<Vec<u8>, EnvelopeError> {
        Ok(json!({"title": "Work", "clock": {"peer": 1}})
            .to_string()
            .into_bytes())
    }
}

fn pull_loop(db: &Db, transport: Arc<FakeTransport>) -> PullLoop {
    let http = HttpClient::new(
        transport,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").expect("a valid identity"),
    );
    let declaration = Declaration::declare(&["calendar_source"]).expect("recognised");
    PullLoop::new(Arc::new(http), db.clone(), declaration, Arc::new(Source)).with_hardening()
}

/// One manifest page of calendar sources `(id, serverCursor)`, the last one.
fn listed(items: &[(&str, i64)]) -> String {
    let items: Vec<_> = items
        .iter()
        .map(|(id, cursor)| json!({"type": "calendar_source", "id": id, "serverCursor": cursor}))
        .collect();
    json!({ "items": items }).to_string()
}

/// Electron's `declinedSyncRefs` value, as the import writes it.
fn decline(db: &Db, value: &'static str) {
    db.call_blocking(move |conn| {
        conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)",
            [META_DECLINED_REFS, value],
        )
        .map(drop)
        .map_err(|error| memry_core::api::errors::StorageError::Failed {
            what: error.to_string(),
        })
    })
    .expect("seed the declined refs");
}

fn declined_refs(db: &Db) -> BTreeSet<(String, String)> {
    db.call_blocking(|conn| declined::read(conn)).expect("read")
}

fn held(db: &Db, id: &'static str) -> bool {
    db.call_blocking(move |conn| {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_items WHERE item_id = ?1)",
            [id],
            |row| row.get(0),
        )
        .map_err(|error| memry_core::api::errors::StorageError::Failed {
            what: error.to_string(),
        })
    })
    .expect("read")
}

async fn check(db: &Db, script: Vec<String>, at: i64) -> Arc<FakeTransport> {
    let transport = FakeTransport::new(script.iter().map(|b| response(200, b)).collect());
    ManifestCheck::default()
        .run(&pull_loop(db, transport.clone()), at)
        .await
        .expect("the check")
        .expect("not throttled");
    transport
}

fn pulled(transport: &FakeTransport) -> Vec<serde_json::Value> {
    transport
        .calls_to("/sync/pull")
        .iter()
        .map(|call| body_json(call)["itemIds"].clone())
        .collect()
}

#[tokio::test]
async fn a_declined_calendar_source_is_not_pulled_and_an_accepted_one_is() {
    let db = scratch_db();
    decline(&db, r#"[{"type":"calendar_source","id":"cs-dup"}]"#);
    let at = now_ms();

    let transport = check(
        &db,
        vec![
            listed(&[("cs-dup", 40), ("cs-new", 41)]),
            json!({ "items": [envelope("cs-new", "calendar_source")] }).to_string(),
        ],
        at,
    )
    .await;

    assert_eq!(pulled(&transport), vec![json!(["cs-new"])]);
    assert!(held(&db, "cs-new"));
    assert!(!held(&db, "cs-dup"));
    let watermark: Watermark = db
        .call_blocking(|conn| read_meta(conn, META_MANIFEST_WATERMARK))
        .expect("read")
        .map(|value| serde_json::from_str(&value).expect("readable"))
        .expect("a skipped declined row does not hold the watermark back");
    assert_eq!(watermark.cursor, 41);
    assert_eq!(
        declined_refs(&db),
        BTreeSet::from([pair("calendar_source", "cs-dup")]),
        "still listed, still declined"
    );

    // A listing from the watermark names only rows written since: it proves
    // nothing about the declined row, which stays declined.
    check(&db, vec![listed(&[])], at + MINUTE_MS).await;
    assert_eq!(
        declined_refs(&db),
        BTreeSet::from([pair("calendar_source", "cs-dup")])
    );
}

#[tokio::test]
async fn a_declined_source_the_server_stops_listing_is_pulled_when_listed_again() {
    let db = scratch_db();
    decline(
        &db,
        r#"[{"type":"calendar_source","id":"cs-dup"},{"type":"calendar_source"},7]"#,
    );
    let at = now_ms();

    let transport = check(&db, vec![listed(&[])], at).await;
    assert!(pulled(&transport).is_empty());
    assert!(declined_refs(&db).is_empty(), "no longer listed: dropped");

    let transport = check(
        &db,
        vec![
            listed(&[("cs-dup", 50)]),
            json!({ "items": [envelope("cs-dup", "calendar_source")] }).to_string(),
        ],
        at + 31 * MINUTE_MS,
    )
    .await;

    assert_eq!(pulled(&transport), vec![json!(["cs-dup"])]);
    assert!(held(&db, "cs-dup"));
}

/// A manifest page of calendar sources that names the next page's cursor.
fn page(items: &[(&str, i64)], next: i64) -> String {
    let mut body: serde_json::Value = serde_json::from_str(&listed(items)).expect("json");
    body["nextCursor"] = json!(next);
    body.to_string()
}

#[tokio::test]
async fn only_a_listing_read_to_its_end_drops_a_declined_source() {
    let db = scratch_db();
    decline(
        &db,
        r#"[{"type":"calendar_source","id":"cs-dup"},{"type":"calendar_source","id":"cs-gone"}]"#,
    );
    let both = BTreeSet::from([
        pair("calendar_source", "cs-dup"),
        pair("calendar_source", "cs-gone"),
    ]);
    let at = now_ms();

    // The cursor stalls on the second page: the pages past it, where both
    // declined sources may be listed, were never read.
    let transport = check(&db, vec![page(&[], 5), page(&[], 5)], at).await;
    assert!(pulled(&transport).is_empty());
    assert_eq!(declined_refs(&db), both, "a partial listing drops nothing");

    // Read to its end, the listing names cs-dup and not cs-gone: cs-dup stays
    // declined and is not pulled, cs-gone is dropped.
    let transport = check(
        &db,
        vec![page(&[("cs-dup", 7)], 7), listed(&[])],
        at + 31 * MINUTE_MS,
    )
    .await;
    assert!(
        pulled(&transport).is_empty(),
        "a declined source is never pulled"
    );
    assert!(!held(&db, "cs-dup"));
    assert_eq!(
        declined_refs(&db),
        BTreeSet::from([pair("calendar_source", "cs-dup")])
    );
}
