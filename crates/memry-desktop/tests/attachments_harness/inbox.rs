//! An Inbox capture's file between two desktops on the real Worker (#3544, #4188), as Electron's
//! `reconcileInboxAttachments` moves it (`inbox/attachment-sync.ts`). A capture's file is under
//! the vault root (`attachments/inbox/<itemId>/<file>`): the sync start uploads it, the capture
//! names the upload, and the device that pulls the capture lands the file at the same path under
//! its own vault root, where the Inbox reads it. Neither desktop keeps a second copy under
//! `.memry/core/images`. A paused or signed-out device uploads nothing; a failed upload stays owed
//! and goes up on the next run.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::domain::inbox::attachments as files;
use memry_core::seams::secure_store::SecureStoreKey;
use memry_core::sync::state::PassTrigger;
use memry_desktop::session::at_rest_key::AtRestKeys;
use memry_desktop::sync::attachments::AttachmentSync;
use memry_desktop::sync::attachments::vault_files::DesktopVaultFiles;
use memry_desktop::sync::backend::{SyncBackend, SyncPasses, VaultSyncBackend};
use memry_desktop::sync::events::SyncEvent;

use super::service::Network;
use super::{Device, Server, VAULT_ID, content};

const FILE: &str = "photo.png";

/// A device's sync as `account::vault_sync` wires it: the driver over the vault root, with
/// attachment sync, telling `events` what it did.
struct Wired {
    _backend: VaultSyncBackend,
    driver: Arc<dyn SyncPasses>,
    network: Arc<Network>,
    events: Arc<Mutex<Vec<SyncEvent>>>,
}

impl Wired {
    async fn of(device: &Device) -> Self {
        device.core.bind_server_vault(VAULT_ID).unwrap();
        let network = Arc::new(Network::default());
        let events = Arc::new(Mutex::new(Vec::new()));
        let told = Arc::clone(&events);
        let auto = Arc::new(AtomicBool::new(true));
        let attachments = AttachmentSync::new(
            device.db.clone(),
            Arc::new(DesktopVaultFiles::new(device.vault.clone())),
            Arc::new(move || auto.load(Ordering::SeqCst)),
            Arc::new(move |event| told.lock().unwrap().push(event.clone())),
            network.as_ref(),
            tokio::runtime::Handle::current(),
        );
        let backend = VaultSyncBackend::new(
            Arc::clone(&device.core),
            Arc::clone(&device.session),
            Arc::clone(&device.store),
            network.clone(),
            Vec::new(),
            Arc::new(|| (true, true)),
            AtRestKeys::new(Arc::clone(&device.store)),
        )
        .with_vault_root(device.vault.clone())
        .with_attachments(attachments);
        let driver = backend.open(Vec::new()).await.unwrap();
        Self {
            _backend: backend,
            driver,
            network,
            events,
        }
    }

    async fn pass(&self) {
        let report = self.driver.run_pass(PassTrigger::Explicit).await;
        assert!(report.is_some(), "the pass ran");
    }

    /// The network drops and comes back: Electron reconciles on the reconnect.
    fn reconnect(&self) {
        self.network.set_online(false);
        self.network.set_online(true);
    }

    fn told(&self) -> Vec<(Vec<String>, Vec<String>)> {
        self.events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|event| match event {
                SyncEvent::InboxAttachments {
                    uploaded,
                    downloaded,
                } => Some((uploaded.clone(), downloaded.clone())),
                _ => None,
            })
            .collect()
    }
}

/// `device` captures `bytes` as an image, its file under the vault root as the Inbox stores it.
fn capture(device: &Device, bytes: &[u8]) -> String {
    let inbox = device.core.inbox(Arc::clone(&device.store)).unwrap();
    let id = inbox.new_id();
    let rel = format!("attachments/inbox/{id}/{FILE}");
    let path = device.vault.join(&rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, bytes).unwrap();
    inbox
        .capture_file(
            id.clone(),
            "image/png".into(),
            FILE.into(),
            bytes.len() as u64,
            rel,
            None,
            None,
            Some("inline".into()),
        )
        .unwrap();
    id
}

