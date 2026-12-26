//! Integration tests for `extracted_text` / `file_text_jobs`, FTS attachment
//! text merging, and the UniFFI `Search` `file_text` methods.
//!
//! Real SQLite (`data.db` + `index.db`), real FTS5, real filesystem under a
//! scratch vault directory.

use std::path::PathBuf;
use std::sync::Arc;

use memry_core::api::errors::StorageError;
use memry_core::api::vault::Vault;
use memry_core::crdt::DocumentRegistry;
use memry_core::crdt::epoch::HeldBody;
use memry_core::crdt::registry::UpdateSink;
use memry_core::domain::attachment_uploads::{self, PendingUpload};
use memry_core::domain::attachments;
use memry_core::domain::file_text::{
    ExtractedTextMethod, FileTextJobStatus, FileTextOwner, OWN_FILE,
};
use memry_core::domain::inbox::states::delete_permanent as delete_inbox;
use memry_core::domain::inbox::write::{NewCapture, capture as create_inbox};
use memry_core::domain::journal;
use memry_core::domain::notes::{self, NewNote};
use memry_core::domain::search::{MatchKind, SnippetSegment};
use memry_core::storage::{Db, open_data};
use rusqlite::{Connection, params};
use serde_json::json;
use tempfile::TempDir;
use yrs::{ReadTxn as _, XmlElementPrelim, XmlFragment as _, XmlTextPrelim};

const NOW: i64 = 1_760_000_000_000;
const DEVICE: &str = "device-a";

/// The scratch directory comes first so it drops last, after the database and the vault close.
fn scratch_vault(label: &str) -> (TempDir, Db, Vault) {
    let scratch = crate::support::scratch_dir(&format!("api-file-text-{label}"));
    let dir = scratch.path();
    std::fs::create_dir_all(dir.join("images")).expect("scratch images dir");
    let opened = Vault::open("vault-1".to_string(), dir.display().to_string()).expect("open");
    let db = open_data(&dir.join("data.db")).expect("data db");
    (scratch, db, opened)
}

fn body_update(peer: &str, doc_id: &str, text: &str) -> Vec<u8> {
    let captured: Arc<std::sync::Mutex<Vec<Vec<u8>>>> = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink: UpdateSink = {
        let captured = Arc::clone(&captured);
        Arc::new(move |_, bytes: &[u8]| captured.lock().expect("lock").push(bytes.to_vec()))
    };
    let document = DocumentRegistry::new(peer, sink)
        .get_or_open(doc_id)
        .expect("open doc");
    document
        .write(|txn| {
            let fragment = txn.get_xml_fragment("prosemirror").expect("root");
            let group = fragment.push_back(txn, XmlElementPrelim::empty("blockGroup"));
            let container = group.push_back(txn, XmlElementPrelim::empty("blockContainer"));
            let paragraph = container.push_back(txn, XmlElementPrelim::empty("paragraph"));
            paragraph.push_back(txn, XmlTextPrelim::new(text));
        })
        .expect("write doc");
    captured
        .lock()
        .expect("lock")
        .first()
        .cloned()
        .expect("one update")
}

fn write_note(db: &Db, id: &str, title: &str, body: &str) {
    db.call_blocking(|conn: &mut Connection| {
        let note = NewNote {
            id,
            title,
            folder_path: None,
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        };
        notes::create(conn, &note, DEVICE, NOW)?;
        if !body.is_empty() {
            HeldBody::never_purged(conn, id)
                .and_then(|held| {
                    held.append_server_update(1, &body_update("device-peer", id, body), NOW)
                })
                .expect("body update");
        }
        Ok(())
    })
    .expect("write note");
}

fn write_inbox_file(db: &Db, id: &str, title: &str, item_type: &str, attachment_path: &str) {
    db.call_blocking(|conn: &mut Connection| {
        let capture = NewCapture {
            id: Some(id.to_owned()),
            item_type: item_type.to_owned(),
            title: title.to_owned(),
            content: None,
            metadata: Some(json!({
                "mimeType": if item_type == "pdf" { "application/pdf" } else { "image/jpeg" }
            })),
            source_url: None,
            source_title: None,
            processing_status: "complete".to_owned(),
            attachment_path: Some(attachment_path.to_owned()),
            thumbnail_path: None,
            transcription_status: None,
            capture_source: Some("mobile".to_owned()),
            tags: Vec::new(),
            created_at: None,
        };
        create_inbox(conn, &capture, DEVICE, NOW)?.acknowledge();
        Ok(())
    })
    .expect("write inbox");
}

