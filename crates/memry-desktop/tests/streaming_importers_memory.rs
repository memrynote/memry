//! Peak-memory regression guards for streaming Evernote `.enex` import, streaming Roam JSON
//! import, and single-pass `/capture` deserialization. The allocator counts the whole process,
//! so this test runs in its own binary (matching `zip_import_streaming.rs`).

#[allow(dead_code)]
mod capture_support;
#[allow(dead_code)]
mod device_key;
#[allow(dead_code)]
mod import_support;
#[path = "support/peak_memory.rs"]
mod peak_memory;

use std::fs::{self, File};
use std::io::{BufWriter, Read, Write};
use std::sync::Mutex;
use std::sync::atomic::Ordering;

/// The allocator counters are process-wide, so serialize tests when run in one process.
static SERIAL: Mutex<()> = Mutex::new(());

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use md5::{Digest as _, Md5};
use memry_desktop::attachments::SavedAttachment;
use memry_desktop::import::evernote::EvernoteImporter;
use memry_desktop::import::roam::RoamImporter;
use memry_desktop::import::{
    ImportContext, ImportInput, ImportSink, ImportedBookmark, ImportedJournalEntry, ImportedNote,
    ImportedProjectTask, ImportedStatus, ImportedTask, ImportedTickTickTask, Importer,
    JournalEntry, ProjectStatus, SinkError,
};
use sha2::Sha256;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;

use import_support::{RecordingSink, Timeline};
use peak_memory::{LIVE, PEAK};

