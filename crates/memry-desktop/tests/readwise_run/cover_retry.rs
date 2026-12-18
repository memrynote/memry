//! A v2 article's cover belongs to frontmatter, not the replaceable highlights section.

use memry_desktop::readwise::images::image_file_stem;

use super::*;

#[cfg(unix)]
#[path = "../on_warning/mod.rs"]
mod on_warning;

#[test]
fn a_partial_image_retry_recovers_the_article_cover() {
    retry_article(Failure::Highlight, CoverEdit::None);
}

#[test]
fn a_partial_image_retry_keeps_the_users_cover() {
    retry_article(Failure::Highlight, CoverEdit::Choose);
}

#[test]
fn retry_recovers_the_cover_after_highlight_staging_and_cover_copy_both_fail() {
    retry_article(Failure::HighlightAndCoverCopy, CoverEdit::None);
}

#[test]
fn retry_keeps_a_cover_chosen_after_highlight_staging_and_cover_copy_both_fail() {
    retry_article(Failure::HighlightAndCoverCopy, CoverEdit::Choose);
}

#[test]
fn retry_respects_a_cover_chosen_then_removed_while_the_copy_was_pending() {
    retry_article(Failure::HighlightAndCoverCopy, CoverEdit::ChooseThenRemove);
}

#[cfg(unix)]
#[test]
fn cancelling_after_the_first_cover_copy_retries_its_assignment_on_the_same_note() {
    // Root can open the directory despite its mode.
    // SAFETY: geteuid has no preconditions.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    retry_article(Failure::CancelAfterCopy, CoverEdit::None);
}

