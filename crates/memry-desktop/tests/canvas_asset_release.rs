//! Desktop `DesktopCanvasAssets` wired through `release_due` over a real temp
//! vault and `data.db` (#6721 / #6872).

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use memry_core::api::errors::{StorageError, TransportError};
use memry_core::crypto::sodium;
use memry_core::domain::canvas;
use memry_core::protocol::attachment_manifest::{
    self, AttachmentChunkRef, AttachmentManifest, EncryptedAttachmentManifest,
};
use memry_core::protocol::attachments::SignerResolver;
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::repositories::sync_items::{ApplyOutcome, InboundRecord};
use memry_core::storage::{Db, open_data};
use memry_core::sync::apply::{apply_inbound, apply_pulled_delete};
use memry_core::sync::attachments::plan::RELEASE_GRACE_MS;
use memry_core::sync::attachments::release::release_due;
use memry_core::sync::attachments::server::AttachmentServer;
use memry_core::sync::clock::VectorClock;
use memry_core::sync::delete_keep::VaultFiles;
use memry_desktop::canvas::asset_release::DesktopCanvasAssets;
use memry_desktop::canvas::service::{CanvasUpdateInput, Update};
use rusqlite::params;
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};

use super::canvas_service::{NOW, World, world};

const OWN_DEVICE: &str = "device-d1";
const PEER_DEVICE: &str = "device-ios";
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n desktop canvas asset";

fn hash(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn failed(error: impl ToString) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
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

type Hook = Arc<dyn Fn() + Send + Sync>;

struct ScriptTransport {
    manifests: Mutex<HashMap<String, Value>>,
    dereferenced: Mutex<Vec<Vec<String>>>,
    on_release_holds: Mutex<Option<Hook>>,
    on_dereference: Mutex<Option<Hook>>,
}

impl ScriptTransport {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            manifests: Mutex::default(),
            dereferenced: Mutex::default(),
            on_release_holds: Mutex::default(),
            on_dereference: Mutex::default(),
        })
    }
}

