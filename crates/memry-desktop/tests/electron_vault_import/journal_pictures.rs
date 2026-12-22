//! #7781: Electron keeps a day's pictures in its one metadata row. Core checks them
//! through a separate note record under the journal id, not the journal payload.

use std::sync::Arc;

use memry_core::domain::{journal_ops, notes, reads};
use memry_core::protocol::attachments::SignerResolver;
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::storage::import::DATA_FILE;
use memry_core::storage::open_data;
use memry_core::sync::attachments::revival::{revived, settle_revived};
use memry_core::sync::attachments::server::AttachmentServer;
use memry_core::sync::attachments::store::{files, upload_queue};
use memry_desktop::sync::attachments::vault_files::DesktopVaultFiles;
use rusqlite::types::Value;
use serde_json::json;

use super::{NOTE, T, installed, seed_upload};
use crate::electron_rows::{AttachmentFiles, NoteMetadata, SyncState};
use crate::queue::queue;
use crate::replay::{item, outbox, owned};
use crate::{Vault, import};

#[path = "../../../memry-core/tests/http_fakes/mod.rs"]
mod http_fakes;

const DATE: &str = "2026-01-05";
const DAY: &str = "j2026-01-05";
const DAY_FILE: &str = "journal/2026-01-05.md";
const ABSENT: &str = "j2026-01-06";

fn picture(vault: &Vault, owner: &str, id: &str) -> String {
    let path = format!("attachments/{owner}/photo.png");
    let file = vault.root.join(&path);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(file, b"\x89PNG\r\n\x1a\n").unwrap();
    AttachmentFiles {
        note_id: Some(owner.into()),
        path: Some(path.clone()),
        attachment_id: Some(id.into()),
        recorded_at: Some(T),
    }
    .seed(&vault.data_conn());
    path
}

fn pictured_note(vault: &Vault, owner: &str, path: &str, date: Option<&str>, ids: &[&str]) {
    NoteMetadata {
        id: Some(owner.into()),
        path: Some(path.into()),
        title: Some(date.unwrap_or("Trip").into()),
        file_type: Some("markdown".into()),
        journal_date: date.map(String::from),
        attachment_id: ids.last().map(|id| (*id).to_owned()),
        attachment_references: Some(json!(ids).to_string()),
        local_only: Some(0),
        clock: Some(r#"{"dev-A":5}"#.into()),
        created_at: Some("2026-01-05T08:00:00.000Z".into()),
        modified_at: Some("2026-01-05T09:00:00.000Z".into()),
        synced_at: Some("2026-01-05T10:00:00.000Z".into()),
        ..Default::default()
    }
    .seed(&vault.data_conn());
}

struct NoSigners;

impl SignerResolver for NoSigners {
    fn public_key(&self, _: &str) -> Option<Vec<u8>> {
        panic!("a missing manifest has no signer")
    }
}

#[tokio::test]
async fn key_change_rechecks_the_days_picture_once() {
    let vault = Vault::new();
    let day_path = picture(&vault, DAY, "att-day");
    let note_path = picture(&vault, NOTE, "att-note");
    // A leftover file and upload receipt are not a live day.
    picture(&vault, ABSENT, "att-old");
    pictured_note(&vault, DAY, DAY_FILE, Some(DATE), &["att-day"]);
    pictured_note(&vault, NOTE, "Trip.md", None, &["att-note"]);
    std::fs::create_dir(vault.root.join("journal")).unwrap();
    std::fs::write(
        vault.root.join(DAY_FILE),
        format!("---\ntags: [daily]\n---\n![](../{day_path})\n"),
    )
    .unwrap();
    std::fs::write(vault.root.join("Trip.md"), format!("![]({note_path})\n")).unwrap();
    let data = vault.data_conn();
    SyncState {
        key: Some("attachmentRecheckPending".into()),
        value: Some("1".into()),
        updated_at: Some(T),
    }
    .seed(&data);
    queue(&data, "journal", DAY, "update", "{}", 100);
    seed_upload(
        &data,
        "q-note",
        NOTE,
        &vault.root.join(&note_path).to_string_lossy(),
        Value::Integer(1),
    );
    drop(data);

    let report = import(&vault);
    let table = &report.tables["data.db/note_metadata"];
    assert_eq!(
        (table.source_count, table.target_count, table.dropped),
        (2, 2, 0)
    );
    let core = installed(&vault);
    let day = journal_ops::reads::stamp(&core, DATE).unwrap().unwrap();
    assert_eq!(day.id, DAY);
    assert_eq!(day.path.as_deref(), Some(DAY_FILE));
    assert_eq!(day.tags, ["daily"]);
    let listed = reads::notes(&core).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, NOTE);
    assert!(!reads::document_exists(&core, ABSENT));
    assert_eq!(outbox(&core), owned(&[("journal", DAY, "upsert")]));
    assert_eq!(
        notes::read_attachment_references(&core, NOTE).unwrap(),
        ["att-note"]
    );
    assert_eq!(
        notes::read_attachment_references(&core, DAY).unwrap(),
        ["att-day"]
    );
    assert_eq!(revived(&core).unwrap(), [NOTE, DAY]);
    assert_eq!(
        files::recorded_id(&core, DAY, &day_path)
            .unwrap()
            .as_deref(),
        Some("att-day")
    );
    let payload =
        |kind| serde_json::from_str::<serde_json::Value>(&item(&core, kind, DAY).0).unwrap();
    assert!(payload("journal").get("attachmentReferences").is_none());
    let pictures = payload("note");
    assert_eq!(pictures["attachmentReferences"], json!(["att-day"]));
    assert_eq!(pictures["title"], DATE);
    assert_eq!(pictures["folderPath"], "journal");
    assert_eq!(pictures["fileType"], "markdown");
    assert!(pictures.get("content").is_none());
    assert_eq!(
        upload_queue::list_all(&core).unwrap(),
        [(NOTE.to_owned(), note_path.clone())]
    );
    drop(core);

    // Both old manifests are gone. Only the day needs a new upload; the note already owes one.
    let missing = || http_fakes::error_response(404, "ATTACHMENT_NOT_FOUND", "not found");
    let http = HttpClient::new(
        http_fakes::FakeTransport::new(vec![missing(), missing()]),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    );
    let server = AttachmentServer {
        http: &http,
        vault_id: "vault-1",
        vault_key: &[0; 32],
        own_device_id: "device-core",
        signers: &NoSigners,
    };
    let db = open_data(&vault.core().join(DATA_FILE)).unwrap();
    let files = Arc::new(DesktopVaultFiles::new(vault.root.clone()));
    let check = settle_revived(&db, server, files, "device-core")
        .await
        .unwrap();
    assert!(check.pending.is_empty(), "{check:?}");
    assert_eq!((check.settled, check.queued, check.freed), (2, 1, 2));
    let mut uploads = db.read(upload_queue::list_all).await.unwrap();
    uploads.sort();
    assert_eq!(
        uploads,
        [(NOTE.to_owned(), note_path), (DAY.to_owned(), day_path)]
    );
}

#[test]
fn a_missing_day_file_does_not_erase_known_references_or_request_a_recheck() {
    let vault = Vault::new();
    pictured_note(&vault, DAY, DAY_FILE, Some(DATE), &["first", "second"]);
    let report = import(&vault);
    assert_eq!(report.notices["unreadNoteFiles"], 1);
    let core = installed(&vault);
    assert_eq!(
        notes::read_attachment_references(&core, DAY).unwrap(),
        ["first", "second"]
    );
    assert!(revived(&core).unwrap().is_empty());
    assert!(upload_queue::list_all(&core).unwrap().is_empty());
}
