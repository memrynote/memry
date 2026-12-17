//! A v2 article's cover belongs to frontmatter, not the replaceable highlights section.

use memry_desktop::readwise::images::image_file_stem;

use super::*;

#[test]
fn a_partial_image_retry_recovers_the_article_cover() {
    retry_article(Failure::Highlight, None);
}

#[test]
fn a_partial_image_retry_keeps_the_users_cover() {
    retry_article(Failure::Highlight, Some("wash:sage"));
}

#[test]
fn retry_recovers_the_cover_after_highlight_staging_and_cover_copy_both_fail() {
    retry_article(Failure::HighlightAndCoverCopy, None);
}

#[test]
fn retry_keeps_a_cover_chosen_after_highlight_staging_and_cover_copy_both_fail() {
    retry_article(Failure::HighlightAndCoverCopy, Some("wash:sage"));
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Failure {
    Highlight,
    HighlightAndCoverCopy,
}

fn retry_article(failure: Failure, user_cover: Option<&str>) {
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
    let (blocked, witness) = std::sync::mpsc::channel();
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
            if failure == Failure::HighlightAndCoverCopy {
                // Block only the exact cover destination in this temporary vault.
                let link = store.link_for_book(1, None).unwrap().unwrap();
                let folder = attachment_root.join(link.note_id);
                fs::create_dir_all(&folder).unwrap();
                fs::create_dir(folder.join(&staged_cover)).unwrap();
            }
            blocked.send(()).unwrap();
        }
    }));
    let first = v.run();
    *v.image.lock().unwrap() = None;
    witness
        .try_recv()
        .expect("cover staged before the local failure");
    assert_eq!(first.counts.failed, 1);
    let retry = v.state().retry_list().unwrap();
    assert_eq!(retry.len(), 1);
    assert_eq!(retry[0].readwise_book_id, 1);
    assert!(ms(&v.state().cursor().unwrap().unwrap()) > ms(at));

    let note = v.note(1);
    let attachments = v.e.vault.join("attachments").join(&note.id);
    assert!(!note.content.contains(&figure));
    if failure == Failure::HighlightAndCoverCopy {
        assert!(!note.frontmatter.contains_key("cover"));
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
    let imported = format!("../../attachments/{}/{cover}", note.id);
    assert_eq!(
        updated.frontmatter.get("cover").and_then(Value::as_str),
        Some(user_cover.unwrap_or(&imported))
    );
    if user_cover.is_none() {
        assert_eq!(fs::read(attachments.join(cover)).unwrap(), PNG);
    }
}