fn has_highlight(segments: &[SnippetSegment], word: &str) -> bool {
    segments
        .iter()
        .any(|seg| seg.highlighted && seg.text.eq_ignore_ascii_case(word))
}

#[test]
fn note_attachment_ocr_is_searchable_survives_incremental_reindex_and_clears_on_delete() {
    let (_scratch, db, vault) = scratch_vault("note-ocr");
    write_note(&db, "n1", "Taxes 2026", "Quarterly filing checklist");
    write_note(&db, "n2", "Deduction", "Unrelated note");

    let search = vault.search(None).expect("search");
    search.reindex().expect("initial reindex");

    // Word only exists in the scanned attachment, not in the note body yet.
    assert!(
        search
            .search("amortization".to_owned(), None, 10)
            .expect("before ocr")
            .notes
            .is_empty()
    );

    let owner = FileTextOwner::note("n1");
    search
        .reset_file_text(
            owner.clone(),
            "receipt.pdf".to_owned(),
            "512:1760000000".to_owned(),
            "1.0.0".to_owned(),
        )
        .expect("reset");
    search
        .save_extracted_text_part(
            owner.clone(),
            "receipt.pdf".to_owned(),
            1,
            ExtractedTextMethod::PdfText,
            "  Schedule   C   amortization   worksheet  ".to_owned(),
        )
        .expect("save part 1");
    search
        .save_extracted_text_part(
            owner.clone(),
            "receipt.pdf".to_owned(),
            2,
            ExtractedTextMethod::Unreadable,
            "should not index".to_owned(),
        )
        .expect("save part 2");
    search
        .save_extracted_text_part(
            owner.clone(),
            "receipt.pdf".to_owned(),
            3,
            ExtractedTextMethod::Ocr,
            "Vendor:   Northwind   Depot".to_owned(),
        )
        .expect("save part 3");
    search
        .finish_file_text_job(
            owner.clone(),
            "receipt.pdf".to_owned(),
            FileTextJobStatus::Done,
            Some(3),
            None,
            Some("en-US".to_owned()),
        )
        .expect("finish");
    search.refresh_owner_fts(owner.clone()).expect("refresh");

    // Stored parts include unreadable slot for resume; extracted text excludes it.
    assert_eq!(
        search
            .stored_file_text_parts(owner.clone(), "receipt.pdf".to_owned())
            .expect("stored parts"),
        vec![1, 2, 3]
    );
    assert_eq!(
        search.extracted_text_for(owner.clone()).expect("extracted"),
        "Schedule C amortization worksheet\n\nVendor: Northwind Depot"
    );
    let job = search
        .file_text_job(owner.clone(), "receipt.pdf".to_owned())
        .expect("job")
        .expect("some job");
    assert_eq!(job.status, FileTextJobStatus::Done);
    assert_eq!(job.page_count, Some(3));
    assert_eq!(job.ocr_languages.as_deref(), Some("en-US"));

    // Immediately searchable with highlighted body snippet.
    let hits = search
        .search("amortization".to_owned(), None, 10)
        .expect("search after refresh");
    assert_eq!(hits.notes.len(), 1);
    assert_eq!(hits.notes[0].id, "n1");
    assert_eq!(hits.notes[0].match_kind, MatchKind::Body);
    assert!(
        has_highlight(&hits.notes[0].snippet, "amortization"),
        "expected highlighted snippet, got: {:?}",
        hits.notes[0].snippet
    );

    // Ranking contract: bm25(fts_notes, 0.0, 2.0, 1.0, 1.0) still ranks title match above attachment match.
    search
        .save_extracted_text_part(
            owner.clone(),
            "receipt.pdf".to_owned(),
            4,
            ExtractedTextMethod::Ocr,
            "deduction table".to_owned(),
        )
        .expect("save part 4");
    search.refresh_owner_fts(owner.clone()).expect("refresh 2");
    let ranked = search
        .search("deduction".to_owned(), None, 10)
        .expect("ranked search");
    assert_eq!(ranked.notes.len(), 2);
    assert_eq!(
        ranked.notes[0].id, "n2",
        "title match must outrank body/attachment match"
    );
    assert_eq!(ranked.notes[1].id, "n1");

    // Survives an incremental reindex after editing the note's title and body.
    db.call_blocking(|conn: &mut Connection| {
        notes::rename(conn, "n1", "Taxes 2026 Updated", DEVICE, NOW + 100)?.acknowledge();
        HeldBody::never_purged(conn, "n1")
            .and_then(|held| {
                held.append_server_update(
                    2,
                    &body_update("device-peer-2", "n1", "Filed electronically"),
                    NOW + 100,
                )
            })
            .expect("second body update");
        Ok(())
    })
    .expect("update note");

    let summary = search.reindex().expect("incremental reindex");
    assert!(!summary.full, "should stay incremental");
    let after_reindex = search
        .search("Northwind".to_owned(), None, 10)
        .expect("search after incremental reindex");
    assert_eq!(after_reindex.notes.len(), 1);
    assert_eq!(after_reindex.notes[0].id, "n1");
    assert_eq!(after_reindex.notes[0].title, "Taxes 2026 Updated");
    assert!(has_highlight(&after_reindex.notes[0].snippet, "Northwind"));

    // Deleting the source and refreshing FTS removes the attachment match while keeping body text.
    search
        .delete_file_text_source(owner.clone(), "receipt.pdf".to_owned())
        .expect("delete source");
    search
        .refresh_owner_fts(owner.clone())
        .expect("refresh after delete");
    assert!(
        search
            .search("Northwind".to_owned(), None, 10)
            .expect("after source delete")
            .notes
            .is_empty()
    );
    assert_eq!(
        search
            .search("electronically".to_owned(), None, 10)
            .expect("body still searchable")
            .notes
            .len(),
        1
    );
}

