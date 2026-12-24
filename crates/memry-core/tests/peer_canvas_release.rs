//! #6721 / #6872: a canvas deleted on a peer (iOS frees nothing) has its holds
//! released and this device's own uploads dereferenced once the 30-day grace
//! period has passed.
//!
//! Deletes and revives travel through the real `sync::apply` + `domain::canvas`
//! paths over a real `data.db`. Only HTTP responses are scripted.

#[allow(unused_imports)]
use crate::http_fakes;
#[allow(unused_imports)]
use crate::support;

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use http_fakes::{RecordingSleeper, body_json, error_response, response};
use memry_core::api::errors::{StorageError, TransportError};
use memry_core::crypto::sodium;
use memry_core::domain::canvas::{self, NewCanvas};
use memry_core::protocol::attachment_manifest::{
    self, AttachmentChunkRef, AttachmentManifest, EncryptedAttachmentManifest,
};
use memry_core::protocol::attachments::{AttachmentError, SignerResolver};
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::Db;
use memry_core::storage::repositories::sync_items::{ApplyOutcome, InboundRecord};
use memry_core::sync::apply::{apply_inbound, apply_pulled_delete};
use memry_core::sync::attachments::holds::canvas_asset_holder_id;
use memry_core::sync::attachments::plan::RELEASE_GRACE_MS;
use memry_core::sync::attachments::release::{CanvasAsset, CanvasAssets, CanvasKept, release_due};
use memry_core::sync::attachments::server::AttachmentServer;
use memry_core::sync::attachments::store::releases::{self, DeletedItem, ItemType, RecordedIds};
use memry_core::sync::clock::VectorClock;
use memry_core::sync::delete_keep::VaultFiles;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use support::scratch_data_db;

const VAULT: &str = "vault-1";
const OWN_DEVICE: &str = "device-d1";
const PEER_DEVICE: &str = "device-ios";
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const NOW: i64 = 1_800_000_000_000;

fn failed(error: impl ToString) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

fn with<T: Send + 'static>(
    db: &Db,
    f: impl FnOnce(&Connection) -> Result<T, StorageError> + Send + 'static,
) -> T {
    db.call_blocking(|conn| f(conn)).unwrap()
}

/// Real SQLite `CanvasAssets` over `canvases` and `canvas_assets`, keeping
/// `memry-core` tests independent of desktop file I/O while testing the real
/// table queries and liveness checks.
struct DbCanvasAssets;

impl CanvasAssets for DbCanvasAssets {
    fn is_live(&self, conn: &Connection, canvas_id: &str) -> Result<bool, StorageError> {
        conn.query_row(
            "SELECT 1 FROM canvases WHERE id = ?1 AND deleted_at IS NULL",
            params![canvas_id],
            |_| Ok(()),
        )
        .optional()
        .map(|row| row.is_some())
        .map_err(failed)
    }

    fn assets(&self, conn: &Connection, canvas_id: &str) -> Result<Vec<CanvasAsset>, StorageError> {
        let mut stmt = conn
            .prepare(
                "SELECT content_hash, attachment_id, chunk_hashes
                 FROM canvas_assets WHERE canvas_id = ?1 ORDER BY rowid",
            )
            .map_err(failed)?;
        stmt.query_map(params![canvas_id], |row| {
            let chunks: String = row.get(2)?;
            Ok(CanvasAsset {
                content_hash: row.get(0)?,
                attachment_id: row.get(1)?,
                chunk_hashes: serde_json::from_str(&chunks).unwrap_or_default(),
            })
        })
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
    }

