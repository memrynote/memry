//! An Inbox capture's file between two desktops on the real Worker (#3544, #4188), as Electron's
//! `reconcileInboxAttachments` moves it (`inbox/attachment-sync.ts`). A capture's file is under
//! the vault root (`attachments/inbox/<itemId>/<file>`): the sync start uploads it, the capture
//! names the upload, and the device that pulls the capture lands the file at the same path under
//! its own vault root, where the Inbox reads it. Neither desktop keeps a second copy under
//! `.memry/core/images`. A paused or signed-out device uploads nothing; a failed upload stays owed
//! and goes up on the next run.

use std::fs::File;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::domain::inbox::attachments as files;
use memry_core::seams::secure_store::SecureStoreKey;
use memry_core::sync::attachments::download::DownloadTarget;
use memry_core::sync::attachments::queue::VaultFiles;
use memry_core::sync::state::PassTrigger;
use memry_desktop::session::at_rest_key::AtRestKeys;
use memry_desktop::sync::attachments::vault_files::DesktopVaultFiles;
use memry_desktop::sync::attachments::{AttachmentSync, AutoDownload};
use memry_desktop::sync::backend::{SyncBackend, SyncPasses, VaultSyncBackend};
use memry_desktop::sync::events::SyncEvent;

use super::service::Network;
use super::{Device, Server, VAULT_ID, content};
use tokio::sync::Semaphore;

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
        let files = Arc::new(DesktopVaultFiles::new(device.vault.clone()));
        Self::over(device, files, Arc::new(|| true)).await
    }

    async fn over(device: &Device, files: Arc<dyn VaultFiles>, auto: AutoDownload) -> Self {
        device.core.bind_server_vault(VAULT_ID).unwrap();
        let network = Arc::new(Network::default());
        let events = Arc::new(Mutex::new(Vec::new()));
        let told = Arc::clone(&events);
        let attachments = AttachmentSync::new(
            device.db.clone(),
            files,
            auto,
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

    /// Waits for the round that landed or uploaded a file to tell it: the event follows the pass,
    /// so it can come after the file is there.
    async fn until_told(&self) {
        for _ in 0..600 {
            if !self.told().is_empty() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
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
/// named an upload and B never got the file. Red before #7246: A uploaded under its local vault id,
/// where neither Electron nor B looks.
#[tokio::test(flavor = "multi_thread")]
async fn a_capture_on_a_lands_under_bs_vault_root() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let bytes = content(64 * 1024, 41);
    let id = capture(&a, &bytes);

    let a_sync = Wired::of(&a).await;
    let uploaded = until_uploaded(&a, &id).await;
    a_sync.pass().await;
    // Electron asks for the file under the bound server vault (#7246): the upload is there.
    let electron = b
        .transfer()
        .await
        .download_to_file(&uploaded, DownloadTarget::Dir(b.vault.join("electron")))
        .await
        .expect("the server vault holds A's manifest");
    assert!(
        std::fs::read(&electron.path).is_ok_and(|held| held == bytes),
        "Electron gets A's bytes"
    );

    let b_sync = Wired::of(&b).await;
    b_sync.pass().await;
    let landed = b.vault.join(format!("attachments/inbox/{id}/{FILE}"));
    for _ in 0..600 {
        if std::fs::read(&landed).is_ok_and(|held| held == bytes) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(
        std::fs::read(&landed).is_ok_and(|held| held == bytes),
        "B holds A's file"
    );
    assert_eq!(attachment_id(&b, &id), Some(uploaded));
    assert_eq!(core_images(&a), Vec::<String>::new(), "no core copy on A");
    assert_eq!(core_images(&b), Vec::<String>::new(), "no core copy on B");
    a_sync.until_told().await;
    assert_eq!(a_sync.told(), vec![(vec![id.clone()], Vec::new())]);
    b_sync.until_told().await;
    assert!(
        b_sync.told().contains(&(Vec::new(), vec![id])),
        "{:?}",
        b_sync.told()
    );
}

/// A capture whose file Electron uploaded, under the bound server vault, lands under B's vault
/// root on B's Inbox pass. Red before #7246: the pass asked for the manifest under B's local vault
/// id and counted the 404 as failed on every pass.
#[tokio::test(flavor = "multi_thread")]
async fn an_electron_upload_named_by_a_capture_lands_under_bs_vault_root() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let bytes = content(64 * 1024, 43);
    let id = capture(&a, &bytes);
    let rel = format!("attachments/inbox/{id}/{FILE}");
    let uploaded = a.upload(&rel, &[]).await.expect("the Electron upload");
    let (item, attachment, device_id) = (
        id.clone(),
        uploaded.clone(),
        a.session.local_device_id().unwrap(),
    );
    a.db.call(move |conn| {
        files::set_attachment_id(conn, &item, &attachment, &device_id, 1)?;
        files::clear_pending(conn, &item)
    })
    .await
    .unwrap();

    Wired::of(&a).await.pass().await;
    let b_sync = Wired::of(&b).await;
    b_sync.pass().await;
    let landed = b.vault.join(&rel);
    for _ in 0..600 {
        if std::fs::read(&landed).is_ok_and(|held| held == bytes) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(
        std::fs::read(&landed).is_ok_and(|held| held == bytes),
        "B holds the file"
    );
    assert_eq!(attachment_id(&b, &id), Some(uploaded));
    b_sync.until_told().await;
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

/// The vault folder, holding the Inbox pass where it asks whether the vault is there: after its
/// pause check, before it reads what is owed. A reconnect runs the download re-drive, which asks
/// [`Self::auto_download`], right before the Inbox pass; that call arms the hold.
struct HeldInbox {
    files: DesktopVaultFiles,
    /// Each download re-drive: the round before the Inbox pass started.
    redrives: Semaphore,
    arm_next: AtomicBool,
    armed: AtomicBool,
    arrived: Semaphore,
    released: Mutex<Receiver<()>>,
}

impl HeldInbox {
    fn new(device: &Device) -> (Arc<Self>, Sender<()>) {
        let (release, released) = channel();
        let held = Arc::new(Self {
            files: DesktopVaultFiles::new(device.vault.clone()),
            redrives: Semaphore::new(0),
            arm_next: AtomicBool::new(false),
            armed: AtomicBool::new(false),
            arrived: Semaphore::new(0),
            released: Mutex::new(released),
        });
        (held, release)
    }

    fn auto_download(&self) -> bool {
        if self.arm_next.swap(false, Ordering::SeqCst) {
            self.armed.store(true, Ordering::SeqCst);
        }
        self.redrives.add_permits(1);
        true
    }

    async fn redrove(&self) {
        self.redrives.acquire().await.unwrap().forget();
    }
}

impl VaultFiles for HeldInbox {
    fn root(&self) -> &Path {
        self.files.root()
    }

    fn open(&self, rel: &str) -> io::Result<File> {
        self.files.open(rel)
    }

    fn list_files(&self, rel_dir: &str) -> io::Result<Vec<String>> {
        self.files.list_files(rel_dir)
    }

    fn is_reachable(&self) -> bool {
        if self.armed.swap(false, Ordering::SeqCst) {
            self.arrived.add_permits(1);
            self.released.lock().unwrap().recv().unwrap();
        }
        self.files.is_reachable()
    }
}

/// A pass that was running when sync paused uploads no capture made after the pause. Red before
/// the fix: the pass checked the pause once, before it read what was owed, so a capture made
/// while it ran went up during the pause (the intermittent CI failure of
/// `paused_or_signed_out_uploads_nothing`).
#[tokio::test(flavor = "multi_thread")]
async fn a_pass_running_when_sync_pauses_uploads_no_later_capture() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let (held, release) = HeldInbox::new(&a);
    let auto = Arc::clone(&held);
    let a_sync = Wired::over(&a, held.clone(), Arc::new(move || auto.auto_download())).await;
    // The start round re-drives the downloads after its Inbox pass.
    held.redrove().await;

    held.arm_next.store(true, Ordering::SeqCst);
    a_sync.reconnect();
    held.redrove().await;
    held.arrived.acquire().await.unwrap().forget();
    a_sync.driver.pause();
    let id = capture(&a, &content(4096, 11));
    release.send(()).unwrap();

    // Rounds run one at a time: the next one re-drives once the held pass ended.
    a_sync.reconnect();
    held.redrove().await;
    assert_eq!(attachment_id(&a, &id), None, "nothing was uploaded");
    assert!(
        !a.wire
            .sent()
            .iter()
            .any(|sent| sent.path.ends_with("/upload/initiate")),
        "no upload started"
    );
    let pending = a.db.call(|conn| files::pending_ids(conn)).await.unwrap();
    assert_eq!(pending, vec![id], "the capture is still owed");
    assert!(a_sync.told().is_empty(), "{:?}", a_sync.told());
}

/// A capture pulled while B's Inbox pass waits for the vault's pass gate lands on that pass and is
/// told. C, a second install of B's device, holds the gate with an upload held in flight. Red before
/// #3967: B read what was owed before the gate, so the pass landed the file and told nothing, and
/// the round the pulled capture started found the file already there.
#[tokio::test(flavor = "multi_thread")]
async fn a_capture_pulled_while_the_pass_waits_for_the_gate_is_told() {
    let server = Server::start();
    let (a, b, c) = (
        Device::new(&server, 0),
        Device::new(&server, 1),
        Device::new(&server, 1),
    );
    let (held, release) = HeldInbox::new(&b);
    let auto = Arc::clone(&held);
    let b_sync = Wired::over(&b, held.clone(), Arc::new(move || auto.auto_download())).await;
    held.redrove().await;

    let bytes = content(4096, 47);
    let id = capture(&a, &bytes);
    let a_sync = Wired::of(&a).await;
    until_uploaded(&a, &id).await;
    a_sync.pass().await;

    capture(&c, &content(4096, 48));
    let gate = c
        .wire
        .hold(|request| request.url.ends_with("/sync/attachments/upload/initiate"));
    let _c_sync = Wired::of(&c).await;
    gate.reached().await;

    held.arm_next.store(true, Ordering::SeqCst);
    b_sync.reconnect();
    held.redrove().await;
    held.arrived.acquire().await.unwrap().forget();
    release.send(()).unwrap();
    // Lets B's round reach the gate; a shorter wait only weakens the red.
    tokio::time::sleep(Duration::from_secs(1)).await;
    b_sync.pass().await;
    gate.release();

    let landed = b.vault.join(format!("attachments/inbox/{id}/{FILE}"));
    for _ in 0..600 {
        if std::fs::read(&landed).is_ok_and(|held| held == bytes) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(
        std::fs::read(&landed).is_ok_and(|held| held == bytes),
        "B holds A's file"
    );
    b_sync.until_told().await;
    assert_eq!(b_sync.told(), vec![(Vec::new(), vec![id])]);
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