#[test]
fn evernote_import_streams_without_buffering_the_enex_archive() {
    let _guard = SERIAL.lock().unwrap_or_else(|p| p.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notebook.enex");
    // 32 notes * 384 KiB binary (512 KiB base64) ~= 16 MiB .enex file.
    // Unstreamed: ~48 MiB peak (3x file size). Streamed: < 6 MiB peak.
    let raw_len = 384 * 1024;
    let note_count = 32usize;
    {
        let mut f = BufWriter::new(File::create(&path).unwrap());
        writeln!(f, r#"<?xml version="1.0" encoding="UTF-8"?><en-export>"#).unwrap();
        for i in 0..note_count {
            let mut raw = vec![((i * 13 + 7) & 0xFF) as u8; raw_len];
            raw[..4].copy_from_slice(&(i as u32).to_le_bytes());
            let hash = hex::encode(Md5::digest(&raw));
            let b64 = BASE64.encode(&raw);
            // Include whitespace inside base64 and entities in title.
            writeln!(
                f,
                "<note><title>Note &amp; {i}</title>\
                 <content><![CDATA[<en-note><p>Body {i}</p><en-media hash=\"{hash}\" type=\"image/png\"/></en-note>]]></content>\
                 <created>20250101T120000Z</created>\
                 <resource><data encoding=\"base64\">\n  {}\n  {}\n</data><mime>image/png</mime>\
                 <resource-attributes><file-name>img_{i}.png</file-name></resource-attributes></resource></note>",
                &b64[..b64.len() / 2],
                &b64[b64.len() / 2..]
            )
            .unwrap();
        }
        writeln!(f, "</en-export>").unwrap();
        f.flush().unwrap();
    }
    assert!(fs::metadata(&path).unwrap().len() >= 16 * 1024 * 1024);

    let input = ImportInput {
        source_paths: vec![path.to_string_lossy().into_owned()],
        options: None,
    };
    let timeline = Timeline::default();
    let sink = RecordingSink::new(timeline.clone());
    let mut ctx = ImportContext::new("enex-mem", CancellationToken::new(), Box::new(|_| {}));

    let before = LIVE.load(Ordering::Relaxed);
    PEAK.store(before, Ordering::Relaxed);
    EvernoteImporter.run(&input, &mut ctx, &sink).unwrap();
    let peak = PEAK.load(Ordering::Relaxed).saturating_sub(before);

    assert_eq!(ctx.summary().imported, note_count);
    assert_eq!(ctx.summary().attachments, note_count);
    assert!(ctx.summary().failed.is_empty());
    assert!(
        peak < 6 * 1024 * 1024,
        "Evernote 16 MiB streaming import peaked at {peak} bytes"
    );
}

#[test]
fn roam_import_streams_without_buffering_the_json_dom() {
    let _guard = SERIAL.lock().unwrap_or_else(|p| p.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("graph.json");
    // 2,600 pages (~11 MiB JSON). Unstreamed Vec<char> + DOM: ~90 MiB peak (8x).
    // Streamed typed pages: < 6 MiB peak.
    let pages_n = 2_600usize;
    {
        let mut f = BufWriter::new(File::create(&path).unwrap());
        write!(f, "[").unwrap();
        for p in 0..pages_n {
            if p > 0 {
                write!(f, ",").unwrap();
            }
            let next_p = (p + 1) % pages_n;
            write!(f, r#"{{"title":"Page {p}","children":["#).unwrap();
            for b in 0..40 {
                if b > 0 {
                    write!(f, ",").unwrap();
                }
                let text = if b == 0 {
                    format!("Ref ((u{next_p}_1)) on page {p}")
                } else {
                    format!(
                        "Block {b} on page {p} referencing [[Page {next_p}]] with typical export prose."
                    )
                };
                write!(f, r#"{{"uid":"u{p}_{b}","string":"{text}"}}"#).unwrap();
            }
            write!(f, "]}}").unwrap();
        }
        write!(f, "]").unwrap();
        f.flush().unwrap();
    }
    assert!(fs::metadata(&path).unwrap().len() >= 10 * 1024 * 1024);

    let input = ImportInput {
        source_paths: vec![path.to_string_lossy().into_owned()],
        options: None,
    };
    struct RoamCountSink {
        notes: std::sync::atomic::AtomicUsize,
        resolved_refs: std::sync::atomic::AtomicUsize,
    }
    impl ImportSink for RoamCountSink {
        fn new_note_id(&self) -> String {
            String::new()
        }
        fn save_attachment(
            &self,
            _: &str,
            _: &str,
            _: &[u8],
        ) -> Result<SavedAttachment, SinkError> {
            unimplemented!()
        }
        fn discard_attachments(&self, _: &str, _: &[SavedAttachment]) {}
        fn create_note(&self, note: ImportedNote) -> Result<(), SinkError> {
            self.notes.fetch_add(1, Ordering::Relaxed);
            if note.content.contains("[[Page ") && note.content.contains("Block 1 on page ") {
                self.resolved_refs.fetch_add(1, Ordering::Relaxed);
            }
            Ok(())
        }
        fn create_note_as_written(&self, n: ImportedNote) -> Result<(), SinkError> {
            self.create_note(n)
        }
        fn inbox_project_id(&self) -> Option<String> {
            None
        }
        fn nested_subtasks(&self) -> bool {
            false
        }
        fn create_task(&self, _: ImportedTask) -> Result<String, SinkError> {
            unimplemented!()
        }
        fn complete_task(&self, _: &str, _: Option<&str>) -> Result<(), SinkError> {
            unimplemented!()
        }
        fn archive_task(&self, _: &str) -> Result<(), SinkError> {
            unimplemented!()
        }
        fn journal_entry_id(&self, _: &str) -> Result<String, SinkError> {
            unimplemented!()
        }
        fn read_journal_entry(&self, _: &str) -> Result<Option<JournalEntry>, SinkError> {
            unimplemented!()
        }
        fn create_journal_entry(&self, _: ImportedJournalEntry) -> Result<(), SinkError> {
            unimplemented!()
        }
        fn save_bookmark(&self, _: ImportedBookmark) -> Result<(), SinkError> {
            unimplemented!()
        }
        fn create_project(&self, _: &str) -> Result<String, SinkError> {
            unimplemented!()
        }
        fn create_project_task(&self, _: ImportedProjectTask) -> Result<String, SinkError> {
            unimplemented!()
        }
        fn create_status_project(
            &self,
            _: &str,
            _: &[ImportedStatus],
        ) -> Result<String, SinkError> {
            unimplemented!()
        }
        fn project_statuses(&self, _: &str) -> Vec<ProjectStatus> {
            Vec::new()
        }
        fn create_ticktick_task(&self, _: ImportedTickTickTask) -> Result<String, SinkError> {
            unimplemented!()
        }
        fn create_reminder(&self, _: &str, _: &str) -> Result<(), SinkError> {
            unimplemented!()
        }
    }
    let sink = RoamCountSink {
        notes: std::sync::atomic::AtomicUsize::new(0),
        resolved_refs: std::sync::atomic::AtomicUsize::new(0),
    };
    let mut ctx = ImportContext::new("roam-mem", CancellationToken::new(), Box::new(|_| {}));

    let before = LIVE.load(Ordering::Relaxed);
    PEAK.store(before, Ordering::Relaxed);
    RoamImporter.run(&input, &mut ctx, &sink).unwrap();
    let peak = PEAK.load(Ordering::Relaxed).saturating_sub(before);

    assert_eq!(ctx.summary().imported, pages_n);
    assert_eq!(sink.notes.load(Ordering::Relaxed), pages_n);
    assert_eq!(sink.resolved_refs.load(Ordering::Relaxed), pages_n);
    assert!(ctx.summary().failed.is_empty());
    assert!(
        peak < 6 * 1024 * 1024,
        "Roam 10 MiB streaming import peaked at {peak} bytes"
    );

    // Hostile `"heading": [1,1,...]` array (200k elements) must stay O(1) memory, never
    // allocating a Vec<String> of elements.
    let heading_dos = dir.path().join("heading-dos.json");
    {
        let mut f = BufWriter::new(File::create(&heading_dos).unwrap());
        write!(
            f,
            r#"[{{"title":"H","children":[{{"string":"Body","heading":["#
        )
        .unwrap();
        for i in 0..200_000usize {
            if i > 0 {
                write!(f, ",").unwrap();
            }
            write!(f, "1").unwrap();
        }
        write!(f, r#"]}}]}}]"#).unwrap();
        f.flush().unwrap();
    }
    let dos_input = ImportInput {
        source_paths: vec![heading_dos.to_string_lossy().into_owned()],
        options: None,
    };
    let mut dos_ctx = ImportContext::new("roam-dos", CancellationToken::new(), Box::new(|_| {}));
    let before_dos = LIVE.load(Ordering::Relaxed);
    PEAK.store(before_dos, Ordering::Relaxed);
    RoamImporter.run(&dos_input, &mut dos_ctx, &sink).unwrap();
    let dos_peak = PEAK.load(Ordering::Relaxed).saturating_sub(before_dos);
    assert_eq!(dos_ctx.summary().imported, 1);
    assert!(dos_ctx.summary().failed.is_empty());
    assert!(
        dos_peak < 2 * 1024 * 1024,
        "Roam heading-array DoS peaked at {dos_peak} bytes"
    );
}

#[test]
fn capture_endpoint_deserializes_large_pdf_without_dom_copies() {
    let _guard = SERIAL.lock().unwrap_or_else(|p| p.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let body_path = dir.path().join("capture.json");
    // 12 MiB JSON body (~9 MiB PDF). Old Value DOM + clone + Vec<u8> decode: ~36 MiB peak (3x).
    // Single-pass typed + streaming data-URL decode: ~12-15 MiB peak (< 18 MiB).
    let raw_len = 9 * 1024 * 1024;
    let mut pdf_hasher = Sha256::new();
    {
        let mut f = BufWriter::new(File::create(&body_path).unwrap());
        f.write_all(
            br##"{"url":"https://example.com/big.pdf","mode":"pdf","extractionStatus":"full","contentMarkdown":"# Big","excerpt":"Ex","properties":{"title":"Big","source":"example.com","created":"2026-01-01T00:00:00Z"},"pdfDataUrl":"data:application/pdf;base64,"##,
        )
        .unwrap();
        let mut chunk = vec![0x25u8; 48 * 1024];
        let mut written = 0usize;
        while written < raw_len {
            let take = (raw_len - written).min(chunk.len());
            if written == 0 {
                chunk[..5].copy_from_slice(b"%PDF-");
            }
            pdf_hasher.update(&chunk[..take]);
            f.write_all(BASE64.encode(&chunk[..take]).as_bytes())
                .unwrap();
            written += take;
        }
        f.write_all(br#"","pdfFilename":"big.pdf"}"#).unwrap();
        f.flush().unwrap();
    }
    let expected_sha = hex::encode(pdf_hasher.finalize());
    let body_len = fs::metadata(&body_path).unwrap().len();
    assert!(body_len >= 12 * 1024 * 1024);

    let e = capture_support::env();
    let rt = capture_support::runtime();
    let (_server, port, token) = rt.block_on(async {
        let server = e.start().await;
        let port = server.port();
        let token = e.paired(capture_support::CHROME);
        (server, port, token)
    });

    let before = LIVE.load(Ordering::Relaxed);
    PEAK.store(before, Ordering::Relaxed);
    let resp = rt.block_on(async {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let head = format!(
            "POST /capture HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {}\r\n\
             X-Memry-Capture: 1\r\nAuthorization: Bearer {token}\r\n\
             Content-Type: application/json\r\nContent-Length: {body_len}\r\n\r\n",
            capture_support::CHROME
        );
        stream.write_all(head.as_bytes()).await.unwrap();
        let mut file = File::open(&body_path).unwrap();
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let n = file.read(&mut buf).unwrap();
            if n == 0 {
                break;
            }
            stream.write_all(&buf[..n]).await.unwrap();
        }
        stream.flush().await.unwrap();
        let mut out = Vec::new();
        stream.read_to_end(&mut out).await.unwrap();
        String::from_utf8_lossy(&out).into_owned()
    });
    let peak = PEAK.load(Ordering::Relaxed).saturating_sub(before);

    let status = resp.split(' ').nth(1).unwrap_or("");
    assert_eq!(status, "200", "resp={resp}");
    let body_json: serde_json::Value =
        serde_json::from_str(resp.split("\r\n\r\n").nth(1).unwrap()).unwrap();
    let id = body_json["itemId"].as_str().unwrap();
    let open = e.session.current().unwrap();
    let item = open
        .vault
        .inbox(e.store.clone())
        .unwrap()
        .get(id.to_owned())
        .unwrap()
        .unwrap();
    let stored = fs::read(e.vault.join(item.attachment_path.unwrap())).unwrap();
    assert_eq!(stored.len(), raw_len);
    assert_eq!(hex::encode(Sha256::digest(&stored)), expected_sha);
    assert!(
        peak < 18 * 1024 * 1024,
        "12 MiB /capture peaked at {peak} bytes (expected < 18 MiB without Value DOM + clones)"
    );
}