    fn kept(&self, conn: &Connection, grace_start_ms: i64) -> Result<CanvasKept, StorageError> {
        let mut kept = CanvasKept::default();
        let mut stmt = conn
            .prepare(
                "SELECT a.content_hash, a.attachment_id
                 FROM canvas_assets a
                 JOIN canvases c ON c.id = a.canvas_id
                 WHERE c.deleted_at IS NULL OR c.deleted_at > ?1",
            )
            .map_err(failed)?;
        let rows = stmt
            .query_map(params![grace_start_ms], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(failed)?;
        for (hash, att_id) in rows {
            kept.content_hashes.insert(hash);
            kept.attachment_ids.insert(att_id);
        }
        Ok(kept)
    }

    fn settle(
        &self,
        conn: &Connection,
        canvas_id: &str,
        _freed: &[CanvasAsset],
    ) -> Result<(), StorageError> {
        conn.execute(
            "DELETE FROM canvas_assets WHERE canvas_id = ?1",
            params![canvas_id],
        )
        .map_err(failed)?;
        Ok(())
    }
}

struct KnownSigners {
    keys: HashMap<String, Vec<u8>>,
}

impl SignerResolver for KnownSigners {
    fn public_key(&self, device_id: &str) -> Option<Vec<u8>> {
        self.keys.get(device_id).cloned()
    }
}

type Hook = Arc<dyn Fn(&HttpRequest) + Send + Sync>;

/// Scripted attachment server that serves real signed manifests, answers hold
/// release / dereference calls, and runs optional hooks mid-flight (for revive
/// races).
struct ManifestTransport {
    manifests: Mutex<HashMap<String, Value>>,
    fail_manifests: Mutex<bool>,
    calls: Mutex<Vec<HttpRequest>>,
    on_release_holds: Mutex<Option<Hook>>,
    on_dereference: Mutex<Option<Hook>>,
}

impl ManifestTransport {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            manifests: Mutex::default(),
            fail_manifests: Mutex::new(false),
            calls: Mutex::default(),
            on_release_holds: Mutex::default(),
            on_dereference: Mutex::default(),
        })
    }

    fn calls(&self) -> Vec<HttpRequest> {
        self.calls.lock().unwrap().clone()
    }

    fn dereferenced_batches(&self) -> Vec<Vec<String>> {
        self.calls()
            .into_iter()
            .filter(|c| c.url.ends_with("/dereference"))
            .map(|c| {
                body_json(&c)["chunkHashes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_str().unwrap().to_owned())
                    .collect()
            })
            .collect()
    }

    fn released_holder_batches(&self) -> Vec<Vec<String>> {
        self.calls()
            .into_iter()
            .filter(|c| c.url.ends_with("/holds/release"))
            .map(|c| {
                body_json(&c)["holderIds"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_str().unwrap().to_owned())
                    .collect()
            })
            .collect()
    }
}

#[async_trait::async_trait]
impl Transport for ManifestTransport {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        self.calls.lock().unwrap().push(request.clone());
        if request.url.ends_with("/holds/release") {
            let hook = self.on_release_holds.lock().unwrap().clone();
            if let Some(hook) = hook {
                hook(&request);
            }
            return response(200, "{}");
        }
        if request.url.ends_with("/dereference") {
            let hook = self.on_dereference.lock().unwrap().clone();
            if let Some(hook) = hook {
                hook(&request);
            }
            return response(200, "{}");
        }
        if let Some(rest) = request
            .url
            .strip_prefix("https://sync.example/sync/attachments/")
            && let Some(id) = rest.strip_suffix("/manifest")
        {
            if *self.fail_manifests.lock().unwrap() {
                return error_response(503, "UNAVAILABLE", "offline");
            }
            let manifest = self.manifests.lock().unwrap().get(id).cloned();
            return match manifest {
                Some(body) => response(200, &body.to_string()),
                None => error_response(404, "ATTACHMENT_NOT_FOUND", "not found"),
            };
        }
        panic!("unexpected request to {}", request.url);
    }

    fn open_socket(
        &self,
        _: SocketRequest,
        _: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        Err(TransportError::Failed {
            what: "no sockets".into(),
        })
    }
}

struct TestServer {
    transport: Arc<ManifestTransport>,
    http: HttpClient,
    vault_key: [u8; 32],
    own_secret: Vec<u8>,
    own_device_id: String,
    signers: KnownSigners,
}

impl TestServer {
    fn new(own_device_id: &str) -> Self {
        let (own_pub, own_sec) = sodium::sign_seed_keypair(&[11u8; 32]).unwrap();
        let mut keys = HashMap::new();
        // Only own_device_id is known; any other signer simulates a removed device.
        keys.insert(own_device_id.to_owned(), own_pub.to_vec());
        let transport = ManifestTransport::new();
        let http = HttpClient::new(
            transport.clone(),
            "https://sync.example",
            ClientIdentity::new("desktop", "1.2.3").unwrap(),
        )
        .with_sleeper(RecordingSleeper::new());
        Self {
            transport,
            http,
            vault_key: [7u8; 32],
            own_secret: own_sec.to_vec(),
            own_device_id: own_device_id.to_owned(),
            signers: KnownSigners { keys },
        }
    }

