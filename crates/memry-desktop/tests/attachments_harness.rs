//! Attachment upload and download against the Worker or MEMRY_ATTACHMENT_TARGET=standalone (the server
//! of `tests/sync_harness.rs`), through the desktop transport and `memry_core`'s
//! `AttachmentTransfer` (#3535, Step 18 S3). Each request goes through [`Wire`], which records
//! it and can cut one off, as a dropped connection or a killed process would.
//!
//! | Test                                                         | Rule                                  |
//! | ------------------------------------------------------------ | ------------------------------------- |
//! | a 20 MiB file lands byte-identical, only ciphertext leaves    | §14.2-§14.7, `uploadAttachment`        |
//! | an interrupted download resumes at chunk 2 after a restart    | `DownloadResumeState`, #1829           |
//! | a partial Electron left resumes; a stale one starts over      | `loadResumableState`                   |
//! | a crash mid-upload restarts cleanly; the merge keeps every id | `onSaved`, `recordUploadedAttachment`  |
//! | a file changed between the passes never leaves the device     | `upload::FileChunks::frame`            |
//! | a tampered partial never replaces the good file               | the whole-file checksum before rename  |
//! | two downloads to one destination land it once                 | `DownloadQueue.keyOf`                  |
//! | a restart mid-download writes the partial from one transfer   | #7137, `markDownloadRequested`         |
//! | a partial another writer touched never lands                  | #7137, the checksum of the landed file |
//!
//! A peer's replacement of a file note's bytes: `attachments_harness/replace.rs`. A file note
//! pulled on a fresh desktop vault: `attachments_harness/fresh.rs`. The progress a transfer tells
//! the renderer: `attachments_harness/progress.rs`. A landed download's text: [`file_text`].
//! [`landing`] holds a file note's download on [`Wire::hold`] while a pull replaces the file;
//! [`upload_record`] holds its upload there while the file changes or a pull replaces it.
//! [`note_written`]: a note write uploads the files its body embeds at once.
//! [`own_upload`]: a file note names its own upload, and an edit of a pulled one reaches the other
//! device.
//! [`on_demand`]: with auto-download off, opening a note downloads its files.
//! [`file_note_refs`]: a file note's own uploads, among its references, never land in its folder.
//! [`canvas_sync`]: canvas images and board covers between two devices (Step 30f).
//! [`echo`]: the pull of a device's own push, and a fresh device's first sync, download no file
//! the device holds.

#![cfg(feature = "harness")]

#[path = "attachments_harness/batch.rs"]
mod batch;
#[path = "attachments_harness/canvas_sync.rs"]
mod canvas_sync;
#[path = "device_key/mod.rs"]
mod device_key;
#[path = "attachments_harness/echo.rs"]
mod echo;
#[path = "attachments_harness/entitlements.rs"]
mod entitlements;
#[path = "attachments_harness/events.rs"]
mod events;
#[path = "attachments_harness/file_note_refs.rs"]
mod file_note_refs;
#[path = "attachments_harness/file_text.rs"]
mod file_text;
#[path = "file_text_env.rs"]
mod file_text_env;
#[path = "attachments_harness/fresh.rs"]
mod fresh;
#[path = "harness_server/mod.rs"]
mod harness_server;
#[path = "attachments_harness/inbox.rs"]
mod inbox;
#[path = "attachments_harness/landing.rs"]
mod landing;
#[path = "attachments_harness/locked.rs"]
mod locked;
#[path = "attachments_harness/note_written.rs"]
mod note_written;
#[path = "attachments_harness/on_demand.rs"]
mod on_demand;
#[path = "attachments_harness/own_upload.rs"]
mod own_upload;
#[path = "attachments_harness/placement.rs"]
mod placement;
#[path = "attachments_harness/private.rs"]
mod private;
#[path = "attachments_harness/progress.rs"]
mod progress;
#[path = "attachments_harness/replace.rs"]
mod replace;
#[path = "attachments_harness/service.rs"]
mod service;
#[path = "attachments_harness/upload_record.rs"]
mod upload_record;
#[path = "vault_env/mod.rs"]
mod vault_env;

use std::collections::BTreeSet;
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use harness_server::{NoPins, Server};
use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::errors::{ApiError, TransportError};
use memry_core::api::vault::Vault;
use memry_core::crypto::keys;
use memry_core::domain::notes;
use memry_core::protocol::account::{DeviceDirectory, DeviceSigner, device_directory};
use memry_core::protocol::attachments::{AttachmentError, SignerResolver};
use memry_core::protocol::auth::DevicePlatform;
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::Db;
use memry_core::sync::attachments::download::DownloadTarget;
use memry_core::sync::attachments::records::{Recorded, record_uploaded};
use memry_core::sync::attachments::store::upload_queue;
use memry_core::sync::attachments::transfer::{AttachmentTransfer, TransferError};
use memry_desktop::seams::transport::app_transport;
use memry_desktop::vault::paths::{open_vault_file, sanitize_filename};
use serde_json::Value;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

