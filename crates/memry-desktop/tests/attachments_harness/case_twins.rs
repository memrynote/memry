//! #7756: a file note's own attachment must not become its case twin's bytes.
//! Run the desktop re-drive steps to completion, without the background timer.

#[path = "../support/electron_db.rs"]
mod electron_db;

use std::fs;
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use memry_core::api::vault::Vault;
use memry_core::domain::{note_files, notes};
use memry_core::sync::attachments::backfill::backfill;
use memry_core::sync::attachments::download::DownloadTarget;
use memry_core::sync::attachments::outbox::drain_uploads;
use memry_core::sync::attachments::store::{files, upload_queue};
use memry_desktop::electron_import::profile::locate_profile;
use memry_desktop::electron_import::vault_db::{
    StageOutcome, VaultImportInput, VaultKeySource, stage_vault_import,
};
use memry_desktop::electron_import::{HostOs, ProfileEnv, ProfileLock};
use memry_desktop::sync::attachments::vault_files::DesktopVaultFiles;
use rusqlite::{Connection, params};

use super::{NOTE, PATH, Passes, started};
use crate::{Device, Server, VAULT_ID, content, hex_sha256, open_vault_file};

const B: &str = "scan-2";
const TWIN: &str = "Scans/SCAN.pdf";
const OTHER: &str = "Scans/other.pdf";
const RECEIPT: &str = "Scans/receipt.pdf";
const NOW: i64 = 1_770_000_000_000;

struct Originals {
    peer: Device,
    a: String,
    b: String,
    a_bytes: Vec<u8>,
    b_bytes: Vec<u8>,
}

