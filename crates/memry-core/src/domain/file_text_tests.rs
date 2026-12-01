use std::collections::HashSet;

use super::*;
use crate::storage::Db;
use crate::storage::migrations::{INDEX_MIGRATIONS, run};

const T0: i64 = 1_700_000_000_000;

fn index() -> Db {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| run(conn, INDEX_MIGRATIONS))
        .expect("migrate");
    db
}

fn note_src(id: &str, source: &str) -> TextSource {
    TextSource::new(FileTextOwner::note(id), source)
}

fn inbox_src(id: &str, source: &str) -> TextSource {
    TextSource::new(FileTextOwner::inbox(id), source)
}

#[test]
fn normalize_matches_desktop_extracted_text_rules() {
    let cases = [
        ("", ""),
        ("   ", ""),
        ("plain", "plain"),
        ("  a  b\t\tc  ", "a b c"),
        ("a \n b", "a\nb"),
        ("a\n\n\n\nb", "a\n\nb"),
        ("a \n \n \n b", "a\n\nb"),
        ("a\r\nb", "a\nb"),
        ("a\r\n\r\n\r\nb", "a\n\nb"),
        ("\n\n lead and trail \n\n", "lead and trail"),
        ("x\u{a0}\u{2003}y", "x y"),
        ("x\u{85}y", "x\u{85}y"),
        ("\u{feff}x\u{feff}", "x"),
        ("a\u{2028}b", "a b"),
        ("p1\n\np2\n\n\np3", "p1\n\np2\n\np3"),
        ("tab\t\n\tend", "tab\nend"),
        ("a\u{3000}\n\u{3000}b", "a\nb"),
        ("\u{b}\u{c}form", "form"),
    ];
    for (input, expected) in cases {
        assert_eq!(normalize_extracted_text(input), expected, "input {input:?}");
    }
}

#[test]
fn reset_save_finish_lifecycle_and_signature_replacement() {
    let db = index();
    let pdf = note_src("n1", "scan.pdf");
    db.call_blocking(|conn| {
        reset_file(conn, &pdf, "100:1000", "1.0.0", T0)?;
        save_part(
            conn,
            &pdf,
            1,
            ExtractedTextMethod::PdfText,
            "  Page   1 \r\n\r\n\r\n end ",
        )?;
        save_part(conn, &pdf, 2, ExtractedTextMethod::Ocr, "Page 2")?;
        finish(
            conn,
            &pdf,
            FileTextJobStatus::Done,
            Some(2),
            None,
            Some("eng+deu"),
            T0 + 5,
        )?;

        let row = job(conn, &pdf)?.expect("job");
        assert_eq!(
            row,
            FileTextJob {
                owner: FileTextOwner::note("n1"),
                source: "scan.pdf".to_owned(),
                signature: "100:1000".to_owned(),
                status: FileTextJobStatus::Done,
                page_count: Some(2),
                error: None,
                app_version: "1.0.0".to_owned(),
                updated_at: "2023-11-14T22:13:20.005Z".to_owned(),
                ocr_languages: Some("eng+deu".to_owned()),
            }
        );
        assert_eq!(
            extracted_text_for(conn, &FileTextOwner::note("n1"))?,
            "Page 1\n\nend\n\nPage 2"
        );

        // Upsert replaces an existing part in place.
        save_part(conn, &pdf, 2, ExtractedTextMethod::Ocr, "Page 2 revised")?;
        assert_eq!(
            extracted_text_for(conn, &FileTextOwner::note("n1"))?,
            "Page 1\n\nend\n\nPage 2 revised"
        );

        // Resetting for a new signature clears stale parts and preserves ocr_languages.
        reset_file(conn, &pdf, "200:2000", "1.1.0", T0 + 10)?;
        assert!(parts(conn, &pdf)?.is_empty());
        assert_eq!(extracted_text_for(conn, &FileTextOwner::note("n1"))?, "");
        let reset = job(conn, &pdf)?.expect("reset job");
        assert_eq!(reset.signature, "200:2000");
        assert_eq!(reset.status, FileTextJobStatus::Pending);
        assert_eq!(reset.page_count, None);
        assert_eq!(reset.error, None);
        assert_eq!(reset.ocr_languages.as_deref(), Some("eng+deu"));
        Ok(())
    })
    .expect("lifecycle");
}

#[test]
fn ordering_across_own_file_attachments_and_multi_page_pdfs() {
    let db = index();
    db.call_blocking(|conn| {
        let own = note_src("n1", OWN_FILE);
        let z_pdf = note_src("n1", "z.pdf");
        let a_pdf = note_src("n1", "a.pdf");

        // Insert out of order (including 10 before 2) to prove numeric part order.
        save_part(conn, &z_pdf, 1, ExtractedTextMethod::Ocr, "z-one")?;
        save_part(conn, &a_pdf, 10, ExtractedTextMethod::PdfText, "a-ten")?;
        save_part(conn, &a_pdf, 2, ExtractedTextMethod::PdfText, "a-two")?;
        save_part(conn, &a_pdf, 1, ExtractedTextMethod::PdfText, "a-one")?;
        save_part(conn, &own, 1, ExtractedTextMethod::PdfText, "own-cover")?;

        assert_eq!(
            extracted_text_for(conn, &FileTextOwner::note("n1"))?,
            "own-cover\n\na-one\n\na-two\n\na-ten\n\nz-one"
        );
        Ok(())
    })
    .expect("ordering");
}