    fn view(&self) -> AttachmentServer<'_> {
        AttachmentServer {
            http: &self.http,
            vault_id: VAULT,
            vault_key: &self.vault_key,
            own_device_id: &self.own_device_id,
            signers: &self.signers,
        }
    }

    fn put_manifest(&self, route_id: &str, manifest_id: &str, signer_device_id: &str, chunk: &str) {
        let signing_key = if signer_device_id == self.own_device_id {
            self.own_secret.clone()
        } else {
            let (_, foreign_sec) = sodium::sign_seed_keypair(&[22u8; 32]).unwrap();
            foreign_sec.to_vec()
        };
        let manifest = AttachmentManifest {
            id: manifest_id.to_owned(),
            filename: format!("{manifest_id}.png"),
            mime_type: "image/png".to_owned(),
            size: 16,
            checksum: "0".repeat(64),
            chunks: vec![AttachmentChunkRef {
                index: 0,
                hash: "1".repeat(64),
                encrypted_hash: chunk.to_owned(),
                size: 16,
            }],
            chunk_size: 8 * 1024 * 1024,
            created_at: NOW,
        };
        let env: EncryptedAttachmentManifest = attachment_manifest::encrypt(
            &manifest,
            &[3u8; 32],
            &self.vault_key,
            &[4u8; 24],
            &[5u8; 24],
            &signing_key,
            signer_device_id,
        )
        .unwrap();
        let wire = json!({
            "encryptedManifest": env.encrypted_manifest,
            "manifestNonce": env.manifest_nonce,
            "encryptedFileKey": env.encrypted_file_key,
            "keyNonce": env.key_nonce,
            "manifestSignature": env.manifest_signature,
            "signerDeviceId": env.signer_device_id,
        });
        self.transport
            .manifests
            .lock()
            .unwrap()
            .insert(route_id.to_owned(), wire);
    }
}

fn create_canvas_with_assets(db: &Db, assets: &[(&str, &str, &str)]) -> String {
    let owned: Vec<(String, String, String)> = assets
        .iter()
        .map(|(h, a, c)| ((*h).to_owned(), (*a).to_owned(), (*c).to_owned()))
        .collect();
    with(db, move |conn| {
        let saved = canvas::create(
            conn,
            &NewCanvas {
                title: Some("Board"),
                ..NewCanvas::default()
            },
            VAULT,
            OWN_DEVICE,
            NOW,
        )?;
        for (i, (hash, att_id, chunk)) in owned.into_iter().enumerate() {
            let chunks = serde_json::to_string(&[chunk]).unwrap();
            conn.execute(
                "INSERT INTO canvas_assets (
                     vault_id, canvas_id, content_hash, attachment_id, file_id,
                     filename, mime_type, size_bytes, chunk_hashes, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'image/png', 16, ?7, ?8)",
                params![
                    VAULT,
                    saved.canvas.id,
                    hash,
                    att_id,
                    format!("file-{i}"),
                    format!("{hash}.png"),
                    chunks,
                    NOW
                ],
            )
            .map_err(failed)?;
        }
        Ok(saved.canvas.id)
    })
}

fn peer_delete_canvas(db: &Db, canvas_id: &str, clock: VectorClock, at: i64) {
    let id = canvas_id.to_owned();
    with(db, move |conn| {
        apply_pulled_delete(
            conn,
            canvas::ITEM_TYPE,
            &id,
            at,
            &clock,
            at,
            OWN_DEVICE,
            VaultFiles {
                root: PathBuf::new(),
                own_writes: None,
            },
        )
    });
}

fn peer_revive_canvas(
    db: &Db,
    canvas_id: &str,
    clock: BTreeMap<&str, u64>,
    sidecar: Value,
    at: i64,
) -> ApplyOutcome {
    let id = canvas_id.to_owned();
    let scene = json!({ "elements": [], "files": {}, "memryAssets": sidecar }).to_string();
    let payload = json!({
        "id": id,
        "vaultId": VAULT,
        "title": "Board",
        "scene": scene,
        "clock": clock,
    })
    .to_string();
    let record = InboundRecord {
        item_type: canvas::ITEM_TYPE.to_owned(),
        item_id: id,
        payload_json: payload,
        server_cursor: Some(10),
        signer_device_id: Some(PEER_DEVICE.to_owned()),
        updated_at: at,
        deleted_at: None,
    };
    with(db, move |conn| apply_inbound(conn, &record, at))
}

