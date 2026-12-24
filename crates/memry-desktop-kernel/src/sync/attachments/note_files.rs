//! The files of an opened note (`DOWNLOAD_NOTE_FILES`, `ipc/sync-attachment-handlers.ts:566-591`,
//! #5616). With attachment auto-download off the pull leaves a note's files on the server, and
//! opening the note asks for the ones this device lacks, ahead of the background downloads
//! ([`DownloadSource::Interactive`]). The renderer waits for the outcome to show progress and any
//! failure.

use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex};

use futures_util::future::join_all;
use memry_core::api::errors::StorageError;
use memry_core::domain::notes;
use memry_core::storage::Db;
use memry_core::sync::attachments::backfill::referenced_files;
use memry_core::sync::attachments::queue::DownloadSource;
use memry_core::sync::attachments::queue::VaultFiles;
use memry_core::sync::attachments::store::download_failures::{self, FailureReason};
use memry_core::sync::attachments::store::files;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::runners::{self, failed, now_ms};
use super::vault_files::DesktopVaultFiles;
use super::{AttachmentSync, Inner, Live, lock};

/// What can still bring a file that did not arrive (`NoteFilesRetry`): asking again (`now`, Try
/// again), sync starting (`whenSyncRuns`: it has not started, the vault is held, or the plan has no
/// sync), or nothing (`none`: the server no longer has the file, or answered 404 inside its retry
/// window).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum NoteFilesRetry {
    Now,
    WhenSyncRuns,
    #[serde(rename = "none")]
    Never,
}

/// `DownloadNoteFilesResult`: `error` and `retry` are set on a failure.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DownloadNoteFilesResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry: Option<NoteFilesRetry>,
}

/// Why a file the open asked for did not arrive (`NoteFileFailure`).
struct Failure {
    error: String,
    retry: NoteFilesRetry,
}

/// What the server's 404 for a download still says (`missingDownload`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Missing {
    /// It answered so `MISSING_PROBE_LIMIT` times: never asked for again.
    Gone,
    /// It is not asked again until its next probe is due.
    Waiting,
}

/// A file of the note this device does not hold.
struct Owed {
    attachment_id: String,
    missing: Option<Missing>,
}

/// What the note owes, read off local state only.
#[derive(Default)]
struct Owing {
    owed: Vec<Owed>,
    /// A file note no row names yet: its own file has nowhere to land.
    unplaced: bool,
}

/// `DOWNLOAD_NOTE_FILES`: asks for the files of `note_id` this device lacks and waits for them.
/// `auto_download` is `sync.attachmentAutoDownload`: while on, the pull asked for every file
/// already, and only a file the server lost is reported (a binary note whose file never landed
/// would otherwise open as an empty page). `sync` is the vault's attachment sync, `None` when
/// none was built (signed out, a local-only vault).
pub async fn download_note_files(
    db: &Db,
    root: &Path,
    note_id: &str,
    auto_download: bool,
    sync: Option<&AttachmentSync>,
) -> DownloadNoteFilesResult {
    let live = sync.and_then(|sync| sync.inner.live().map(|live| (&sync.inner, live)));
    let mut read = owing(db, root, note_id, live.is_some()).await;
    // A file note pulled on a fresh device: the vault names its file first, as the pull does
    // before it asks (#6139).
    if let Ok(Owing { unplaced: true, .. }) = read
        && let Some(rows) = sync.and_then(|sync| sync.inner.file_note_rows.get())
    {
        let (rows, note) = (Arc::clone(rows), note_id.to_owned());
        if let Err(error) = tokio::task::spawn_blocking(move || rows(&note)).await {
            tracing::warn!(note_id, %error, "a file note's row was not recorded");
        }
        read = owing(db, root, note_id, live.is_some()).await;
    }
    let owed = match read {
        Ok(owing) => owing.owed,
        Err(error) => {
            tracing::error!(note_id, %error, "could not read the files a note owes");
            return failure(Failure {
                error: error.to_string(),
                retry: NoteFilesRetry::Now,
            });
        }
    };
    let (gone, rest): (Vec<_>, Vec<_>) = owed
        .into_iter()
        .partition(|file| file.missing == Some(Missing::Gone));
    let mut failures: Vec<Failure> = gone.iter().map(|_| not_on_server(Missing::Gone)).collect();
    if !auto_download && !rest.is_empty() {
        failures.extend(request(live, note_id, rest).await);
    }
    // While any file can still arrive, the failure says how.
    let shown = failures
        .iter()
        .position(|failure| failure.retry != NoteFilesRetry::Never)
        .or((!failures.is_empty()).then_some(0));
    match shown {
        Some(at) => failure(failures.swap_remove(at)),
        None => DownloadNoteFilesResult {
            success: true,
            error: None,
            retry: None,
        },
    }
}

