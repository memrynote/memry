//! End-to-end two-device E2EE sync + privacy zero-leak + offline vault-copy
//! orphan rebind tests for canonical `pdf_highlight` records (#1726).
//!
//! Both devices run real `Vault` + `VaultSync::sync_now`: real SQLite, real
//! XChaCha20-Poly1305 sealing, real Ed25519 signatures, real outbox, real
//! `PullLoop` + field-level vector clock merge, and real `x-memry-sync-types`
//! declarations against an in-process sync server implementing the server's
//! per-item cursor, replay, and zero-knowledge ciphertext checks.

#[allow(unused_imports)]
use crate::http_fakes;

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use http_fakes::{FakeSecureStore, jwt};
use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::errors::TransportError;
use memry_core::api::pdf_highlights::{CreatePdfHighlightInput, PdfHighlightReference};
use memry_core::api::sync::VaultSync;
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::domain::notes::{self, NewNote};
use memry_core::domain::pdf_highlights::{
    AnchorState, HighlightColor, HighlightKind, ITEM_TYPE, NormalizedRect, SourceKind,
};
use memry_core::protocol::auth::DevicePlatform;
use memry_core::protocol::types::Declaration;
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use serde_json::{Value as Json, json};

const BASE: &str = "https://sync.example.com";
const MASTER_KEY: [u8; 32] = [9u8; 32];
const NOW: i64 = 1_776_297_600_000;

type Clock = BTreeMap<String, u64>;

struct Row {
    item: Json,
    clock: Option<Clock>,
    deleted_at: Option<i64>,
    cursor: i64,
}

#[derive(Default)]
struct ServerState {
    rows: BTreeMap<(String, String), Row>,
    cursor: i64,
    devices: Vec<(String, Vec<u8>)>,
    declared_headers: Vec<String>,
}

struct E2eeServer {
    state: Mutex<ServerState>,
}