fn release_rows(db: &Db) -> Vec<DeletedItem> {
    with(db, |conn| releases::due(conn, i64::MAX))
}

fn asset_count(db: &Db, canvas_id: &str) -> i64 {
    let id = canvas_id.to_owned();
    with(db, move |conn| {
        conn.query_row(
            "SELECT COUNT(*) FROM canvas_assets WHERE canvas_id = ?1",
            params![id],
            |row| row.get(0),
        )
        .map_err(failed)
    })
}

fn descriptor(hash: &str, att_id: &str, chunk: &str) -> Value {
    json!({
        "fileId": "file-0",
        "attachmentId": att_id,
        "contentHash": hash,
        "chunkHashes": [chunk],
        "mimeType": "image/png",
        "sizeBytes": 16,
        "filename": format!("{hash}.png"),
    })
}

#[tokio::test]
async fn uploaded_here_checks_signer_verifies_own_and_handles_missing_and_wrong_manifest() {
    let server = TestServer::new(OWN_DEVICE);
    server.put_manifest("att-own", "att-own", OWN_DEVICE, "chunk-own");
    server.put_manifest("att-peer", "att-peer", "removed-device", "chunk-peer");
    server.put_manifest("att-swapped", "att-own", OWN_DEVICE, "chunk-own");

    assert!(server.view().uploaded_here("att-own").await.unwrap());
    // Foreign signer whose key is NOT in SignerResolver returns Ok(false) without failing.
    assert!(!server.view().uploaded_here("att-peer").await.unwrap());
    // Attachment the server no longer has (404) returns Ok(false).
    assert!(!server.view().uploaded_here("att-gone").await.unwrap());
    // Own-signed manifest naming a different attachment is refused, not treated as own.
    let wrong = server.view().uploaded_here("att-swapped").await;
    assert!(
        matches!(wrong, Err(AttachmentError::WrongManifest { .. })),
        "{wrong:?}"
    );
    // Transient server error propagates so release defers.
    *server.transport.fail_manifests.lock().unwrap() = true;
    assert!(server.view().uploaded_here("att-own").await.is_err());
}

#[tokio::test]
async fn peer_deleted_canvas_frees_holds_and_own_uploads_after_grace_period() {
    let db = scratch_data_db("peer-canvas-own");
    let server = TestServer::new(OWN_DEVICE);
    server.put_manifest("att-1", "att-1", OWN_DEVICE, "chunk-1");
    let canvas_id = create_canvas_with_assets(&db, &[("hash-1", "att-1", "chunk-1")]);

    peer_delete_canvas(
        &db,
        &canvas_id,
        VectorClock::from([(OWN_DEVICE.to_owned(), 1), (PEER_DEVICE.to_owned(), 1)]),
        NOW,
    );
    assert_eq!(
        release_rows(&db),
        vec![DeletedItem {
            item_type: Ok(ItemType::PeerCanvas),
            item_id: canvas_id.clone(),
            deleted_at: NOW,
            attachment_ids: RecordedIds::None,
        }]
    );

    // Day 29: still in grace period.
    let early = release_due(
        &db,
        server.view(),
        Some(Arc::new(DbCanvasAssets)),
        NOW + 29 * DAY_MS,
    )
    .await
    .unwrap();
    assert_eq!(early.settled, 0);
    assert!(server.transport.calls().is_empty());

    // Day 31: holds released and own upload dereferenced.
    let report = release_due(
        &db,
        server.view(),
        Some(Arc::new(DbCanvasAssets)),
        NOW + 31 * DAY_MS,
    )
    .await
    .unwrap();
    assert_eq!(report.settled, 1, "{report:?}");
    let expected_holder = canvas_asset_holder_id(&server.vault_key, &canvas_id, "hash-1").unwrap();
    assert_eq!(
        server.transport.released_holder_batches(),
        vec![vec![expected_holder]]
    );
    assert_eq!(
        server.transport.dereferenced_batches(),
        vec![vec!["chunk-1".to_owned()]]
    );
    assert_eq!(asset_count(&db, &canvas_id), 0);
    assert!(release_rows(&db).is_empty());
}

