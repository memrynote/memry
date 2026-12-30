//! #8581: one interrupted private transfer, including the raw server volume.
#[path = "enrolled.rs"]
mod enrolled;

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use async_trait::async_trait;
use memry_core::api::errors::TransportError;
use memry_core::api::sync::VaultSync;
use memry_core::domain::{attachment_uploads, notes};
use memry_core::protocol::attachment_upload::{frame_chunks, initiate, put_chunk_presigned};
use memry_core::protocol::attachments::fetch_chunk_presigned;
use memry_core::protocol::http::RetryPolicy;
use memry_core::protocol::types::Declaration;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::sync::attachments::download::DownloadTarget;
use memry_core::sync::attachments::upload::{OnProgress, TransferPhase};
use serde_json::{Value, json};

use super::{CHUNK, Device, Server, content, routes};

const NAME: &str = "sender-marker-8581-receipt.bin";
const CONTENT: &str = "content-marker-8581-private-file";
const SCRIPT: &str = "scripts/serve-attachments.ts";

pub(super) fn check_markers(bytes: &[u8]) {
    for marker in [NAME, CONTENT] {
        assert!(
            !bytes
                .windows(marker.len())
                .any(|part| part == marker.as_bytes()),
            "plaintext marker escaped the client"
        );
    }
}

fn scan(dir: &Path) {
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        check_markers(entry.file_name().to_string_lossy().as_bytes());
        if entry.file_type().unwrap().is_dir() {
            scan(&entry.path());
        } else {
            check_markers(&fs::read(entry.path()).unwrap());
        }
    }
}

#[tokio::test]
async fn private_sender_uses_an_opaque_name_even_on_failure_and_refuses_object_urls() {
    let server = Server::launch(SCRIPT);
    let sender = Device::new(&server, 0);
    let http = sender.session.http();
    let chunk = frame_chunks(CONTENT.as_bytes(), &[7; 32], CHUNK, |_| vec![1; 24])
        .unwrap()
        .remove(0);
    sender.wire.cut(|_| true);
    let result = initiate(
        &http,
        super::VAULT_ID,
        "id",
        NAME,
        CONTENT.len() as u64,
        std::slice::from_ref(&chunk.reference),
        RetryPolicy::never(),
    )
    .await;
    assert!(result.is_err());
    let other = "http://127.0.0.1:1/object";
    assert!(put_chunk_presigned(&http, other, &chunk).await.is_err());
    assert!(fetch_chunk_presigned(&http, other).await.is_err());
    let sent = sender.wire.sent();
    assert_eq!(routes(&sent), ["POST /sync/attachments/upload/initiate"]);
    check_markers(&sent[0].body);
    assert_eq!(
        serde_json::from_slice::<Value>(&sent[0].body).unwrap()["filename"],
        "attachment"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn resumes_after_server_crash_without_exposing_the_name_or_content() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().to_str().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[path]);
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let mut plain = content(CHUNK + 512, 8581);
    plain[..CONTENT.len()].copy_from_slice(CONTENT.as_bytes());
    let file = a.write(NAME, &plain);
    let resume = a.vault.join("resume");
    let last = |r: &super::HttpRequest| r.url.ends_with("/chunk/1");
    let gate = a.wire.hold(last);
    a.wire.cut(last);
    let on_progress: OnProgress = Arc::new(move |step| {
        if step.phase == TransferPhase::Uploading && step.chunks_completed == 1 {
            gate.release();
        }
    });
    let result = a
        .transfer()
        .await
        .with_resume_dir(resume.clone())
        .upload_file(fs::File::open(&file).unwrap(), NAME, &[], Some(on_progress))
        .await;
    let sent = a.wire.sent();
    let init = sent
        .iter()
        .find(|s| s.path.ends_with("/upload/initiate"))
        .unwrap();
    let init: Value = serde_json::from_slice(&init.body).unwrap();
    assert_eq!(init["filename"], "attachment");
    let error = result.unwrap_err();
    assert!(error.is_resumable(), "{error}");
    let session = sent
        .iter()
        .find_map(|s| s.path.strip_suffix("/chunk/0"))
        .unwrap();
    assert_eq!(
        server.command("sessions")["harnessSessions"],
        json!([{"filename":"attachment"}])
    );
    let data = root.path().join("data");
    assert!(data.join("sync.sqlite").is_file());
    assert!(root.path().join("server.log").is_file());
    scan(&data);
    check_markers(&fs::read(root.path().join("server.log")).unwrap());
    server.crash();
    let port = server.url.rsplit_once(':').unwrap().1;
    let mut reopened = Server::launch_with(SCRIPT, &[path, port]);
    assert_eq!(reopened.url, server.url);

    a.wire.cut(|_| false);
    a.wire.clear();
    let upload = a
        .transfer()
        .await
        .with_resume_dir(resume)
        .upload_file(fs::File::open(file).unwrap(), NAME, &[], None)
        .await
        .unwrap();
    assert_eq!(init["attachmentId"], upload.attachment_id);
    let resumed = a.wire.sent();
    let requests: Vec<_> = routes(&resumed)
        .into_iter()
        .filter(|s| s.contains("/attachments/"))
        .collect();
    assert_eq!(
        requests,
        [
            format!("GET {session}"),
            format!("PUT {session}/chunk/1"),
            format!("POST {session}/complete")
        ]
    );
    let landed = b
        .transfer()
        .await
        .download_to_file(&upload.attachment_id, DownloadTarget::Dir(b.vault.clone()))
        .await
        .unwrap();
    assert_eq!(landed.path, b.vault.join(NAME));
    assert_eq!(landed.manifest.filename, NAME);
    assert!(fs::read(landed.path).unwrap() == plain);
    for request in sent.iter().chain(&resumed).chain(&b.wire.sent()) {
        check_markers(request.path.as_bytes());
        check_markers(&request.body);
    }
    assert_eq!(reopened.command("sessions")["harnessSessions"], json!([]));
    scan(&data);
    check_markers(&fs::read(root.path().join("server.log")).unwrap());
}