impl E2eeServer {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(ServerState::default()),
        })
    }

    fn register(&self, id: &str, public_key: Vec<u8>) {
        self.state
            .lock()
            .unwrap()
            .devices
            .push((id.to_owned(), public_key));
    }

    fn row_ids_of_type(&self, item_type: &str) -> Vec<String> {
        self.state
            .lock()
            .unwrap()
            .rows
            .keys()
            .filter(|(ty, _)| ty == item_type)
            .map(|(_, id)| id.clone())
            .collect()
    }

    fn raw_payload_dump(&self) -> String {
        let st = self.state.lock().unwrap();
        let all: Vec<&Json> = st.rows.values().map(|r| &r.item).collect();
        serde_json::to_string(&all).unwrap()
    }

    fn declared_headers(&self) -> Vec<String> {
        self.state.lock().unwrap().declared_headers.clone()
    }

    fn handle(&self, req: &HttpRequest) -> HttpResponse {
        let full_path = req.url.strip_prefix(BASE).unwrap_or(&req.url);
        let (path, q_str) = full_path.split_once('?').unwrap_or((full_path, ""));
        let q: HashMap<&str, &str> = q_str
            .split('&')
            .filter_map(|kv| kv.split_once('='))
            .collect();
        let body: Option<Json> = req
            .body
            .as_ref()
            .and_then(|b| serde_json::from_slice::<Json>(b).ok());

        let mut st = self.state.lock().unwrap();
        if let Some(hdr) = req
            .headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("x-memry-sync-types"))
            .map(|(_, v)| v.clone())
        {
            st.declared_headers.push(hdr);
        }

        let ok = |v: Json| HttpResponse {
            status: 200,
            headers: HashMap::new(),
            body: v.to_string().into_bytes(),
        };

        match (req.method.as_str(), path) {
            ("GET", "/auth/devices") => {
                let devices: Vec<Json> = st
                    .devices
                    .iter()
                    .map(|(id, pk)| json!({"id": id, "signingPublicKey": BASE64.encode(pk)}))
                    .collect();
                ok(json!({ "devices": devices }))
            }
            ("GET", "/sync/changes") => {
                let after: i64 = q.get("cursor").and_then(|c| c.parse().ok()).unwrap_or(0);
                let mut rows: Vec<&Row> = st.rows.values().filter(|r| r.cursor > after).collect();
                rows.sort_by_key(|r| r.cursor);
                let next = rows.last().map_or(after, |r| r.cursor);
                let items: Vec<Json> = rows
                    .iter()
                    .filter(|r| r.deleted_at.is_none())
                    .map(|r| {
                        json!({
                            "id": r.item["id"],
                            "type": r.item["type"],
                            "version": 1,
                            "modifiedAt": 1,
                            "size": 1,
                            "serverCursor": r.cursor
                        })
                    })
                    .collect();
                let deleted: Vec<Json> = rows
                    .iter()
                    .filter(|r| r.deleted_at.is_some())
                    .map(|r| r.item["id"].clone())
                    .collect();
                ok(json!({
                    "items": items,
                    "deleted": deleted,
                    "hasMore": false,
                    "nextCursor": next,
                    "noteBodies": []
                }))
            }
            ("POST", "/sync/pull") => {
                let ids: Vec<String> = body
                    .as_ref()
                    .and_then(|b| b.get("itemIds"))
                    .and_then(Json::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(Json::as_str)
                            .map(str::to_owned)
                            .collect()
                    })
                    .unwrap_or_default();
                let mut rows: Vec<&Row> = st
                    .rows
                    .iter()
                    .filter(|((_, id), _)| ids.contains(id))
                    .map(|(_, r)| r)
                    .collect();
                rows.sort_by_key(|r| r.cursor);
                let items: Vec<Json> = rows.iter().map(|r| r.item.clone()).collect();
                ok(json!({ "items": items, "purgedTombstones": [] }))
            }
            ("POST", "/sync/push") => {
                let items = body
                    .as_ref()
                    .and_then(|b| b.get("items"))
                    .and_then(Json::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut accepted = Vec::new();
                let mut rejected = Vec::new();
                for item in items {
                    let id = item["id"].as_str().unwrap().to_owned();
                    let ty = item["type"].as_str().unwrap().to_owned();
                    let op = item["operation"].as_str().unwrap_or("update");
                    let clock: Option<Clock> = item
                        .get("clock")
                        .and_then(|v| serde_json::from_value(v.clone()).ok());
                    let key = (ty, id.clone());
                    if let Some(existing) = st.rows.get(&key)
                        && let (Some(inc), Some(ext)) = (clock.as_ref(), existing.clock.as_ref())
                        && !inc
                            .iter()
                            .any(|(k, v)| *v > ext.get(k).copied().unwrap_or(0))
                    {
                        rejected.push(json!({"id": id, "reason": "SYNC_REPLAY_DETECTED"}));
                        continue;
                    }
                    st.cursor += 1;
                    let cursor = st.cursor;
                    let deleted_at = (op == "delete")
                        .then(|| item.get("deletedAt").and_then(Json::as_i64).unwrap_or(1));
                    let mut stored = item;
                    stored["serverCursor"] = json!(cursor);
                    st.rows.insert(
                        key,
                        Row {
                            item: stored,
                            clock,
                            deleted_at,
                            cursor,
                        },
                    );
                    accepted.push(json!(id));
                }
                let max = st.cursor;
                ok(json!({
                    "accepted": accepted,
                    "rejected": rejected,
                    "serverTime": 1,
                    "maxCursor": max
                }))
            }
            ("POST", "/sync/crdt/updates/batch") => HttpResponse {
                status: 503,
                headers: HashMap::new(),
                body: b"{}".to_vec(),
            },
            ("POST", "/sync/crdt/updates") => {
                let count = body
                    .as_ref()
                    .and_then(|b| b.get("updates"))
                    .and_then(Json::as_array)
                    .map_or(0, Vec::len);
                let sequences: Vec<usize> = (1..=count).collect();
                ok(json!({ "sequences": sequences }))
            }
            ("GET", "/sync/crdt/updates") => ok(json!({ "updates": [], "hasMore": false })),
            ("GET", p) if p.starts_with("/sync/crdt/snapshot/") => ok(json!({ "snapshot": null })),
            other => panic!("unexpected E2EE sync server request: {other:?}"),
        }
    }
}