#[tokio::test]
async fn peer_deleted_canvas_skips_removed_foreign_signer_and_missing_manifest() {
    let db = scratch_data_db("peer-canvas-mixed");
    let server = TestServer::new(OWN_DEVICE);
    server.put_manifest("att-mine", "att-mine", OWN_DEVICE, "chunk-mine");
    server.put_manifest("att-removed", "att-removed", "removed-laptop", "chunk-rem");
    // att-gone has no manifest on server (404).
    let canvas_id = create_canvas_with_assets(
        &db,
        &[
            ("hash-mine", "att-mine", "chunk-mine"),
            ("hash-removed", "att-removed", "chunk-rem"),
            ("hash-gone", "att-gone", "chunk-gone"),
        ],
    );

    peer_delete_canvas(
        &db,
        &canvas_id,
        VectorClock::from([(OWN_DEVICE.to_owned(), 1), (PEER_DEVICE.to_owned(), 1)]),
        NOW,
    );

    let report = release_due(
        &db,
        server.view(),
        Some(Arc::new(DbCanvasAssets)),
        NOW + RELEASE_GRACE_MS,
    )
    .await
    .unwrap();
    assert_eq!(report.settled, 1, "{report:?}");
    assert_eq!(
        server.transport.released_holder_batches()[0].len(),
        3,
        "all three holds are released"
    );
    assert_eq!(
        server.transport.dereferenced_batches(),
        vec![vec!["chunk-mine".to_owned()]],
        "only this device's own upload is dereferenced"
    );
    assert_eq!(asset_count(&db, &canvas_id), 0);
    assert!(release_rows(&db).is_empty());
}

#[tokio::test]
async fn peer_revive_cancels_release_and_does_not_shorten_a_later_local_delete() {
    let db = scratch_data_db("peer-canvas-revive");
    let server = TestServer::new(OWN_DEVICE);
    server.put_manifest("att-1", "att-1", OWN_DEVICE, "chunk-1");
    let canvas_id = create_canvas_with_assets(&db, &[("hash-1", "att-1", "chunk-1")]);

    peer_delete_canvas(
        &db,
        &canvas_id,
        VectorClock::from([(OWN_DEVICE.to_owned(), 1), (PEER_DEVICE.to_owned(), 1)]),
        NOW,
    );
    assert_eq!(release_rows(&db).len(), 1);

    // Peer revives the canvas on day 10 -> peer-canvas release is cancelled.
    let outcome = peer_revive_canvas(
        &db,
        &canvas_id,
        BTreeMap::from([(OWN_DEVICE, 1), (PEER_DEVICE, 2)]),
        json!([descriptor("hash-1", "att-1", "chunk-1")]),
        NOW + 10 * DAY_MS,
    );
    assert_eq!(outcome, ApplyOutcome::Applied);
    assert!(release_rows(&db).is_empty());

    // Local delete on day 20 gets its own full 30-day grace period.
    let id = canvas_id.clone();
    with(&db, move |conn| {
        assert!(canvas::delete(conn, &id, OWN_DEVICE, NOW + 20 * DAY_MS)?);
        Ok(())
    });
    let day_31 = release_due(
        &db,
        server.view(),
        Some(Arc::new(DbCanvasAssets)),
        NOW + 31 * DAY_MS,
    )
    .await
    .unwrap();
    assert_eq!(day_31.settled, 0);
    assert!(server.transport.calls().is_empty());
    assert_eq!(asset_count(&db, &canvas_id), 1);
}

