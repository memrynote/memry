//! A file note pulled on a fresh desktop gets its row, so its own file lands (#6139). Device A
//! is a core vault with its attachment drivers; device B is a vault opened through the session
//! and the vault tier, with the shipped watcher, consumer and write-back, whose driver the
//! attachment observer and the disk observer hear, in the shipped order.
//!
//! | Test                                                      | Electron                         |
//! | --------------------------------------------------------- | -------------------------------- |
//! | a PDF note created on A lands on a fresh B                | `note-handler.ts:734-791`        |
//! | an outside file at the name stays, the note is numbered   | `generateUniquePathSync`         |

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::vault::Vault;
use memry_core::domain::notes;
use memry_core::protocol::auth::DevicePlatform;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::sync::attachments::store::files;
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
use super::vault_env::{Env, env};
use super::{Device, MASTER_KEY, MIB, Server, VAULT_ID, content};

const FOLDER: &str = "Scans";
const FILE: &str = "Scans/Scan.pdf";

/// Device B: an empty vault opened through the tier, synced by a driver with attachment sync,
/// wired as `account::vault_sync` wires it.
struct Fresh {
    env: Env,
    driver: Arc<dyn SyncPasses>,
}

impl Fresh {
    /// B, with `before` written into its vault before it opens.
    async fn new(server: &Server, before: &[(&str, &[u8])]) -> Self {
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
        let core = env.core();
        core.bind_server_vault(VAULT_ID).unwrap();
        let session = session(server, 1, &store);
        let network = Arc::new(Network::default());
        let auto = Arc::new(AtomicBool::new(true));
        let attachments = AttachmentSync::new(
            core.db_handle(),
            Arc::new(DesktopVaultFiles::new(env.vault.clone())),
            Arc::new(move || auto.load(Ordering::SeqCst)),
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
            network,
            Vec::new(),
            Arc::new(|| (true, true)),
            AtRestKeys::new(store),
        )
        .with_attachments(attachments)
        .with_observer(Arc::new(disk));
        let driver = backend.open(Vec::new()).await.unwrap();
        Self { env, driver }
    }

    async fn pass(&self) {
        self.driver
            .run_pass(PassTrigger::Explicit)
            .await
            .expect("an unpaused pass");
    }

    fn core(&self) -> Arc<Vault> {
        self.env.core()
    }

    /// Polls until `rel` holds `bytes`.
    async fn until_holds(&self, rel: &str, bytes: &[u8]) {
        let path = self.env.vault.join(rel);
        for _ in 0..600 {
            if std::fs::read(&path).is_ok_and(|held| held == bytes) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("{rel} never held the note's file");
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
async fn a_creates_a_pdf_note(a: &Device, bytes: &[u8]) -> String {
    let online_a = online(a).await;
    let id = upload(a, "upload/scan.pdf", bytes).await;
    let clock = a.clock_id.clone();
    a.db.call(move |conn| {
        let note = notes::NewNote {
            id: NOTE,
            title: "Scan",
            folder_path: Some(FOLDER),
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
    edit(a, NOTE, file).await;
    online_a.pass().await;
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

fn attachment_of(conn: &rusqlite::Connection) -> String {
    conn.query_row(
        "SELECT attachment_id FROM notes WHERE id = ?1",
        rusqlite::params![NOTE],
        |row| row.get(0),
    )
    .unwrap()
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