async fn queue_note(a: &Device, plain: &[u8]) -> (Arc<VaultSync>, String, String) {
    a.core.bind_server_vault(super::VAULT_ID).unwrap();
    let note = a
        .core
        .notes_writer(a.store.clone())
        .unwrap()
        .create("Queue".into(), None)
        .unwrap();
    let sync = a
        .core
        .bound_sync(a.session.clone(), Declaration::desktop())
        .unwrap();
    let id = sync
        .upload_attachment(
            note.clone(),
            NAME.into(),
            "application/octet-stream".into(),
            plain.to_vec(),
        )
        .await
        .unwrap();
    (sync, note, id)
}

async fn check_queued_file(a: &Device, b: &Device, note: String, id: &str, plain: &[u8]) {
    assert_eq!(
        a.db.call_blocking(move |conn| notes::read_attachment_references(conn, &note))
            .unwrap(),
        [id]
    );
    assert!(
        a.db.call_blocking(|conn| attachment_uploads::pending_ids(conn))
            .unwrap()
            .is_empty()
    );
    let landed = b
        .transfer()
        .await
        .download_to_file(id, DownloadTarget::Dir(b.vault.clone()))
        .await
        .unwrap();
    assert_eq!(landed.manifest.filename, NAME);
    assert_eq!(fs::read(landed.path).unwrap(), plain);
}