#[test]
fn journal_and_inbox_attachment_ocr_search_and_owner_deletion_prune() {
    let (_scratch, db, vault) = scratch_vault("journal-inbox");

    // Create a live journal entry and a live inbox capture.
    let journal_id = db
        .call_blocking(|conn: &mut Connection| {
            let entry = journal::open_day(conn, "2026-04-02", DEVICE, NOW)?;
            Ok(entry.id)
        })
        .expect("journal");
    write_inbox_file(
        &db,
        "ibx-1",
        "Scanned warranty",
        "pdf",
        "attachments/inbox/ibx-1/warranty.pdf",
    );

    let search = vault.search(None).expect("search");
    search.reindex().expect("initial reindex");

    // Save extracted text for journal day and inbox item, then refresh targeted FTS rows.
    let journal_owner = FileTextOwner::note(&journal_id);
    let inbox_owner = FileTextOwner::inbox("ibx-1");

    search
        .reset_file_text(
            journal_owner.clone(),
            "whiteboard.jpg".to_owned(),
            "100:1".to_owned(),
            "1.0.0".to_owned(),
        )
        .expect("reset journal");
    search
        .save_extracted_text_part(
            journal_owner.clone(),
            "whiteboard.jpg".to_owned(),
            1,
            ExtractedTextMethod::Ocr,
            "Architecture milestone xylophone".to_owned(),
        )
        .expect("save journal part");
    search
        .refresh_owner_fts(journal_owner.clone())
        .expect("refresh journal fts");

    search
        .reset_file_text(
            inbox_owner.clone(),
            "warranty.pdf".to_owned(),
            "200:2".to_owned(),
            "1.0.0".to_owned(),
        )
        .expect("reset inbox");
    search
        .save_extracted_text_part(
            inbox_owner.clone(),
            "warranty.pdf".to_owned(),
            1,
            ExtractedTextMethod::Ocr,
            "Serial number zephyr-9000 coverage".to_owned(),
        )
        .expect("save inbox part");
    search
        .refresh_owner_fts(inbox_owner.clone())
        .expect("refresh inbox fts");

    // Journal search surfaces in groups.journals with journal_date and highlighted snippet.
    let journal_hits = search
        .search("xylophone".to_owned(), None, 10)
        .expect("journal search");
    assert_eq!(journal_hits.journals.len(), 1);
    assert_eq!(journal_hits.journals[0].id, journal_id);
    assert_eq!(
        journal_hits.journals[0].journal_date.as_deref(),
        Some("2026-04-02")
    );
    assert!(has_highlight(
        &journal_hits.journals[0].snippet,
        "xylophone"
    ));

    // Inbox search surfaces in groups.inbox with highlighted snippet.
    let inbox_hits = search
        .search("zephyr".to_owned(), None, 10)
        .expect("inbox search");
    assert_eq!(inbox_hits.inbox.len(), 1);
    assert_eq!(inbox_hits.inbox[0].id, "ibx-1");
    assert_eq!(inbox_hits.inbox[0].match_kind, MatchKind::Body);
    assert!(has_highlight(&inbox_hits.inbox[0].snippet, "zephyr"));

    // Survives an incremental reindex after touching the inbox row.
    db.call_blocking(|conn: &mut Connection| {
        conn.execute(
            "UPDATE inbox_items SET synced_at = ?1 WHERE id = 'ibx-1'",
            params![NOW + 500],
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        Ok(())
    })
    .expect("bump inbox stamp");
    let reindexed = search.reindex().expect("incremental reindex");
    assert!(!reindexed.full);
    assert_eq!(
        search
            .search("zephyr".to_owned(), None, 10)
            .expect("inbox search after reindex")
            .inbox
            .len(),
        1
    );

    // Deleting the inbox owner removes it from search immediately and prunes rows on list.
    db.call_blocking(|conn: &mut Connection| {
        delete_inbox(conn, "ibx-1", DEVICE, NOW + 600)?.acknowledge();
        Ok(())
    })
    .expect("delete inbox");
    assert!(
        search
            .search("zephyr".to_owned(), None, 10)
            .expect("after inbox delete")
            .inbox
            .is_empty()
    );

    search
        .list_indexable_attachments()
        .expect("list prunes orphans");
    assert!(
        search
            .file_text_job(inbox_owner.clone(), "warranty.pdf".to_owned())
            .expect("pruned job")
            .is_none()
    );
    assert_eq!(
        search.extracted_text_for(inbox_owner).expect("pruned text"),
        ""
    );
    // Live journal entry's extracted text was NOT pruned.
    assert_eq!(
        search
            .extracted_text_for(journal_owner)
            .expect("live journal text"),
        "Architecture milestone xylophone"
    );
}

#[test]
fn list_indexable_attachments_discovers_all_owner_types_and_enforces_guards() {
    let (scratch, db, vault) = scratch_vault("list-attachments");
    let dir = scratch.path();
    let images = dir.join("images");

    // 1. Binary note own PDF file (notes.attachment_id -> source == "").
    write_note(&db, "pdf-note", "Annual Report", "");
    std::fs::write(images.join("att-own"), b"%PDF-1.4 own").expect("write own pdf");

    // 2. Embedded note PDF via notes.attachment_references (also in note_refs to test dedup).
    write_note(&db, "md-note", "Meeting", "See attached");
    std::fs::write(images.join("att-ref"), b"%PDF-1.4 ref").expect("write ref pdf");

    // 3. Offline queued upload image via note_attachment_uploads.
    std::fs::write(images.join("att-queued"), b"fake-png-bytes").expect("write queued png");

    // 4. Journal day embedded image via attachments.note_refs.
    let journal_id = db
        .call_blocking(|conn: &mut Connection| {
            Ok(journal::open_day(conn, "2026-04-03", DEVICE, NOW)?.id)
        })
        .expect("journal");
    std::fs::write(images.join("att-journal"), b"fake-jpg-bytes").expect("write journal jpg");

    // 5. Non-indexable audio and SVG files (must be skipped).
    std::fs::write(images.join("att-audio"), b"fake-m4a").expect("write audio");
    std::fs::write(images.join("att-svg"), b"<svg/>").expect("write svg");

    // 6. Evicted attachment (local_path IS NULL -> skipped) and missing file on disk (-> skipped).
    // 7. Path traversal local_path ("../escape.pdf" -> skipped).
    std::fs::write(dir.join("escape.pdf"), b"%PDF-1.4 outside").expect("write outside");

    // 8. Symlink inside images/ pointing outside (must be skipped on unix).
    #[cfg(unix)]
    std::os::unix::fs::symlink(dir.join("escape.pdf"), images.join("att-symlink"))
        .expect("symlink");

    // 9. Inbox capture PDF under attachments/inbox/ibx-pdf/scan.pdf.
    let inbox_pdf_rel = "attachments/inbox/ibx-pdf/scan.pdf";
    let inbox_pdf_abs = dir.join(inbox_pdf_rel);
    std::fs::create_dir_all(inbox_pdf_abs.parent().expect("parent")).expect("inbox dir");
    std::fs::write(&inbox_pdf_abs, b"%PDF-1.4 inbox").expect("write inbox pdf");
    write_inbox_file(&db, "ibx-pdf", "Inbox scan", "pdf", inbox_pdf_rel);

    // 10. Inbox capture with path traversal attachmentPath (must be skipped).
    write_inbox_file(&db, "ibx-bad", "Bad path", "pdf", "../escape.pdf");

    db.call_blocking(|conn: &mut Connection| {
        // Binary note own file.
        conn.execute(
            "UPDATE notes SET file_type = 'pdf', mime_type = 'application/pdf', attachment_id = 'att-own'
              WHERE id = 'pdf-note'",
            [],
        )
        .map_err(|e| StorageError::Failed { what: e.to_string() })?;
        attachments::put_manifest(conn, "att-own", "{}", 12, "report.pdf", "application/pdf")?;
        attachments::record_download(conn, "att-own", "att-own", NOW)?;

        // Embedded reference + duplicate note_refs + audio + svg + evicted + missing + traversal + symlink.
        conn.execute(
            "UPDATE notes SET attachment_references = '[\"att-ref\",\"att-audio\",\"att-svg\",\"att-evicted\",\"att-missing\",\"att-traversal\",\"att-symlink\"]'
              WHERE id = 'md-note'",
            [],
        )
        .map_err(|e| StorageError::Failed { what: e.to_string() })?;

        for (id, name, mime, local) in [
            ("att-ref", "slides.pdf", "application/pdf", Some("att-ref")),
            ("att-audio", "memo.m4a", "audio/mp4", Some("att-audio")),
            ("att-svg", "diagram.svg", "image/svg+xml", Some("att-svg")),
            ("att-evicted", "evicted.png", "image/png", None),
            ("att-missing", "missing.png", "image/png", Some("no-such-file")),
            ("att-traversal", "escape.pdf", "application/pdf", Some("../escape.pdf")),
            ("att-symlink", "sym.pdf", "application/pdf", Some("att-symlink")),
        ] {
            attachments::put_manifest(conn, id, "{}", 10, name, mime)?;
            if let Some(path) = local {
                attachments::record_download(conn, id, path, NOW)?;
            }
        }
        conn.execute(
            "UPDATE attachments SET note_refs = '[\"md-note\"]' WHERE attachment_id = 'att-ref'",
            [],
        )
        .map_err(|e| StorageError::Failed { what: e.to_string() })?;

        // Queued offline upload on md-note.
        attachment_uploads::queue(
            conn,
            &PendingUpload {
                attachment_id: "att-queued".to_owned(),
                note_id: "md-note".to_owned(),
                filename: "photo.png".to_owned(),
                mime_type: "image/png".to_owned(),
                local_path: "att-queued".to_owned(),
            },
            NOW,
        )?;

        // Journal embedded image via note_refs.
        attachments::put_manifest(conn, "att-journal", "{}", 14, "day.jpg", "image/jpeg")?;
        attachments::record_download(conn, "att-journal", "att-journal", NOW)?;
        conn.execute(
            "UPDATE attachments SET note_refs = ?1 WHERE attachment_id = 'att-journal'",
            params![json!([journal_id]).to_string()],
        )
        .map_err(|e| StorageError::Failed { what: e.to_string() })?;
        Ok(())
    })
    .expect("seed attachments");

    let search = vault.search(None).expect("search");
    let listed = search.list_indexable_attachments().expect("list");

    let summary: Vec<(FileTextOwner, String, String, u64)> = listed
        .iter()
        .map(|rec| {
            (
                rec.owner.clone(),
                rec.source.clone(),
                rec.mime_type.clone(),
                rec.size_bytes,
            )
        })
        .collect();

    assert_eq!(
        summary,
        vec![
            (
                FileTextOwner::note(&journal_id),
                "day.jpg".to_owned(),
                "image/jpeg".to_owned(),
                14,
            ),
            (
                FileTextOwner::note("md-note"),
                "photo.png".to_owned(),
                "image/png".to_owned(),
                14,
            ),
            (
                FileTextOwner::note("md-note"),
                "slides.pdf".to_owned(),
                "application/pdf".to_owned(),
                12,
            ),
            (
                FileTextOwner::note("pdf-note"),
                OWN_FILE.to_owned(),
                "application/pdf".to_owned(),
                12,
            ),
            (
                FileTextOwner::inbox("ibx-pdf"),
                "scan.pdf".to_owned(),
                "application/pdf".to_owned(),
                14,
            ),
        ]
    );

    // Every returned local_path points directly to the real file on disk.
    for rec in &listed {
        assert!(
            PathBuf::from(&rec.local_path).is_file(),
            "missing file at {}",
            rec.local_path
        );
        assert!(rec.modified_ms > 0);
    }
}

#[test]
fn uniffi_methods_reject_invalid_part_and_pending_finish() {
    let (_scratch, _db, vault) = scratch_vault("guards");
    let search = vault.search(None).expect("search");
    let owner = FileTextOwner::note("n1");

    assert!(matches!(
        search.save_extracted_text_part(
            owner.clone(),
            "a.pdf".to_owned(),
            0,
            ExtractedTextMethod::Ocr,
            "bad".to_owned(),
        ),
        Err(StorageError::Invalid { .. })
    ));
    assert!(matches!(
        search.finish_file_text_job(
            owner,
            "a.pdf".to_owned(),
            FileTextJobStatus::Pending,
            None,
            None,
            None,
        ),
        Err(StorageError::Invalid { .. })
    ));
}

#[test]
fn uniffi_retry_requeues_a_done_job_with_unreadable_parts_keeping_read_text() {
    let (_scratch, _db, vault) = scratch_vault("retry");
    let search = vault.search(None).expect("search");
    let owner = FileTextOwner::note("n1");
    let source = "scan.pdf".to_owned();
    let has_unreadable = || {
        search
            .has_file_text_parts_read_as(
                owner.clone(),
                source.clone(),
                ExtractedTextMethod::Unreadable,
            )
            .expect("has parts")
    };
    search
        .reset_file_text(
            owner.clone(),
            source.clone(),
            "1:1".to_owned(),
            "1.0".to_owned(),
        )
        .expect("reset");
    search
        .save_extracted_text_part(
            owner.clone(),
            source.clone(),
            1,
            ExtractedTextMethod::Ocr,
            "kept".to_owned(),
        )
        .expect("save 1");
    search
        .save_extracted_text_part(
            owner.clone(),
            source.clone(),
            2,
            ExtractedTextMethod::Unreadable,
            String::new(),
        )
        .expect("save 2");
    search
        .finish_file_text_job(
            owner.clone(),
            source.clone(),
            FileTextJobStatus::Done,
            Some(2),
            None,
            None,
        )
        .expect("finish");
    assert!(has_unreadable());

    search
        .retry_file_text(owner.clone(), source.clone(), "1.1".to_owned())
        .expect("retry");

    assert!(!has_unreadable());
    assert_eq!(
        search
            .stored_file_text_parts(owner.clone(), source.clone())
            .expect("parts"),
        vec![1]
    );
    let job = search
        .file_text_job(owner.clone(), source.clone())
        .expect("job")
        .expect("job row");
    assert_eq!(job.status, FileTextJobStatus::Pending);
    assert_eq!(job.app_version, "1.1");
    assert_eq!(job.signature, "1:1");
    assert_eq!(search.extracted_text_for(owner).expect("text"), "kept");
}

#[test]
fn list_indexable_attachments_is_deterministic_for_duplicate_basenames() {
    let (scratch, db, vault) = scratch_vault("dup-basenames");
    let dir = scratch.path();
    let images = dir.join("images");
    write_note(&db, "n1", "Duplicates", "Two scans with the same filename");

    // Seed 24 attachments sharing the same basename via `attachments.note_refs`.
    // With a randomized HashMap, repeated calls select different local_paths;
    // deterministic BTreeMap + SQL ORDER BY must always pick `att-00`.
    let count = 24usize;
    for i in 0..count {
        let aid = format!("att-{i:02}");
        std::fs::write(images.join(&aid), format!("%PDF-1.4 copy-{i:02}")).expect("write pdf");
    }
    db.call_blocking(|conn: &mut Connection| {
        for i in (0..count).rev() {
            let aid = format!("att-{i:02}");
            attachments::put_manifest(conn, &aid, "{}", 16, "scan.pdf", "application/pdf")?;
            attachments::record_download(conn, &aid, &aid, NOW)?;
            conn.execute(
                "UPDATE attachments SET note_refs = '[\"n1\"]' WHERE attachment_id = ?1",
                params![aid],
            )
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        }
        Ok(())
    })
    .expect("seed duplicate basenames");

    let search = vault.search(None).expect("search");
    let expected_path = images.join("att-00").to_string_lossy().into_owned();
    for _ in 0..8 {
        let listed = search.list_indexable_attachments().expect("list");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].source, "scan.pdf");
        assert_eq!(
            listed[0].local_path, expected_path,
            "duplicate-basename selection must deterministically pick the lowest attachment_id"
        );
    }
}

