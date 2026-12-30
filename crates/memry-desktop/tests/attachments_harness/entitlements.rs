//! Real Worker plan gates, storage accounting and note attachment lifetime (#3560).

use std::sync::Arc;

use memry_core::api::errors::ApiError;
use memry_core::domain::notes;
use memry_core::protocol::attachments::{AttachmentError, fetch_manifest};
use memry_core::protocol::http::{ApiRequest, Auth};
use memry_core::sync::attachments::download::DownloadTarget;
use memry_core::sync::attachments::release::release_due;
use memry_core::sync::attachments::revival::{mark_revived, settle_revived};
use memry_core::sync::attachments::store::{files, upload_queue};
use memry_core::sync::attachments::transfer::TransferError;
use memry_desktop::sync::attachments::vault_files::DesktopVaultFiles;
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::{Device, MIB, REL, Server, content, references, routes, service::create_note};

const INITIATE: &str = "/sync/attachments/upload/initiate";
const MISSING: &str = "00000000000000000000000000000000";

#[derive(Debug, Deserialize, PartialEq, Eq)]
pub(super) struct Usage {
    pub(super) used: u64,
    refs: Vec<u64>,
    holds: u64,
}

pub(super) fn usage(server: &mut Server) -> Usage {
    serde_json::from_value(server.command("attachment-usage")["harnessUsage"].take()).unwrap()
}

fn plan(server: &mut Server, name: &str) {
    let reply = server.command(&format!("attachment-plan {name}"));
    assert_eq!(reply["harnessPlan"], name);
}

#[tokio::test(flavor = "multi_thread")]
async fn plus_counts_plaintext_and_the_worker_decides_without_a_cached_limit() {
    let mut server = Server::launch("scripts/serve.ts");
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    plan(&mut server, "plus");
    let plain = content(6 * MIB, 81);
    let exact = &plain[..5 * MIB];
    a.write(REL, exact);
    let id = a.upload(REL, &[]).await.unwrap();
    let peer = b.transfer().await;
    let landed = peer
        .download_to_file(&id, DownloadTarget::Path(b.vault.join(REL)))
        .await
        .unwrap();
    assert_eq!(landed.manifest.size, exact.len() as u64);
    assert_eq!(landed.manifest.chunks.len(), 1);
    assert!(std::fs::read(landed.path).unwrap() == exact);

    let charged = usage(&mut server);
    a.write(REL, &plain);
    a.wire.clear();
    let error = a.upload(REL, &[]).await.unwrap_err();
    let TransferError::Attachment(AttachmentError::Api(ApiError::Status {
        status,
        code,
        message,
    })) = error
    else {
        panic!("expected the Worker's size refusal, got {error}");
    };
    assert_eq!(status, 413);
    assert_eq!(code.as_deref(), Some("STORAGE_FILE_TOO_LARGE"));
    assert!(message.contains("plus plan file size limit"));
    assert!(routes(&a.wire.sent()).contains(&format!("POST {INITIATE}")));
    assert_eq!(usage(&mut server), charged);

    plan(&mut server, "believer");
    let id = a.upload(REL, &[]).await.unwrap();
    let landed = peer
        .download_to_file(&id, DownloadTarget::Path(b.vault.join(REL)))
        .await
        .unwrap();
    assert_eq!(landed.manifest.size, plain.len() as u64);
    assert!(std::fs::read(landed.path).unwrap() == plain);
}