impl Originals {
    async fn new(server: &Server) -> Self {
        let peer = Device::new(server, 1);
        let a_bytes = content(4096, 101);
        let b_bytes = content(4096, 103);
        peer.write(PATH, &a_bytes);
        let a = peer.upload(PATH, &[]).await.unwrap();
        peer.write(OTHER, &b_bytes);
        let b = peer.upload(OTHER, &[]).await.unwrap();
        Self {
            peer,
            a,
            b,
            a_bytes,
            b_bytes,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Case {
    Shared,
    Prequeued,
    Apart,
    Survivor,
    Restore,
}

/// Use the volume's case folding when present. On case-sensitive CI a relative symlink
/// supplies the second spelling inside the vault. Hard links fail the desktop open guard.
fn share_file(device: &Device) {
    let twin = device.vault.join(TWIN);
    if twin.try_exists().unwrap() {
        assert!(
            !fs::symlink_metadata(&twin)
                .unwrap()
                .file_type()
                .is_symlink()
        );
    } else {
        #[cfg(unix)]
        std::os::unix::fs::symlink("scan.pdf", &twin).unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_file("scan.pdf", &twin).unwrap();
    }
    assert!(same_file::is_same_file(device.vault.join(PATH), twin).unwrap());
    for path in [PATH, TWIN] {
        assert!(open_vault_file(&device.vault, path).unwrap().is_some());
    }
}

fn seed(db: &Connection, device: &Device, originals: &Originals, case: Case) {
    let file = device.write(PATH, &originals.b_bytes);
    fs::File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1_700_000_000))
        .unwrap();
    // Clocked, dirty metadata: even when the upload is held, the peer must pull A.
    let clock = format!(r#"{{"{}":1}}"#, device.registered);
    let note = |id: &str, path: &str, title: &str, attachment: Option<&str>| {
        db.execute(
            "INSERT INTO note_metadata
             (id,path,title,file_type,mime_type,attachment_id,clock,created_at,modified_at)
             VALUES (?1,?2,?3,'pdf','application/pdf',?4,?5,
                     '2026-01-02T03:04:05.000Z','2026-01-03T03:04:05.000Z')",
            params![id, path, title, attachment, clock],
        )
        .unwrap();
    };
    note(NOTE, PATH, "scan", Some(&originals.a));
    db.execute(
        "INSERT INTO attachment_files (note_id,path,attachment_id,recorded_at)
         VALUES (?1,?2,?3,?4)",
        params![NOTE, PATH, originals.a, NOW - 1],
    )
    .unwrap();
    match case {
        Case::Shared | Case::Prequeued => {
            share_file(device);
            note(B, TWIN, "SCAN", Some(&originals.b));
            if case == Case::Prequeued {
                db.execute(
                    "INSERT INTO attachment_upload_queue
                     (id,note_id,disk_path,created_at,updated_at) VALUES ('q',?1,?2,?3,?3)",
                    params![NOTE, file.to_str().unwrap(), NOW - 1],
                )
                .unwrap();
            } else {
                device.write(RECEIPT, &content(4096, 105));
                note("receipt", RECEIPT, "receipt", None);
            }
        }
        Case::Apart => {
            device.write(OTHER, &originals.b_bytes);
            note(B, OTHER, "other", Some(&originals.b));
        }
        Case::Survivor => {
            let mark = serde_json::json!({"sha256": hex_sha256(&originals.b_bytes)});
            db.execute(
                "INSERT INTO sync_state (key,value,updated_at) VALUES (?1,?2,?3)",
                params![
                    format!("caseTwinForeignBytes:{NOTE}"),
                    mark.to_string(),
                    NOW
                ],
            )
            .unwrap();
            db.execute(
                "INSERT INTO attachment_download_failures
                 (id,owner_id,attachment_id,reason,attempts,last_error,next_attempt_at,updated_at)
                 VALUES (?1,?2,?3,'transient',0,NULL,?4,?4)",
                params![format!("{NOTE}::{}", originals.a), NOTE, originals.a, NOW],
            )
            .unwrap();
            device.write(RECEIPT, &content(4096, 105));
            note("receipt", RECEIPT, "receipt", None);
        }
        Case::Restore => {}
    }
}

fn imported(server: &Server, originals: &Originals, case: Case) -> Device {
    let mut device = Device::new(server, 0);
    // Stage beside, never over, the harness's already-open native vault.
    device.vault = device._dir.path().join("imported");
    let pair = electron_db::create_pair(&device.vault.join(".memry"));
    seed(
        &Connection::open(&pair.data).unwrap(),
        &device,
        originals,
        case,
    );

    let profile_dir = device._dir.path().join("electron-profile");
    fs::create_dir_all(profile_dir.join("Local Storage/leveldb")).unwrap();
    let profile = locate_profile(&ProfileEnv {
        app_data: device._dir.path().to_owned(),
        override_dir: Some(profile_dir),
        host: HostOs::current(),
    })
    .unwrap()
    .unwrap();
    let lock = ProfileLock::probe(&profile).unwrap();
    let input = VaultImportInput {
        electron_closed: &lock,
        vault_dir: device.vault.clone(),
        vault_id: VAULT_ID.into(),
        electron_data_db: pair.data,
        electron_index_db: pair.index,
        docs: vec![],
        extra_owed_docs: vec![],
        unread_docs: Some(vec![]),
        pending_notes: vec![],
        vault_key: VaultKeySource::Unavailable,
        electron_device_id: Some(device.registered.clone()),
        now_ms: NOW,
        progress: None,
    };
    let StageOutcome::Staged(staged) = stage_vault_import(input).unwrap() else {
        panic!("a fresh Electron vault must stage");
    };
    assert_eq!(
        staged.report().dropped.get("caseTwinHolds").copied(),
        (case == Case::Survivor).then_some(1),
        "only the split survivor has an omitted hold"
    );
    staged.install().unwrap();
    let core = device.vault.join(".memry/core");
    device.core =
        Arc::new(Vault::open(VAULT_ID.into(), core.to_string_lossy().into_owned()).unwrap());
    device.db = device.core.db_handle();
    device
        .db
        .call_blocking(|conn| {
            assert_eq!(note_files::by_id(conn, NOTE)?.unwrap().path, PATH);
            assert_eq!(notes::own_file(conn, NOTE)?.as_ref(), Some(&originals.a));
            assert_unstamped(conn, &originals.a);
            assert_eq!(
                upload_queue::has_pending(conn, NOTE, PATH)?,
                case == Case::Prequeued
            );
            match case {
                Case::Shared | Case::Prequeued => {
                    assert_eq!(note_files::by_id(conn, B)?.unwrap().path, TWIN)
                }
                Case::Apart => assert_eq!(note_files::by_id(conn, B)?.unwrap().path, OTHER),
                Case::Survivor | Case::Restore => assert!(note_files::by_id(conn, B)?.is_none()),
            }
            Ok(())
        })
        .unwrap();
    let owner = device.session.account_user_id().unwrap();
    device.core.bind_cloud_vault(VAULT_ID, &owner).unwrap();
    device
}

fn assert_unstamped(conn: &Connection, original: &str) {
    assert_eq!(
        files::recorded_id(conn, NOTE, PATH).unwrap().as_deref(),
        Some(original)
    );
    let stamped: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM attachment_file_stamps WHERE note_id = ?1 AND path = ?2)",
            [NOTE, PATH],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!stamped, "B's bytes are not a synced baseline for A");
}

fn reopen(device: &mut Device) {
    let core_dir = device.vault.join(".memry/core");
    let reopened =
        Arc::new(Vault::open(VAULT_ID.into(), core_dir.to_string_lossy().into_owned()).unwrap());
    let old_db = std::mem::replace(&mut device.db, reopened.db_handle());
    let old_core = std::mem::replace(&mut device.core, reopened);
    drop(old_db);
    drop(old_core);
}

async fn offer(device: &Device) {
    let vault = Arc::new(DesktopVaultFiles::new(device.vault.clone()));
    let report = backfill(&device.db, vault).await.unwrap();
    assert!(report.errors.is_empty(), "{report:?}");
}

async fn drain(device: &Device) {
    let report = drain_uploads(
        device.db.clone(),
        Arc::new(device.transfer().await),
        Arc::new(DesktopVaultFiles::new(device.vault.clone())),
        Arc::from(device.clock_id.as_str()),
        None,
    )
    .await
    .unwrap();
    assert!(
        !report.revoked && report.failed == 0 && report.unreachable == 0,
        "{report:?}"
    );
}

