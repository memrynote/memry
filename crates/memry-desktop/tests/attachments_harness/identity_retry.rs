//! A pull after Indexed but before the last open-walk identity retry (#6179).
//! Neither the pull's write-backs nor the PDF's eager placement may be left racing the retry.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};

use memry_core::crdt::body_edit::BlockEdit;
use memry_core::sync::attachments::store::{files as attachments, upload_queue};
use memry_core::sync::driver::{ApplyObserver, AttachmentDownload};
use memry_core::sync::state::SyncState;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::vault::consumer::Applied;
use memry_desktop::vault::consumer::identity::{
    Adoption, Candidate, IdentityCtx, IdentityError, NoteIdentity, Removal, Rename,
};
use memry_desktop::vault::hash::content_hash;
use memry_desktop::vault::watch::VaultEvent;
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use tokio::sync::{Notify, Semaphore};
use tokio::time::timeout;

use super::{FILE, FOLDER, Fresh, PassTrigger, a_creates_a_pdf_note, files_under};
use crate::device_key::without_device_key;
use crate::replace::NOTE;
use crate::vault_env::{WAIT, env, indexed};
use crate::{Device, Server, VAULT_ID};

const LOCAL: &str = "Local.md";
const MARKDOWN: &str = "Scans/Letter.md";
const BODY: &str = "A letter from the other device";
const PDF: &[u8] = b"%PDF-1.7\n%\xff\x80\x00\xfe\n%%EOF\n";

struct PdfRequests {
    attachment: String,
    count: AtomicU32,
}

impl ApplyObserver for PdfRequests {
    fn name(&self) -> &str {
        "identity retry PDF requests"
    }

    fn attachment_download_needed(&self, download: &AttachmentDownload) {
        if download.own_file
            && download.owner_id == NOTE
            && download.attachment_id == self.attachment
        {
            self.count.fetch_add(1, Ordering::Relaxed);
        }
    }
}

// Only the held-retry test installs this function pointer, on B's writer alone.
// No re-drive debt or on-demand open exists yet, so only eager requests reach target_of.
static TARGETS: Semaphore = Semaphore::const_new(0);

fn target_finished(event: TraceEvent<'_>) {
    if let TraceEvent::Profile(statement, _) = event
        && statement.sql().contains("n.attachment_id, f.path")
        && statement
            .expanded_sql()
            .is_some_and(|sql| sql.contains(&format!("n.id = '{NOTE}'")))
    {
        TARGETS.add_permits(1);
    }
}

/// Only Local.md's identity lacks its device key. Park at the consumer's next idle
/// point, not inside adoption: the pull needs the rows' lane to try both placements.
struct RetryIdentity {
    notes: Arc<NotesIdentity>,
    resume: Mutex<Option<Receiver<()>>>,
    offered: AtomicBool,
    idle: Arc<Notify>,
}

impl NoteIdentity for RetryIdentity {
    fn adopt_or_create(
        &self,
        ctx: &IdentityCtx<'_>,
        file: &Candidate<'_>,
    ) -> Result<Adoption, IdentityError> {
        if file.path == LOCAL {
            self.offered.store(true, Ordering::Relaxed);
            if self.resume.lock().unwrap().is_some() {
                return NotesIdentity::new(without_device_key()).adopt_or_create(ctx, file);
            }
        }
        self.notes.adopt_or_create(ctx, file)
    }

    fn follow_held(&self, ctx: &IdentityCtx<'_>) -> bool {
        if self.offered.swap(false, Ordering::Relaxed) {
            self.idle.notify_one();
            if let Some(resume) = self.resume.lock().unwrap().take() {
                match resume.recv_timeout(WAIT) {
                    Ok(()) | Err(RecvTimeoutError::Disconnected) => {}
                    Err(RecvTimeoutError::Timeout) => panic!("identity retry was not released"),
                }
            }
        }
        self.notes.follow_held(ctx)
    }

    fn on_removed(
        &self,
        ctx: &IdentityCtx<'_>,
        id: &str,
        path: &str,
    ) -> Result<Removal, IdentityError> {
        self.notes.on_removed(ctx, id, path)
    }