#[test]
fn list_indexable_attachments_tolerates_non_string_inbox_attachment_fields() {
    let (scratch, db, vault) = scratch_vault("malformed-inbox");
    let dir = scratch.path();

    // One valid inbox PDF alongside one synced capture with non-string attachmentPath / attachmentId.
    let valid_rel = "attachments/inbox/ibx-good/good.pdf";
    let valid_abs = dir.join(valid_rel);
    std::fs::create_dir_all(valid_abs.parent().expect("parent")).expect("inbox dir");
    std::fs::write(&valid_abs, b"%PDF-1.4 valid").expect("write valid pdf");
    write_inbox_file(&db, "ibx-good", "Good scan", "pdf", valid_rel);
    write_inbox_file(
        &db,
        "ibx-malformed",
        "Malformed payload",
        "pdf",
        "attachments/inbox/ibx-malformed/x.pdf",
    );

    db.call_blocking(|conn: &mut Connection| {
        conn.execute(
            "UPDATE sync_items
                SET payload = '{\"id\":\"ibx-malformed\",\"type\":\"pdf\",\"title\":\"Malformed\",\"attachmentPath\":123,\"attachmentId\":456}'
              WHERE item_type = 'inbox' AND item_id = 'ibx-malformed'",
            [],
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        Ok(())
    })
    .expect("corrupt inbox json field types");

    let search = vault.search(None).expect("search");
    let listed = search
        .list_indexable_attachments()
        .expect("non-string attachmentPath must not fail vault listing");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].owner, FileTextOwner::inbox("ibx-good"));
    assert_eq!(listed[0].source, "good.pdf");
}

