//! Regression and equivalence tests for [`FileTextRunner`]'s warm-reopen attachment scan cache,
//! symlink-safe fast metadata resolution, and batched job/method lookups.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use memry_core::domain::file_text::{FileTextJobStatus, FileTextOwner, TextSource};

use crate::file_text_env::{Ocr, ft_built};
use crate::file_text_runner::{FakePdf, ft, pages};

fn attach(note_id: &str, name: &str) -> TextSource {
    TextSource::new(FileTextOwner::note(note_id), name)
}

/// Waits past the nanosecond-FS racy-timestamp window (50 ms) so file and directory timestamps
/// settle before the caching scan runs.
fn settle_timestamps() {
    std::thread::sleep(Duration::from_millis(80));
}

#[test]
fn warm_reopen_reuses_persisted_attachment_cache_with_zero_note_reads() {
    const NOTES: usize = 25;
    let ocr_calls = Arc::new(AtomicUsize::new(0));
    let recognize: memry_desktop::services::file_text::runner::Recognize = {
        let calls = ocr_calls.clone();
        Arc::new(move |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok("receipt text".into())
        })
    };

    let mut f = ft_built(
        &[],
        Arc::new(FakePdf::default()),
        Ocr::Real(recognize.clone()),
        "1.0.0",
    );
    let mut ids = Vec::with_capacity(NOTES);
    for i in 0..NOTES {
        let rel = format!("notes/n{i:02}.md");
        let id = f.write_note(&rel, &format!("# Note {i}\n"));
        let folder = f.e.vault.join("attachments").join(&id);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("shot.png"), b"png bytes").unwrap();
        f.write_note(
            &rel,
            &format!("# Note {i}\n\n![shot](attachments/{id}/shot.png)\n"),
        );
        ids.push(id);
    }

    settle_timestamps();
    f.scanned();
    for id in &ids {
        assert_eq!(
            f.settled_job(&attach(id, "shot.png")).status,
            FileTextJobStatus::Done
        );
    }
    assert_eq!(ocr_calls.swap(0, Ordering::SeqCst), NOTES);

    // Warm reopen with a brand new FileTextRunner: reloads the persisted cache from index_meta
    // and reads zero markdown note files from disk.
    let f = f.restart(Ocr::Real(recognize), "1.0.0");
    let compared = f.rescanned();
    assert_eq!(compared, NOTES, "every attachment still compared on disk");
    assert_eq!(
        f.file_text.runner().unwrap().note_reads(),
        0,
        "warm reopen must not re-read unchanged markdown notes"
    );
    assert_eq!(ocr_calls.load(Ordering::SeqCst), 0, "no OCR replays");
    for id in &ids {
        assert_eq!(
            f.job(&attach(id, "shot.png")).unwrap().status,
            FileTextJobStatus::Done
        );
    }
}

#[test]
fn warm_cache_detects_added_modified_unreferenced_and_deleted_attachments_while_closed() {
    let recognize: memry_desktop::services::file_text::runner::Recognize =
        Arc::new(|bytes| Ok(String::from_utf8_lossy(bytes).into_owned()));
    let mut f = ft_built(
        &[],
        Arc::new(FakePdf::default()),
        Ocr::Real(recognize.clone()),
        "1.0.0",
    );
    let n1 = f.write_note("n1.md", "# One\n");
    let n2 = f.write_note("n2.md", "# Two\n");

    let dir1 = f.e.vault.join("attachments").join(&n1);
    let dir2 = f.e.vault.join("attachments").join(&n2);
    std::fs::create_dir_all(&dir1).unwrap();
    std::fs::create_dir_all(&dir2).unwrap();
    std::fs::write(dir1.join("a.png"), b"alpha-v1").unwrap();
    std::fs::write(dir2.join("keep.png"), b"kept-word").unwrap();
    std::fs::write(dir2.join("drop.png"), b"dropped-word").unwrap();

    // n1 already references both a.png and b.png (b.png is not on disk yet).
    f.write_note(
        "n1.md",
        &format!("# One\n\n![a](attachments/{n1}/a.png)\n![b](attachments/{n1}/b.png)\n"),
    );
    f.write_note(
        "n2.md",
        &format!("# Two\n\n![k](attachments/{n2}/keep.png)\n![d](attachments/{n2}/drop.png)\n"),
    );

    settle_timestamps();
    f.scanned();
    assert_eq!(
        f.settled_job(&attach(&n1, "a.png")).status,
        FileTextJobStatus::Done
    );
    assert_eq!(f.job(&attach(&n1, "b.png")), None);
    assert_eq!(
        f.settled_job(&attach(&n2, "keep.png")).status,
        FileTextJobStatus::Done
    );
    assert_eq!(
        f.settled_job(&attach(&n2, "drop.png")).status,
        FileTextJobStatus::Done
    );

    // Warm reopen once to prove cache is persisted and hit before external edits.
    let f = f.restart(Ocr::Real(recognize.clone()), "1.0.0");
    assert_eq!(f.rescanned(), 3);
    assert_eq!(f.file_text.runner().unwrap().note_reads(), 0);

    // 1. Drop new b.png (already referenced by n1), modify a.png in place, and unreference
    //    drop.png by editing n2.md in place.
    settle_timestamps();
    std::fs::write(dir1.join("b.png"), b"beta-new").unwrap();
    std::fs::write(dir1.join("a.png"), b"alpha-v2-longer").unwrap();
    std::fs::write(
        f.e.vault.join("n2.md"),
        format!("# Two\n\n![k](attachments/{n2}/keep.png)\n"),
    )
    .unwrap();

    let f = f.restart(Ocr::Real(recognize.clone()), "1.0.0");
    f.scanned();
    assert_eq!(
        f.settled_job(&attach(&n1, "b.png")).status,
        FileTextJobStatus::Done
    );
    assert_eq!(
        f.settled_job(&attach(&n1, "a.png")).status,
        FileTextJobStatus::Done
    );
    assert_eq!(f.text(&n1), "alpha-v2-longer\n\nbeta-new");
    assert_eq!(
        f.job(&attach(&n2, "drop.png")),
        None,
        "unreferenced job pruned"
    );
    assert_eq!(f.text(&n2), "kept-word");

    // 2. Delete keep.png from disk -> job pruned on reopen.
    settle_timestamps();
    std::fs::remove_file(dir2.join("keep.png")).unwrap();
    let f = f.restart(Ocr::Real(recognize), "1.0.0");
    f.scanned();
    assert_eq!(f.job(&attach(&n2, "keep.png")), None, "deleted file pruned");
    assert_eq!(f.text(&n2), "");
}

