//! Chapter 08 §8.10 bounds the tail by the kinds the request declares.
//! FirstSync reads record refs, then closes bodies per document. The three
//! combined-tail vectors belong to the TS protocol model, not this request.

use std::sync::{Arc, OnceLock};

use crate::body_pack_server::{
    BodyPack, NOW_MS, PackItem, Routes, Server, ServerDoc, cursor_of, first_sync, holds_exactly,
    is_owed, pack_bytes, update_items,
};
use crate::http_fakes::{bytes_response, response};
use crate::support::{scratch_dir, str_field, vector_file};
use memry_core::api::errors::TransportError;
use memry_core::protocol::envelope::{EnvelopeError, RecordEnvelope};
use memry_core::protocol::http::{ClientIdentity, HttpClient, SYNC_TYPES_HEADER};
use memry_core::protocol::types::Declaration;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::open_data;
use memry_core::sync::body_pull::{BodyPull, CrdtCipher, PackedUpdate};
use memry_core::sync::first_sync::FirstSync;
use memry_core::sync::note_body_feed::covers_through;
use memry_core::sync::pack_bootstrap::PackBootstrap;
use memry_core::sync::pull::{PullLoop, RecordCipher};
use memry_core::sync::store::{RECORD_CURSOR_SCOPE, read_cursor};
use serde_json::{Value as Json, json};

struct NoPayloads;

impl RecordCipher for NoPayloads {
    fn open(&self, _: &RecordEnvelope) -> Result<Vec<u8>, EnvelopeError> {
        panic!("the only record entry has no metadata")
    }
}

impl CrdtCipher for NoPayloads {
    fn open(&self, _: &PackedUpdate<'_>) -> Result<Vec<u8>, EnvelopeError> {
        panic!("record coverage cases have no body entries")
    }
}

struct RecordListing {
    page: Json,
    downloads: Vec<Option<Vec<u8>>>,
    first_feed: OnceLock<HttpRequest>,
}

impl RecordListing {
    fn new(case: &Json) -> Self {
        let mut packs = case["packs"].as_array().expect("packs").clone();
        let keys = case["unusableRecordSortKeys"].as_array().unwrap();
        if !keys.is_empty() {
            assert_eq!(packs.len(), 1, "unusable entries need an unambiguous pack");
        }
        // The vector supplies sort keys, not a precomputed cursor penalty.
        // Absent metadata makes the production reader reject these entries.
        let entries: Vec<PackItem> = keys
            .iter()
            .map(|key| {
                let key = key.as_i64().expect("sortKey");
                (
                    0,
                    format!("note:n{key}"),
                    format!("u/n{key}"),
                    key,
                    None,
                    b"{}".to_vec(),
                )
            })
            .collect();
        let mut downloads = Vec::new();
        for (i, pack) in packs.iter_mut().enumerate() {
            assert_eq!(pack["itemKind"], "record");
            let usable = pack.as_object_mut().unwrap().remove("usable").unwrap();
            pack["id"] = json!(format!("p{i}"));
            pack["url"] = json!(format!("https://r2.example/{i}"));
            pack["expiresAt"] = json!(4_000_000_000_i64);
            pack["maxCursor"] = pack["coverThrough"].clone();
            pack["itemCount"] = json!(entries.len());
            downloads.push(usable.as_bool().unwrap().then(|| pack_bytes(&entries)));
        }
        let mut page = json!({"packs": packs, "serverTime": 1});
        if !case["coverage"].is_null() {
            page["coverage"] = case["coverage"].clone();
        }
        Self {
            page,
            downloads,
            first_feed: OnceLock::new(),
        }
    }
}

#[async_trait::async_trait]
impl Transport for RecordListing {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let url = &request.url;
        if url.contains("/sync/packs?") {
            return response(200, &self.page.to_string());
        }
        if let Some(index) = url.strip_prefix("https://r2.example/") {
            return match &self.downloads[index.parse::<usize>().unwrap()] {
                Some(bytes) => bytes_response(bytes.clone()),
                None => response(404, "{}"),
            };
        }
        if url.contains("/sync/changes?") {
            let _ = self.first_feed.set(request);
            return response(
                200,
                r#"{"items":[],"deleted":[],"hasMore":false,"nextCursor":500}"#,
            );
        }
        if url.contains("/sync/manifest") {
            return response(200, r#"{"items":[],"serverTime":1}"#);
        }
        panic!("unexpected route {url}")
    }

    fn open_socket(
        &self,
        _: SocketRequest,
        _: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        panic!("first sync uses HTTP")
    }
}

