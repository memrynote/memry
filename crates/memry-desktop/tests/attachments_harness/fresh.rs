//! A file note pulled on a fresh desktop gets its row, so its own file lands (#6139). Device A
//! is a core vault with its attachment drivers; device B is a vault opened through the session
//! and the vault tier, with the shipped watcher, consumer and write-back, whose driver the
//! attachment observer and the disk observer hear, in the shipped order.
//!
//! | Test                                                      | Electron                         |
//! | --------------------------------------------------------- | -------------------------------- |
//! | a PDF note created on A lands on a fresh B                | `note-handler.ts:734-791`        |
//! | an outside file at the name stays, the note is numbered   | `generateUniquePathSync`         |
//! | a note pulled during the open walk lands once its row does | `note-handler.ts:734-791`        |
//! | a file note in the attachment store gets no row, no file  | `note-handler.ts:250-260` #5607  |

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::vault::Vault;
use memry_core::crdt::body_edit::BlockEdit;
use memry_core::domain::notes;
use memry_core::protocol::auth::DevicePlatform;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::sync::attachments::store::files;
use memry_core::sync::engine::PassReport;
use memry_core::sync::state::PassTrigger;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::seams::transport::app_transport;
use memry_desktop::session::at_rest_key::AtRestKeys;
use memry_desktop::sync::attachments::AttachmentSync;
use memry_desktop::sync::attachments::vault_files::DesktopVaultFiles;
use memry_desktop::sync::backend::{SyncBackend, SyncPasses, VaultSyncBackend};
use memry_desktop::sync::disk::DiskObserver;
use memry_desktop::vault::consumer::identity::NoteIdentity;
use serde_json::json;

use super::harness_server::NoPins;
use super::replace::{NOTE, edit, online, upload};
use super::service::Network;
use super::vault_env::{Creates, Env, creates, env};
use super::{Device, MASTER_KEY, MIB, Server, VAULT_ID, content};

#[path = "identity_retry.rs"]
mod identity_retry;

const FOLDER: &str = "Scans";
pub(super) const FILE: &str = "Scans/Scan.pdf";
/// A file note an older Windows build made of an attachment file (#5607).
const STRAY: &str = "pdf-stray";

/// Device B: an empty vault opened through the tier, synced by a driver with attachment sync,
/// wired as `account::vault_sync` wires it.
pub(super) struct Fresh {
    pub(super) env: Env,
    driver: Arc<dyn SyncPasses>,
    network: Arc<Network>,
    pub(super) attachments: AttachmentSync,
    /// `sync.attachmentAutoDownload`, read at each request.
    auto: Arc<AtomicBool>,
}

