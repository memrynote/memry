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