fn failure(failure: Failure) -> DownloadNoteFilesResult {
    DownloadNoteFilesResult {
        success: false,
        error: Some(failure.error),
        retry: Some(failure.retry),
    }
}

/// The server answered 404 for the file: no probe until its window opens, so Try again cannot
/// help (`notOnServer`).
fn not_on_server(missing: Missing) -> Failure {
    let key = match missing {
        Missing::Gone => "errors:attachment.downloadGone",
        Missing::Waiting => "errors:attachment.downloadMissing",
    };
    Failure {
        error: key.to_owned(),
        retry: NoteFilesRetry::Never,
    }
}

async fn owing(
    db: &Db,
    root: &Path,
    note_id: &str,
    sync_running: bool,
) -> Result<Owing, StorageError> {
    let (root, note) = (root.to_owned(), note_id.to_owned());
    db.read(move |conn| owed_note_files(conn, &root, &note, sync_running))
        .await
}

/// `owedNoteDownloads` (`main/sync/owed-note-downloads.ts:49-91`): a file note's own file when it
/// is not on disk, and each attachment a markdown note references with no recorded file on disk
/// ([`runners::references_take_folder`]). A reference no record names (a note from before the
/// record) is listed while sync runs; while it does not, nothing can download and the list only
/// decides the notice, so such a reference is listed only while a file the body embeds is
/// missing.
fn owed_note_files(
    conn: &Connection,
    root: &Path,
    note_id: &str,
    sync_running: bool,
) -> Result<Owing, StorageError> {
    let note = conn
        .query_row(
            "SELECT n.attachment_id, n.file_type != 'markdown', f.path, COALESCE(f.local_only, 0)
             FROM notes n LEFT JOIN note_files f ON f.note_id = n.id
             WHERE n.id = ?1 AND n.deleted_at IS NULL",
            params![note_id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, bool>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, bool>(3)?,
                ))
            },
        )
        .optional()
        .map_err(failed)?;
    let Some((own, file_note, path, local_only)) = note else {
        return Ok(Owing::default());
    };
    if local_only {
        return Ok(Owing::default());
    }
    let now = now_ms();
    let mut owing = Owing::default();
    let mut owe = |id: String| -> Result<(), StorageError> {
        let missing = missing(conn, note_id, &id, now)?;
        owing.owed.push(Owed {
            attachment_id: id,
            missing,
        });
        Ok(())
    };
    if let Some(own) = &own {
        match &path {
            Some(rel) if !root.join(rel).exists() => owe(own.clone())?,
            Some(_) => {}
            None => owing.unplaced = file_note,
        }
    }
    let mut embeds_on_disk = None;
    let references = if runners::references_take_folder(conn, note_id)? {
        notes::read_attachment_references(conn, note_id)?
    } else {
        Vec::new()
    };
    for id in references {
        let recorded = files::path_of(conn, note_id, &id)?;
        if recorded
            .as_deref()
            .is_some_and(|rel| root.join(rel).exists())
        {
            continue;
        }
        if !sync_running
            && recorded.is_none()
            && *embeds_on_disk
                .get_or_insert_with(|| body_embeds_on_disk(root, note_id, path.as_deref()))
        {
            continue;
        }
        owe(id)?;
    }
    Ok(owing)
}