#[test]
fn reindex_and_list_indexable_attachments_tolerate_inbox_prefixed_note_id() {
    let (scratch, db, vault) = scratch_vault("legacy-note-id");
    let dir = scratch.path();
    let images = dir.join("images");

    write_note(&db, "n-normal", "Normal Note", "Normal body");
    std::fs::write(images.join("att-legacy"), b"%PDF-1.4 legacy").expect("write legacy pdf");
    std::fs::write(images.join("att-normal"), b"%PDF-1.4 normal").expect("write normal pdf");

    // Seed a legacy/remote `inbox:legacy` note directly in SQLite (bypassing
    // local `notes::create` id rules, matching a pulled or migrated row).
    db.call_blocking(|conn: &mut Connection| {
        let payload = json!({
            "id": "inbox:legacy",
            "title": "Legacy Note",
            "createdAt": "2025-10-09T08:53:20.000Z",
            "modifiedAt": "2025-10-09T08:53:20.000Z",
        })
        .to_string();
        conn.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, clock, updated_at)
             VALUES ('note', 'inbox:legacy', ?1, 'present', '{}', ?2)",
            params![payload, NOW],
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        conn.execute(
            "INSERT INTO notes (id, title, created_at, modified_at, synced_at, attachment_references)
             VALUES ('inbox:legacy', 'Legacy Note', ?1, ?1, ?1, '[\"att-legacy\"]')",
            params![NOW],
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        for (aid, name) in [("att-legacy", "legacy.pdf"), ("att-normal", "normal.pdf")] {
            attachments::put_manifest(conn, aid, "{}", 15, name, "application/pdf")?;
            attachments::record_download(conn, aid, aid, NOW)?;
        }
        conn.execute(
            "UPDATE notes SET attachment_references = '[\"att-normal\"]' WHERE id = 'n-normal'",
            [],
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        Ok(())
    })
    .expect("seed legacy note");

    let search = vault.search(None).expect("search");
    search
        .reindex()
        .expect("reindex must succeed even with an inbox:-prefixed note id");

    let hits = search
        .search("Legacy".to_owned(), None, 10)
        .expect("search legacy note");
    assert_eq!(hits.notes.len(), 1);
    assert_eq!(hits.notes[0].id, "inbox:legacy");

    let listed = search
        .list_indexable_attachments()
        .expect("list_indexable_attachments must filter invalid owners");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].owner, FileTextOwner::note("n-normal"));
    assert_eq!(listed[0].source, "normal.pdf");
}
