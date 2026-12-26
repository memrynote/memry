//! Large attachment import (`resolve_co_located_assets` + `CoreSink`) and
//! cross-vault paste (`attachments::adopt_pasted`) stream in fixed-size chunks
//! instead of reading the whole file into RAM, keeping peak Rust heap bounded,
//! preserving exact SHA-256 bytes, and cleaning up on mid-stream errors.
//!
//! Own test binary because it installs a global allocator.

#[path = "device_key/mod.rs"]
mod device_key;
#[path = "support/peak_memory.rs"]
mod peak_memory;

use std::fs;
use std::io::{self, BufWriter, Read, Write};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use memry_desktop::attachments::{self, AttachmentError, PastedAttachmentSource};
use memry_desktop::import::assets::{AssetNote, RealRoots, resolve_co_located_assets};
use memry_desktop::import::core_sink::{CoreSink, ImportInbox};
use memry_desktop::import::task_writes::ImportTaskWrites;
use memry_desktop::import::{ImportContext, ImportSink as _};
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::service::NotesService;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, OpenVault, Session};
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::TasksService;
use memry_desktop::vault::consumer::VaultTier;
use peak_memory::{LIVE, PEAK};
use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

const PAYLOAD_BYTES: usize = 32 * 1024 * 1024;
/// Both paths previously peaked at 1x–2x payload (32–64 MiB here, 100–192 MiB
/// at 100 MiB). Streaming stays well under 4 MiB.
const PEAK_BOUND: usize = 4 * 1024 * 1024;

fn write_patterned(path: &Path, size: usize) -> String {
    let mut f = BufWriter::new(fs::File::create(path).unwrap());
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut written = 0usize;
    let mut block = 0u32;
    while written < size {
        let take = (size - written).min(buf.len());
        for (i, b) in buf[..take].iter_mut().enumerate() {
            *b = ((block & 0xff) as u8).wrapping_add(((i * 19) >> 2) as u8);
        }
        f.write_all(&buf[..take]).unwrap();
        hasher.update(&buf[..take]);
        written += take;
        block = block.wrapping_add(1);
    }
    f.flush().unwrap();
    hex::encode(hasher.finalize())
}

fn sha256_file(path: &Path) -> (String, u64) {
    let mut f = fs::File::open(path).unwrap();
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = f.read(&mut buf).unwrap();
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    (hex::encode(hasher.finalize()), total)
}

fn open_vault(
    dir: &Path,
) -> (
    Session,
    OpenVault,
    Arc<VaultTier>,
    Arc<dyn memry_core::seams::secure_store::SecureStore>,
) {
    let store = device_key::with_device_key();
    let app_dir = dir.join("app");
    fs::create_dir_all(&app_dir).unwrap();
    let registry = VaultRegistry::new(Arc::new(AppConfig::load(app_dir.join("memry-config.json"))));
    let session = Session::new(registry);
    let tier = VaultTier::new(store.clone());
    tier.register(&session);
    let vault_root = dir.join("vault");
    fs::create_dir_all(&vault_root).unwrap();
    session.open(&vault_root, OpenSource::Create).unwrap();
    let open = session.current().unwrap();
    (session, open, tier, store)
}