#[tokio::test(flavor = "multi_thread")]
async fn queued_note_survives_the_loss_of_its_first_manifest_put() {
    let mut server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let private = server.boot["private"] == true;
    let plain = content(4117, 8581);
    a.wire
        .cut(|r| r.method == "PUT" && r.url.ends_with("/manifest"));
    let (sync, note, id) = queue_note(&a, &plain).await;
    a.wire.cut(|_| false);
    let cut = a
        .wire
        .sent()
        .iter()
        .any(|r| r.method == "PUT" && r.path.ends_with("/manifest"));
    if cut {
        let pending =
            a.db.call_blocking(|conn| attachment_uploads::pending_ids(conn))
                .unwrap();
        assert_eq!(pending, std::slice::from_ref(&id));
        let owner = note.clone();
        assert!(
            a.db.call_blocking(move |conn| notes::read_attachment_references(conn, &owner))
                .unwrap()
                .is_empty()
        );
    } else {
        assert!(private, "Cloud still publishes with a separate PUT");
    }
    let mut drains = Vec::new();
    let mut usage = Vec::new();
    for _ in 0..4 {
        let result = sync.upload_queued_attachments().await.unwrap();
        drains.push((result.uploaded, result.refused));
        usage.push(server.command("attachment-usage")["harnessUsage"].clone());
    }
    assert_eq!(
        drains,
        [(u32::from(cut), 0), (0, 0), (0, 0), (0, 0)],
        "{usage:?}"
    );
    assert!(usage.iter().all(|sample| sample == &usage[0]));
    let mut counts: Vec<u64> = serde_json::from_value(usage[0]["refs"].clone()).unwrap();
    counts.sort_unstable();
    assert_eq!(counts, if private { vec![1] } else { vec![0, 1] });
    assert!((4157..8314).contains(&usage[0]["used"].as_u64().unwrap()));
    if private {
        assert_eq!(server.command("sessions")["harnessSessions"], json!([]));
        assert_eq!(
            a.wire
                .sent()
                .iter()
                .filter(|r| r.path.ends_with("/upload/initiate"))
                .count(),
            1
        );
    }
    check_queued_file(&a, &b, note, &id, &plain).await;
}

struct LostCompletion {
    wire: Arc<super::Wire>,
    committed: AtomicBool,
}

#[async_trait]
impl Transport for LostCompletion {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let complete = request.url.ends_with("/complete");
        let reply = self.wire.send(request).await?;
        if complete && reply.status == 200 && !self.committed.swap(true, Ordering::SeqCst) {
            return Err(TransportError::Offline);
        }
        Ok(reply)
    }

    fn open_socket(
        &self,
        request: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        self.wire.open_socket(request, listener)
    }
}

async fn lost_reply(server: &mut Server, plain: &[u8]) -> (Device, Arc<VaultSync>, String, String) {
    let mut a = Device::new(server, 0);
    let lost = Arc::new(LostCompletion {
        wire: a.wire.clone(),
        committed: AtomicBool::new(false),
    });
    a.session = super::protocol_session(server, 0, lost.clone(), &a.store);
    let (sync, note, id) = queue_note(&a, plain).await;
    assert!(lost.committed.load(Ordering::SeqCst));
    (a, sync, note, id)
}