#[tokio::test]
async fn restored_board_under_new_id_keeps_its_image_when_old_peer_delete_expires() {
    let db = scratch_data_db("peer-canvas-restored-new-id");
    let server = TestServer::new(OWN_DEVICE);
    server.put_manifest("att-1", "att-1", OWN_DEVICE, "chunk-1");
    let old_id = create_canvas_with_assets(&db, &[("hash-1", "att-1", "chunk-1")]);

    peer_delete_canvas(
        &db,
        &old_id,
        VectorClock::from([(OWN_DEVICE.to_owned(), 1), (PEER_DEVICE.to_owned(), 1)]),
        NOW,
    );
    // Board restored under a new id carries the image sidecar.
    let outcome = peer_revive_canvas(
        &db,
        "restored-board",
        BTreeMap::from([("mac", 1)]),
        json!([descriptor("hash-1", "att-1", "chunk-1")]),
        NOW + 5 * DAY_MS,
    );
    assert_eq!(outcome, ApplyOutcome::Applied);

    let report = release_due(
        &db,
        server.view(),
        Some(Arc::new(DbCanvasAssets)),
        NOW + 31 * DAY_MS,
    )
    .await
    .unwrap();
    assert_eq!(report.settled, 1, "{report:?}");
    let expected_holder = canvas_asset_holder_id(&server.vault_key, &old_id, "hash-1").unwrap();
    assert_eq!(
        server.transport.released_holder_batches(),
        vec![vec![expected_holder]]
    );
    assert!(
        server.transport.dereferenced_batches().is_empty(),
        "restored canvas keeps the chunks"
    );
    assert_eq!(asset_count(&db, "restored-board"), 1);
}

#[tokio::test]
async fn peer_revive_mid_release_skips_dereference_and_keeps_rows() {
    let db = scratch_data_db("peer-canvas-revive-mid-release");
    let server = TestServer::new(OWN_DEVICE);
    server.put_manifest("att-1", "att-1", OWN_DEVICE, "chunk-1");
    let canvas_id = create_canvas_with_assets(&db, &[("hash-1", "att-1", "chunk-1")]);

    peer_delete_canvas(
        &db,
        &canvas_id,
        VectorClock::from([(OWN_DEVICE.to_owned(), 1), (PEER_DEVICE.to_owned(), 1)]),
        NOW,
    );

    // Revive arrives during the hold-release HTTP call.
    let db_hook = db.clone();
    let id_hook = canvas_id.clone();
    *server.transport.on_release_holds.lock().unwrap() = Some(Arc::new(move |_| {
        assert_eq!(
            peer_revive_canvas(
                &db_hook,
                &id_hook,
                BTreeMap::from([(OWN_DEVICE, 1), (PEER_DEVICE, 2)]),
                json!([descriptor("hash-1", "att-1", "chunk-1")]),
                NOW + 31 * DAY_MS,
            ),
            ApplyOutcome::Applied
        );
    }));

    let report = release_due(
        &db,
        server.view(),
        Some(Arc::new(DbCanvasAssets)),
        NOW + 31 * DAY_MS,
    )
    .await
    .unwrap();
    assert_eq!(report.settled, 1, "{report:?}");
    assert!(
        server.transport.dereferenced_batches().is_empty(),
        "liveness re-check prevented dereference"
    );
    assert_eq!(asset_count(&db, &canvas_id), 1);
    assert!(release_rows(&db).is_empty());
}

#[tokio::test]
async fn peer_revive_during_dereference_keeps_asset_rows() {
    let db = scratch_data_db("peer-canvas-revive-mid-deref");
    let server = TestServer::new(OWN_DEVICE);
    server.put_manifest("att-1", "att-1", OWN_DEVICE, "chunk-1");
    let canvas_id = create_canvas_with_assets(&db, &[("hash-1", "att-1", "chunk-1")]);

    peer_delete_canvas(
        &db,
        &canvas_id,
        VectorClock::from([(OWN_DEVICE.to_owned(), 1), (PEER_DEVICE.to_owned(), 1)]),
        NOW,
    );

    // Revive arrives while the dereference request is in flight.
    let db_hook = db.clone();
    let id_hook = canvas_id.clone();
    *server.transport.on_dereference.lock().unwrap() = Some(Arc::new(move |_| {
        assert_eq!(
            peer_revive_canvas(
                &db_hook,
                &id_hook,
                BTreeMap::from([(OWN_DEVICE, 1), (PEER_DEVICE, 2)]),
                json!([descriptor("hash-1", "att-1", "chunk-1")]),
                NOW + 31 * DAY_MS,
            ),
            ApplyOutcome::Applied
        );
    }));

    let report = release_due(
        &db,
        server.view(),
        Some(Arc::new(DbCanvasAssets)),
        NOW + 31 * DAY_MS,
    )
    .await
    .unwrap();
    assert_eq!(report.settled, 1, "{report:?}");
    assert_eq!(
        server.transport.dereferenced_batches(),
        vec![vec!["chunk-1".to_owned()]]
    );
    assert_eq!(
        asset_count(&db, &canvas_id),
        1,
        "revived canvas keeps its asset rows"
    );
}