#[cfg(unix)]
#[test]
fn cached_attachment_swapped_for_outside_symlink_is_rejected_on_reopen() {
    let mut f = ft(&[]);
    *f.ocr.lock().unwrap() = Some("safe text".into());
    let id = f.write_note("n.md", "# Note\n");
    let folder = f.e.vault.join("attachments").join(&id);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("doc.pdf"), b"%PDF safe").unwrap();
    f.pdf
        .pages
        .lock()
        .unwrap()
        .insert("doc.pdf".into(), pages(&[Ok("safe page")]));
    f.write_note(
        "n.md",
        &format!("# Note\n\n![d](attachments/{id}/doc.pdf)\n"),
    );
    settle_timestamps();
    f.scanned();
    assert_eq!(
        f.settled_job(&attach(&id, "doc.pdf")).status,
        FileTextJobStatus::Done
    );

    // Replace the attachment folder with a symlink pointing outside the vault while closed.
    let outside = f.e._dir.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("doc.pdf"), b"%PDF secret").unwrap();
    std::fs::remove_dir_all(&folder).unwrap();
    std::os::unix::fs::symlink(&outside, &folder).unwrap();

    let f = f.restart(Ocr::Fake, "1.0.0");
    f.scanned();
    let job = f.settled_job(&attach(&id, "doc.pdf"));
    assert_eq!(job.status, FileTextJobStatus::Failed);
    assert_eq!(job.signature, "outside-vault");
    assert_eq!(f.text(&id), "");
}

#[test]
fn batched_retry_and_ocr_language_change_work_across_multiple_attachments() {
    let mut f = ft(&[]);
    let id = f.write_note("n.md", "# Multi\n");
    let folder = f.e.vault.join("attachments").join(&id);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("p1.pdf"), b"%PDF 1").unwrap();
    std::fs::write(folder.join("p2.pdf"), b"%PDF 2").unwrap();
    std::fs::write(folder.join("img.png"), b"png").unwrap();
    {
        let mut p = f.pdf.pages.lock().unwrap();
        p.insert("p1.pdf".into(), pages(&[Ok("Text layer only")]));
        p.insert("p2.pdf".into(), pages(&[Ok("Layer"), Ok("   ")]));
    }
    *f.ocr.lock().unwrap() = Some("eng-scan".into());
    f.write_note(
        "n.md",
        &format!(
            "# Multi\n\n![](attachments/{id}/p1.pdf)\n![](attachments/{id}/p2.pdf)\n![](attachments/{id}/img.png)\n"
        ),
    );
    settle_timestamps();
    f.scanned();
    assert_eq!(
        f.settled_job(&attach(&id, "p1.pdf")).status,
        FileTextJobStatus::Done
    );
    assert_eq!(
        f.settled_job(&attach(&id, "p2.pdf")).status,
        FileTextJobStatus::Done
    );
    assert_eq!(
        f.settled_job(&attach(&id, "img.png")).status,
        FileTextJobStatus::Done
    );

    // Add a second OCR language: only p2.pdf and img.png (which have OCR parts) re-read;
    // p1.pdf (text-layer only) keeps its original ocr_languages without re-opening.
    *f.ocr.lock().unwrap() = Some("deu-scan".into());
    f.languages.lock().unwrap().push("deu".into());
    f.pdf.reads.lock().unwrap().clear();
    f.scanned();
    f.until("ocr jobs updated to eng+deu", |f| {
        f.job(&attach(&id, "p2.pdf"))
            .is_some_and(|j| j.ocr_languages.as_deref() == Some("eng+deu"))
            && f.job(&attach(&id, "img.png"))
                .is_some_and(|j| j.ocr_languages.as_deref() == Some("eng+deu"))
    });
    assert_eq!(
        f.job(&attach(&id, "p1.pdf"))
            .unwrap()
            .ocr_languages
            .as_deref(),
        Some("eng")
    );
    assert_eq!(*f.pdf.reads.lock().unwrap(), [("p2.pdf".to_owned(), 2)]);
}