#[tokio::test]
async fn record_bootstrap_tails_without_declaring_note_body() {
    let vectors = vector_file("pack-container");
    let mut checked = 0;
    for case in vectors["coverageCases"].as_array().expect("coverageCases") {
        if case["noteBody"].as_bool().expect("noteBody") {
            continue;
        }
        let scenario = str_field(case, "scenario");
        let server = Arc::new(RecordListing::new(case));
        let http = Arc::new(HttpClient::new(
            server.clone(),
            "https://sync.example",
            ClientIdentity::new("ios", "1.2.3").unwrap(),
        ));
        let dir = scratch_dir("pack-coverage");
        let db = open_data(&dir.path().join("data.db")).unwrap();
        let pull = Arc::new(PullLoop::new(
            http.clone(),
            db.clone(),
            Declaration::subscribed(),
            Arc::new(NoPayloads),
        ));
        let bodies = Arc::new(BodyPull::new(
            http.clone(),
            db.clone(),
            Declaration::subscribed(),
            Arc::new(NoPayloads),
        ));
        let packs = PackBootstrap::new(http, db.clone(), bodies.clone())
            .with_spill_dir(dir.path().join("spill"));
        let report = FirstSync::new(pull, bodies, db)
            .with_packs(Arc::new(packs))
            .run(NOW_MS)
            .await
            .unwrap();
        assert_eq!(
            report.record_packs.packs_applied,
            server.downloads.iter().flatten().count(),
            "{scenario}"
        );
        assert_eq!(
            report.record_packs.entries_unusable,
            case["unusableRecordSortKeys"].as_array().unwrap().len(),
            "{scenario}"
        );
        let request = server.first_feed.get().expect("first /sync/changes");
        let types = &request.headers[SYNC_TYPES_HEADER];
        assert!(types.split(',').any(|t| t == "note"), "{scenario}: {types}");
        assert!(
            !types.split(',').any(|t| t == "note_body"),
            "{scenario}: {types}"
        );
        let cursor: i64 = request
            .url
            .split_once('?')
            .unwrap()
            .1
            .split('&')
            .find_map(|part| part.strip_prefix("cursor="))
            .map_or(0, |value| value.parse().expect("numeric cursor"));
        assert_eq!(
            cursor,
            case["tailFrom"].as_i64().expect("tailFrom"),
            "{scenario}"
        );
        checked += 1;
    }
    assert_eq!(checked, 7, "record-only coverage cases");
}

// A persisted record cursor and partial body log must not authorize a
// coversThrough claim while a first sync still owes its closing body pass.
#[tokio::test]
async fn interrupted_bootstrap_only_claims_the_record_checkpoint_after_resume() {
    const ID: &str = "gapdoc000001";
    let doc = ServerDoc::new(ID, 4);
    let mut entries = update_items(&[&doc]);
    entries.truncate(2);
    let mut server = Server::new(vec![doc], vec![BodyPack::new("updates", entries)]);
    server.records = true;
    server.hang = Some("/sync/crdt/updates/batch".to_owned());
    let routes = Routes::new(server);
    let dir = scratch_dir("pack-checkpoint");
    let path = dir.path().join("data.db");
    {
        let db = open_data(&path).unwrap();
        let run = first_sync(&db, &routes, dir.path());
        tokio::select! {
            result = run.run(NOW_MS) => panic!("expected the outstanding body pull, got {result:?}"),
            () = routes.hung.notified() => {}
        }
    }

    let db = open_data(&path).unwrap();
    let resumed = first_sync(&db, &routes, dir.path());
    assert!(!resumed.is_complete().await.unwrap());
    assert_eq!(
        db.call_blocking(|conn| read_cursor(conn, RECORD_CURSOR_SCOPE))
            .unwrap()
            .as_deref(),
        Some("1")
    );
    assert_eq!(cursor_of(&db, ID), Some(2));
    assert!(is_owed(&db, ID));
    assert_eq!(
        db.call_blocking(|conn| covers_through(conn, ID)).unwrap(),
        None
    );

    routes.server.lock().unwrap().hang = None;
    resumed.run(NOW_MS).await.unwrap();
    assert!(resumed.is_complete().await.unwrap());
    assert_eq!(cursor_of(&db, ID), Some(4));
    holds_exactly(&db, routes.server.lock().unwrap().doc(ID), 4);
    assert!(!is_owed(&db, ID));
    assert_eq!(
        db.call_blocking(|conn| covers_through(conn, ID)).unwrap(),
        Some(1)
    );
}
