//! Canvas images and board covers between two devices against the real Worker (Step 30f, #3547):
//! each device runs the shipped backend with the canvas mirror, the canvas pre-push hook and its
//! attachment sync, as `account/vault_sync.rs` wires them.
//!
//! | Test                                                                  | Electron                      |
//! | --------------------------------------------------------------------- | ----------------------------- |
//! | a canvas image holds its chunks before the push and lands on the peer | `holdCanvasAssetsForPush`, `ensureAssetsPresent` |
//! | a board cover uploads on one device and lands on the other            | `reconcileHomeCovers`         |
//! | with no sync running, new image bytes are refused and nothing written | `canUploadCanvasAssets`       |

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use memry_core::api::auth::ensure_device_identity;
use memry_core::domain::canvas;
use memry_core::sync::state::PassTrigger;
use memry_desktop::canvas::asset_sync::{CanvasHolds, upload_asset};
use memry_desktop::canvas::assets::{AssetError, CanvasUploadAssetInput};
use memry_desktop::canvas::mirror::CanvasMirror;
use memry_desktop::canvas::service::{CanvasCreateInput, CanvasService, CanvasUpdateInput};
use memry_desktop::home::cover_bytes::sync_cover_bytes;
use memry_desktop::home::covers::{CoverImage, SetCoverOutcome};
use memry_desktop::home::{HomeBoards, HomePageCreateInput};
use memry_desktop::session::at_rest_key::AtRestKeys;
use memry_desktop::sync::attachments::AttachmentSync;
use memry_desktop::sync::backend::{SyncBackend, SyncPasses, VaultSyncBackend};
use memry_desktop::vault::covers::cover_file_path;
use serde_json::json;

use super::service::{Network, on, sync_on};
use super::{Device, Server, VAULT_ID, content, routes};

const NOW: i64 = 1_765_000_000_000;
const HOLDS: &str = "POST /sync/attachments/holds";

fn keep(_: &Path) -> Result<(), String> {
    Ok(())
}

/// One device's canvases and boards, with its sync backend open.
struct Synced {
    canvases: Arc<CanvasService>,
    boards: Arc<HomeBoards>,
    driver: Arc<dyn SyncPasses>,
    _sync: AttachmentSync,
    _backend: VaultSyncBackend,
}

async fn synced(device: &Device) -> Synced {
    device.core.bind_server_vault(VAULT_ID).unwrap();
    ensure_device_identity(Arc::clone(&device.store)).unwrap();
    let network = Arc::new(Network::default());
    let sync = sync_on(device, &on(), &network);
    let canvases = Arc::new(CanvasService::new(
        device.vault.clone(),
        device.core.canvases(Arc::clone(&device.store)).unwrap(),
        device.core.search(None).unwrap().index_handle(),
        keep,
    ));
    let boards = Arc::new(HomeBoards::new(
        device.vault.clone(),
        device.core.home_pages(Arc::clone(&device.store)).unwrap(),
    ));
    let mirror = CanvasMirror {
        service: Arc::clone(&canvases),
        synced: Arc::new(|_| {}),
    };
    let holds = CanvasHolds::new(Arc::clone(&canvases), Arc::clone(&device.store));
    let backend = VaultSyncBackend::new(
        Arc::clone(&device.core),
        Arc::clone(&device.session),
        Arc::clone(&device.store),
        network.clone(),
        Vec::new(),
        Arc::new(|| (true, true)),
        AtRestKeys::new(Arc::clone(&device.store)),
    )
    .with_attachments(sync.clone())
    .with_observer(Arc::new(mirror))
    .with_pre_push_hook(canvas::ITEM_TYPE, Arc::new(holds));
    let driver = backend.open(Vec::new()).await.unwrap();
    Synced {
        canvases,
        boards,
        driver,
        _sync: sync,
        _backend: backend,
    }
}

