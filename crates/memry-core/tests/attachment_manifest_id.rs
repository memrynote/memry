//! §14.7: a manifest whose `id` is not the attachment id asked for is refused
//! before a chunk is requested, a byte written or a chunk hash used, and the
//! refusal keeps the work for a later pass (#6468). The scripted server answers
//! a request for [`OTHER`] with the committed vector's validly signed manifest,
//! which names [`STORED`].
//!
//! | Test                                                      | Caller                              |
//! | --------------------------------------------------------- | ----------------------------------- |
//! | a download refuses another attachment's manifest          | `download_to_file`                  |
//! | a release keeps its record on another attachment's manifest | `release_due` -> `chunk_hashes`   |
//! | a revived note stays pending on another attachment's manifest | `settle_revived` -> `chunk_hashes` |

#[allow(unused_imports)]
use crate::http_fakes;
#[allow(unused_imports)]
use crate::support;

use std::fs::{self, File};
use std::io;
use std::path::Path;
use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use http_fakes::{FakeTransport, RecordingSleeper, response};
use memry_core::api::errors::StorageError;
use memry_core::crypto::sodium;
use memry_core::domain::notes::{self, NewNote};
use memry_core::protocol::account::DeviceSigner;
use memry_core::protocol::attachments::{AttachmentError, SignerResolver};
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::storage::Db;
use memry_core::sync::attachments::download::DownloadTarget;
use memry_core::sync::attachments::plan::RELEASE_GRACE_MS;
use memry_core::sync::attachments::queue::VaultFiles;
use memry_core::sync::attachments::release::release_due;
use memry_core::sync::attachments::revival::{mark_revived, revived, settle_revived};
use memry_core::sync::attachments::server::AttachmentServer;
use memry_core::sync::attachments::store::releases::{self, ItemType};
use memry_core::sync::attachments::store::{files, upload_queue};
use memry_core::sync::attachments::transfer::{AttachmentTransfer, TransferError};
use rusqlite::Connection;
use support::{hex_field, scratch_data_db, scratch_dir, str_field, vector_file};
use zeroize::Zeroizing;

const DEVICE: &str = "device-a";
const NOW: i64 = 1_800_000_000_000;
const VAULT: &str = "default";
/// The attachment the committed manifest vector names.
const STORED: &str = "att-single";
/// The attachment asked for, which the server answers with [`STORED`]'s manifest.
const OTHER: &str = "att-other";

#[derive(Clone)]
struct Signers {
    device_id: String,
    public_key: Vec<u8>,
}

impl SignerResolver for Signers {
    fn public_key(&self, device_id: &str) -> Option<Vec<u8>> {
        (device_id == self.device_id).then(|| self.public_key.clone())
    }
}

/// A server that answers every manifest request with [`STORED`]'s manifest.
struct Server {
    transport: Arc<FakeTransport>,
    http: Arc<HttpClient>,
    vault_key: Vec<u8>,
    signers: Signers,
}

impl Server {
    fn new() -> Self {
        let file = vector_file("attachment-manifest");
        let meta = &file["meta"];
        let envelope = serde_json::to_string(&file["cases"][0]["envelope"]).unwrap();
        let transport = FakeTransport::new(vec![response(200, &envelope)]);
        let http = HttpClient::new(
            transport.clone(),
            "https://sync.example",
            ClientIdentity::new("desktop", "1.2.3").unwrap(),
        )
        .with_sleeper(RecordingSleeper::new());
        Self {
            transport,
            http: Arc::new(http),
            vault_key: hex_field(meta, "vaultKeyHex"),
            signers: Signers {
                device_id: str_field(meta, "signerDeviceId").to_owned(),
                public_key: BASE64
                    .decode(str_field(meta, "signerPublicKeyB64"))
                    .unwrap(),
            },
        }
    }

    fn view(&self) -> AttachmentServer<'_> {
        AttachmentServer {
            http: &self.http,
            vault_id: VAULT,
            vault_key: &self.vault_key,
            own_device_id: &self.signers.device_id,
            signers: &self.signers,
        }
    }

    /// Request paths in order, without the base url.
    fn paths(&self) -> Vec<String> {
        self.transport
            .calls()
            .into_iter()
            .map(|call| call.url.replace("https://sync.example", ""))
            .collect()
    }
}

fn refused(error: &AttachmentError) -> bool {
    matches!(
        error,
        AttachmentError::WrongManifest { asked, named } if asked == OTHER && named == STORED
    )
}