#[test]
fn a_removed_cover_with_a_still_blocked_destination_does_not_block_highlights() {
    retry_article(Failure::CoverStaysBlocked, CoverEdit::ChooseThenRemove);
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Failure {
    Highlight,
    HighlightAndCoverCopy,
    CoverStaysBlocked,
    #[cfg(unix)]
    CancelAfterCopy,
}

#[derive(PartialEq, Eq)]
enum CoverEdit {
    None,
    Choose,
    ChooseThenRemove,
}

fn retry_article(failure: Failure, edit_cover: CoverEdit) {
    let user_cover = (edit_cover != CoverEdit::None).then_some("wash:sage");
    let v = vault(&[], Vec::new());
    let cover_url = format!("{}/img/cover.png", v.server_url);
    let figure_url = format!("{}/img/figure.png", v.server_url);
    let cover = format!("{}.png", image_file_stem(&cover_url));
    let figure = format!("{}.png", image_file_stem(&figure_url));
    let at = "2026-10-22T18:05:00.000Z";
    let mut article = book(
        1,
        vec![
            highlight(11, &format!("![]({figure_url})"), at),
            highlight(12, &format!("![]({}/img/gone.png)", v.server_url), at),
        ],
    );
    article["category"] = json!("articles");
    article["cover_image_url"] = json!(cover_url);
    *v.fail.lock().unwrap() = Some(("/img/gone.png", 404));

    // Advance the export cursor beyond the article without creating another note.
    let mut later = book(2, vec![highlight(21, "later", "2026-10-22T18:07:00.000Z")]);
    later["category"] = json!("supplementals");
    *v.books.lock().unwrap() = vec![article, later];

    let staging = ImageStaging::new(v.e._dir.path());
    let witness = Arc::new(std::sync::OnceLock::new());
    let blocked = Arc::clone(&witness);
    let editing = failure == Failure::Highlight && user_cover.is_some();
    let store = v.library.store();
    let attachment_root = v.e.vault.join("attachments");
    let path = v.e.vault.join("Readwise/Articles/Book 1.md");
    let staged_cover = cover.clone();
    let blocked_figure = figure.clone();
    *v.image.lock().unwrap() = Some(Box::new(move || {
        let job = fs::read_dir(staging.root())
            .unwrap()
            .map(Result::unwrap)
            .find(|entry| entry.file_type().unwrap().is_dir())
            .unwrap()
            .path();
        // Only obstruct the highlight write once the cover bytes are on disk.
        if job.join(&staged_cover).is_file() {
            assert_eq!(fs::read(job.join(&staged_cover)).unwrap(), PNG);
            if editing {
                let text = fs::read_to_string(&path).unwrap();
                let edited = text.replacen("---\n", "---\ncover: shelf.png\n", 1);
                fs::write(&path, format!("{edited}\nDuring download\n")).unwrap();
            }
            fs::create_dir(job.join(&blocked_figure)).unwrap();
            let link = store.link_for_book(1, None).unwrap().unwrap();
            let folder = attachment_root.join(link.note_id);
            match failure {
                Failure::Highlight => {}
                Failure::HighlightAndCoverCopy | Failure::CoverStaysBlocked => {
                    fs::create_dir_all(&folder).unwrap();
                    fs::create_dir(folder.join(&staged_cover)).unwrap();
                }
                #[cfg(unix)]
                Failure::CancelAfterCopy => {
                    use std::os::unix::fs::PermissionsExt;
                    // Write/search allows the rename, but opening the directory to
                    // sync it warns synchronously after the PNG takes its name.
                    fs::create_dir_all(&folder).unwrap();
                    fs::set_permissions(&folder, fs::Permissions::from_mode(0o300)).unwrap();
                }
            }
            blocked.set(folder.join(&staged_cover)).unwrap();
        }
    }));
    match failure {
        #[cfg(unix)]
        Failure::CancelAfterCopy => {
            use on_warning::{TRANSIENT_RETRY, on_warnings};
            use std::os::unix::fs::PermissionsExt;

            assert!(v.state().retry_list().unwrap().is_empty());
            let cancel = CancellationToken::new();
            let stop = cancel.clone();
            let target = Arc::clone(&witness);
            let (first, _) = on_warnings(
                TRANSIENT_RETRY,
                move |_| {
                    if let Some(path) = target.get()
                        && path.is_file()
                    {
                        assert_eq!(fs::read(path).unwrap(), PNG);
                        stop.cancel();
                    }
                },
                || v.run_with(&Unobserved, &cancel),
            );
            let path = witness.get().expect("the highlight was obstructed");
            fs::set_permissions(path.parent().unwrap(), fs::Permissions::from_mode(0o700)).unwrap();
            assert!(cancel.is_cancelled(), "the copy did not trigger the stop");
            assert!(first.cancelled);
            assert!(v.state().cursor().unwrap().is_none());
            assert_eq!(fs::read(path).unwrap(), PNG);
            assert!(!v.note(1).frontmatter.contains_key("cover"));
        }
        Failure::Highlight | Failure::HighlightAndCoverCopy | Failure::CoverStaysBlocked => {
            let first = v.run();
            assert_eq!(first.counts.failed, 1);
            assert!(ms(&v.state().cursor().unwrap().unwrap()) > ms(at));
        }
    }
    *v.image.lock().unwrap() = None;
    let destination = witness
        .get()
        .expect("cover staged before the local failure");
    let retry = v.state().retry_list().unwrap();
    assert_eq!(retry.len(), 1);
    assert_eq!(retry[0].readwise_book_id, 1);

    let note = v.note(1);
    let attachments = v.e.vault.join("attachments").join(&note.id);
    assert_eq!(destination, &attachments.join(&cover));
    assert!(!note.content.contains(&figure));
    if failure == Failure::CoverStaysBlocked {
        assert!(destination.is_dir());
        assert!(!note.frontmatter.contains_key("cover"));
    }
    if failure == Failure::HighlightAndCoverCopy {
        assert!(!note.frontmatter.contains_key("cover"));
        if user_cover.is_none() {
            let cancel = CancellationToken::new();
            let stop = cancel.clone();
            *v.image.lock().unwrap() = Some(Box::new(move || stop.cancel()));
            assert!(v.run_with(&Unobserved, &cancel).cancelled);
            *v.image.lock().unwrap() = None;
            assert!(!v.note(1).frontmatter.contains_key("cover"));
            assert_eq!(v.run().counts.failed, 1);
            assert_eq!(v.state().retry_list().unwrap()[0].readwise_book_id, 1);
        }
        fs::remove_dir(attachments.join(&cover)).unwrap();
        assert!(v.attachment_files(&note.id).is_empty());
    }
    if editing {
        assert_eq!(note.frontmatter["cover"], "shelf.png");
        assert!(note.content.contains("During download"));
    }
    let mut fields = serde_json::Map::from_iter([("author".to_owned(), json!("My author"))]);
    if let Some(chosen) = user_cover {
        fields.insert("cover".to_owned(), json!(chosen));
    }
    let edit = NoteUpdateInput {
        id: note.id.clone(),
        content: Some(format!("My introduction\n\n{}", note.content)),
        frontmatter: Some(fields),
        ..NoteUpdateInput::default()
    };
    v.library.notes.update(&v.library.open, edit).unwrap();

    if edit_cover == CoverEdit::ChooseThenRemove {
        assert_eq!(v.note(1).frontmatter["cover"], "wash:sage");
        let removal = NoteUpdateInput {
            id: note.id.clone(),
            frontmatter: Some(serde_json::Map::from_iter([(
                "cover".to_owned(),
                Value::Null,
            )])),
            ..NoteUpdateInput::default()
        };
        v.library.notes.update(&v.library.open, removal).unwrap();
        assert!(!v.note(1).frontmatter.contains_key("cover"));
    }

    let before = v._server.seen().len();
    let recovered = v.run();
    assert_eq!(recovered.counts.failed, 0);
    let requests = v._server.seen();
    let pass = &requests[before..];
    assert!(
        pass.iter()
            .any(|request| request.param("ids").as_deref() == Some("1"))
    );
    assert!(pass.iter().any(|request| request.path() == "/img/gone.png"));
    assert!(v.state().retry_list().unwrap().is_empty());
    let updated = v.note(1);
    assert_eq!(updated.id, note.id);
    assert_eq!(v.markdown_files(), 1);
    assert!(updated.content.starts_with("My introduction\n"));
    assert_eq!(updated.frontmatter["author"], "My author");
    let image = format!("![](../../attachments/{}/{figure})", note.id);
    assert_eq!(updated.content.matches(&image).count(), 1);
    assert!(!updated.content.contains("readwise.io/open/12"));
    assert_eq!(fs::read(attachments.join(&figure)).unwrap(), PNG);
    if failure == Failure::CoverStaysBlocked {
        assert!(
            destination.is_dir(),
            "retry must leave the obstruction alone"
        );
    }
    if edit_cover == CoverEdit::ChooseThenRemove {
        assert!(!updated.frontmatter.contains_key("cover"));
        return;
    }
    let imported = format!("../../attachments/{}/{cover}", note.id);
    assert_eq!(
        updated.frontmatter.get("cover").and_then(Value::as_str),
        Some(user_cover.unwrap_or(&imported))
    );
    if user_cover.is_none() {
        assert_eq!(fs::read(attachments.join(cover)).unwrap(), PNG);
    }
}