const MASTER_KEY: [u8; 32] = [9u8; 32];
const MIB: usize = 1024 * 1024;
const CHUNK: usize = 8 * MIB;
const VAULT_ID: &str = "default";
const REL: &str = "attachments/note-1/big.bin";

/// One request as it went out.
#[derive(Debug, Clone)]
struct Sent {
    method: String,
    path: String,
    body: Vec<u8>,
}

type Cut = Box<dyn Fn(&HttpRequest) -> bool + Send + Sync>;

/// Where a request [`Wire::hold`] named waits: it is counted on arrival, then goes on when
/// released.
struct Gate {
    arrived: Semaphore,
    released: Semaphore,
}

impl Gate {
    async fn reached(&self) {
        self.arrived.acquire().await.unwrap().forget();
    }

    fn release(&self) {
        self.released.add_permits(1);
    }
}

/// The desktop transport, recording every request, holding the first one `hold` names and
/// cutting off the ones `cut` names.
struct Wire {
    inner: Arc<dyn Transport>,
    origin: String,
    sent: Mutex<Vec<Sent>>,
    cut: Mutex<Option<Cut>>,
    unmount_batch: std::sync::atomic::AtomicBool,
    held: Mutex<Option<(Cut, Arc<Gate>)>>,
}

impl Wire {
    fn new(server: &Server) -> Arc<Self> {
        Arc::new(Self {
            origin: format!("{}/", server.url),
            inner: app_transport(&["127.0.0.1".to_owned()], Arc::new(NoPins)),
            sent: Mutex::new(Vec::new()),
            cut: Mutex::new(None),
            unmount_batch: Default::default(),
            held: Mutex::new(None),
        })
    }

    /// Holds the next request `rule` names, in flight, until the gate is released.
    fn hold(&self, rule: impl Fn(&HttpRequest) -> bool + Send + Sync + 'static) -> Arc<Gate> {
        let gate = Arc::new(Gate {
            arrived: Semaphore::new(0),
            released: Semaphore::new(0),
        });
        *self.held.lock().unwrap() = Some((Box::new(rule), Arc::clone(&gate)));
        gate
    }

    fn cut(&self, rule: impl Fn(&HttpRequest) -> bool + Send + Sync + 'static) {
        *self.cut.lock().unwrap() = Some(Box::new(rule));
    }

    fn sent(&self) -> Vec<Sent> {
        self.sent.lock().unwrap().clone()
    }

    fn clear(&self) {
        self.sent.lock().unwrap().clear();
    }
}

#[async_trait]
impl Transport for Wire {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        assert!(request.url.starts_with(&self.origin), "off-origin request");
        for value in request.headers.keys().chain(request.headers.values()) {
            private::check_markers(value.as_bytes());
        }
        let path = request
            .url
            .split_once("://")
            .and_then(|(_, rest)| rest.find('/').map(|at| rest[at..].to_owned()))
            .unwrap_or_else(|| request.url.clone());
        self.sent.lock().unwrap().push(Sent {
            method: request.method.clone(),
            path,
            body: request.body.clone().unwrap_or_default(),
        });
        let gate = {
            let mut held = self.held.lock().unwrap();
            match held.as_ref() {
                Some((rule, _)) if rule(&request) => held.take().map(|(_, gate)| gate),
                _ => None,
            }
        };
        if let Some(gate) = gate {
            gate.arrived.add_permits(1);
            gate.released.acquire().await.unwrap().forget();
        }
        if self
            .cut
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|cut| cut(&request))
        {
            // Not retried by the client: the connection is gone, as when the process dies.
            return Err(TransportError::Cancelled);
        }
        if self
            .unmount_batch
            .load(std::sync::atomic::Ordering::Relaxed)
            && request.url.ends_with("/sync/attachments/manifests/batch")
        {
            // Exercise the Worker's own 404 without synthesizing any response.
            let mut missing = request;
            missing.url.push_str("/unmounted");
            let response = self.inner.send(missing).await.expect("Worker route probe");
            assert_eq!(response.status, 404);
            return Ok(response);
        }
        self.inner.send(request).await
    }

    fn open_socket(
        &self,
        request: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        self.inner.open_socket(request, listener)
    }
}

struct Signers(DeviceDirectory);

impl SignerResolver for Signers {
    fn public_key(&self, device_id: &str) -> Option<Vec<u8>> {
        self.0.signing_key(device_id).map(<[u8]>::to_vec)
    }
}