async fn attachment(device: &Device, note: &'static str) -> String {
    device
        .db
        .call(move |conn| notes::own_file(conn, note))
        .await
        .unwrap()
        .unwrap_or_else(|| panic!("{note} must name an attachment"))
}

async fn download(device: &Device, id: &str) -> Vec<u8> {
    let dir = tempfile::tempdir().unwrap();
    let landed = device
        .transfer()
        .await
        .download_to_file(id, DownloadTarget::Dir(dir.path().to_owned()))
        .await
        .unwrap();
    fs::read(landed.path).unwrap()
}

async fn assert_kept(device: &Device, originals: &Originals) {
    let peer = &originals.peer;
    Passes::of(device).await.run().await;
    Passes::of(peer).await.run().await;
    let pulled = attachment(peer, NOTE).await;
    let bytes = download(peer, &pulled).await;
    assert!(
        bytes != originals.b_bytes,
        "the peer downloaded B's bytes as A ({pulled})"
    );
    assert!(
        bytes == originals.a_bytes,
        "A's own bytes must remain available"
    );
    for side in [device, peer] {
        assert_eq!(attachment(side, NOTE).await, originals.a);
        let refs = side
            .db
            .call(|conn| notes::read_attachment_references(conn, NOTE))
            .await
            .unwrap();
        assert!(
            refs.iter().all(|id| id == &originals.a),
            "foreign reference on A: {refs:?}"
        );
    }
    device
        .db
        .call_blocking(|conn| {
            assert_unstamped(conn, &originals.a);
            Ok(())
        })
        .unwrap();
    assert!(fs::read(device.vault.join(PATH)).unwrap() == originals.b_bytes);
}

#[tokio::test(flavor = "multi_thread")]
async fn backfill_keeps_b_off_a_but_sends_an_unrelated_file() {
    let server = Server::start();
    let originals = Originals::new(&server).await;
    let device = imported(&server, &originals, Case::Shared);
    offer(&device).await;
    drain(&device).await;
    let receipt = attachment(&device, "receipt").await;
    assert!(download(&originals.peer, &receipt).await == content(4096, 105));
    assert_kept(&device, &originals).await;
    assert_eq!(attachment(&originals.peer, "receipt").await, receipt);
    assert_eq!(attachment(&originals.peer, B).await, originals.b);
    assert_eq!(
        started(&device),
        [receipt],
        "only the unrelated upload starts"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_electron_upload_already_in_the_queue_cannot_send_the_twin() {
    let server = Server::start();
    let originals = Originals::new(&server).await;
    let device = imported(&server, &originals, Case::Prequeued);
    drain(&device).await;
    assert_kept(&device, &originals).await;
    assert!(started(&device).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_twin_arriving_at_complete_keeps_the_upload_off_a() {
    let server = Server::start();
    let originals = Originals::new(&server).await;
    let device = imported(&server, &originals, Case::Apart);
    offer(&device).await;
    let gate = device
        .wire
        .hold(|request| request.url.ends_with("/complete"));
    let upload = drain(&device);
    tokio::pin!(upload);
    tokio::select! {
        () = gate.reached() => {}
        () = &mut upload => panic!("the unshared file never reached /complete"),
    }
    // Only ownership changes. Neither a new checksum nor a replacement of A can veto this upload.
    share_file(&device);
    let clock = device.clock_id.clone();
    device
        .db
        .call(move |conn| {
            notes::rename(conn, B, "SCAN", &clock, NOW + 1)?;
            note_files::rename_path(conn, B, TWIN)
        })
        .await
        .unwrap();
    gate.release();
    upload.await;
    let started = started(&device);
    assert_eq!(started.len(), 1);
    assert!(download(&originals.peer, &started[0]).await == originals.b_bytes);
    assert_kept(&device, &originals).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_split_survivor_and_a_legitimate_restore_differ_only_by_the_electron_hold() {
    let server = Server::start();
    let originals = Originals::new(&server).await;
    // Two histories for the same device. Only the survivor pushes its metadata, so the
    // restore's positive upload cannot overwrite the very record we ask the peer to read.
    let mut restore = imported(&server, &originals, Case::Restore);
    let mut survivor = imported(&server, &originals, Case::Survivor);
    reopen(&mut restore);
    reopen(&mut survivor);

    offer(&restore).await;
    drain(&restore).await;
    let restored = attachment(&restore, NOTE).await;
    assert_eq!(started(&restore), std::slice::from_ref(&restored));
    assert!(download(&originals.peer, &restored).await == originals.b_bytes);

    offer(&survivor).await;
    drain(&survivor).await;
    let receipt = attachment(&survivor, "receipt").await;
    assert!(download(&originals.peer, &receipt).await == content(4096, 105));
    assert_kept(&survivor, &originals).await;
    assert_eq!(attachment(&originals.peer, "receipt").await, receipt);
    assert_eq!(
        started(&survivor),
        [receipt],
        "only the unheld file uploads while NOTE stays held"
    );
}