#[tokio::test]
async fn empty_canvas_records_nothing_duplicate_keeps_timestamp_and_offline_retries() {
    let db = scratch_data_db("peer-canvas-edge");
    let server = TestServer::new(OWN_DEVICE);
    server.put_manifest("att-1", "att-1", OWN_DEVICE, "chunk-1");

    // Empty canvas records nothing.
    let empty_id = create_canvas_with_assets(&db, &[]);
    peer_delete_canvas(
        &db,
        &empty_id,
        VectorClock::from([(OWN_DEVICE.to_owned(), 1), (PEER_DEVICE.to_owned(), 1)]),
        NOW,
    );
    assert!(release_rows(&db).is_empty());

    // Duplicate peer delete keeps original deleted_at.
    let canvas_id = create_canvas_with_assets(&db, &[("hash-1", "att-1", "chunk-1")]);
    let clock = VectorClock::from([(OWN_DEVICE.to_owned(), 1), (PEER_DEVICE.to_owned(), 1)]);
    peer_delete_canvas(&db, &canvas_id, clock.clone(), NOW);
    let recorded = release_rows(&db);
    assert_eq!(recorded.len(), 1);
    peer_delete_canvas(&db, &canvas_id, clock, NOW + DAY_MS);
    assert_eq!(
        release_rows(&db),
        recorded,
        "duplicate delete does not bump deleted_at"
    );

    // Ownership lookup fails (503) -> deferred and record kept.
    *server.transport.fail_manifests.lock().unwrap() = true;
    let deferred = release_due(
        &db,
        server.view(),
        Some(Arc::new(DbCanvasAssets)),
        NOW + 31 * DAY_MS,
    )
    .await
    .unwrap();
    assert_eq!(deferred.settled, 0);
    assert_eq!(deferred.deferred.len(), 1);
    assert!(server.transport.dereferenced_batches().is_empty());
    assert_eq!(release_rows(&db), recorded);

    // Server recovers -> settles and dereferences.
    *server.transport.fail_manifests.lock().unwrap() = false;
    let settled = release_due(
        &db,
        server.view(),
        Some(Arc::new(DbCanvasAssets)),
        NOW + 31 * DAY_MS,
    )
    .await
    .unwrap();
    assert_eq!(settled.settled, 1, "{settled:?}");
    assert_eq!(
        server.transport.dereferenced_batches(),
        vec![vec!["chunk-1".to_owned()]]
    );
    assert!(release_rows(&db).is_empty());
}

#[test]
fn concurrent_remote_upsert_does_not_cancel_a_queued_local_delete_release() {
    let db = scratch_data_db("peer-canvas-queued-local-delete");
    let canvas_id = create_canvas_with_assets(&db, &[("hash-1", "att-1", "chunk-1")]);
    let id = canvas_id.clone();
    with(&db, move |conn| {
        assert!(canvas::delete(conn, &id, OWN_DEVICE, NOW + 1)?);
        Ok(())
    });
    let expected = release_rows(&db);
    assert_eq!(expected.len(), 1);
    assert_eq!(expected[0].item_type, Ok(ItemType::Canvas));

    // Concurrent remote upsert while local delete is still queued in outbox keeps the tombstone.
    let outcome = peer_revive_canvas(
        &db,
        &canvas_id,
        BTreeMap::from([(PEER_DEVICE, 1)]),
        json!([descriptor("hash-1", "att-1", "chunk-1")]),
        NOW + 2,
    );
    assert_eq!(outcome, ApplyOutcome::Applied);
    assert_eq!(
        release_rows(&db),
        expected,
        "queued local delete keeps its release record"
    );
}