#[test]
fn unreadable_and_blank_parts_are_tracked_but_excluded_from_extracted_text() {
    let db = index();
    let pdf = note_src("n1", "scan.pdf");
    db.call_blocking(|conn| {
        reset_file(conn, &pdf, "1:1", "1.0.0", T0)?;
        save_part(conn, &pdf, 1, ExtractedTextMethod::PdfText, "First page")?;
        save_part(
            conn,
            &pdf,
            2,
            ExtractedTextMethod::Unreadable,
            "ignored text",
        )?;
        save_part(conn, &pdf, 3, ExtractedTextMethod::Ocr, "   \n\n  ")?;
        save_part(conn, &pdf, 4, ExtractedTextMethod::Ocr, "Fourth page")?;

        assert_eq!(
            stored_parts(conn, &pdf, None)?
                .into_iter()
                .collect::<Vec<_>>(),
            vec![1, 2, 3, 4]
        );
        assert_eq!(
            stored_parts(conn, &pdf, Some(ExtractedTextMethod::Unreadable))?
                .into_iter()
                .collect::<Vec<_>>(),
            vec![2]
        );
        assert_eq!(
            extracted_text_for(conn, &FileTextOwner::note("n1"))?,
            "First page\n\nFourth page"
        );
        Ok(())
    })
    .expect("unreadable");
}

#[test]
fn inbox_namespace_is_isolated_and_prune_orphans_removes_deleted_owners() {
    let db = index();
    db.call_blocking(|conn| {
        // Same bare id in note and inbox namespaces stay completely separate.
        let note = note_src("shared-id", "a.png");
        let inbox = inbox_src("shared-id", "a.png");
        let dead_note = note_src("dead-note", "b.pdf");
        let dead_inbox = inbox_src("dead-inbox", "c.jpg");

        for (src, text) in [
            (&note, "note text"),
            (&inbox, "inbox text"),
            (&dead_note, "gone note"),
            (&dead_inbox, "gone inbox"),
        ] {
            reset_file(conn, src, "1:1", "1.0.0", T0)?;
            save_part(conn, src, 1, ExtractedTextMethod::Ocr, text)?;
        }

        assert_eq!(
            extracted_text_for(conn, &FileTextOwner::note("shared-id"))?,
            "note text"
        );
        assert_eq!(
            extracted_text_for(conn, &FileTextOwner::inbox("shared-id"))?,
            "inbox text"
        );

        let live_notes: HashSet<String> = ["shared-id".to_owned()].into_iter().collect();
        let live_inbox: HashSet<String> = ["shared-id".to_owned()].into_iter().collect();
        let pruned = prune_orphans(conn, &live_notes, &live_inbox)?;
        assert_eq!(pruned, 2);

        assert_eq!(
            extracted_text_for(conn, &FileTextOwner::note("shared-id"))?,
            "note text"
        );
        assert_eq!(
            extracted_text_for(conn, &FileTextOwner::inbox("shared-id"))?,
            "inbox text"
        );
        assert!(job(conn, &dead_note)?.is_none());
        assert!(job(conn, &dead_inbox)?.is_none());
        assert_eq!(extracted_text_for(conn, &dead_note.owner)?, "");
        assert_eq!(extracted_text_for(conn, &dead_inbox.owner)?, "");

        delete_source(conn, &note)?;
        assert!(job(conn, &note)?.is_none());
        assert_eq!(extracted_text_for(conn, &note.owner)?, "");
        assert_eq!(extracted_text_for(conn, &inbox.owner)?, "inbox text");
        Ok(())
    })
    .expect("prune");
}

#[test]
fn finish_never_resurrects_a_deleted_job_and_rejects_invalid_inputs() {
    let db = index();
    db.call_blocking(|conn| {
        let missing = note_src("n-gone", "a.pdf");
        finish(
            conn,
            &missing,
            FileTextJobStatus::Failed,
            None,
            Some("boom"),
            None,
            T0,
        )?;
        assert!(job(conn, &missing)?.is_none());

        let valid = note_src("n1", "a.pdf");
        reset_file(conn, &valid, "1:1", "1.0.0", T0)?;

        // Part 0 is refused.
        assert!(matches!(
            save_part(conn, &valid, 0, ExtractedTextMethod::Ocr, "bad"),
            Err(StorageError::Invalid { .. })
        ));
        // Pending status in finish is refused.
        assert!(matches!(
            finish(
                conn,
                &valid,
                FileTextJobStatus::Pending,
                None,
                None,
                None,
                T0
            ),
            Err(StorageError::Invalid { .. })
        ));
        // Empty owner id is refused.
        let empty_owner = note_src("", "a.pdf");
        assert!(matches!(
            reset_file(conn, &empty_owner, "1:1", "1.0.0", T0),
            Err(StorageError::Invalid { .. })
        ));
        // Note id colliding with inbox: prefix is refused.
        let spoofed = note_src("inbox:x", "a.pdf");
        assert!(matches!(
            reset_file(conn, &spoofed, "1:1", "1.0.0", T0),
            Err(StorageError::Invalid { .. })
        ));
        // Empty signature is refused.
        assert!(matches!(
            reset_file(conn, &valid, "", "1.0.0", T0),
            Err(StorageError::Invalid { .. })
        ));
        // Oversized text is refused.
        let huge = "a".repeat(MAX_PART_TEXT_BYTES + 1);
        assert!(matches!(
            save_part(conn, &valid, 1, ExtractedTextMethod::Ocr, &huge),
            Err(StorageError::Invalid { .. })
        ));
        Ok(())
    })
    .expect("guards");
}