fn protocol_session(
    server: &Server,
    at: usize,
    transport: Arc<dyn Transport>,
    store: &Arc<dyn SecureStore>,
) -> Arc<AuthSession> {
    let descriptor = DeviceDescriptor {
        name: format!("harness-{at}"),
        platform: DevicePlatform::Macos,
        form_factor: None,
        os_version: None,
        app_version: "1.0.0".into(),
        vault_id: None,
    };
    let identity = ClientIdentity::new("desktop", &descriptor.app_version).unwrap();
    let mut client = HttpClient::new(transport, &server.url, identity);
    if server.boot["private"] == true {
        client = client.with_private_wire();
    }
    Arc::new(AuthSession::from_client(
        client,
        store.clone(),
        descriptor,
        None,
    ))
}

/// One desktop vault signed in as the server's device `at`.
struct Device {
    _dir: tempfile::TempDir,
    vault: PathBuf,
    db: Db,
    core: Arc<Vault>,
    store: Arc<dyn SecureStore>,
    clock_id: String,
    secret: Vec<u8>,
    registered: String,
    session: Arc<AuthSession>,
    wire: Arc<Wire>,
}

impl Device {
    fn new(server: &Server, at: usize) -> Self {
        let boot = &server.devices[at];
        let secret = BASE64
            .decode(boot["signingSecretKey"].as_str().unwrap())
            .unwrap();
        let store = device_key::with_device_key();
        store
            .set(SecureStoreKey::DeviceSigningKey, secret.clone())
            .unwrap();
        let token = boot["accessToken"].as_str().unwrap().as_bytes().to_vec();
        store.set(SecureStoreKey::AccessToken, token).unwrap();
        store
            .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let vault = dir.path().join("vault");
        let data = vault.join(".memry").join("core");
        std::fs::create_dir_all(&data).unwrap();
        // Each device mints its own local id and binds it to the one server vault, as a device that
        // downloaded the vault does (#7246): a request that names the local id is in another scope.
        let core =
            Vault::open(format!("harness-{at}"), data.to_string_lossy().into_owned()).unwrap();
        let wire = Wire::new(server);
        let session = protocol_session(server, at, wire.clone(), &store);
        Self {
            _dir: dir,
            vault,
            db: core.db_handle(),
            core: Arc::new(core),
            store,
            clock_id: keys::local_device_id_hex(&secret[32..]).unwrap(),
            secret,
            registered: boot["deviceId"].as_str().unwrap().to_owned(),
            session,
            wire,
        }
    }

    /// A fresh transfer object, as after a restart: nothing of an earlier one survives.
    async fn transfer(&self) -> AttachmentTransfer {
        let http = self.session.http();
        let directory = device_directory(&http).await.expect("the device list");
        AttachmentTransfer::new(
            http,
            VAULT_ID,
            Zeroizing::new(keys::derive_vault_key(&MASTER_KEY).unwrap().to_vec()),
            DeviceSigner::new(&self.registered, self.secret.clone()).unwrap(),
            Arc::new(Signers(directory)),
            sanitize_filename,
        )
    }

    fn write(&self, rel: &str, bytes: &[u8]) -> PathBuf {
        let path = self.vault.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, bytes).unwrap();
        path
    }

    async fn upload(&self, rel: &str, reusable: &[String]) -> Result<String, TransferError> {
        let file = open_vault_file(&self.vault, rel)
            .unwrap()
            .expect("the file");
        let name = Path::new(rel).file_name().unwrap().to_str().unwrap();
        let uploaded = self
            .transfer()
            .await
            .upload_file(file, name, reusable, None)
            .await?;
        Ok(uploaded.attachment_id)
    }
}

/// Bytes where every 48-byte window is distinct, so a window found on the wire is a leak.
fn content(len: usize, seed: u64) -> Vec<u8> {
    let mut state = seed | 1;
    (0..len)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 24) as u8
        })
        .collect()
}

/// Asserts no request body carries a 48-byte window of `plain`, one window per 64 KiB.
fn assert_only_ciphertext(sent: &[Sent], plain: &[u8]) {
    let head = |bytes: &[u8]| u64::from_le_bytes(bytes[..8].try_into().unwrap()) as usize & 0xFFFF;
    let offsets: Vec<usize> = (0..plain.len().saturating_sub(48))
        .step_by(64 * 1024)
        .collect();
    // Each window's first 8 bytes, hashed down to 16 bits: a body is scanned once, and a full
    // compare runs only where a window could start.
    let mut could_start = vec![false; 1 << 16];
    for &at in &offsets {
        could_start[head(&plain[at..])] = true;
    }
    for request in sent {
        for start in 0..request.body.len().saturating_sub(47) {
            let candidate = &request.body[start..start + 48];
            if !could_start[head(candidate)] {
                continue;
            }
            for &at in &offsets {
                assert!(
                    candidate != &plain[at..at + 48],
                    "{} {} carries plaintext from offset {at}",
                    request.method,
                    request.path
                );
            }
        }
    }
}

fn routes(sent: &[Sent]) -> Vec<String> {
    sent.iter()
        .map(|s| format!("{} {}", s.method, s.path))
        .collect()
}

