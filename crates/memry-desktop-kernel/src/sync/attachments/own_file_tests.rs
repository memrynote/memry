//! A file note's own file that cannot be read is no change made here: its download fails where the
//! user sees it and the re-drive tries again (#3535, REVIEW-7135). The two-device harness tests
//! (`tests/attachments_harness/locked.rs`) run only on the Linux leg, so the Windows hold, an
//! open viewer's no-sharing open (os error 32), is pinned here, in the lib tests every leg runs.

use std::sync::{Arc, Mutex};

use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::storage::{Db, open_data};
use memry_core::sync::attachments::queue::DownloadSource;
use tempfile::TempDir;

use super::super::AttachmentSync;
use super::super::runners::{Target, request};
use super::super::vault_files::DesktopVaultFiles;
use super::*;
use crate::sync::events::SyncEvent;

const NOTE: &str = "note";
const REL: &str = "scan.pdf";
/// The id the note names now; the file holds `v1`'s bytes.
const V2: &str = "v2";

struct Online;

impl Reachability for Online {
    fn current(&self) -> Reachable {
        Reachable::Wifi
    }

    fn observe(&self, _: Arc<dyn ReachabilityObserver>) {}
}

/// A vault whose file note names `v2` while its file holds `v1`'s recorded, unchanged bytes: a
/// peer's replacement, landed over the file.
struct Rig {
    _vault: TempDir,
    _data: TempDir,
    file: PathBuf,
    db: Db,
    sync: AttachmentSync,
    failed: Arc<Mutex<Vec<String>>>,
}

impl Rig {
    async fn new() -> Self {
        let (vault, data) = (TempDir::new().unwrap(), TempDir::new().unwrap());
        let file = vault.path().join(REL);
        fs::write(&file, b"v1 bytes").unwrap();
        let db = open_data(&data.path().join("data.db")).unwrap();
        let stamp = files::stamp(&fs::metadata(&file).unwrap());
        db.call(move |conn| {
            conn.execute(
                "INSERT INTO notes (id, title, attachment_id) VALUES (?1, 'scan', ?2)",
                rusqlite::params![NOTE, V2],
            )
            .map_err(|error| StorageError::Failed {
                what: error.to_string(),
            })?;
            files::record(conn, NOTE, REL, "v1", stamp.as_deref(), 1)
        })
        .await
        .unwrap();
        let failed = Arc::new(Mutex::new(Vec::new()));
        let told = Arc::clone(&failed);
        let sync = AttachmentSync::new(
            db.clone(),
            Arc::new(DesktopVaultFiles::new(vault.path().to_owned())),
            Arc::new(|| false),
            Arc::new(move |event: &SyncEvent| {
                if let SyncEvent::AttachmentFailed { disk_path, .. } = event {
                    told.lock().unwrap().push(disk_path.clone());
                }
            }),
            &Online,
            tokio::runtime::Handle::current(),
        );
        Self {
            _vault: vault,
            _data: data,
            file,
            db,
            sync,
            failed,
        }
    }

    async fn decide(&self) -> Option<Seen> {
        let file = self.file.clone();
        self.db
            .call(move |conn| decide(conn, NOTE, V2, REL, &file))
            .await
            .unwrap()
    }

    async fn land(&self, seen: SeenFile) -> Result<LandingDecision, TransferError> {
        let request = DownloadRequest {
            owner_id: NOTE.to_owned(),
            attachment_id: V2.to_owned(),
            target: DownloadTarget::Path(self.file.clone()),
            source: DownloadSource::Redrive,
            size_hint: None,
            recency_hint: None,
            seen: Some(seen),
        };
        landing(Arc::downgrade(&self.sync.inner), request).await
    }