struct ServerTransport {
    server: Arc<E2eeServer>,
}

#[async_trait::async_trait]
impl Transport for ServerTransport {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        Ok(self.server.handle(&request))
    }

    fn open_socket(
        &self,
        _request: SocketRequest,
        _listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        Err(TransportError::Failed {
            what: "no sockets".to_owned(),
        })
    }
}

struct SyncDevice {
    _dir: tempfile::TempDir,
    vault: Vault,
    store: Arc<FakeSecureStore>,
    sync: Arc<VaultSync>,
}

impl SyncDevice {
    fn open(server: &Arc<E2eeServer>, device_id: &str, seed_byte: u8) -> Self {
        let dir = tempfile::Builder::new()
            .prefix(&format!("memry-pdf-e2ee-{device_id}-"))
            .tempdir()
            .expect("tempdir");
        let (public, secret) = sodium::sign_seed_keypair(&[seed_byte; 32]).expect("keypair");
        server.register(device_id, public.to_vec());

        let store = FakeSecureStore::new();
        store.put_text(
            SecureStoreKey::AccessToken,
            &jwt(json!({
                "sub": "user-1",
                "device_id": device_id,
                "type": "access",
                "exp": 9_999_999_999u64
            })),
        );
        store
            .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
            .expect("master key");
        store
            .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
            .expect("signing key");

        let vault =
            Vault::open("vault-e2ee".into(), dir.path().display().to_string()).expect("open");
        let transport: Arc<dyn Transport> = Arc::new(ServerTransport {
            server: Arc::clone(server),
        });
        let session = Arc::new(
            AuthSession::new(
                transport,
                store.clone(),
                BASE.to_owned(),
                "desktop".to_owned(),
                DeviceDescriptor {
                    name: device_id.to_owned(),
                    platform: DevicePlatform::Macos,
                    form_factor: None,
                    os_version: None,
                    app_version: "1.0.0".to_owned(),
                    vault_id: None,
                },
                None,
            )
            .expect("session"),
        );
        let sync = vault.sync_with_declaration(session, Declaration::subscribed());
        Self {
            _dir: dir,
            vault,
            store,
            sync,
        }
    }
}

fn sample_rect() -> NormalizedRect {
    NormalizedRect {
        x: 0.12,
        y: 0.34,
        width: 0.55,
        height: 0.04,
    }
}