#[tokio::test(flavor = "multi_thread")]
async fn inactive_free_plan_refuses_initiate_without_charging() {
    let mut server = Server::launch("scripts/serve.ts");
    let a = Device::new(&server, 0);
    let transfer = a.transfer().await;
    plan(&mut server, "free");
    let before = usage(&mut server);
    a.write(REL, &content(1024, 83));
    let file = crate::open_vault_file(&a.vault, REL).unwrap().unwrap();
    a.wire.clear();
    let error = transfer
        .upload_file(file, "big.bin", &[], None)
        .await
        .unwrap_err();
    let TransferError::Attachment(AttachmentError::Api(ApiError::Status { status, code, .. })) =
        error
    else {
        panic!("expected the Worker's payment refusal, got {error}");
    };
    assert_eq!(status, 402);
    assert_eq!(code.as_deref(), Some("SYNC_PAYMENT_REQUIRED"));
    assert_eq!(routes(&a.wire.sent()), [format!("POST {INITIATE}")]);
    assert_eq!(usage(&mut server), before);
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_sync_mount_accepts_a_legacy_initiate_without_encrypted_size() {
    let server = Server::launch("scripts/serve.ts");
    let a = Device::new(&server, 0);
    let http = a.session.http();
    let request = |path: &str| {
        ApiRequest::post(path)
            .auth(Auth::Session)
            .json(&serde_json::json!({
                "attachmentId": "11111111111111111111111111111111", "filename": "probe.bin",
                "totalSize": 1024, "chunkCount": 1
            }))
    };
    assert!(matches!(
        http.send(request("/attachments/upload/initiate")).await,
        Err(ApiError::Status { status: 404, .. })
    ));
    assert_eq!(http.send(request(INITIATE)).await.unwrap().status, 201);
}

#[tokio::test(flavor = "multi_thread")]
async fn manifest_checksum_distinguishes_same_size_content_and_a_missing_candidate() {
    let mut server = Server::start();
    let a = Device::new(&server, 0);
    let bytes = content(64 * 1024, 85);
    a.write(REL, &bytes);
    let id = a.upload(REL, &[]).await.unwrap();
    let transfer = a.transfer().await;
    let remote = transfer.server();
    let (manifest, _) = fetch_manifest(
        remote.http,
        remote.vault_id,
        &id,
        remote.vault_key,
        remote.signers,
    )
    .await
    .unwrap();
    assert_eq!(manifest.checksum, hex::encode(Sha256::digest(&bytes)));
    let b = Device::new(&server, 1);
    let landed = b
        .transfer()
        .await
        .download_to_file(&id, DownloadTarget::Path(b.vault.join(REL)))
        .await
        .unwrap();
    assert_eq!(landed.manifest.size, bytes.len() as u64);
    assert_eq!(landed.manifest.chunks.len(), 1);
    assert!(std::fs::read(landed.path).unwrap() == bytes);
    assert!(matches!(
        fetch_manifest(
            remote.http,
            remote.vault_id,
            MISSING,
            remote.vault_key,
            remote.signers
        )
        .await,
        Err(AttachmentError::Api(ApiError::Status { status: 404, .. }))
    ));

    let copy = "attachments/note-1/copy.bin";
    a.write(copy, &bytes);
    let charged = usage(&mut server);
    a.wire.clear();
    let reused = a.upload(copy, std::slice::from_ref(&id)).await.unwrap();
    assert_eq!(reused, id);
    assert!(
        !a.wire
            .sent()
            .iter()
            .any(|s| s.path == INITIATE || s.method == "PUT")
    );
    assert_eq!(usage(&mut server), charged);

    a.write(REL, &content(bytes.len(), 87));
    a.wire.clear();
    let next = a.upload(REL, &[id.clone(), MISSING.into()]).await.unwrap();
    assert_ne!(next, id);
    let sent = a.wire.sent();
    assert!(routes(&sent).contains(&format!("GET /sync/attachments/{MISSING}/manifest")));
    assert_eq!(
        sent.iter()
            .filter(|s| s.method == "POST" && s.path == INITIATE)
            .count(),
        1
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn note_deletion_refunds_only_its_chunk_after_grace_even_on_replay() {
    const DAY: i64 = 86_400_000;
    let mut server = Server::start();
    let a = Device::new(&server, 0);
    // Keep a second charge so a double refund cannot hide behind a zero floor.
    a.write(REL, &content(128 * 1024, 89));
    a.upload(REL, &[]).await.unwrap();
    let before = usage(&mut server);
    let bytes = content(64 * 1024, 91);
    a.write(REL, &bytes);
    let id = a.upload(REL, &[]).await.unwrap();
    let transfer = a.transfer().await;
    let remote = transfer.server();
    let hashes = remote.chunk_hashes(&id).await.unwrap().unwrap();
    let charged = usage(&mut server);
    assert_eq!(charged.refs, [1, 1]);
    let refund = bytes.len() as u64 + 40;
    assert!(charged.used >= before.used + refund);
    create_note(&a, "note-1").await;
    let clock = a.clock_id.clone();
    a.db.call(move |conn| {
        notes::add_attachment_reference(conn, "note-1", &id, &clock, 2)?;
        notes::delete(conn, "note-1", &clock, 1000).map(drop)
    })
    .await
    .unwrap();
    let early = release_due(&a.db, remote, None, 1000 + 29 * DAY)
        .await
        .unwrap();
    assert_eq!(early.settled, 0);
    assert!(early.deferred.is_empty());
    assert_eq!(usage(&mut server), charged);
    let due = release_due(&a.db, remote, None, 1000 + 31 * DAY)
        .await
        .unwrap();
    assert_eq!(due.settled, 1, "{due:?}");
    let after = usage(&mut server);
    assert_eq!(after.used, charged.used - refund);
    let mut counts = after.refs.clone();
    counts.sort_unstable();
    assert_eq!(counts, [0, 1]);
    remote.dereference(&hashes).await.unwrap();
    assert_eq!(usage(&mut server), after);
}

#[tokio::test(flavor = "multi_thread")]
async fn revival_requeues_only_the_freed_file_and_leaves_no_hold_or_charge() {
    const LIVE: &str = "attachments/note-1/live.bin";
    let mut server = Server::start();
    let a = Device::new(&server, 0);
    create_note(&a, "note-1").await;
    a.write(REL, &content(32768, 93));
    a.write(LIVE, &content(32768, 95));
    let freed = a.upload(REL, &[]).await.unwrap();
    let live = a.upload(LIVE, &[]).await.unwrap();
    let transfer = a.transfer().await;
    let remote = transfer.server();
    let hashes = remote.chunk_hashes(&freed).await.unwrap().unwrap();
    let clock = a.clock_id.clone();
    let stored = live.clone();
    a.db.call(move |conn| {
        for (path, id) in [(REL, freed), (LIVE, stored)] {
            notes::add_attachment_reference(conn, "note-1", &id, &clock, 2)?;
            files::record(conn, "note-1", path, &id, None, 2)?;
        }
        mark_revived(conn, "note-1", 3)
    })
    .await
    .unwrap();
    remote.dereference(&hashes).await.unwrap();
    let before = usage(&mut server);
    let vault = Arc::new(DesktopVaultFiles::new(a.vault.clone()));
    let report = settle_revived(&a.db, remote, vault.clone(), &a.clock_id)
        .await
        .unwrap();
    assert_eq!(
        (report.settled, report.queued, report.freed),
        (1, 1, 1),
        "{report:?}"
    );
    assert_eq!(
        a.db.read(upload_queue::list_all).await.unwrap(),
        [("note-1".to_owned(), REL.to_owned())]
    );
    assert_eq!(references(&a).await, [live]);
    assert_eq!(before.holds, 0);
    assert_eq!(usage(&mut server), before);
    a.wire.clear();
    let again = settle_revived(&a.db, remote, vault, &a.clock_id)
        .await
        .unwrap();
    assert_eq!(again.settled, 0);
    assert!(a.wire.sent().is_empty());
}