/// Whether the note's body embeds a vault file and every one it embeds is on disk
/// (`bodyEmbedsOnDisk`). A body that embeds none says nothing about the note's references.
fn body_embeds_on_disk(root: &Path, note_id: &str, path: Option<&str>) -> bool {
    let Some(path) = path.filter(|path| path.ends_with(".md")) else {
        return false;
    };
    let vault = DesktopVaultFiles::new(root.to_owned());
    let scan = match referenced_files(&vault, path, note_id) {
        Ok(scan) => scan,
        Err(error) => {
            tracing::warn!(note_id, %error, "could not read the note body; its unrecorded embeds count as owed");
            return false;
        }
    };
    scan.complete && !scan.paths.is_empty() && scan.paths.iter().all(|rel| vault.open(rel).is_ok())
}

/// `missingDownload`: what the server's 404 for this download still says, `None` when no 404
/// stands in the way of an attempt.
fn missing(
    conn: &Connection,
    owner_id: &str,
    attachment_id: &str,
    now: i64,
) -> Result<Option<Missing>, StorageError> {
    let row = conn
        .query_row(
            "SELECT reason, next_attempt_at FROM attachment_download_failures WHERE id = ?1",
            params![download_failures::key(owner_id, attachment_id)],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?)),
        )
        .optional()
        .map_err(failed)?;
    Ok(match row {
        Some((reason, next)) if reason == FailureReason::Missing.as_str() => match next {
            None => Some(Missing::Gone),
            Some(at) if now < at => Some(Missing::Waiting),
            Some(_) => None,
        },
        _ => None,
    })
}

/// `requestNoteFiles`: downloads the files the open waits on, each on its own claim.
async fn request(
    live: Option<(&Arc<Inner>, Live)>,
    note_id: &str,
    files: Vec<Owed>,
) -> Vec<Failure> {
    // No running sync: it has not started, the vault is held or the plan has no sync. The server
    // would refuse, so it is not asked; the open asks again once sync runs.
    let Some((inner, live)) = live else {
        return vec![Failure {
            error: "errors:attachment.downloadNeedsSync".to_owned(),
            retry: NoteFilesRetry::WhenSyncRuns,
        }];
    };
    if !matches!(live.session.valid_access_token().await, Ok(Some(_))) {
        return vec![Failure {
            error: "errors:auth.notAuthenticated".to_owned(),
            retry: NoteFilesRetry::Now,
        }];
    }
    let asked = files
        .into_iter()
        .map(|file| one_file(inner, &live, note_id, file));
    join_all(asked).await.into_iter().flatten().collect()
}

/// One file of the open (`claimRequestedDownload`): not asked for while its download is on its
/// way (its landing re-renders the note), once it landed this session, or while a 404 stands. A
/// transient failure's backoff is not waited out: the user asked now.
async fn one_file(inner: &Arc<Inner>, live: &Live, note_id: &str, file: Owed) -> Option<Failure> {
    if let Some(missing) = file.missing {
        return Some(not_on_server(missing));
    }
    let id = file.attachment_id;
    let error = match Claim::take(live, note_id, &id) {
        Some(_claim) => fetch(inner, live, note_id, &id).await,
        None => None,
    };
    let (owner, attachment) = (note_id.to_owned(), id.clone());
    let read = inner
        .db
        .read(move |conn| missing(conn, &owner, &attachment, now_ms()))
        .await;
    match read {
        Ok(Some(missing)) => return Some(not_on_server(missing)),
        Ok(None) => {}
        Err(error) => {
            tracing::warn!(note_id, attachment_id = %id, %error, "could not read a download's 404")
        }
    }
    error.map(|error| Failure {
        error,
        retry: NoteFilesRetry::Now,
    })
}