#[tokio::test]
async fn two_device_e2ee_sync_round_trip_offline_edits_and_privacy_zero_leak() {
    let server = E2eeServer::new();
    let dev_a = SyncDevice::open(&server, "device-a", 11);
    let dev_b = SyncDevice::open(&server, "device-b", 22);

    // Seed a normal PDF note, a local_only PDF note, and an excluded-folder PDF note on Device A.
    dev_a
        .vault
        .db_handle()
        .call_blocking(|conn| {
            for (id, title, folder, path, local_only) in [
                ("pdf-sync-1", "Forest Ecology", Some("Research"), "Research/Forest Ecology.pdf", 0),
                ("pdf-local-1", "Private Contract", Some("Legal"), "Legal/Private Contract.pdf", 1),
                ("pdf-excl-1", "Excluded Report", Some("Secret"), "Secret/Excluded Report.pdf", 0),
            ] {
                notes::create(
                    conn,
                    &NewNote {
                        id,
                        title,
                        folder_path: folder,
                        content: "",
                        tags: &[],
                        properties: None,
                        emoji: None,
                    },
                    "device-a",
                    NOW,
                )?;
                conn.execute(
                    "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
                     VALUES (?1, ?2, 'pdf', 2048, ?3, ?4)",
                    rusqlite::params![id, path, local_only, NOW],
                )
                .unwrap();
            }
            Ok(())
        })
        .expect("seed notes");
    dev_a
        .vault
        .excluded()
        .set(|path| path.starts_with("Secret/"));

    let hl_a = dev_a
        .vault
        .pdf_highlights(dev_a.store.clone())
        .expect("hl_a");
    let hl_b = dev_b
        .vault
        .pdf_highlights(dev_b.store.clone())
        .expect("hl_b");

    // 1. Device A creates a syncable text highlight + comment, an area highlight, plus local_only & excluded highlights.
    hl_a.create(CreatePdfHighlightInput {
        id: Some("hl-e2ee-text".into()),
        kind: HighlightKind::Text,
        color: HighlightColor::Yellow,
        source_kind: SourceKind::FileNote,
        source_id: "pdf-sync-1".into(),
        owner_note_id: None,
        source_hash: Some("sha256:forest".into()),
        source_filename: "Forest Ecology.pdf".into(),
        page: 2,
        quote: Some("Survival peaked at the gap edge, not at the center.".into()),
        prefix: None,
        suffix: None,
        rects: vec![sample_rect()],
        anchor_state: AnchorState::Anchored,
        comment: Some("Initial desktop comment".into()),
    })
    .expect("create text");

    hl_a.create(CreatePdfHighlightInput {
        id: Some("hl-e2ee-area".into()),
        kind: HighlightKind::Area,
        color: HighlightColor::Lavender,
        source_kind: SourceKind::FileNote,
        source_id: "pdf-sync-1".into(),
        owner_note_id: None,
        source_hash: Some("sha256:forest".into()),
        source_filename: "Forest Ecology.pdf".into(),
        page: 2,
        quote: None,
        prefix: None,
        suffix: None,
        rects: vec![sample_rect()],
        anchor_state: AnchorState::Anchored,
        comment: None,
    })
    .expect("create area");

    hl_a.create(CreatePdfHighlightInput {
        id: Some("hl-local-only".into()),
        kind: HighlightKind::Text,
        color: HighlightColor::Rose,
        source_kind: SourceKind::FileNote,
        source_id: "pdf-local-1".into(),
        owner_note_id: None,
        source_hash: None,
        source_filename: "Private Contract.pdf".into(),
        page: 1,
        quote: Some("LOCAL_ONLY_SECRET_CLAUSE".into()),
        prefix: None,
        suffix: None,
        rects: vec![sample_rect()],
        anchor_state: AnchorState::Anchored,
        comment: Some("NEVER_SYNC_LOCAL".into()),
    })
    .expect("create local_only");

    hl_a.create(CreatePdfHighlightInput {
        id: Some("hl-excluded".into()),
        kind: HighlightKind::Text,
        color: HighlightColor::Blue,
        source_kind: SourceKind::FileNote,
        source_id: "pdf-excl-1".into(),
        owner_note_id: None,
        source_hash: None,
        source_filename: "Excluded Report.pdf".into(),
        page: 1,
        quote: Some("EXCLUDED_PATH_SECRET".into()),
        prefix: None,
        suffix: None,
        rects: vec![sample_rect()],
        anchor_state: AnchorState::Anchored,
        comment: Some("NEVER_SYNC_EXCLUDED".into()),
    })
    .expect("create excluded");

    // 2. Sync Device A -> server -> Device B.
    let push_a = dev_a.sync.sync_now().await.expect("sync A");
    assert!(push_a.pushed >= 2, "expected highlights pushed: {push_a:?}");

    // Server must declare pdf_highlight, store ONLY the 2 syncable highlights, and contain ZERO plaintext.
    assert!(
        server
            .declared_headers()
            .iter()
            .all(|h| h.contains(ITEM_TYPE)),
        "all sync headers must declare pdf_highlight"
    );
    let server_hl_ids = server.row_ids_of_type(ITEM_TYPE);
    assert_eq!(server_hl_ids, vec!["hl-e2ee-area", "hl-e2ee-text"]);
    let raw_server = server.raw_payload_dump();
    for forbidden in [
        "Survival peaked at the gap edge",
        "Initial desktop comment",
        "LOCAL_ONLY_SECRET_CLAUSE",
        "NEVER_SYNC_LOCAL",
        "EXCLUDED_PATH_SECRET",
        "NEVER_SYNC_EXCLUDED",
    ] {
        assert!(
            !raw_server.contains(forbidden),
            "zero-knowledge violation: server payload leaked `{forbidden}`"
        );
    }

    let pull_b = dev_b.sync.sync_now().await.expect("sync B");
    assert!(pull_b.pulled >= 2, "expected highlights pulled: {pull_b:?}");

    let b_text = hl_b
        .get("hl-e2ee-text".into())
        .expect("get text")
        .expect("synced text highlight on B");
    assert_eq!(b_text.color, HighlightColor::Yellow);
    assert_eq!(
        b_text.quote.as_deref(),
        Some("Survival peaked at the gap edge, not at the center.")
    );
    assert_eq!(b_text.comment.as_deref(), Some("Initial desktop comment"));
    let b_area = hl_b
        .get("hl-e2ee-area".into())
        .expect("get area")
        .expect("synced area highlight on B");
    assert_eq!(b_area.kind, HighlightKind::Area);
    assert_eq!(b_area.quote, None);
    assert!(hl_b.get("hl-local-only".into()).expect("get").is_none());
    assert!(hl_b.get("hl-excluded".into()).expect("get").is_none());

    // 3. Offline concurrent edits: Device A recolors to Green while Device B edits comment.
    hl_a.recolor("hl-e2ee-text".into(), HighlightColor::Green)
        .expect("A recolor");
    hl_b.set_comment(
        "hl-e2ee-text".into(),
        Some("Offline iPad synthesis comment".into()),
    )
    .expect("B comment");

    dev_a.sync.sync_now().await.expect("sync A offline edit");
    dev_b.sync.sync_now().await.expect("sync B merge + push");
    dev_a.sync.sync_now().await.expect("sync A pull merged");

    let final_a = hl_a.get("hl-e2ee-text".into()).unwrap().unwrap();
    let final_b = hl_b.get("hl-e2ee-text".into()).unwrap().unwrap();
    assert_eq!(final_a.color, HighlightColor::Green);
    assert_eq!(final_b.color, HighlightColor::Green);
    assert_eq!(
        final_a.comment.as_deref(),
        Some("Offline iPad synthesis comment")
    );
    assert_eq!(
        final_b.comment.as_deref(),
        Some("Offline iPad synthesis comment")
    );

    // 4. Soft-delete and single-step undo round-trip across devices.
    hl_a.soft_delete("hl-e2ee-text".into()).expect("delete");
    dev_a.sync.sync_now().await.expect("push delete");
    dev_b.sync.sync_now().await.expect("pull delete");
    assert_eq!(
        hl_b.resolve_reference("hl-e2ee-text".into()).unwrap(),
        PdfHighlightReference::Deleted { page: 2 }
    );

    hl_a.undo_delete("hl-e2ee-text".into()).expect("undo");
    dev_a.sync.sync_now().await.expect("push undo");
    dev_b.sync.sync_now().await.expect("pull undo");
    assert!(hl_b.get("hl-e2ee-text".into()).unwrap().is_some());
}