#[tokio::test]
async fn revived_and_redeleted_canvas_mid_release_keeps_fresh_release_chunks_and_rows() {
    let db = scratch_data_db("canvas-revive-redelete-mid-hold");
    let server = TestServer::new(OWN_DEVICE);
    server.put_manifest("att-1", "att-1", OWN_DEVICE, "chunk-1");
    let canvas_id = create_canvas_with_assets(&db, &[("hash-1", "att-1", "chunk-1")]);

    let id = canvas_id.clone();
    with(&db, move |conn| {
        assert!(canvas::delete(conn, &id, OWN_DEVICE, NOW)?);
        Ok(())
    });
    let pass_now = NOW + 31 * DAY_MS;
    let redeleted_at = pass_now + 1;

    // A peer revives the canvas, then this device deletes it again while holds release.
    let db_hook = db.clone();
    let id_hook = canvas_id.clone();
    *server.transport.on_release_holds.lock().unwrap() = Some(Arc::new(move |_| {
        assert_eq!(
            peer_revive_canvas(
                &db_hook,
                &id_hook,
                BTreeMap::from([(OWN_DEVICE, 2), (PEER_DEVICE, 1)]),
                json!([descriptor("hash-1", "att-1", "chunk-1")]),
                pass_now,
            ),
            ApplyOutcome::Applied
        );
        let id = id_hook.clone();
        with(&db_hook, move |conn| {
            assert!(canvas::delete(conn, &id, OWN_DEVICE, redeleted_at)?);
            Ok(())
        });
    }));

    let report = release_due(&db, server.view(), Some(Arc::new(DbCanvasAssets)), pass_now)
        .await
        .unwrap();
    assert_eq!(report.settled, 1, "{report:?}");
    assert!(
        server.transport.dereferenced_batches().is_empty(),
        "re-deleted canvas inside its fresh grace period must not have its chunks freed"
    );
    assert_eq!(
        asset_count(&db, &canvas_id),
        1,
        "re-deleted canvas keeps its asset rows for the new grace period"
    );
    assert_eq!(
        release_rows(&db),
        vec![DeletedItem {
            item_type: Ok(ItemType::Canvas),
            item_id: canvas_id.clone(),
            deleted_at: redeleted_at,
            attachment_ids: RecordedIds::None,
        }]
    );

    // Once the fresh grace period expires, a later pass frees it cleanly.
    *server.transport.on_release_holds.lock().unwrap() = None;
    let later = release_due(
        &db,
        server.view(),
        Some(Arc::new(DbCanvasAssets)),
        redeleted_at + RELEASE_GRACE_MS,
    )
    .await
    .unwrap();
    assert_eq!(later.settled, 1, "{later:?}");
    assert_eq!(
        server.transport.dereferenced_batches(),
        vec![vec!["chunk-1".to_owned()]]
    );
    assert_eq!(asset_count(&db, &canvas_id), 0);
    assert!(release_rows(&db).is_empty());
}

#[tokio::test]
async fn revived_and_redeleted_canvas_during_dereference_keeps_rows_and_fresh_release() {
    let db = scratch_data_db("canvas-revive-redelete-mid-deref");
    let server = TestServer::new(OWN_DEVICE);
    server.put_manifest("att-1", "att-1", OWN_DEVICE, "chunk-1");
    let canvas_id = create_canvas_with_assets(&db, &[("hash-1", "att-1", "chunk-1")]);

    let id = canvas_id.clone();
    with(&db, move |conn| {
        assert!(canvas::delete(conn, &id, OWN_DEVICE, NOW)?);
        Ok(())
    });
    let pass_now = NOW + 31 * DAY_MS;
    let redeleted_at = pass_now + 1;

    let db_hook = db.clone();
    let id_hook = canvas_id.clone();
    *server.transport.on_dereference.lock().unwrap() = Some(Arc::new(move |_| {
        assert_eq!(
            peer_revive_canvas(
                &db_hook,
                &id_hook,
                BTreeMap::from([(OWN_DEVICE, 2), (PEER_DEVICE, 1)]),
                json!([descriptor("hash-1", "att-1", "chunk-1")]),
                pass_now,
            ),
            ApplyOutcome::Applied
        );
        let id = id_hook.clone();
        with(&db_hook, move |conn| {
            assert!(canvas::delete(conn, &id, OWN_DEVICE, redeleted_at)?);
            Ok(())
        });
    }));

    let report = release_due(&db, server.view(), Some(Arc::new(DbCanvasAssets)), pass_now)
        .await
        .unwrap();
    assert_eq!(report.settled, 1, "{report:?}");
    assert_eq!(
        asset_count(&db, &canvas_id),
        1,
        "re-deleted canvas keeps its asset rows"
    );
    assert_eq!(
        release_rows(&db),
        vec![DeletedItem {
            item_type: Ok(ItemType::Canvas),
            item_id: canvas_id,
            deleted_at: redeleted_at,
            attachment_ids: RecordedIds::None,
        }]
    );
}