#[async_trait::async_trait]
impl Transport for ScriptTransport {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        if request.url.ends_with("/holds/release") {
            let hook = self.on_release_holds.lock().unwrap().clone();
            if let Some(hook) = hook {
                hook();
            }
            return Ok(HttpResponse {
                status: 200,
                headers: HashMap::new(),
                body: b"{}".to_vec(),
            });
        }
        if request.url.ends_with("/dereference") {
            let body: Value =
                serde_json::from_slice(request.body.as_deref().unwrap_or(&[])).unwrap();
            let hashes = body["chunkHashes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_owned())
                .collect();
            self.dereferenced.lock().unwrap().push(hashes);
            let hook = self.on_dereference.lock().unwrap().clone();
            if let Some(hook) = hook {
                hook();
            }
            return Ok(HttpResponse {
                status: 200,
                headers: HashMap::new(),
                body: b"{}".to_vec(),
            });
        }
        if let Some(rest) = request
            .url
            .strip_prefix("https://sync.example/sync/attachments/")
            && let Some(id) = rest.strip_suffix("/manifest")
        {
            if let Some(manifest) = self.manifests.lock().unwrap().get(id).cloned() {
                return Ok(HttpResponse {
                    status: 200,
                    headers: HashMap::new(),
                    body: manifest.to_string().into_bytes(),
                });
            }
            return Ok(HttpResponse {
                status: 404,
                headers: HashMap::new(),
                body: br#"{"error":"ATTACHMENT_NOT_FOUND"}"#.to_vec(),
            });
        }
        panic!("unexpected url {}", request.url);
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

struct Server {
    transport: Arc<ScriptTransport>,
    http: HttpClient,
    vault_key: [u8; 32],
    own_secret: Vec<u8>,
    signers: KnownSigners,
}

impl Server {
    fn new() -> Self {
        let (own_pub, own_sec) = sodium::sign_seed_keypair(&[19u8; 32]).unwrap();
        let mut keys = HashMap::new();
        keys.insert(OWN_DEVICE.to_owned(), own_pub.to_vec());
        let transport = ScriptTransport::new();
        let http = HttpClient::new(
            transport.clone(),
            "https://sync.example",
            ClientIdentity::new("desktop", "1.2.3").unwrap(),
        );
        Self {
            transport,
            http,
            vault_key: [9u8; 32],
            own_secret: own_sec.to_vec(),
            signers: KnownSigners { keys },
        }
    }

    fn view<'a>(&'a self, vault_id: &'a str) -> AttachmentServer<'a> {
        AttachmentServer {
            http: &self.http,
            vault_id,
            vault_key: &self.vault_key,
            own_device_id: OWN_DEVICE,
            signers: &self.signers,
        }
    }

    fn put_own_manifest(&self, att_id: &str, chunk: &str) {
        let manifest = AttachmentManifest {
            id: att_id.to_owned(),
            filename: format!("{att_id}.png"),
            mime_type: "image/png".to_owned(),
            size: PNG.len() as u64,
            checksum: "0".repeat(64),
            chunks: vec![AttachmentChunkRef {
                index: 0,
                hash: "1".repeat(64),
                encrypted_hash: chunk.to_owned(),
                size: PNG.len() as u64,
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
            &self.own_secret,
            OWN_DEVICE,
        )
        .unwrap();
        self.transport.manifests.lock().unwrap().insert(
            att_id.to_owned(),
            json!({
                "encryptedManifest": env.encrypted_manifest,
                "manifestNonce": env.manifest_nonce,
                "encryptedFileKey": env.encrypted_file_key,
                "keyNonce": env.key_nonce,
                "manifestSignature": env.manifest_signature,
                "signerDeviceId": env.signer_device_id,
            }),
        );
    }
}

fn open_world_db(w: &World) -> Db {
    open_data(&w.vault.join(".memry").join("core").join("data.db")).unwrap()
}

fn store_path(w: &World, filename: &str) -> PathBuf {
    w.vault
        .join("attachments")
        .join("canvas-assets")
        .join(filename)
}

fn asset_url(w: &World, filename: &str) -> String {
    let path = store_path(w, filename).to_string_lossy().replace('\\', "/");
    format!("memry-file://local/{}", path.trim_start_matches('/'))
}

fn seed_asset(
    db: &Db,
    w: &World,
    vault_id: &str,
    canvas_id: &str,
    att_id: &str,
    bytes: &[u8],
) -> (String, String) {
    let content_hash = hash(bytes);
    let filename = format!("{content_hash}.png");
    let path = store_path(w, &filename);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, bytes).unwrap();
    let (v, c, h, a, f) = (
        vault_id.to_owned(),
        canvas_id.to_owned(),
        content_hash.clone(),
        att_id.to_owned(),
        filename.clone(),
    );
    db.call_blocking(move |conn| {
        conn.execute(
            "INSERT INTO canvas_assets (
                 vault_id, canvas_id, content_hash, attachment_id, file_id,
                 filename, mime_type, size_bytes, chunk_hashes, created_at
             ) VALUES (?1, ?2, ?3, ?4, 'f1', ?5, 'image/png', ?6, '[\"chunk-1\"]', ?7)",
            params![v, c, h, a, f, PNG.len() as i64, NOW],
        )
        .map_err(failed)?;
        Ok(())
    })
    .unwrap();
    (content_hash, filename)
}

fn rows_for(db: &Db, canvas_id: &str) -> Vec<String> {
    let id = canvas_id.to_owned();
    db.call_blocking(move |conn| {
        let mut stmt = conn
            .prepare("SELECT content_hash FROM canvas_assets WHERE canvas_id = ?1")
            .map_err(failed)?;
        stmt.query_map(params![id], |r| r.get(0))
            .map_err(failed)?
            .collect::<Result<_, _>>()
            .map_err(failed)
    })
    .unwrap()
}

fn vault_id_of(db: &Db) -> String {
    db.call_blocking(|conn| {
        conn.query_row("SELECT vault_id FROM canvases LIMIT 1", [], |r| r.get(0))
            .map_err(failed)
    })
    .unwrap()
}

#[tokio::test]
async fn desktop_peer_canvas_release_removes_unshared_file_and_row() {
    let w = world();
    let id = w.create("Board", None, "a").canvas.summary.id;
    let db = open_world_db(&w);
    let vault_id = vault_id_of(&db);
    let (_, filename) = seed_asset(&db, &w, &vault_id, &id, "att-1", PNG);

    let cid = id.clone();
    db.call_blocking(move |conn| {
        apply_pulled_delete(
            conn,
            canvas::ITEM_TYPE,
            &cid,
            NOW,
            &VectorClock::from([(PEER_DEVICE.to_owned(), 1)]),
            NOW,
            OWN_DEVICE,
            VaultFiles {
                root: PathBuf::new(),
                own_writes: None,
            },
        )
    })
    .unwrap();

    let server = Server::new();
    server.put_own_manifest("att-1", "chunk-1");
    let source = Arc::new(DesktopCanvasAssets::new(w.vault.clone()));

    let report = release_due(
        &db,
        server.view(&vault_id),
        Some(source),
        NOW + RELEASE_GRACE_MS,
    )
    .await
    .unwrap();
    assert_eq!(report.settled, 1, "{report:?}");
    assert_eq!(
        *server.transport.dereferenced.lock().unwrap(),
        vec![vec!["chunk-1".to_owned()]]
    );
    assert!(rows_for(&db, &id).is_empty());
    assert!(
        !store_path(&w, &filename).exists(),
        "unshared canvas asset file is deleted on disk"
    );
}

#[tokio::test]
async fn desktop_peer_canvas_release_migrates_kept_row_to_restored_canvas_and_keeps_file() {
    let w = world();
    let old_id = w.create("Old", None, "a").canvas.summary.id;
    let restored_id = w.create("Restored", None, "b").canvas.summary.id;
    let db = open_world_db(&w);
    let vault_id = vault_id_of(&db);
    let (content_hash, filename) = seed_asset(&db, &w, &vault_id, &old_id, "att-1", PNG);

    // Restored canvas shows the same image on disk with no canvas_assets row of its own.
    let read = w.canvases.get(&restored_id).unwrap().unwrap();
    let scene = json!({
        "type": "excalidraw", "version": 2, "source": "memry",
        "elements": [{ "id": "img", "type": "image", "fileId": "f1" }],
        "appState": {},
        "files": { "f1": { "id": "f1", "mimeType": "image/png", "dataURL": asset_url(&w, &filename) } }
    })
    .to_string();
    let Update::Saved { .. } = w
        .canvases
        .update(
            &CanvasUpdateInput {
                id: restored_id.clone(),
                scene: Some(scene),
                expected_sha256: read.sha256,
                ..CanvasUpdateInput::default()
            },
            NOW + 5,
        )
        .unwrap()
    else {
        panic!("expected save");
    };
    assert!(rows_for(&db, &restored_id).is_empty());

    let cid = old_id.clone();
    db.call_blocking(move |conn| {
        apply_pulled_delete(
            conn,
            canvas::ITEM_TYPE,
            &cid,
            NOW + 10,
            &VectorClock::from([(PEER_DEVICE.to_owned(), 1)]),
            NOW + 10,
            OWN_DEVICE,
            VaultFiles {
                root: PathBuf::new(),
                own_writes: None,
            },
        )
    })
    .unwrap();

    let server = Server::new();
    server.put_own_manifest("att-1", "chunk-1");
    let source = Arc::new(DesktopCanvasAssets::new(w.vault.clone()));

    let report = release_due(
        &db,
        server.view(&vault_id),
        Some(source),
        NOW + 10 + RELEASE_GRACE_MS,
    )
    .await
    .unwrap();
    assert_eq!(report.settled, 1, "{report:?}");
    assert!(server.transport.dereferenced.lock().unwrap().is_empty());
    assert!(rows_for(&db, &old_id).is_empty());
    assert_eq!(
        rows_for(&db, &restored_id),
        vec![content_hash],
        "kept row moved to the live canvas showing the image"
    );
    assert!(store_path(&w, &filename).exists());
}

#[tokio::test]
async fn desktop_peer_canvas_revived_during_dereference_keeps_row_and_disk_file() {
    let w = world();
    let id = w.create("Board", None, "a").canvas.summary.id;
    let db = open_world_db(&w);
    let vault_id = vault_id_of(&db);
    let (content_hash, filename) = seed_asset(&db, &w, &vault_id, &id, "att-1", PNG);

    let cid = id.clone();
    db.call_blocking(move |conn| {
        apply_pulled_delete(
            conn,
            canvas::ITEM_TYPE,
            &cid,
            NOW,
            &VectorClock::from([(PEER_DEVICE.to_owned(), 1)]),
            NOW,
            OWN_DEVICE,
            VaultFiles {
                root: PathBuf::new(),
                own_writes: None,
            },
        )
    })
    .unwrap();

    let server = Server::new();
    server.put_own_manifest("att-1", "chunk-1");

    // Revive arrives while dereference is in flight.
    let db_hook = db.clone();
    let id_hook = id.clone();
    let vault_hook = vault_id.clone();
    let hash_hook = content_hash.clone();
    let file_hook = filename.clone();
    *server.transport.on_dereference.lock().unwrap() = Some(Arc::new(move || {
        let scene = json!({
            "elements": [],
            "files": {},
            "memryAssets": [{
                "fileId": "f1",
                "attachmentId": "att-1",
                "contentHash": hash_hook,
                "chunkHashes": ["chunk-1"],
                "mimeType": "image/png",
                "sizeBytes": PNG.len() as i64,
                "filename": file_hook,
            }]
        })
        .to_string();
        let record = InboundRecord {
            item_type: canvas::ITEM_TYPE.to_owned(),
            item_id: id_hook.clone(),
            payload_json: json!({
                "id": id_hook,
                "vaultId": vault_hook,
                "title": "Board",
                "scene": scene,
                "clock": BTreeMap::from([(PEER_DEVICE, 2u64)]),
            })
            .to_string(),
            server_cursor: Some(10),
            signer_device_id: Some(PEER_DEVICE.to_owned()),
            updated_at: NOW + 31 * DAY_MS,
            deleted_at: None,
        };
        let outcome = db_hook
            .call_blocking(move |conn| apply_inbound(conn, &record, NOW + 31 * DAY_MS))
            .unwrap();
        assert_eq!(outcome, ApplyOutcome::Applied);
    }));

    let source = Arc::new(DesktopCanvasAssets::new(w.vault.clone()));
    let report = release_due(&db, server.view(&vault_id), Some(source), NOW + 31 * DAY_MS)
        .await
        .unwrap();
    assert_eq!(report.settled, 1, "{report:?}");
    assert_eq!(
        *server.transport.dereferenced.lock().unwrap(),
        vec![vec!["chunk-1".to_owned()]]
    );
    assert_eq!(
        rows_for(&db, &id),
        vec![content_hash],
        "revived canvas keeps its DB asset row"
    );
    assert!(
        store_path(&w, &filename).exists(),
        "revived canvas keeps its disk file"
    );
}

#[tokio::test]
async fn desktop_revived_and_redeleted_canvas_mid_release_keeps_disk_file_row_and_fresh_release() {
    use memry_core::sync::attachments::store::releases::{self, ItemType};

    let w = world();
    let id = w.create("Board", None, "a").canvas.summary.id;
    let device_id = w.core.device_id().to_owned();
    let db = open_world_db(&w);
    let vault_id = vault_id_of(&db);
    let (content_hash, filename) = seed_asset(&db, &w, &vault_id, &id, "att-1", PNG);

    let cid = id.clone();
    let dev = device_id.clone();
    db.call_blocking(move |conn| {
        assert!(canvas::delete(conn, &cid, &dev, NOW)?);
        // The local delete has pushed before day 31, so a peer's newer edit revives it.
        conn.execute("DELETE FROM outbox", []).map_err(failed)?;
        Ok(())
    })
    .unwrap();

    let server = Server::new();
    server.put_own_manifest("att-1", "chunk-1");
    let pass_now = NOW + 31 * DAY_MS;
    let redeleted_at = pass_now + 1;

    // During hold release, a peer revives the canvas and this device deletes it again.
    let db_hook = db.clone();
    let id_hook = id.clone();
    let dev_hook = device_id.clone();
    let vault_hook = vault_id.clone();
    let hash_hook = content_hash.clone();
    let file_hook = filename.clone();
    *server.transport.on_release_holds.lock().unwrap() = Some(Arc::new(move || {
        let scene = json!({
            "elements": [],
            "files": {},
            "memryAssets": [{
                "fileId": "f1",
                "attachmentId": "att-1",
                "contentHash": hash_hook,
                "chunkHashes": ["chunk-1"],
                "mimeType": "image/png",
                "sizeBytes": PNG.len() as i64,
                "filename": file_hook,
            }]
        })
        .to_string();
        let record = InboundRecord {
            item_type: canvas::ITEM_TYPE.to_owned(),
            item_id: id_hook.clone(),
            payload_json: json!({
                "id": id_hook,
                "vaultId": vault_hook,
                "title": "Board",
                "scene": scene,
                "clock": BTreeMap::from([(dev_hook.as_str(), 2u64), (PEER_DEVICE, 1u64)]),
            })
            .to_string(),
            server_cursor: Some(10),
            signer_device_id: Some(PEER_DEVICE.to_owned()),
            updated_at: pass_now,
            deleted_at: None,
        };
        let cid = id_hook.clone();
        let dev = dev_hook.clone();
        db_hook
            .call_blocking(move |conn| {
                assert_eq!(
                    apply_inbound(conn, &record, pass_now)?,
                    ApplyOutcome::Applied
                );
                assert!(canvas::delete(conn, &cid, &dev, redeleted_at)?);
                Ok(())
            })
            .unwrap();
    }));

    let source = Arc::new(DesktopCanvasAssets::new(w.vault.clone()));
    let report = release_due(&db, server.view(&vault_id), Some(source), pass_now)
        .await
        .unwrap();
    assert_eq!(report.settled, 1, "{report:?}");
    assert!(server.transport.dereferenced.lock().unwrap().is_empty());
    assert_eq!(rows_for(&db, &id), vec![content_hash]);
    assert!(
        store_path(&w, &filename).exists(),
        "re-deleted canvas keeps its disk file during the new grace period"
    );
    let left = db
        .call_blocking(|conn| releases::due(conn, i64::MAX))
        .unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].item_type, Ok(ItemType::Canvas));
    assert_eq!(left[0].item_id, id);
    assert_eq!(left[0].deleted_at, redeleted_at);
}