impl Fresh {
    /// B, with `before` written into its vault before it opens.
    pub(super) async fn new(server: &Server, before: &[(&str, &[u8])]) -> Self {
        let made = Mutex::new(None);
        let mut env = env(|store| {
            *made.lock().unwrap() = Some(store.clone());
            Some(NotesIdentity::new(store) as Arc<dyn NoteIdentity>)
        });
        let store: Arc<dyn SecureStore> = made.into_inner().unwrap().unwrap();
        for (rel, bytes) in before {
            let path = env.vault.join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, bytes).unwrap();
        }
        env.open();
        env.after_reconcile();
        Self::wired(server, env, store, Vec::new()).await
    }

    /// B with its open walk parked inside the offer of `held.md`, the rows' lane held
    /// ([`Creates::hold`]): a pull lands before the walk ends.
    async fn mid_walk(server: &Server) -> (Self, Arc<Creates>) {
        let made = Mutex::new(None);
        let mut env = env(|store| {
            let held = creates(store);
            held.hold();
            *made.lock().unwrap() = Some(held.clone());
            Some(held as Arc<dyn NoteIdentity>)
        });
        let held = made.into_inner().unwrap().unwrap();
        env.write("held.md", "held\n");
        env.open();
        for _ in 0..600 {
            if held.offered.lock().unwrap().iter().any(|p| p == "held.md") {
                let store = held.store.clone();
                return (Self::wired(server, env, store, Vec::new()).await, held);
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the walk never offered held.md");
    }

    /// The opened B synced by a driver with attachment sync.
    async fn wired(
        server: &Server,
        env: Env,
        store: Arc<dyn SecureStore>,
        observers: Vec<Arc<dyn memry_core::sync::driver::ApplyObserver>>,
    ) -> Self {
        let core = env.core();
        core.bind_server_vault(VAULT_ID).unwrap();
        let session = session(server, 1, &store);
        let network = Arc::new(Network::default());
        let auto = Arc::new(AtomicBool::new(true));
        let reads = Arc::clone(&auto);
        let attachments = AttachmentSync::new(
            core.db_handle(),
            Arc::new(DesktopVaultFiles::new(env.vault.clone())),
            Arc::new(move || reads.load(Ordering::SeqCst)),
            Arc::new(|_| {}),
            network.as_ref(),
            tokio::runtime::Handle::current(),
        );
        let (tier, vault) = (env.tier.clone(), core.clone());
        let attachments = attachments.with_file_note_rows(Arc::new(move |note_id| {
            tier.place_file_note(&vault, note_id);
        }));
        let disk = DiskObserver::new(env.tier.clone(), env.vault.clone(), core.clone());
        let backend = VaultSyncBackend::new(
            core,
            session,
            Arc::clone(&store),
            network.clone(),
            Vec::new(),
            Arc::new(|| (true, true)),
            AtRestKeys::new(store),
        )
        .with_attachments(attachments.clone())
        .with_observer(Arc::new(disk));
        let driver = backend.open(observers).await.unwrap();
        Self {
            env,
            driver,
            network,
            attachments,
            auto,
        }
    }

    /// Turns background downloads on or off, as the setting does.
    pub(super) fn auto_download(&self, on: bool) {
        self.auto.store(on, Ordering::SeqCst);
    }

    pub(super) async fn pass(&self) -> PassReport {
        self.driver
            .run_pass(PassTrigger::Explicit)
            .await
            .expect("an unpaused pass")
    }

    /// Drop the driver before restarting the same vault.
    pub(super) fn into_env(self) -> Env {
        self.env
    }

    pub(super) fn core(&self) -> Arc<Vault> {
        self.env.core()
    }

    /// Polls until `rel` holds `bytes`.
    pub(super) async fn until_holds(&self, rel: &str, bytes: &[u8]) {
        let path = self.env.vault.join(rel);
        for _ in 0..600 {
            if std::fs::read(&path).is_ok_and(|held| held == bytes) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("{rel} never held the note's file");
    }

    /// Polls until `NOTE`'s file is recorded: the download writes the file first and records it
    /// in a later database call.
    pub(super) async fn until_recorded(&self) {
        let db = self.core().db_handle();
        for _ in 0..600 {
            let record = db
                .read_blocking(|conn| files::path_of(conn, NOTE, &attachment_of(conn)))
                .unwrap();
            if record.is_some() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the note's file was never recorded");
    }
}

/// The server's device `at`, signed in on `store`.
fn session(server: &Server, at: usize, store: &Arc<dyn SecureStore>) -> Arc<AuthSession> {
    let boot = &server.devices[at];
    let secret = BASE64
        .decode(boot["signingSecretKey"].as_str().unwrap())
        .unwrap();
    store.set(SecureStoreKey::DeviceSigningKey, secret).unwrap();
    let token = boot["accessToken"].as_str().unwrap().as_bytes().to_vec();
    store.set(SecureStoreKey::AccessToken, token).unwrap();
    store
        .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
        .unwrap();
    let descriptor = DeviceDescriptor {
        name: format!("harness-{at}"),
        platform: DevicePlatform::Macos,
        form_factor: None,
        os_version: None,
        app_version: "1.0.0".into(),
        vault_id: None,
    };
    let transport = app_transport(&["127.0.0.1".to_owned()], Arc::new(NoPins));
    let session = AuthSession::new(
        transport,
        store.clone(),
        server.url.clone(),
        "desktop".into(),
        descriptor,
        None,
    );
    Arc::new(session.unwrap())
}

/// A makes `NOTE` a PDF note in `FOLDER` whose file holds `bytes`, as Electron pushes one, and
/// pushes it. Returns the file's attachment id.
pub(super) async fn a_creates_a_pdf_note(a: &Device, bytes: &[u8]) -> String {
    a_creates(a, NOTE, "Scan", FOLDER, bytes).await
}

/// A makes `note` a PDF note titled `title` in `folder` whose file holds `bytes`, and pushes it.
async fn a_creates(
    a: &Device,
    note: &'static str,
    title: &'static str,
    folder: &'static str,
    bytes: &[u8],
) -> String {
    let online_a = online(a).await;
    let id = upload(a, &format!("upload/{note}.pdf"), bytes).await;
    let clock = a.clock_id.clone();
    a.db.call(move |conn| {
        let note = notes::NewNote {
            id: note,
            title,
            folder_path: Some(folder),
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        };
        notes::create(conn, &note, &clock, 1).map(|_| ())
    })
    .await
    .unwrap();
    let file = vec![
        ("fileType", json!("pdf")),
        ("mimeType", json!("application/pdf")),
        ("attachmentId", json!(id)),
    ];
    edit(a, note, file).await;
    let report = online_a.pass().await;
    assert!(
        report.error().is_none() && !report.pull.refused,
        "A: {report:?}"
    );
    id
}

/// The row of `NOTE` on B, and the attachment its file is recorded under.
fn row_and_record(b: &Fresh) -> (Option<(String, String)>, Option<String>) {
    let row = b
        .core()
        .note_files()
        .by_id(NOTE)
        .unwrap()
        .map(|row| (row.path, row.file_type));
    let record = b
        .core()
        .db_handle()
        .read_blocking(|conn| files::path_of(conn, NOTE, &attachment_of(conn)))
        .unwrap();
    (row, record)
}

/// Whether the pull committed `NOTE`.
fn pulled(conn: &rusqlite::Connection) -> bool {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM notes WHERE id = ?1)",
        rusqlite::params![NOTE],
        |row| row.get(0),
    )
    .unwrap()
}

fn attachment_of(conn: &rusqlite::Connection) -> String {
    conn.query_row(
        "SELECT attachment_id FROM notes WHERE id = ?1",
        rusqlite::params![NOTE],
        |row| row.get(0),
    )
    .unwrap()
}

async fn push_pair(server: &Server, body: &str, bytes: &[u8]) -> (String, String) {
    let a = Device::new(server, 0);
    a.core.bind_server_vault(VAULT_ID).unwrap();
    let writer = a.core.notes_writer(a.store.clone()).unwrap();
    let id = writer
        .create_with("Letter", Some(FOLDER), &[], None, None)
        .unwrap();
    let paragraph = BlockEdit::InsertParagraph {
        after_block_id: None,
        new_block_id: "letter".into(),
        text: body.into(),
    };
    assert!(writer.edit_block(id.clone(), paragraph).unwrap());
    let attachment = a_creates_a_pdf_note(&a, bytes).await;
    (id, attachment)
}

async fn verify_fresh_pull(server: &Server, id: &str, body: &str, bytes: &[u8]) {
    let b = Fresh::new(server, &[]).await;
    assert!(b.core().note_files().by_id(id).unwrap().is_none());
    assert!(!b.env.vault.join(FILE).exists());
    let report = b.pass().await;
    assert!(
        report.error().is_none() && !report.pull.refused && report.pull.applied >= 2,
        "B: {report:?}"
    );
    assert_eq!(b.env.body(id), body);
    b.until_holds(FILE, bytes).await;
    assert!(b.env.tier.flush(super::vault_env::WAIT));
    assert_eq!(b.env.read("Scans/Letter.md"), body);
    eprintln!(
        "Fresh receiver matched note body and {} file bytes",
        bytes.len()
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires Docker and the portable sync fixture"]
async fn portable_sync_survives_container_recreation() {
    let mut server = Server::launch("scripts/portable/serve.ts");
    let body = "A paragraph from the sender";
    let bytes = content(MIB, 97);
    let (id, _) = push_pair(&server, body, &bytes).await;
    verify_fresh_pull(&server, &id, body, &bytes).await;

    let reply = server.command("recreate");
    server.url = reply["harnessUrl"].as_str().expect("new container").into();
    verify_fresh_pull(&server, &id, body, &bytes).await;
}

/// A PDF note A created reaches a fresh B: B names its file `Scans/Scan.pdf`, records the row,
/// and the download lands A's bytes there. Red without the fix: no row names the file, so the
/// download has no target and the file never lands.
#[tokio::test(flavor = "multi_thread")]
async fn a_pdf_note_created_on_a_lands_on_a_fresh_b() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let bytes = content(MIB, 91);
    a_creates_a_pdf_note(&a, &bytes).await;

    let b = Fresh::new(&server, &[]).await;
    b.pass().await;

    b.until_holds(FILE, &bytes).await;
    b.until_recorded().await;
    assert_eq!(
        row_and_record(&b),
        (
            Some((FILE.to_owned(), "pdf".to_owned())),
            Some(FILE.to_owned())
        ),
        "the row and the landed record name the note's file"
    );
}

/// A file already at the note's name on B stays byte for byte; the note's file gets the next
/// numbered name and lands there.
#[tokio::test(flavor = "multi_thread")]
async fn an_outside_file_at_the_name_stays_and_the_note_is_numbered() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let bytes = content(MIB, 92);
    a_creates_a_pdf_note(&a, &bytes).await;
    let outside = content(4096, 93);

    let b = Fresh::new(&server, &[(FILE, &outside)]).await;
    b.pass().await;

    let numbered = "Scans/Scan 1.pdf";
    b.until_holds(numbered, &bytes).await;
    assert!(
        std::fs::read(b.env.vault.join(FILE)).unwrap() == outside,
        "the outside file is untouched"
    );
    assert!(Path::new(&b.env.vault.join(numbered)).is_file());
    assert_eq!(
        row_and_record(&b).0.map(|row| row.0).as_deref(),
        Some(numbered)
    );
}

/// A PDF note pulled while B's open walk still runs lands once the walk gives it its row: the
/// pull could not name its file yet, so the download it owes waits in the download re-drive,
/// which survives a restart. Red without the fix: the row the walk adds asks for nothing, and
/// no re-drive ever finds the file.
#[tokio::test(flavor = "multi_thread")]
async fn a_pdf_note_pulled_during_the_open_walk_lands_once_its_row_does() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let bytes = content(MIB, 94);
    a_creates_a_pdf_note(&a, &bytes).await;

    let (b, held) = Fresh::mid_walk(&server).await;
    // The walk lets go once the pull committed the note and its file was asked for.
    let core = b.core();
    let release = std::thread::spawn(move || {
        while !core
            .db_handle()
            .read_blocking(|conn| Ok(pulled(conn)))
            .unwrap()
        {
            std::thread::sleep(Duration::from_millis(20));
        }
        std::thread::sleep(Duration::from_millis(500));
        held.release();
    });
    b.pass().await;
    release.join().unwrap();

    let mut named = false;
    for _ in 0..600 {
        named = b.core().note_files().by_id(NOTE).unwrap().is_some();
        if named {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(named, "the walk's end gave the note its row");
    // The download re-drive's next round, as a reconnect runs it.
    b.network.set_online(false);
    b.network.set_online(true);
    b.until_holds(FILE, &bytes).await;
    b.until_recorded().await;
    assert_eq!(row_and_record(&b).1.as_deref(), Some(FILE));
}

/// A PDF note in the attachment store is one an older Windows build made of an attachment file
/// (#5607). B keeps no row for it and writes no copy of its file there; the note pulled with it
/// lands as usual. Red without the decline: the stray gets a row and a second file inside
/// `attachments/`.
#[tokio::test(flavor = "multi_thread")]
async fn a_file_note_in_the_attachment_store_gets_no_row_and_no_file() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let bytes = content(MIB, 95);
    a_creates(
        &a,
        STRAY,
        "Pasted",
        "attachments/owner-1",
        &content(4096, 96),
    )
    .await;
    a_creates_a_pdf_note(&a, &bytes).await;

    let b = Fresh::new(&server, &[]).await;
    b.pass().await;

    b.until_holds(FILE, &bytes).await;
    assert!(b.env.tier.flush(Duration::from_secs(25)));
    assert!(b.core().note_files().by_id(STRAY).unwrap().is_none());
    assert_eq!(
        files_under(&b.env.vault.join("attachments")),
        Vec::<String>::new(),
        "no file was written into the attachment store"
    );
}

/// Every file under `dir`, recursively; none when it does not exist.
pub(super) fn files_under(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files = Vec::new();
    for entry in entries.map(Result::unwrap) {
        if entry.file_type().unwrap().is_dir() {
            files.extend(files_under(&entry.path()));
        } else {
            files.push(entry.path().display().to_string());
        }
    }
    files
}