fn with<T: Send + 'static>(
    db: &Db,
    f: impl FnOnce(&Connection) -> Result<T, StorageError> + Send + 'static,
) -> T {
    db.call_blocking(|conn| f(conn)).unwrap()
}

#[tokio::test]
async fn a_download_refuses_another_attachments_manifest() {
    let server = Server::new();
    let (_, secret) = sodium::sign_seed_keypair(&[11u8; 32]).unwrap();
    let transfer = AttachmentTransfer::new(
        Arc::clone(&server.http),
        VAULT,
        Zeroizing::new(server.vault_key.clone()),
        DeviceSigner::new(DEVICE, secret.to_vec()).unwrap(),
        Arc::new(server.signers.clone()),
        |name| name.to_owned(),
    );
    let dir = scratch_dir("manifest-id-download");

    let error = transfer
        .download_to_file(OTHER, DownloadTarget::Dir(dir.path().to_path_buf()))
        .await
        .expect_err("the manifest names another attachment");

    assert!(
        matches!(&error, TransferError::Attachment(inner) if refused(inner)),
        "{error:?}"
    );
    assert!(!error.is_resumable());
    assert_eq!(server.paths().len(), 1, "no chunk is requested");
    assert_eq!(
        fs::read_dir(dir.path()).unwrap().count(),
        0,
        "no byte is written"
    );
}

#[tokio::test]
async fn a_release_keeps_its_record_on_another_attachments_manifest() {
    let db = scratch_data_db("manifest-id-release");
    let ids = vec![OTHER.to_owned()];
    with(&db, move |conn| {
        releases::record(conn, ItemType::Note, "gone", Some(&ids), NOW)
    });
    let server = Server::new();

    let report = release_due(&db, server.view(), None, NOW + RELEASE_GRACE_MS)
        .await
        .unwrap();

    assert_eq!(report.settled, 0, "{report:?}");
    assert_eq!(report.deferred.len(), 1, "{report:?}");
    assert_eq!(server.paths().len(), 1, "no chunk is dereferenced");
    assert_eq!(
        with(&db, |conn| releases::due(conn, i64::MAX)).len(),
        1,
        "the record waits for the next pass"
    );
}

struct TempVault(tempfile::TempDir);

impl VaultFiles for TempVault {
    fn root(&self) -> &Path {
        self.0.path()
    }

    fn open(&self, rel: &str) -> io::Result<File> {
        File::open(self.0.path().join(rel))
    }

    fn is_reachable(&self) -> bool {
        true
    }

    fn list_files(&self, rel_dir: &str) -> io::Result<Vec<String>> {
        let mut names = Vec::new();
        for entry in fs::read_dir(self.0.path().join(rel_dir))? {
            names.push(entry?.file_name().to_string_lossy().into_owned());
        }
        names.sort();
        Ok(names)
    }
}

#[tokio::test]
async fn a_revived_note_stays_pending_on_another_attachments_manifest() {
    let db = scratch_data_db("manifest-id-revival");
    let vault = Arc::new(TempVault(scratch_dir("manifest-id-vault")));
    let rel = "attachments/n1/abc123-pic.png";
    fs::create_dir_all(vault.0.path().join("attachments/n1")).unwrap();
    fs::write(vault.0.path().join(rel), b"picture").unwrap();
    with(&db, move |conn| {
        let new = NewNote {
            id: "n1",
            title: "n1",
            folder_path: None,
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        };
        let failed = |e: &dyn ToString| StorageError::Failed {
            what: e.to_string(),
        };
        notes::create(conn, &new, DEVICE, NOW).map_err(|e| failed(&e))?;
        notes::add_attachment_reference(conn, "n1", OTHER, DEVICE, NOW)?;
        conn.execute(
            "INSERT INTO note_files (note_id, path, indexed_at) VALUES ('n1', 'n1.md', ?1)",
            [NOW],
        )
        .map_err(|e| failed(&e))?;
        files::record(conn, "n1", rel, OTHER, None, NOW)?;
        mark_revived(conn, "n1", NOW)
    });
    let server = Server::new();

    let report = settle_revived(&db, server.view(), vault, DEVICE)
        .await
        .unwrap();

    assert_eq!(report.pending.len(), 1, "{report:?}");
    assert_eq!((report.queued, report.freed), (0, 0), "{report:?}");
    assert_eq!(server.paths().len(), 1, "no hold probe");
    assert!(with(&db, upload_queue::list_all).is_empty());
    assert_eq!(
        with(&db, |conn| notes::read_attachment_references(conn, "n1")),
        vec![OTHER.to_owned()]
    );
    assert_eq!(with(&db, revived), vec!["n1".to_owned()]);
}