/// Polls until `path` holds a file (the restore runs on its own task).
async fn landed(path: &Path) -> Vec<u8> {
    for _ in 0..600 {
        if let Ok(bytes) = std::fs::read(path) {
            return bytes;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("never landed: {}", path.display());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_canvas_image_holds_its_chunks_before_the_push_and_lands_on_the_peer() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let (one, two) = (synced(&a).await, synced(&b).await);
    assert!(one.canvases.can_upload_assets(), "sync runs on A");

    let created = one
        .canvases
        .create(
            &CanvasCreateInput {
                title: Some("Board".into()),
                ..Default::default()
            },
            NOW,
        )
        .unwrap();
    let id = created.canvas.summary.id.clone();
    let png = content(64 * 1024, 30);
    let input = CanvasUploadAssetInput {
        canvas_id: id.clone(),
        file_id: "f1".into(),
        mime_type: "image/png".into(),
        data: png.clone(),
    };
    let uploaded = upload_asset(Arc::clone(&one.canvases), input, NOW)
        .await
        .unwrap();
    assert!(!uploaded.deduped, "new bytes went up");
    assert!(!uploaded.descriptor.chunk_hashes.is_empty());
    let scene = json!({
        "type": "excalidraw",
        "version": 2,
        "source": "memry",
        "elements": [{ "id": "i1", "type": "image", "fileId": "f1" }],
        "appState": {},
        "files": { "f1": { "id": "f1", "mimeType": "image/png", "dataURL": uploaded.reference } }
    });
    let update = CanvasUpdateInput {
        id: id.clone(),
        scene: Some(scene.to_string()),
        expected_sha256: created.canvas.sha256.clone(),
        ..Default::default()
    };
    one.canvases.update(&update, NOW + 1).unwrap();

    a.wire.clear();
    one.driver.run_pass(PassTrigger::Explicit).await;
    let sent = routes(&a.wire.sent());
    let held = sent.iter().position(|route| route == HOLDS);
    let pushed = sent.iter().position(|route| route.contains("/sync/push"));
    assert!(
        matches!((held, pushed), (Some(h), Some(p)) if h < p),
        "the image is held before the scene goes out: {sent:?}"
    );

    two.driver.run_pass(PassTrigger::Explicit).await;
    let file = b
        .vault
        .join("attachments/canvas-assets")
        .join(&uploaded.descriptor.filename);
    assert_eq!(
        landed(&file).await,
        png,
        "B restored the image byte for byte"
    );
    let reference = two.canvases.asset_ref(&id, "f1").unwrap();
    assert!(reference.is_some(), "B resolves the scene's image");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_board_cover_uploads_on_one_device_and_lands_on_the_other() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let (one, two) = (synced(&a).await, synced(&b).await);
    let board = one
        .boards
        .create(HomePageCreateInput {
            name: "Home".into(),
            icon: None,
            position: None,
            widgets: None,
        })
        .unwrap();
    let png = content(32 * 1024, 31);
    let image = CoverImage {
        filename: "cover.png".into(),
        bytes: png.clone(),
        credit: None,
    };
    let SetCoverOutcome::Saved { .. } = one.boards.set_image(&board.id, image).unwrap() else {
        panic!("the cover was not set");
    };
    sync_cover_bytes(Arc::clone(&one.boards), Some(board.id.clone())).await;
    let cover = one
        .boards
        .get(board.id.clone())
        .unwrap()
        .unwrap()
        .cover
        .unwrap();
    assert!(
        cover.attachment_id.is_some(),
        "the upload is recorded on the cover"
    );

    one.driver.run_pass(PassTrigger::Explicit).await;
    two.driver.run_pass(PassTrigger::Explicit).await;
    let landed_on = sync_cover_bytes(Arc::clone(&two.boards), None).await;
    assert_eq!(landed_on, vec![board.id.clone()]);
    let file = cover_file_path(&b.vault, &board.id, &cover.reference).unwrap();
    assert_eq!(std::fs::read(file).unwrap(), png);
    assert!(
        sync_cover_bytes(Arc::clone(&two.boards), None)
            .await
            .is_empty(),
        "nothing is owed twice"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn with_no_sync_running_new_image_bytes_are_refused_and_nothing_is_written() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    ensure_device_identity(Arc::clone(&a.store)).unwrap();
    let canvases = Arc::new(CanvasService::new(
        a.vault.clone(),
        a.core.canvases(Arc::clone(&a.store)).unwrap(),
        a.core.search(None).unwrap().index_handle(),
        keep,
    ));
    assert!(!canvases.can_upload_assets());
    let input = CanvasUploadAssetInput {
        canvas_id: "c1".into(),
        file_id: "f1".into(),
        mime_type: "image/png".into(),
        data: content(1024, 32),
    };
    let refused = upload_asset(canvases, input, NOW).await;
    assert!(matches!(refused, Err(AssetError::UploadUnavailable)));
    assert!(!a.vault.join("attachments/canvas-assets").exists());
}
