//! Reader's "full article text" (`readerFullText`): a new Reader note gets the article below its
//! section, with the article's images saved into the vault (`reader-sync.ts`, `reader-notes.ts`,
//! `reader-full-text.ts`, D11, D14).
//!
//! | Test                                                               | Electron                     |
//! | ------------------------------------------------------------------ | ---------------------------- |
//! | the article is written below the section with its saved images     | `reader-notes.ts` `bodyOf`   |
//! | with the switch off the article is neither asked for nor written   | `reader-sync.ts` list call   |

use memry_desktop::readwise::images::image_file_stem;

use super::after::reader_vault;
use super::*;

const ARTICLE: &str = "<h1>Why notes compound</h1>\
<p>First <strong>paragraph</strong>.</p>\
<img src=\"{origin}/img/hero.png\" alt=\"hero\">\
<img src=\"{local}/img/local.png\" alt=\"local\">\
<figure><img src=\"/img/fig.png\"><figcaption>A   caption</figcaption></figure>\
<script>alert(1)</script>";

/// `doc1` with an article whose images sit on `images.test` (the fake under another name), on
/// this machine, and relative to the document's URL.
fn article_vault(full_text: bool) -> (Vault, String) {
    let v = reader_vault(&[]);
    v.set(
        "readwise.readerFullText",
        if full_text { "true" } else { "false" },
    );
    let port = v.server_url.rsplit(':').next().unwrap().to_owned();
    let origin = format!("http://images.test:{port}");
    let html = ARTICLE
        .replace("{origin}", &origin)
        .replace("{local}", &v.server_url);
    let mut docs = v.docs.lock().unwrap();
    docs[0]["url"] = json!(format!("{origin}/post/1"));
    docs[0]["html_content"] = json!(html);
    drop(docs);
    (v, origin)
}

fn reader_note(v: &Vault) -> String {
    let link = v.library.store().link_by_reader_document("doc1").unwrap();
    let note = read::get(&v.library.open, &link.unwrap().note_id, None)
        .unwrap()
        .expect("the Reader note");
    String::from_utf8(v.file(&note)).unwrap()
}

#[test]
fn the_article_is_written_below_the_section_with_its_saved_images() {
    let (v, origin) = article_vault(true);
    let run = v.run();
    assert_eq!((run.documents, run.counts.failed), (1, 0));

    let file = reader_note(&v);
    let end = file.find("<!-- readwise:end").expect("the section");
    let article = file
        .find("# Why notes compound\n\nFirst **paragraph**.")
        .expect("the text");
    assert!(end < article, "{file}");
    let hero = image_file_stem(&format!("{origin}/img/hero.png"));
    let fig = image_file_stem(&format!("{origin}/img/fig.png"));
    assert!(file.contains("![hero]("), "{file}");
    assert!(
        file.contains(&format!("{hero}.png)\n\n<figure><img src=\"")),
        "{file}"
    );
    assert!(
        file.contains(&format!(
            "{fig}.png\"><figcaption>A caption</figcaption></figure>"
        )),
        "{file}"
    );
    // The header's `readwise_url` is the document's own URL on `images.test`; the article below
    // the section names no image host.
    let body = &file[end..];
    for absent in ["images.test", "127.0.0.1", "local.png", "alert(1)"] {
        assert!(!body.contains(absent), "{absent} in {file}");
    }
}

#[test]
fn with_the_switch_off_the_article_is_neither_asked_for_nor_written() {
    let (v, _) = article_vault(false);
    assert_eq!(v.run().documents, 1);
    let file = reader_note(&v);
    assert!(!file.contains("Why notes compound"), "{file}");
    assert!(file.trim_end().ends_with("-->"), "{file}");
}