#[test]
fn import_assets_and_adopt_pasted_stream_without_buffering_the_file() {
    let src_dir = tempfile::tempdir().unwrap();
    let src_pdf = src_dir.path().join("archive.pdf");
    let expected_sha = write_patterned(&src_pdf, PAYLOAD_BYTES);

    // 1. Co-located markdown import asset via CoreSink.
    {
        let work = tempfile::tempdir().unwrap();
        let (_session, open, tier, store) = open_vault(work.path());
        let notes = NotesService::new(Arc::clone(&tier), Arc::clone(&store));
        let writes = ImportTaskWrites::new(
            TasksService::open(&open, Arc::clone(&store)).unwrap(),
            ReminderService::open(&open, Arc::clone(&store)),
            |_| {},
        );
        let inbox = ImportInbox {
            inbox: open.vault.inbox(Arc::clone(&store)).unwrap(),
            jobs: None,
        };
        let sink = CoreSink::new(notes, open.clone(), writes, inbox);
        let note_path = src_dir.path().join("note.md");
        let mut ctx = ImportContext::new("imp-stream", CancellationToken::new(), Box::new(|_| {}));
        let mut roots = RealRoots::default();

        let before = LIVE.load(Ordering::Relaxed);
        PEAK.store(before, Ordering::Relaxed);
        let rewritten = resolve_co_located_assets(
            &AssetNote {
                body: "See [doc](archive.pdf)",
                note_id: "note12345678",
                note_path: &note_path,
                root: src_dir.path(),
            },
            &mut ctx,
            &sink,
            &mut roots,
        );
        sink.finish();
        let peak = PEAK.load(Ordering::Relaxed).saturating_sub(before);

        assert!(rewritten.contains("archive.pdf"), "{rewritten}");
        assert!(
            peak < PEAK_BOUND,
            "resolve_co_located_assets peaked at {peak} bytes (limit {PEAK_BOUND})"
        );
        let saved = fs::read_dir(open.path.join("attachments/note12345678"))
            .unwrap()
            .map(|e| e.unwrap().path())
            .find(|p| p.extension().is_some_and(|e| e == "pdf"))
            .expect("saved attachment");
        assert_eq!(
            sha256_file(&saved),
            (expected_sha.clone(), PAYLOAD_BYTES as u64)
        );
    }

    // 2. Cross-vault pasted attachment via adopt_pasted.
    {
        let src_vault = tempfile::tempdir().unwrap();
        let src_att_dir = src_vault.path().join("attachments/srcnote12345");
        fs::create_dir_all(&src_att_dir).unwrap();
        fs::copy(&src_pdf, src_att_dir.join("abc123-archive.pdf")).unwrap();

        let work = tempfile::tempdir().unwrap();
        let (_session, open, tier, store) = open_vault(work.path());
        let notes = NotesService::new(tier, store);
        let created = notes
            .create(
                &open,
                NewNoteFile {
                    title: "Target".into(),
                    content: "body".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        let known = vec![src_vault.path().to_path_buf(), open.path.clone()];
        let source = PastedAttachmentSource {
            vault_path: src_vault.path().to_string_lossy().into_owned(),
            note_path: "notes/Src.md".into(),
            note_id: "srcnote12345".into(),
        };

        let before = LIVE.load(Ordering::Relaxed);
        PEAK.store(before, Ordering::Relaxed);
        let new_ref = attachments::adopt_pasted(
            &open,
            &known,
            &created.id,
            "../attachments/srcnote12345/abc123-archive.pdf",
            &source,
        )
        .unwrap();
        let peak = PEAK.load(Ordering::Relaxed).saturating_sub(before);

        assert!(new_ref.contains("archive.pdf"), "{new_ref}");
        assert!(
            peak < PEAK_BOUND,
            "adopt_pasted peaked at {peak} bytes (limit {PEAK_BOUND})"
        );
        let saved = fs::read_dir(open.path.join("attachments").join(&created.id))
            .unwrap()
            .map(|e| e.unwrap().path())
            .find(|p| p.extension().is_some_and(|e| e == "pdf"))
            .expect("pasted attachment");
        assert_eq!(sha256_file(&saved), (expected_sha, PAYLOAD_BYTES as u64));
    }
}

struct FailingReader {
    remaining: usize,
}

impl Read for FailingReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.remaining == 0 {
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "mid-stream read failure",
            ));
        }
        let n = self.remaining.min(buf.len());
        buf[..n].fill(0x42);
        self.remaining -= n;
        Ok(n)
    }
}

#[test]
fn mid_stream_read_error_leaves_no_partial_or_temp_attachment() {
    let vault = tempfile::tempdir().unwrap();
    let mut reader = FailingReader {
        remaining: 256 * 1024,
    };
    let err = attachments::save_from_reader(
        vault.path(),
        "note-err",
        Some("Note.md"),
        "broken.pdf",
        &mut reader,
        512 * 1024,
    )
    .unwrap_err();
    assert!(matches!(err, AttachmentError::Io(_)), "{err:?}");

    let folder = vault.path().join("attachments/note-err");
    let leftovers: Vec<_> = fs::read_dir(&folder)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(
        leftovers.is_empty(),
        "partial or temp attachment leaked: {leftovers:?}"
    );
}