fn attachment_id(device: &Device, id: &str) -> Option<String> {
    let inbox = device.core.inbox(Arc::clone(&device.store)).unwrap();
    inbox
        .get(id.to_owned())
        .unwrap()
        .and_then(|item| item.attachment_id)
}

async fn until_uploaded(device: &Device, id: &str) -> String {
    for _ in 0..600 {
        if let Some(uploaded) = attachment_id(device, id) {
            return uploaded;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("capture {id} never named an upload");
}

/// Waits long enough for a round a trigger started to have run, and checks it uploaded nothing.
async fn stays_unuploaded(device: &Device, id: &str) {
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(attachment_id(device, id), None, "nothing was uploaded");
}

/// The files under `dir`, relative to it; none when it is not there.
fn files_under(dir: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(at) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&at) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else {
                found.push(path.strip_prefix(dir).unwrap().display().to_string());
            }
        }
    }
    found
}

fn core_images(device: &Device) -> Vec<String> {
    files_under(&device.vault.join(".memry").join("core").join("images"))
}

/// A captures a file; sync start uploads it and the capture names the upload, told to the
/// renderer as `inbox:updated`. B pulls the capture and lands the file under its own vault root,
/// at the capture's path. Red before #4188: desktop never ran the Inbox pass, so the capture never
/// named an upload and B never got the file.
#[tokio::test(flavor = "multi_thread")]
async fn a_capture_on_a_lands_under_bs_vault_root() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let bytes = content(64 * 1024, 41);
    let id = capture(&a, &bytes);

    let a_sync = Wired::of(&a).await;
    let uploaded = until_uploaded(&a, &id).await;
    a_sync.pass().await;

    let b_sync = Wired::of(&b).await;
    b_sync.pass().await;
    let landed = b.vault.join(format!("attachments/inbox/{id}/{FILE}"));
    for _ in 0..600 {
        if std::fs::read(&landed).is_ok_and(|held| held == bytes) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(std::fs::read(&landed).ok(), Some(bytes), "B holds A's file");
    assert_eq!(attachment_id(&b, &id), Some(uploaded));
    assert_eq!(core_images(&a), Vec::<String>::new(), "no core copy on A");
    assert_eq!(core_images(&b), Vec::<String>::new(), "no core copy on B");
    assert_eq!(a_sync.told(), vec![(vec![id.clone()], Vec::new())]);
    assert!(
        b_sync.told().contains(&(Vec::new(), vec![id])),
        "{:?}",
        b_sync.told()
    );
}

/// A paused device and a signed-out one upload nothing, whatever runs the pass.
#[tokio::test(flavor = "multi_thread")]
async fn paused_or_signed_out_uploads_nothing() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let a_sync = Wired::of(&a).await;
    a_sync.driver.pause();
    let id = capture(&a, &content(4096, 7));
    a_sync.reconnect();
    stays_unuploaded(&a, &id).await;

    a.store.delete(SecureStoreKey::AccessToken).unwrap();
    a_sync.driver.resume();
    a_sync.reconnect();
    stays_unuploaded(&a, &id).await;
    assert!(a_sync.told().is_empty(), "{:?}", a_sync.told());
}

/// An upload the network cuts off keeps the capture owed; the next run sends it.
#[tokio::test(flavor = "multi_thread")]
async fn a_failed_upload_goes_up_on_the_next_run() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    a.wire
        .cut(|request| request.url.ends_with("/sync/attachments/upload/initiate"));
    let id = capture(&a, &content(4096, 9));
    let a_sync = Wired::of(&a).await;
    stays_unuploaded(&a, &id).await;
    assert!(
        a.wire
            .sent()
            .iter()
            .any(|sent| sent.path.ends_with("/upload/initiate")),
        "the start run tried the upload"
    );
    let pending = a.db.call(|conn| files::pending_ids(conn)).await.unwrap();
    assert_eq!(pending, vec![id.clone()], "the capture is still owed");

    a.wire.cut(|_| false);
    a_sync.reconnect();
    until_uploaded(&a, &id).await;
}