#[test]
fn a_reader_article_is_retried_whole_after_local_image_staging_fails() {
    const CHILD: &str = "MEMRY_TEST_READER_STAGING_FAILURE";
    let Ok(failure) = std::env::var(CHILD) else {
        let test = "full_text::a_reader_article_is_retried_whole_after_local_image_staging_fails";
        let failed: Vec<_> = ["create", "write", "busy"]
            .into_iter()
            .filter(|failure| {
                let child = std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", test])
                    .env(CHILD, failure)
                    .output()
                    .unwrap();
                let stdout = String::from_utf8_lossy(&child.stdout);
                let passed = child.status.success() && stdout.contains("1 passed");
                if !passed {
                    eprintln!(
                        "{failure}: {stdout}{}",
                        String::from_utf8_lossy(&child.stderr)
                    );
                }
                !passed
            })
            .collect();
        assert!(failed.is_empty(), "staging scenarios failed: {failed:?}");
        return;
    };

    let (v, origin) = article_vault(true);
    let article = std::mem::replace(
        &mut v.docs.lock().unwrap()[0],
        json!({"id": "prior", "title": "Earlier article", "category": "article",
               "updated_at": "2026-10-22T10:00:00.000Z"}),
    );
    assert_eq!(v.run().documents, 1);
    let store = v.library.store();
    let prior_id = store
        .link_by_reader_document("prior")
        .unwrap()
        .unwrap()
        .note_id;
    let prior = read::get(&v.library.open, &prior_id, None)
        .unwrap()
        .unwrap();
    v.edit(&prior, "My edits".to_owned());
    let edited = v.file(&prior);

    let held = v.state().reader_cursor().unwrap();
    let mut article = article;
    article["updated_at"] = json!("2030-01-01T10:00:00.000Z");
    v.docs.lock().unwrap().push(article);

    let staging = ImageStaging::new(v.e._dir.path());
    let temp = staging.root();
    let fig = format!("{}.png", image_file_stem(&format!("{origin}/img/fig.png")));
    let mut exclusive = None;
    match failure.as_str() {
        "busy" => {
            let cancel = CancellationToken::new();
            let stop = cancel.clone();
            *v.image.lock().unwrap() = Some(Box::new(move || stop.cancel()));
            let cancelled = v.run_with(&Unobserved, &cancel);
            assert!(cancelled.cancelled, "{cancelled:?}");
            assert_eq!(v.state().reader_cursor().unwrap(), held);
            assert!(store.link_by_reader_document("doc1").unwrap().is_none());
            *v.image.lock().unwrap() = None;

            let lease = fs::File::options()
                .read(true)
                .write(true)
                .open(temp.join("memry-readwise-image-lease-v1"))
                .unwrap();
            lease.try_lock().unwrap();
            exclusive = Some(lease);
        }
        "create" => fs::write(temp, "not a directory").unwrap(),
        "write" => {
            let temp = temp.to_path_buf();
            let fig = fig.clone();
            *v.image.lock().unwrap() = Some(Box::new(move || {
                // The real staging write hits a directory at the second image's file path.
                let staging = fs::read_dir(&temp)
                    .unwrap()
                    .map(Result::unwrap)
                    .find(|entry| entry.file_type().unwrap().is_dir())
                    .unwrap()
                    .path();
                fs::create_dir_all(staging.join(&fig)).unwrap();
            }));
        }
        _ => unreachable!(),
    }
    let run = if let Some(lease) = exclusive {
        // Release even if a regression blocks the importer. A late success would
        // commit the article instead of reporting the staging failure below.
        let (release, wait) = std::sync::mpsc::channel::<()>();
        std::thread::scope(|scope| {
            scope.spawn(move || {
                let _ = wait.recv_timeout(WAIT);
                drop(lease);
            });
            let run = v.run();
            drop(release);
            run
        })
    } else {
        v.run()
    };
    assert_eq!(
        (run.documents, run.counts.failed, run.cancelled),
        (0, 1, false)
    );
    let status = v.state().last_run().unwrap().unwrap();
    assert_eq!(status.counts.unwrap().failed, 1);
    assert_eq!(v.state().reader_cursor().unwrap(), held);
    assert!(store.link_by_reader_document("doc1").unwrap().is_none());
    assert_eq!(v.markdown_files(), 2);
    assert_eq!(v.file(&prior), edited);

    if failure == "create" {
        fs::remove_file(temp).unwrap();
    }
    *v.image.lock().unwrap() = None;
    let retry = v.run();
    assert_eq!((retry.documents, retry.counts.failed), (1, 0));
    assert_ne!(v.state().reader_cursor().unwrap(), held);
    let text = reader_note(&v);
    let hero = format!("{}.png", image_file_stem(&format!("{origin}/img/hero.png")));
    assert!(text.contains(&hero) && text.contains(&fig), "{text}");
    let id = store
        .link_by_reader_document("doc1")
        .unwrap()
        .unwrap()
        .note_id;
    for name in [hero, fig] {
        assert_eq!(
            fs::read(v.e.vault.join("attachments").join(&id).join(name)).unwrap(),
            PNG
        );
    }
    assert_eq!(v.run().documents, 0);
    assert_eq!(v.markdown_files(), 3);
    assert_eq!(v.file(&prior), edited);
}
