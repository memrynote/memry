//! #8581: one interrupted private transfer, including the raw server volume.
use std::fs;
use std::path::Path;
use std::sync::Arc;

use memry_core::protocol::attachment_upload::{frame_chunks, initiate, put_chunk_presigned};
use memry_core::protocol::attachments::fetch_chunk_presigned;
use memry_core::protocol::http::RetryPolicy;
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
