//! Desktop landing and shared-core manifest re-drive are different clients (#5329).

use std::sync::Arc;
use std::sync::atomic::Ordering;

use memry_core::api::vault::Vault;
use memry_core::domain::attachment_refs;
use memry_core::seams::reachability::Reachable;
use memry_core::sync::attachments::download::{DownloadTarget, LandingDecision};

use crate::{Device, Server, VAULT_ID, chunk_gets, content, routes};

async fn originals(device: &Device) -> Vec<(String, Vec<u8>)> {
    let mut files = Vec::new();
    for i in 0..5 {
        let path = format!("attachments/note-1/f{i}.bin");
        let bytes = content(4096, 101 + 2 * i);
        device.write(&path, &bytes);
        files.push((device.upload(&path, &[]).await.unwrap(), bytes));
    }
    files
}

#[tokio::test(flavor = "multi_thread")]
async fn desktop_announces_before_each_rename_and_probes_presigning_once() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let files = originals(&a).await;
    let transfer = b.transfer().await;
    for (id, bytes) in &files {
        let path = b.vault.join(format!("out-{id}.bin"));
        let mut called = false;
        let landed = transfer
            .download_landing(
                id,
                DownloadTarget::Path(path.clone()),
                || {
                    assert!(!path.try_exists().unwrap());
                    called = true;
                    std::future::ready(Ok(LandingDecision::Land))
                },
                None,
            )
            .await
            .unwrap();
        assert!(called);
        assert_eq!(landed.path, path);
        assert_eq!(std::fs::read(path).unwrap(), *bytes);
    }
    let sent = b.wire.sent();
    assert_eq!(
        sent.iter()
            .filter(|s| s.method == "POST" && s.path == "/sync/attachments/presign-batch")
            .count(),
        1
    );
    assert_eq!(chunk_gets(&sent).len(), files.len());
}

#[tokio::test(flavor = "multi_thread")]
async fn core_redrive_batches_then_falls_back_to_one_get_per_id_on_worker_404() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let files = originals(&a).await;
    // The 404 cooldown is process-wide per vault. Run the supported case first.
    for unmounted in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let vault =
            Vault::open(VAULT_ID.into(), dir.path().to_string_lossy().into_owned()).unwrap();
        let ids: Vec<_> = files.iter().map(|(id, _)| id.clone()).collect();
        vault
            .db_handle()
            .call(move |conn| attachment_refs::merge_note_references(conn, "note-1", Some(&ids)))
            .await
            .unwrap();
        let sync = vault.sync(Arc::clone(&b.session));
        b.wire.clear();
        b.wire.unmount_batch.store(unmounted, Ordering::Relaxed);
        let result = sync.redrive_attachments(Reachable::Wifi).await.unwrap();
        assert_eq!((result.downloaded, result.failed), (5, 0));
        let sent = b.wire.sent();
        let calls = routes(&sent);
        assert_eq!(
            calls
                .iter()
                .filter(|r| r.as_str() == "POST /sync/attachments/manifests/batch")
                .count(),
            1
        );
        let mut singles: Vec<_> = calls
            .into_iter()
            .filter(|r| r.ends_with("/manifest"))
            .collect();
        singles.sort();
        let mut expected = Vec::new();
        for (id, bytes) in &files {
            if unmounted {
                expected.push(format!("GET /sync/attachments/{id}/manifest"));
            }
            assert_eq!(
                std::fs::read(dir.path().join("images").join(id)).unwrap(),
                *bytes
            );
        }
        expected.sort();
        assert_eq!(singles, expected);
        assert_eq!(chunk_gets(&sent).len(), files.len());
    }
}