fn chunk_gets(sent: &[Sent]) -> Vec<String> {
    sent.iter()
        .filter_map(|s| s.path.strip_prefix("/sync/attachments/chunks/"))
        .map(str::to_owned)
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_20_mib_file_lands_byte_identical_and_only_ciphertext_leaves() {
    let mut server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let before = entitlements::usage(&mut server);
    let plain = content(20 * MIB, 7);
    a.write(REL, &plain);

    let id = a.upload(REL, &[]).await.expect("the upload");

    let sent = a.wire.sent();
    assert_only_ciphertext(&sent, &plain);
    let upload: Vec<Sent> = sent
        .into_iter()
        .filter(|s| s.path.starts_with("/sync/attachments/"))
        .collect();
    let session = serde_json::from_slice::<Value>(&upload[0].body).unwrap();
    assert_eq!(session["attachmentId"], id.as_str(), "{session}");
    assert_eq!(session["chunkCount"], 3);
    let name = if server.boot["private"] == true {
        "attachment"
    } else {
        "big.bin"
    };
    assert_eq!(session["filename"], name);
    let wire_bytes: usize = upload
        .iter()
        .filter(|s| s.method == "PUT")
        .map(|s| s.body.len())
        .sum();
    assert_eq!(wire_bytes, plain.len() + 3 * 40);
    assert_eq!(session["totalSize"], plain.len());
    assert_eq!(session["encryptedSize"], wire_bytes);
    let charged = entitlements::usage(&mut server);
    assert!(charged.used >= before.used + wire_bytes as u64);
    let complete = upload.last().unwrap();
    let mut puts: Vec<String> = routes(&upload[1..upload.len() - 1]);
    puts.sort();
    let sid = complete.path.split('/').nth(4).unwrap().to_owned();
    // Fresh upload skips the redundant `GET /upload/:sid` status probe: initiate,
    // the chunk PUTs, and `complete` carrying the signed manifest. No separate manifest PUT.
    assert_eq!(
        routes(&upload[..1]),
        ["POST /sync/attachments/upload/initiate".to_owned()]
    );
    assert_eq!(
        puts,
        (0..3)
            .map(|i| format!("PUT /sync/attachments/upload/{sid}/chunk/{i}"))
            .collect::<Vec<_>>()
    );
    assert_eq!(complete.method, "POST");
    let body = serde_json::from_slice::<Value>(&complete.body).unwrap();
    let keys: BTreeSet<&str> = body
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        keys,
        BTreeSet::from([
            "encryptedFileKey",
            "encryptedManifest",
            "keyNonce",
            "manifestNonce",
            "manifestSignature",
            "signerDeviceId",
        ])
    );

    let dir = b.vault.join("attachments/note-1");
    let landed = b
        .transfer()
        .await
        .download_to_file(&id, DownloadTarget::Dir(dir.clone()))
        .await
        .expect("the download");
    assert_eq!(landed.path, dir.join("big.bin"));
    assert!(
        std::fs::read(&landed.path).unwrap() == plain,
        "byte-identical"
    );
    let left: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(left, ["big.bin"], "no partial or sidecar stays behind");

    a.wire.clear();
    let again = a.upload(REL, std::slice::from_ref(&id)).await.unwrap();
    assert_eq!(entitlements::usage(&mut server), charged);
    assert_eq!(again, id, "the same bytes reuse the attachment id");
    assert_eq!(
        routes(&a.wire.sent())
            .into_iter()
            .filter(|r| r.contains("/sync/attachments/"))
            .collect::<Vec<_>>(),
        [format!("GET /sync/attachments/{id}/manifest")],
        "a reused file uploads nothing"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_interrupted_download_resumes_at_chunk_2_and_never_replaces_the_good_file() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let plain = content(20 * MIB, 11);
    a.write(REL, &plain);
    let id = a.upload(REL, &[]).await.unwrap();
    let dest = b.write(REL, b"the good file this device already has");
    let hashes = chunk_hashes(&b, &id).await;

    let second = hashes[1].clone();
    let is_second =
        move |request: &HttpRequest| request.url.ends_with(&format!("/chunks/{second}"));
    // Hold chunk 1 until sibling chunks 0 and 2 land, then cut chunk 1; under
    // parallel 4-chunk downloads, cutting immediately at t=0 can fail before any
    // sibling completes its HTTP transfer.
    let held = b.wire.hold(is_second.clone());
    b.wire.cut(is_second);
    let release = Arc::clone(&held);
    let on_progress: memry_core::sync::attachments::upload::OnProgress = Arc::new(move |step| {
        if step.phase == memry_core::sync::attachments::upload::TransferPhase::Decrypting
            && step.chunks_completed >= 2
        {
            release.release();
        }
    });
    let error = b
        .transfer()
        .await
        .download_landing(
            &id,
            DownloadTarget::Path(dest.clone()),
            || async { Ok(memry_core::sync::attachments::download::LandingDecision::Land) },
            Some(on_progress),
        )
        .await
        .expect_err("the connection closes after sibling chunks land");
    assert!(error.is_resumable(), "{error}");
    assert_eq!(
        std::fs::read(&dest).unwrap(),
        b"the good file this device already has",
        "a partial never replaces the file"
    );
    let partial = dest.with_file_name(format!(".{id}.big.bin.mrypart"));
    let sidecar = dest.with_file_name(format!(".{id}.big.bin.mrypart.json"));
    assert!(partial.exists(), "partial stays for resume");
    let checksum = hex_sha256(&plain);
    let sidecar_raw = std::fs::read_to_string(&sidecar).unwrap();
    let sidecar_json: Value = serde_json::from_str(&sidecar_raw).unwrap();
    assert_eq!(sidecar_json["attachmentId"], id.as_str());
    assert_eq!(sidecar_json["checksum"], checksum.as_str());
    assert_eq!(sidecar_json["chunkCount"], 3);
    // Parallel downloads may land chunk 0 alone (v1 contiguous prefix) or chunks 0 and 2
    // before chunk 1 fails (v2 completedChunks); either way chunk 0 is recorded and skipped on retry.
    let expected_retry: Vec<String> = match sidecar_json["version"].as_u64() {
        Some(1) => {
            assert_eq!(std::fs::metadata(&partial).unwrap().len(), CHUNK as u64);
            assert_eq!(
                sidecar_raw,
                format!(
                    r#"{{"version":1,"attachmentId":"{id}","checksum":"{checksum}","chunkCount":3,"chunksDone":1,"bytesWritten":{CHUNK}}}"#
                )
            );
            hashes[1..].to_vec()
        }
        Some(2) => {
            let done: Vec<u64> = sidecar_json["completedChunks"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap())
                .collect();
            assert!(done.contains(&0) && !done.contains(&1), "{sidecar_raw}");
            hashes
                .iter()
                .enumerate()
                .filter(|(idx, _)| !done.contains(&(*idx as u64)))
                .map(|(_, h)| h.clone())
                .collect()
        }
        other => panic!("unexpected sidecar version {other:?}: {sidecar_raw}"),
    };

    // The restart: a new transfer over a connection that holds.
    b.wire.cut(|_| false);
    b.wire.clear();
    b.transfer()
        .await
        .download_to_file(&id, DownloadTarget::Path(dest.clone()))
        .await
        .expect("the resumed download");
    let mut fetched = chunk_gets(&b.wire.sent());
    fetched.sort();
    let mut expected_sorted = expected_retry;
    expected_sorted.sort();
    assert_eq!(
        fetched, expected_sorted,
        "already-landed chunks are not fetched again"
    );
    assert!(std::fs::read(&dest).unwrap() == plain, "byte-identical");
    assert!(!partial.exists() && !sidecar.exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_partial_electron_left_resumes_and_a_stale_one_starts_over() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let plain = content(CHUNK + MIB, 13);
    a.write(REL, &plain);
    let id = a.upload(REL, &[]).await.unwrap();
    let hashes = chunk_hashes(&b, &id).await;
    let dest = b.vault.join(REL);
    let partial = dest.with_file_name(format!(".{id}.big.bin.mrypart"));
    let sidecar = dest.with_file_name(format!(".{id}.big.bin.mrypart.json"));
    std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
    let electron = |checksum: &str| {
        format!(
            r#"{{"version":1,"attachmentId":"{id}","checksum":"{checksum}","chunkCount":2,"chunksDone":1,"bytesWritten":{CHUNK}}}"#
        )
    };

    std::fs::write(&partial, &plain[..CHUNK]).unwrap();
    std::fs::write(&sidecar, electron(&hex_sha256(&plain))).unwrap();
    b.wire.clear();
    b.transfer()
        .await
        .download_to_file(&id, DownloadTarget::Path(dest.clone()))
        .await
        .unwrap();
    assert_eq!(
        chunk_gets(&b.wire.sent()),
        hashes[1..],
        "resumed at chunk 1"
    );
    assert!(std::fs::read(&dest).unwrap() == plain);

    std::fs::remove_file(&dest).unwrap();
    std::fs::write(&partial, vec![0u8; CHUNK]).unwrap();
    std::fs::write(&sidecar, electron("another-manifest")).unwrap();
    b.wire.clear();
    b.transfer()
        .await
        .download_to_file(&id, DownloadTarget::Path(dest.clone()))
        .await
        .unwrap();
    let mut fetched = chunk_gets(&b.wire.sent());
    fetched.sort();
    let mut expected = hashes;
    expected.sort();
    assert_eq!(fetched, expected, "a stale partial starts over");
    assert!(std::fs::read(&dest).unwrap() == plain);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_crash_mid_upload_restarts_cleanly_and_the_merge_keeps_every_id() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let plain = content(20 * MIB, 17);
    a.write(REL, &plain);
    let clock = a.clock_id.clone();
    a.db.call(move |conn| {
        let note = notes::NewNote {
            id: "note-1",
            title: "Pictures",
            folder_path: None,
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        };
        notes::create(conn, &note, &clock, 1)?;
        // An id another device added, which this device never uploaded.
        notes::add_attachment_reference(conn, "note-1", "from-a-peer", &clock, 2)?;
        upload_queue::enqueue(conn, "note-1", REL, 3)
    })
    .await
    .unwrap();

    a.wire
        .cut(|request| request.method == "PUT" && request.url.ends_with("/chunk/1"));
    let error = a
        .upload(REL, &[])
        .await
        .expect_err("the upload dies at chunk 1");
    assert!(error.is_resumable(), "{error}");
    let sent = a.wire.sent();
    let initiate = sent
        .iter()
        .find(|s| s.path == "/sync/attachments/upload/initiate")
        .expect("the upload started");
    let lost = serde_json::from_slice::<Value>(&initiate.body).unwrap()["attachmentId"]
        .as_str()
        .unwrap()
        .to_owned();
    // A transient network cut leaves the server session alive for resume instead
    // of burning an `upload_session` rate-limit token on DELETE cancel.
    assert!(
        routes(&sent)
            .iter()
            .all(|r| !r.starts_with("DELETE /sync/attachments/upload/")),
        "transient network error does not cancel the resumable session"
    );
    assert!(
        routes(&sent).iter().all(|r| !r.ends_with("/complete")),
        "no manifest for the dead upload"
    );
    assert!(matches!(
        b.transfer()
            .await
            .download_to_file(&lost, DownloadTarget::Dir(b.vault.join("lost")))
            .await,
        Err(TransferError::Attachment(AttachmentError::Api(
            ApiError::Status { status: 404, .. }
        )))
    ));
    assert_eq!(
        references(&a).await,
        ["from-a-peer"],
        "nothing references the dead id"
    );
    assert!(pending(&a).await, "the queue row waits for the retry");

    a.wire.cut(|_| false);
    let id = a.upload(REL, &[]).await.expect("the retry from the start");
    assert_ne!(id, lost);
    let (rows, before) = note_record_row(&a).await;
    assert_eq!(rows, 1, "the note's create row");
    let clock = a.clock_id.clone();
    let recorded = id.clone();
    let referenced =
        a.db.call(move |conn| {
            record_uploaded(conn, "note-1", REL, REL, &recorded, None, None, &clock, 4)
        })
        .await
        .unwrap();
    assert_eq!(referenced, Recorded::Referenced);
    assert_eq!(references(&a).await, ["from-a-peer".to_owned(), id.clone()]);
    // A record row supersedes the note's older one (`outbox::insert`): one row,
    // newer than the create, carries the new reference to every other device.
    let (rows, pushed) = note_record_row(&a).await;
    assert_eq!(rows, 1);
    assert!(pushed > before, "the new reference is queued for the push");
    assert!(!pending(&a).await, "the queue row is gone");

    let clock = a.clock_id.clone();
    let recorded = id.clone();
    a.db.call(move |conn| {
        record_uploaded(conn, "note-1", REL, REL, &recorded, None, None, &clock, 5)
    })
    .await
    .unwrap();
    assert_eq!(references(&a).await, ["from-a-peer".to_owned(), id.clone()]);
    assert_eq!(
        note_record_row(&a).await,
        (1, pushed),
        "a known id queues nothing"
    );
    assert!(
        routes(&a.wire.sent())
            .iter()
            .all(|r| !r.contains("dereference")),
        "recording a reference frees nothing"
    );

    let landed = b
        .transfer()
        .await
        .download_to_file(&id, DownloadTarget::Dir(b.vault.join("attachments/note-1")))
        .await
        .unwrap();
    assert!(std::fs::read(landed.path).unwrap() == plain);
}

/// The file changes while `initiate` is on the wire, after the pass that hashed it: rewritten
/// inside chunk 1, grown by an append (chunk 2 grows), or cut to two chunks (only the end-of-file
/// summary sees that). No chunk from the first changed one on leaves, no manifest is sent, the
/// session is cancelled, and neither version's plaintext is on the wire.
#[tokio::test(flavor = "multi_thread")]
async fn file_changed_between_passes() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let plain = content(2 * CHUNK + MIB, 19);
    let variants = [
        ("rewrite", 1, content(MIB, 23)),
        ("append", 2, content(MIB, 29)),
        ("truncate", 2, Vec::new()),
    ];
    for (how, first_changed, new_bytes) in variants {
        let rel = format!("attachments/note-1/{how}.bin");
        let path = a.write(&rel, &plain);
        let bytes = new_bytes.clone();
        a.wire.cut(move |request| {
            if request.url.ends_with("/upload/initiate") {
                change(how, &path, &bytes);
            }
            false
        });
        a.wire.clear();

        let error = a.upload(&rel, &[]).await.expect_err(how);

        assert!(
            matches!(error, TransferError::FileChanged),
            "{how}: {error}"
        );
        let sent = a.wire.sent();
        let routes = routes(&sent);
        for index in first_changed..3 {
            let put = format!("/chunk/{index}");
            assert!(
                routes.iter().all(|r| !r.ends_with(&put)),
                "{how}: chunk {index} left the device"
            );
        }
        assert!(
            routes.iter().all(|r| !r.ends_with("/complete")),
            "{how}: a manifest was sent"
        );
        assert!(
            routes
                .iter()
                .any(|r| r.starts_with("DELETE /sync/attachments/upload/")),
            "{how}: the session is cancelled"
        );
        assert_only_ciphertext(&sent, &plain);
        assert_only_ciphertext(&sent, &new_bytes);
    }
}

fn change(how: &str, path: &Path, bytes: &[u8]) {
    let mut file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
    match how {
        "rewrite" => {
            file.seek(SeekFrom::Start(CHUNK as u64)).unwrap();
            file.write_all(bytes).unwrap();
        }
        "append" => {
            file.seek(SeekFrom::End(0)).unwrap();
            file.write_all(bytes).unwrap();
        }
        _ => file.set_len(2 * CHUNK as u64).unwrap(),
    }
    file.sync_all().unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn tampered_partial_with_valid_sidecar() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let plain = content(CHUNK + MIB, 31);
    a.write(REL, &plain);
    let id = a.upload(REL, &[]).await.unwrap();
    let good = b"the good file this device already has";
    let dest = b.write(REL, good);
    let partial = dest.with_file_name(format!(".{id}.big.bin.mrypart"));
    let sidecar = dest.with_file_name(format!(".{id}.big.bin.mrypart.json"));
    // A sidecar that agrees with the manifest and the partial's length, over bytes that do not.
    let mut tampered = plain[..CHUNK].to_vec();
    tampered[4096] ^= 0xff;
    std::fs::write(&partial, &tampered).unwrap();
    let checksum = hex_sha256(&plain);
    std::fs::write(
        &sidecar,
        format!(
            r#"{{"version":1,"attachmentId":"{id}","checksum":"{checksum}","chunkCount":2,"chunksDone":1,"bytesWritten":{CHUNK}}}"#
        ),
    )
    .unwrap();

    let error = b
        .transfer()
        .await
        .download_to_file(&id, DownloadTarget::Path(dest.clone()))
        .await
        .expect_err("the whole-file checksum fails");

    assert!(
        matches!(
            error,
            TransferError::Attachment(AttachmentError::ChecksumMismatch)
        ),
        "{error}"
    );
    assert_eq!(std::fs::read(&dest).unwrap(), good, "the good file stays");
    assert!(
        !partial.exists() && !sidecar.exists(),
        "the next try starts clean"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn two_downloads_to_one_destination_land_once() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let plain = content(CHUNK + MIB, 37);
    a.write(REL, &plain);
    let id = a.upload(REL, &[]).await.unwrap();
    let hashes = chunk_hashes(&b, &id).await;
    let dir = b.vault.join("attachments/note-1");
    let transfer = b.transfer().await;
    b.wire.clear();

    let (first, second) = tokio::join!(
        transfer.download_to_file(&id, DownloadTarget::Dir(dir.clone())),
        transfer.download_to_file(&id, DownloadTarget::Dir(dir.clone())),
    );

    let (first, second) = (first.expect("the first"), second.expect("the second"));
    assert_eq!(first.path, second.path);
    assert_eq!(
        u8::from(first.already_present) + u8::from(second.already_present),
        1,
        "the second waits, then finds the file in place"
    );
    let mut fetched = chunk_gets(&b.wire.sent());
    fetched.sort();
    let mut expected = hashes;
    expected.sort();
    assert_eq!(fetched, expected, "each chunk is fetched once");
    assert!(std::fs::read(&first.path).unwrap() == plain);
    let left: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(left, ["big.bin"], "no partial, sidecar or temp file stays");
}

/// A sync restart builds a new transfer while the stopped one's download still runs (#7137).
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_mid_download_writes_the_partial_from_one_transfer() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let plain = content(CHUNK + MIB, 41);
    a.write(REL, &plain);
    let id = a.upload(REL, &[]).await.unwrap();
    let hashes = chunk_hashes(&b, &id).await;
    let dest = b.vault.join(REL);
    let second = hashes[1].clone();
    let is_second =
        move |request: &HttpRequest| request.url.ends_with(&format!("/chunks/{second}"));
    // An earlier try left chunk 1, so each later one resumes and appends.
    b.wire.cut(is_second.clone());
    b.transfer()
        .await
        .download_to_file(&id, DownloadTarget::Path(dest.clone()))
        .await
        .expect_err("the connection closes after chunk 1");
    b.wire.cut(|_| false);
    let held = b.wire.hold(is_second);
    let download = |transfer: AttachmentTransfer| {
        let (id, dest) = (id.clone(), dest.clone());
        tokio::spawn(async move {
            transfer
                .download_to_file(&id, DownloadTarget::Path(dest))
                .await
        })
    };
    // The stopped runtime's download: chunk 2 is on the wire.
    let stopped = download(b.transfer().await);
    held.reached().await;

    let mut restarted = download(b.transfer().await);
    let early = tokio::time::timeout(Duration::from_secs(5), &mut restarted)
        .await
        .ok();
    let waited = early.is_none();
    held.release();
    let stopped = stopped.await.unwrap();
    let restarted = match early {
        Some(done) => done,
        None => restarted.await,
    }
    .unwrap();

    let landed = std::fs::read(&dest).unwrap();
    assert!(
        landed == plain,
        "the file lands byte-identical ({} bytes of {})",
        landed.len(),
        plain.len()
    );
    assert!(waited, "the restarted download waits for the destination");
    stopped.expect("the stopped runtime's download lands");
    restarted.expect("the restarted runtime's download lands");
    let left: Vec<_> = std::fs::read_dir(dest.parent().unwrap())
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(left, ["big.bin"], "no partial or sidecar stays");
}

/// The checksum covers the file that is renamed into place, not only the bytes this download
/// appended.
#[tokio::test(flavor = "multi_thread")]
async fn a_partial_another_writer_touched_never_lands() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let plain = content(CHUNK + MIB, 43);
    a.write(REL, &plain);
    let id = a.upload(REL, &[]).await.unwrap();
    let hashes = chunk_hashes(&b, &id).await;
    let good = b"the good file this device already has";
    let dest = b.write(REL, good);
    let partial = dest.with_file_name(format!(".{id}.big.bin.mrypart"));
    let second = hashes[1].clone();
    let held = b
        .wire
        .hold(move |request| request.url.ends_with(&format!("/chunks/{second}")));
    let transfer = b.transfer().await;
    let target = DownloadTarget::Path(dest.clone());
    let download = tokio::spawn({
        let id = id.clone();
        async move { transfer.download_to_file(&id, target).await }
    });
    held.reached().await;

    // Wait for parallel chunk 0 to finish writing to the partial before another
    // writer tampers with byte 4096 inside chunk 0.
    for _ in 0..500 {
        if std::fs::metadata(&partial).is_ok_and(|m| m.len() >= CHUNK as u64) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(
        std::fs::metadata(&partial).is_ok_and(|m| m.len() >= CHUNK as u64),
        "chunk 0 landed in partial before tamper"
    );

    // Another writer changes a byte of chunk 1, which this download already wrote.
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .open(&partial)
        .unwrap();
    file.seek(SeekFrom::Start(4096)).unwrap();
    file.write_all(&[!plain[4096]]).unwrap();
    drop(file);
    held.release();
    let error = download.await.unwrap().expect_err("the landed file fails");

    assert!(
        matches!(
            error,
            TransferError::Attachment(AttachmentError::ChecksumMismatch)
        ),
        "{error}"
    );
    assert_eq!(std::fs::read(&dest).unwrap(), good, "the good file stays");
    assert!(!partial.exists(), "the next try starts clean");
}

async fn chunk_hashes(device: &Device, id: &str) -> Vec<String> {
    let dir = tempfile::tempdir().unwrap();
    let landed = device
        .transfer()
        .await
        .download_to_file(id, DownloadTarget::Dir(dir.path().to_path_buf()))
        .await
        .unwrap();
    landed
        .manifest
        .chunks
        .iter()
        .map(|chunk| chunk.encrypted_hash.clone())
        .collect()
}

async fn references(device: &Device) -> Vec<String> {
    device
        .db
        .call(|conn| notes::read_attachment_references(conn, "note-1"))
        .await
        .unwrap()
}

async fn pending(device: &Device) -> bool {
    device
        .db
        .call(|conn| upload_queue::has_pending(conn, "note-1", REL))
        .await
        .unwrap()
}

/// The count and newest id of note-1's record (non-CRDT) outbox rows.
async fn note_record_row(device: &Device) -> (i64, i64) {
    device
        .db
        .call(|conn| {
            conn.query_row(
                "SELECT COUNT(*), COALESCE(MAX(id), 0) FROM outbox
                  WHERE item_type = 'note' AND item_id = 'note-1' AND op <> 'crdt-update'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|error| memry_core::api::errors::StorageError::Failed {
                what: error.to_string(),
            })
        })
        .await
        .unwrap()
}

fn hex_sha256(bytes: &[u8]) -> String {
    memry_core::protocol::attachments::hex_sha256(bytes)
}