#[test]
fn a_part_over_the_limit_fits_as_unreadable_and_saves() {
    let at_limit = "a".repeat(MAX_PART_TEXT_BYTES);
    assert_eq!(
        fit_part(ExtractedTextMethod::PdfText, at_limit.clone()),
        (ExtractedTextMethod::PdfText, at_limit)
    );
    let (method, text) = fit_part(
        ExtractedTextMethod::PdfText,
        "a".repeat(MAX_PART_TEXT_BYTES + 1),
    );
    assert_eq!(
        (method, text.as_str()),
        (ExtractedTextMethod::Unreadable, "")
    );
    index()
        .call_blocking(move |conn| save_part(conn, &note_src("n1", "a.pdf"), 1, method, &text))
        .expect("a fitted part saves");
}

#[test]
fn retry_drops_only_unreadable_parts_and_requeues_the_job_like_desktop() {
    let db = index();
    let pdf = note_src("n1", "scan.pdf");
    db.call_blocking(|conn| {
        reset_file(conn, &pdf, "1:1", "1.0.0", T0)?;
        save_part(conn, &pdf, 1, ExtractedTextMethod::PdfText, "First page")?;
        save_part(conn, &pdf, 2, ExtractedTextMethod::Unreadable, "")?;
        save_part(conn, &pdf, 3, ExtractedTextMethod::Ocr, "Third page")?;
        finish(
            conn,
            &pdf,
            FileTextJobStatus::Done,
            Some(3),
            None,
            Some("eng"),
            T0 + 5,
        )?;
        assert!(has_parts_read_as(
            conn,
            &pdf,
            ExtractedTextMethod::Unreadable
        )?);
        assert!(!has_parts_read_as(conn, &pdf, ExtractedTextMethod::Html)?);

        retry(conn, &pdf, "1.1.0", T0 + 10)?;

        assert!(!has_parts_read_as(
            conn,
            &pdf,
            ExtractedTextMethod::Unreadable
        )?);
        assert_eq!(
            stored_parts(conn, &pdf, None)?
                .into_iter()
                .collect::<Vec<_>>(),
            vec![1, 3]
        );
        assert_eq!(
            extracted_text_for(conn, &FileTextOwner::note("n1"))?,
            "First page\n\nThird page"
        );
        assert_eq!(
            job(conn, &pdf)?.expect("job"),
            FileTextJob {
                owner: FileTextOwner::note("n1"),
                source: "scan.pdf".to_owned(),
                signature: "1:1".to_owned(),
                status: FileTextJobStatus::Pending,
                page_count: Some(3),
                error: None,
                app_version: "1.1.0".to_owned(),
                updated_at: "2023-11-14T22:13:20.010Z".to_owned(),
                ocr_languages: Some("eng".to_owned()),
            }
        );
        Ok(())
    })
    .expect("retry");
}

#[test]
fn retry_clears_a_failed_jobs_error_and_never_resurrects_a_deleted_job() {
    let db = index();
    let png = note_src("n1", "photo.png");
    let gone = note_src("n-gone", "a.pdf");
    db.call_blocking(|conn| {
        reset_file(conn, &png, "1:1", "1.0.0", T0)?;
        save_part(conn, &png, 1, ExtractedTextMethod::Unreadable, "")?;
        finish(
            conn,
            &png,
            FileTextJobStatus::Failed,
            Some(1),
            Some("unreadable-image"),
            None,
            T0 + 5,
        )?;

        retry(conn, &png, "1.0.0", T0 + 10)?;
        retry(conn, &gone, "1.0.0", T0 + 10)?;

        assert!(stored_parts(conn, &png, None)?.is_empty());
        let row = job(conn, &png)?.expect("job");
        assert_eq!(row.status, FileTextJobStatus::Pending);
        assert_eq!(row.error, None);
        assert!(job(conn, &gone)?.is_none());
        assert!(matches!(
            retry(conn, &note_src("", "a.pdf"), "1.0.0", T0),
            Err(StorageError::Invalid { .. })
        ));
        Ok(())
    })
    .expect("retry failed");
}