// #8581: the server committed; the HTTP retry only sees the closed session.
#[tokio::test(flavor = "multi_thread")]
async fn queued_note_survives_a_lost_inline_success_reply() {
    let mut server = Server::launch(SCRIPT);
    let b = Device::new(&server, 1);
    let plain = content(4117, 8581);
    let (a, sync, note, id) = lost_reply(&mut server, &plain).await;
    let charged = server.command("attachment-usage")["harnessUsage"].clone();
    assert_eq!(charged["refs"], json!([1]));
    assert_eq!(server.command("sessions")["harnessSessions"], json!([]));
    let pending =
        a.db.call_blocking(|conn| attachment_uploads::pending_ids(conn))
            .unwrap();
    assert_eq!(pending, std::slice::from_ref(&id));
    assert_eq!(
        fs::read(a.vault.join(".memry/core/images").join(&id)).unwrap(),
        plain
    );

    for first in [true, false, false, false] {
        let result = sync.upload_queued_attachments().await.unwrap();
        assert_eq!((result.uploaded, result.refused), (u32::from(first), 0));
        assert_eq!(server.command("attachment-usage")["harnessUsage"], charged);
    }
    assert_eq!(
        a.wire
            .sent()
            .iter()
            .filter(|r| r.path.ends_with("/upload/initiate"))
            .count(),
        1
    );
    check_queued_file(&a, &b, note, &id, &plain).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn queued_reconciliation_waits_for_a_verified_receipt_and_a_durable_reference() {
    let mut server = Server::launch(SCRIPT);
    let b = Device::new(&server, 1);
    let plain = content(4117, 8581);
    let (a, sync, note, id) = lost_reply(&mut server, &plain).await;
    let charged = server.command("attachment-usage");
    a.wire.clear();
    a.wire.cut(|r| r.url.ends_with("/manifest"));
    let offline = sync.upload_queued_attachments().await.unwrap();
    assert_eq!((offline.uploaded, offline.refused), (0, 0));
    a.wire.cut(|_| false);

    a.db.call_blocking(|conn| {
        conn.execute_batch(
            "CREATE TEMP TRIGGER interrupt_link BEFORE DELETE ON note_attachment_uploads
            BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
        )
        .unwrap();
        Ok(())
    })
    .unwrap();
    let interrupted = sync.upload_queued_attachments().await.unwrap();
    assert_eq!((interrupted.uploaded, interrupted.refused), (0, 0));
    let owner = note.clone();
    let pending =
        a.db.call_blocking(move |conn| {
            conn.execute_batch("DROP TRIGGER interrupt_link").unwrap();
            assert!(notes::read_attachment_references(conn, &owner)?.is_empty());
            attachment_uploads::pending_ids(conn)
        })
        .unwrap();
    assert_eq!(pending, std::slice::from_ref(&id));
    assert_eq!(
        fs::read(a.vault.join(".memry/core/images").join(&id)).unwrap(),
        plain
    );
    assert_eq!(sync.upload_queued_attachments().await.unwrap().uploaded, 1);
    assert!(
        !a.wire
            .sent()
            .iter()
            .any(|r| r.path.contains("/upload/") || r.path.ends_with("/dereference"))
    );
    assert_eq!(server.command("attachment-usage"), charged);
    check_queued_file(&a, &b, note, &id, &plain).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn queued_local_edit_replaces_the_previous_publication_after_a_lost_reply() {
    let mut server = Server::launch(SCRIPT);
    let b = Device::new(&server, 1);
    let (a, sync, note, id) = lost_reply(&mut server, &content(4117, 8581)).await;
    let edited = content(4117, 8582);
    fs::write(a.vault.join(".memry/core/images").join(&id), &edited).unwrap();
    let result = sync.upload_queued_attachments().await.unwrap();
    assert_eq!((result.uploaded, result.refused), (1, 0));
    let usage = server.command("attachment-usage");
    let mut refs: Vec<u64> = serde_json::from_value(usage["harnessUsage"]["refs"].clone()).unwrap();
    refs.sort_unstable();
    assert_eq!(refs, [0, 1]);
    check_queued_file(&a, &b, note, &id, &edited).await;
}

// #8581: a disconnect can lose both completion and a best-effort cancellation.
#[tokio::test(flavor = "multi_thread")]
async fn queued_disconnects_do_not_accumulate_reservations() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().to_str().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[path]);
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let plain = content(4117, 8581);
    a.wire
        .cut(|r| r.url.ends_with("/complete") || r.method == "DELETE");
    let (sync, note, id) = queue_note(&a, &plain).await;
    server.crash();
    let port = server.url.rsplit_once(':').unwrap().1;
    let mut reopened = Server::launch_with(SCRIPT, &[path, port]);
    for _ in 0..2 {
        let result = sync.upload_queued_attachments().await.unwrap();
        assert_eq!((result.uploaded, result.refused), (0, 0));
        assert_eq!(
            reopened.command("attachment-usage")["harnessUsage"],
            json!({"used":4157, "refs":[1], "holds":0})
        );
        assert_eq!(
            reopened.command("sessions")["harnessSessions"],
            json!([{"filename":"attachment"}])
        );
    }
    a.wire.cut(|_| false);
    let result = sync.upload_queued_attachments().await.unwrap();
    assert_eq!((result.uploaded, result.refused), (1, 0));
    assert_eq!(reopened.command("sessions")["harnessSessions"], json!([]));
    let usage = reopened.command("attachment-usage");
    assert_eq!(usage["harnessUsage"]["refs"], json!([1]));
    assert!((4157..8314).contains(&usage["harnessUsage"]["used"].as_u64().unwrap()));
    check_queued_file(&a, &b, note, &id, &plain).await;
}