    fn on_renamed(
        &self,
        ctx: &IdentityCtx<'_>,
        id: &str,
        old: &str,
        new: &str,
    ) -> Result<Rename, IdentityError> {
        self.notes.on_renamed(ctx, id, old, new)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_last_identity_retry_files_both_notes_from_the_only_pull() {
    pull_pair(true).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_clean_walk_files_both_notes_on_the_only_pull() {
    pull_pair(false).await;
}

async fn pull_pair(retry: bool) {
    let server = Server::start();
    let a = Device::new(&server, 0);
    a.core.bind_server_vault(VAULT_ID).unwrap();
    let writer = a.core.notes_writer(a.store.clone()).unwrap();
    let id = writer
        .create_with("Letter", Some(FOLDER), &[], None, None)
        .unwrap();
    let paragraph = BlockEdit::InsertParagraph {
        after_block_id: None,
        new_block_id: "letter".into(),
        text: BODY.into(),
    };
    assert!(writer.edit_block(id.clone(), paragraph).unwrap());
    let attachment = a_creates_a_pdf_note(&a, PDF).await;

    let idle = Arc::new(Notify::new());
    let (release, resume) = mpsc::sync_channel(0);
    let mut env = env(|store| {
        Some(Arc::new(RetryIdentity {
            notes: NotesIdentity::new(store),
            resume: Mutex::new(retry.then_some(resume)),
            offered: AtomicBool::new(false),
            idle: idle.clone(),
        }))
    });
    env.write(LOCAL, "local text\n");
    env.write("Keep.md", "untouched\n");
    env.open();
    let walk = env.facts_until(indexed);
    assert!(matches!(
        walk.last(),
        Some(Applied::Indexed { complete: true })
    ));
    timeout(WAIT, idle.notified())
        .await
        .expect("open walk settled");
    let core = env.core();
    let files = core.note_files();
    let keep = files.by_path("Keep.md").unwrap().expect("unaffected note");
    assert_eq!(env.tier.rows().walked(&core), !retry);
    assert_eq!(files.by_path(LOCAL).unwrap().is_none(), retry);

    let store = env.tier.store();
    let requests = Arc::new(PdfRequests {
        attachment: attachment.clone(),
        count: AtomicU32::new(0),
    });
    let mut b = Fresh::wired(&server, env, store, vec![requests.clone()]).await;
    // On a failed assertion disconnect the gate before dropping B joins its consumer.
    let release = retry.then_some(release);
    let db = core.db_handle();
    if retry {
        db.call(|conn| {
            conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(target_finished));
            Ok(())
        })
        .await
        .unwrap();
    }
    let report = b
        .driver
        .run_pass(PassTrigger::Explicit)
        .await
        .expect("an unpaused pass");
    assert!(
        report.error().is_none()
            && report.final_state == SyncState::Idle
            && report.pull.pages > 0
            && report.pull.applied >= 2
            && !report.pull.refused
            && !report.pull.has_more
            && !report.bodies_left,
        "B did not finish pulling both notes: {report:?}"
    );
    let requested = requests.count.load(Ordering::Relaxed);
    assert!(requested > 0, "the pull requested the PDF's own file");
    if retry {
        // PROFILE fires inside target_of. Reacquiring the writer fences the rest of
        // that decision before the retry can give any eager request a landing path.
        let finished = timeout(WAIT, TARGETS.acquire_many(requested)).await;
        db.call(|conn| {
            conn.trace_v2(TraceEventCodes::empty(), None);
            Ok(())
        })
        .await
        .unwrap();
        finished
            .expect("eager PDF target lookups")
            .unwrap()
            .forget();
        assert_eq!(
            TARGETS.available_permits(),
            0,
            "unexpected PDF target lookup"
        );
    } else {
        b.until_recorded().await;
    }
    assert!(b.env.tier.flush(WAIT));
    assert_eq!(b.env.body(&id), BODY);
    if let Some(release) = release {
        let pdf = files
            .unfiled_file(NOTE)
            .unwrap()
            .expect("PDF pulled without a row");
        assert_eq!(pdf.attachment_id.as_deref(), Some(attachment.as_str()));
        for (note, path) in [(id.as_str(), MARKDOWN), (NOTE, FILE)] {
            assert!(files.pulled_mark(note).unwrap().is_some());
            assert!(files.by_id(note).unwrap().is_none());
            assert!(!b.env.vault.join(path).exists());
        }
        assert!(!b.env.tier.rows().walked(&core));
        assert_eq!(b.env.read(LOCAL), "local text\n");
        release.send(()).expect("retry still held through the pull");
        timeout(WAIT, idle.notified())
            .await
            .expect("identity retried");
        assert!(b.env.tier.rows().walked(&core));
        assert!(b.env.tier.flush(WAIT));
    }

    for fact in b.env.drain() {
        assert!(
            !matches!(
                fact,
                Applied::Indexed { .. } | Applied::Vault(VaultEvent::Rescanned { .. })
            ),
            "another walk or rescan intervened: {fact:?}"
        );
    }
    let local = files.by_path(LOCAL).unwrap().expect("local note adopted");
    assert_ne!(local.note_id, id);
    assert_ne!(local.note_id, NOTE);
    assert_eq!(b.env.body(&local.note_id), "local text");
    assert_eq!(b.env.read(LOCAL), "local text\n");
    let rows = [id.as_str(), NOTE].map(|note| files.by_id(note).unwrap());
    assert_eq!(
        rows.each_ref().map(|row| row
            .as_ref()
            .map(|r| (r.path.as_str(), r.file_type.as_str()))),
        [Some((MARKDOWN, "markdown")), Some((FILE, "pdf"))],
        "both rows must exist before the attachment re-drive"
    );
    assert_eq!(b.env.read(MARKDOWN), BODY);
    let row = rows[0].as_ref().unwrap();
    assert_eq!(row.content_hash, Some(content_hash(BODY)));
    assert_eq!(row.file_hash, row.content_hash);

    if retry {
        // Only the attachment driver's normal re-drive, not another sync pass.
        b.network.set_online(false);
        b.network.set_online(true);
        b.until_recorded().await;
    }
    assert_eq!(std::fs::read(b.env.vault.join(FILE)).unwrap(), PDF);
    core.db_handle()
        .read_blocking(|conn| {
            let path = attachments::path_of(conn, NOTE, &attachment)?;
            assert_eq!(path.as_deref(), Some(FILE));
            assert!(!upload_queue::owner_has_pending(conn, NOTE)?);
            let pending: i64 = conn
                .query_row(
                    "SELECT count(*) FROM attachment_download_failures WHERE owner_id = ?1",
                    [NOTE],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(pending, 0, "the PDF download is settled");
            Ok(())
        })
        .unwrap();
    assert!(b.env.tier.pending_writebacks().is_empty());
    for note in [id.as_str(), NOTE] {
        assert!(
            files.pulled_mark(note).unwrap().is_none(),
            "{note} still owes its file"
        );
    }
    assert!(!files.owes_file_body(&id).unwrap());
    assert!(!files.server_body_owed(&id).unwrap());
    assert!(!files.behind_body(&id).unwrap());
    assert_eq!(
        files.by_path("Keep.md").unwrap().unwrap().note_id,
        keep.note_id
    );
    assert_eq!(b.env.read("Keep.md"), "untouched\n");

    let expected = [
        (keep.note_id.as_str(), "Keep.md"),
        (local.note_id.as_str(), LOCAL),
        (id.as_str(), MARKDOWN),
        (NOTE, FILE),
    ];
    assert_eq!(
        b.env.rows(),
        expected.map(|(note, path)| (note.to_owned(), path.to_owned())),
        "exactly one file row per note"
    );
    let mut ids = expected.map(|(note, _)| note);
    ids.sort_unstable();
    let live = db
        .read_blocking(|conn| {
            let mut query = conn
                .prepare("SELECT id FROM notes WHERE deleted_at IS NULL ORDER BY id")
                .unwrap();
            Ok(query
                .query_map([], |row| row.get::<_, String>(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap())
        })
        .unwrap();
    assert_eq!(live, ids, "no extra unfiled notes");

    let mut disk: Vec<_> = files_under(&b.env.vault)
        .into_iter()
        .map(PathBuf::from)
        .filter(|path| !path.starts_with(b.env.vault.join(".memry")))
        .collect();
    disk.sort();
    assert_eq!(
        disk,
        expected.map(|(_, path)| b.env.vault.join(path)),
        "no numbered copies or stray files"
    );
}