/// The download of `attachment_id` of `note_id` through the shared queue, first in line; why it
/// did not land, if it did not.
async fn fetch(
    inner: &Arc<Inner>,
    live: &Live,
    note_id: &str,
    attachment_id: &str,
) -> Option<String> {
    let (root, owner, id) = (
        inner.vault.root().to_owned(),
        note_id.to_owned(),
        attachment_id.to_owned(),
    );
    let target = match inner
        .db
        .call(move |conn| runners::target_of(conn, &root, &owner, &id))
        .await
    {
        Ok(Some(target)) => target,
        // The note no longer names it, or its own file holds a change kept here.
        Ok(None) => return None,
        Err(error) => return Some(error.to_string()),
    };
    let (owner, id) = (note_id.to_owned(), attachment_id.to_owned());
    match runners::request(inner, owner, id, target, DownloadSource::Interactive).await {
        Ok(Some(request)) => runners::download(inner, live, request).await,
        Ok(None) => None,
        Err(why) => Some(why),
    }
}

/// An open's hold on one download, released however the wait ends.
struct Claim {
    requested: Arc<Mutex<HashSet<String>>>,
    key: String,
}

impl Claim {
    fn take(live: &Live, note_id: &str, attachment_id: &str) -> Option<Self> {
        let key = download_failures::key(note_id, attachment_id);
        if lock(&live.landed).contains(&key) || !lock(&live.requested).insert(key.clone()) {
            return None;
        }
        Some(Self {
            requested: Arc::clone(&live.requested),
            key,
        })
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        lock(&self.requested).remove(&self.key);
    }
}

#[cfg(test)]
mod tests {
    use std::fs::{self, OpenOptions};
    use std::io::{Seek, SeekFrom, Write};

    use memry_core::storage::open_data;

    use super::*;

    #[tokio::test]
    async fn attachment_ref_partial_body_scan_cannot_hide_an_owed_download() {
        let vault = tempfile::tempdir().unwrap();
        let root = vault.path();
        let db = open_data(&root.join("data.db")).unwrap();
        db.call(|conn| {
            conn.execute_batch(
                r#"INSERT INTO notes (id, title, file_type, attachment_references)
                   VALUES ('n1', 'Lesson', 'markdown', '["pending-image"]');
                   INSERT INTO note_files (note_id, path, indexed_at)
                   VALUES ('n1', 'lesson.md', 1);"#,
            )
            .map_err(failed)
        })
        .await
        .unwrap();
        fs::write(root.join("on-disk.png"), b"present").unwrap();
        let path = root.join("lesson.md");
        fs::write(&path, "![present](on-disk.png)\n").unwrap();
        assert!(
            download_note_files(&db, root, "n1", false, None)
                .await
                .success
        );

        let owed = DownloadNoteFilesResult {
            success: false,
            error: Some("errors:attachment.downloadNeedsSync".into()),
            retry: Some(NoteFilesRetry::WhenSyncRuns),
        };
        let mut scans = Vec::new();
        for (reason, body) in [
            ("invalid UTF-8", &b"![present](on-disk.png)\n\xff\n"[..]),
            (
                "unreadable cover",
                &b"---\ncover: [missing.png\n---\n![present](on-disk.png)\n"[..],
            ),
        ] {
            fs::write(&path, body).unwrap();
            scans.push((
                reason,
                download_note_files(&db, root, "n1", false, None).await,
            ));
        }
        assert_eq!(
            scans,
            [
                ("invalid UTF-8", owed.clone()),
                ("unreadable cover", owed.clone())
            ]
        );

        fs::write(&path, "![present](on-disk.png)\n").unwrap();
        let mut note = OpenOptions::new().write(true).open(path).unwrap();
        note.seek(SeekFrom::Start(32 * 1024 * 1024)).unwrap();
        note.write_all(b"\n![pending](missing.png)\n").unwrap();
        drop(note);
        assert_eq!(
            download_note_files(&db, root, "n1", false, None).await,
            owed
        );
    }
}