    /// The download's failure row: its reason and attempts.
    async fn failure(&self) -> Option<(String, i64)> {
        self.db
            .call(|conn| {
                Ok(conn
                    .query_row(
                        "SELECT reason, attempts FROM attachment_download_failures
                         WHERE owner_id = ?1 AND attachment_id = ?2",
                        rusqlite::params![NOTE, V2],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .ok())
            })
            .await
            .unwrap()
    }
}

/// The download of the decision `seen` fails, told with the note's file and recorded for the
/// re-drive, instead of being skipped silently.
async fn requested_fails_visibly(rig: &Rig, seen: Seen) {
    let target = Target::OwnFile {
        file: rig.file.clone(),
        seen,
    };
    let source = DownloadSource::Redrive;
    let requested = request(&rig.sync.inner, NOTE.into(), V2.into(), target, source).await;
    assert!(requested.is_err(), "the request fails");
    assert_eq!(rig.failure().await, Some(("transient".to_owned(), 1)));
    let going = rig.file.to_string_lossy().into_owned();
    assert_eq!(*rig.failed.lock().unwrap(), [going]);
}

/// The landing over a file it cannot read: the read's error, not `KeepLocal` (which the transfer
/// answers as `LocalChangeKept`, recording nothing).
async fn landing_fails(rig: &Rig, bytes: SeenFile) -> io::Error {
    match rig.land(bytes).await {
        Err(TransferError::Io(error)) => error,
        other => {
            panic!("an unreadable file fails its landing with the read's error, not {other:?}")
        }
    }
}

/// Windows: another program holds the file with no sharing. The decision still reads its
/// metadata and decides as before; reading its bytes, at the request and at the landing, fails
/// with the sharing violation instead of reading as a change.
#[cfg(windows)]
#[tokio::test]
async fn a_file_held_with_no_sharing_is_decided_on_and_fails_its_reads_not_as_a_change() {
    use std::os::windows::fs::OpenOptionsExt;
    const SHARING_VIOLATION: Option<i32> = Some(32);

    let rig = Rig::new().await;
    let seen = rig
        .decide()
        .await
        .expect("a recorded, unchanged file is landed over");
    assert!(matches!(seen, Seen::File { .. }));
    let bytes = seen_bytes(NOTE, V2, rig.file.clone(), seen)
        .await
        .unwrap()
        .expect("unchanged");

    let held = File::options()
        .read(true)
        .share_mode(0)
        .open(&rig.file)
        .unwrap();
    let error = File::open(&rig.file).unwrap_err();
    assert_eq!(error.raw_os_error(), SHARING_VIOLATION, "the file is held");

    assert_eq!(
        rig.decide().await,
        Some(seen),
        "the metadata reads while held"
    );
    let read = seen_bytes(NOTE, V2, rig.file.clone(), seen).await;
    assert_eq!(read.unwrap_err().raw_os_error(), SHARING_VIOLATION);
    requested_fails_visibly(&rig, seen).await;
    assert_eq!(
        landing_fails(&rig, bytes).await.raw_os_error(),
        SHARING_VIOLATION
    );

    drop(held);
    assert_eq!(rig.land(bytes).await.unwrap(), LandingDecision::Land);
}

/// Unix: the folder's search permission is gone, so the file's metadata cannot be read. The
/// decision does not skip the download silently: it fails visibly and is retried.
#[cfg(unix)]
#[tokio::test]
async fn a_file_whose_metadata_cannot_be_read_fails_its_download_visibly() {
    use std::os::unix::fs::PermissionsExt;

    let rig = Rig::new().await;
    let seen = rig
        .decide()
        .await
        .expect("a recorded, unchanged file is landed over");
    let bytes = seen_bytes(NOTE, V2, rig.file.clone(), seen)
        .await
        .unwrap()
        .expect("unchanged");

    let folder = rig.file.parent().unwrap().to_owned();
    let was = fs::metadata(&folder).unwrap().permissions();
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o000)).unwrap();
    let held = fs::metadata(&rig.file).is_err();
    let decided = rig.decide().await;
    let landed = landing_fails(&rig, bytes).await;
    fs::set_permissions(&folder, was).unwrap();

    assert!(held, "the metadata is unreadable");
    assert_eq!(decided, Some(Seen::Unreadable));
    assert_eq!(landed.kind(), io::ErrorKind::PermissionDenied);
    requested_fails_visibly(&rig, Seen::Unreadable).await;
    assert_eq!(rig.land(bytes).await.unwrap(), LandingDecision::Land);
}