#[test]
fn orphaned_file_note_highlights_rebind_by_hash_on_vault_copy_without_stealing_live_notes() {
    let (_pub, secret) = sodium::sign_seed_keypair(&[33u8; 32]).expect("keypair");
    let store = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("key");

    // Machine 1: create two highlights on a standalone PDF file-note with known SHA-256 hash.
    let src_dir = tempfile::Builder::new()
        .prefix("memry-rebind-src-")
        .tempdir()
        .expect("src");
    let src_vault =
        Vault::open("v-src".into(), src_dir.path().display().to_string()).expect("open");
    let src_hl = src_vault.pdf_highlights(store.clone()).expect("hl");
    src_hl
        .create(CreatePdfHighlightInput {
            id: Some("hl-copy-1".into()),
            kind: HighlightKind::Text,
            color: HighlightColor::Yellow,
            source_kind: SourceKind::FileNote,
            source_id: "old-machine-note-id".into(),
            owner_note_id: None,
            source_hash: Some("sha256:immutable-pdf-hash".into()),
            source_filename: "Forest.pdf".into(),
            page: 2,
            quote: Some("Survival peaked at the gap edge.".into()),
            prefix: None,
            suffix: None,
            rects: vec![sample_rect()],
            anchor_state: AnchorState::Anchored,
            comment: Some("Survives raw copy".into()),
        })
        .expect("create");

    // Machine 2: copy ONLY `.memry/pdf-annotations/` (zero SQLite files).
    let dst_dir = tempfile::Builder::new()
        .prefix("memry-rebind-dst-")
        .tempdir()
        .expect("dst");
    let src_sidecar = src_dir.path().join(".memry").join("pdf-annotations");
    let dst_sidecar = dst_dir.path().join(".memry").join("pdf-annotations");
    fs::create_dir_all(&dst_sidecar).expect("mkdir");
    for entry in fs::read_dir(&src_sidecar).expect("read_dir") {
        let entry = entry.expect("entry");
        fs::copy(entry.path(), dst_sidecar.join(entry.file_name())).expect("copy");
    }

    let dst_vault =
        Vault::open("v-dst".into(), dst_dir.path().display().to_string()).expect("open");
    let dst_hl = dst_vault.pdf_highlights(store).expect("hl");

    // Fresh scanner indexed the copied PDF under a brand-new note_id; old-machine-note-id is orphaned.
    assert!(
        dst_hl
            .list_for_source(SourceKind::FileNote, "fresh-machine-note-id".into())
            .expect("list")
            .is_empty()
    );

    let rebound = dst_hl
        .rebind_orphaned_file_note_by_hash("sha256:immutable-pdf-hash", "fresh-machine-note-id")
        .expect("rebind");
    assert_eq!(rebound, 1);

    let listed = dst_hl
        .list_for_source(SourceKind::FileNote, "fresh-machine-note-id".into())
        .expect("list after rebind");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, "hl-copy-1");
    assert_eq!(listed[0].source_id, "fresh-machine-note-id");
    assert_eq!(listed[0].comment.as_deref(), Some("Survives raw copy"));

    // Sidecar was updated to the new note_id and the stale old sidecar file was cleaned up.
    assert!(
        dst_sidecar
            .join("file-note--fresh-machine-note-id.json")
            .is_file()
    );
    assert!(
        !dst_sidecar
            .join("file-note--old-machine-note-id.json")
            .exists()
    );

    // Safety guard: once `fresh-machine-note-id` is a live note in `notes`, rebinding for a second
    // duplicate PDF with the same SHA-256 must NOT steal highlights from the live note.
    dst_vault
        .db_handle()
        .call_blocking(|conn| {
            notes::create(
                conn,
                &NewNote {
                    id: "fresh-machine-note-id",
                    title: "Forest",
                    folder_path: None,
                    content: "",
                    tags: &[],
                    properties: None,
                    emoji: None,
                },
                "dev-b",
                NOW,
            )
            .map(drop)
        })
        .expect("seed live note");
    let stolen = dst_hl
        .rebind_orphaned_file_note_by_hash("sha256:immutable-pdf-hash", "duplicate-copy-id")
        .expect("guard");
    assert_eq!(stolen, 0, "must never steal highlights from a live note");
}
