//! The progress the attachment transfers tell the renderer (#3535), against the real Worker, with
//! Electron's payloads: `throttlePerTransfer` and the two broadcasters
//! (`sync-attachment-handlers.ts:226-259`) over `uploadAttachment` and `downloadAttachment`'s
//! steps (`attachments.ts:582-620,754-783,1005-1074`). One step per phase and whole percent of
//! the chunks, and a terminal `completed` or `failed` with the last counts.

use memry_core::sync::attachments::download::{DownloadTarget, LandingDecision};
use memry_core::sync::attachments::store::upload_queue;
use memry_core::sync::attachments::upload::TransferPhase::{
    self, Completed, Decrypting, Encrypting, Hashing, Uploading,
};
use std::sync::Arc;

use memry_desktop::sync::attachments::progress_events;
use memry_desktop::sync::attachments::vault_files::DesktopVaultFiles;
use memry_desktop::sync::events::{SyncEvent, TransferStep};

use super::events::{Told, heard, listener};
use super::service::{create_note, start, sync_told};
use super::{Device, MIB, REL, Server, content, references};

fn steps(told: &Told, pick: fn(&SyncEvent) -> Option<&TransferStep>) -> Vec<TransferStep> {
    told.lock()
        .unwrap()
        .iter()
        .filter_map(pick)
        .cloned()
        .collect()
}

fn uploads(event: &SyncEvent) -> Option<&TransferStep> {
    match event {
        SyncEvent::UploadProgress(step) => Some(step),
        _ => None,
    }
}

fn downloads(event: &SyncEvent) -> Option<&TransferStep> {
    match event {
        SyncEvent::DownloadProgress(step) => Some(step),
        _ => None,
    }
}

fn shape(steps: &[TransferStep]) -> Vec<(TransferPhase, u8)> {
    steps
        .iter()
        .map(|step| (step.status, step.progress))
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_queued_upload_tells_each_phase_and_percent_once_then_completed() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    // Three 8 MiB chunks.
    a.write(REL, &content(17 * MIB, 71));
    create_note(&a, "note-1").await;
    a.db.call(|conn| upload_queue::enqueue(conn, "note-1", REL, 2))
        .await
        .unwrap();
    let (told, on_event) = listener();
    let sync = sync_told(&a, on_event);
    start(&a, &sync).await;

    heard(&told, |event| {
        uploads(event)
            .filter(|step| step.status == Completed)
            .cloned()
    })
    .await;

    let told = steps(&told, uploads);
    assert_eq!(
        shape(&told),
        [
            (Hashing, 0),
            (Encrypting, 33),
            (Hashing, 33),
            (Encrypting, 67),
            (Hashing, 67),
            (Encrypting, 100),
            (Uploading, 33),
            (Uploading, 67),
            (Uploading, 100),
            (Completed, 100),
        ]
    );
    let sent = references(&a).await;
    assert_eq!(sent.len(), 1, "one upload referenced");
    assert!(told.iter().all(|step| step.attachment_id == sent[0]));
    // The file block finds its upload by the file (#3535).
    assert!(
        told.iter()
            .all(|step| step.disk_path.as_deref() == Some(REL))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_download_tells_each_decrypted_percent_then_completed() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    a.write(REL, &content(17 * MIB, 72));
    let id = a.upload(REL, &[]).await.expect("the upload");
    let (told, on_event) = listener();

    b.transfer()
        .await
        .download_landing(
            &id,
            DownloadTarget::Dir(b.vault.join("attachments/note-1")),
            || async { Ok(LandingDecision::Land) },
            Some(progress_events(
                on_event,
                SyncEvent::DownloadProgress,
                Arc::new(DesktopVaultFiles::new(b.vault.clone())),
            )),
        )
        .await
        .expect("the download");

    let told = steps(&told, downloads);
    assert_eq!(
        shape(&told),
        [
            (Decrypting, 33),
            (Decrypting, 67),
            (Decrypting, 100),
            (Completed, 100)
        ]
    );
    assert!(told.iter().all(|step| step.attachment_id == id));
    // The file block finds its download by the file it lands at (#3535).
    assert!(
        told.iter()
            .all(|step| step.disk_path.as_deref() == Some(REL))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_download_that_fails_after_a_step_tells_failed() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    a.write(REL, &content(MIB, 73));
    let id = a.upload(REL, &[]).await.expect("the upload");
    let (told, on_event) = listener();

    let landed = b
        .transfer()
        .await
        .download_landing(
            &id,
            DownloadTarget::Dir(b.vault.join("attachments/note-1")),
            || async { Ok(LandingDecision::Superseded) },
            Some(progress_events(
                on_event,
                SyncEvent::DownloadProgress,
                Arc::new(DesktopVaultFiles::new(b.vault.clone())),
            )),
        )
        .await;

    assert!(landed.is_err(), "a superseded download fails");
    assert_eq!(
        shape(&steps(&told, downloads)),
        [(Decrypting, 100), (TransferPhase::Failed, 100)]
    );
}
