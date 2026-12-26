//! Backlinks by title and outgoing links come out in desktop's order, which is
//! `String.prototype.localeCompare` (`BacklinksSection.tsx:91`,
//! `OutgoingLinksSection.tsx:24`), not code-point order after lowercasing and
//! not SQLite's ASCII-only `NOCASE`. iOS reads both lists through core.
//!
//! The expected order is Node's:
//! `["zebra","Çalışma","Özet","Éclair"].sort((a, b) => a.localeCompare(b))`.
//!
//! Real SQLite, the notes written through the update log as `api_search.rs`
//! does.

use crate::api_search::{vault, write_note};
use memry_core::api::search::BacklinkOrder;

const TITLES: [&str; 4] = ["zebra", "Çalışma", "Özet", "Éclair"];
const LOCALE_ORDER: [&str; 4] = ["Çalışma", "Éclair", "Özet", "zebra"];

#[test]
fn backlinks_by_title_follow_locale_compare() {
    let (db, vault) = vault("backlink-title-locale");
    write_note(&db, "target", "Target", "");
    for (index, title) in TITLES.iter().enumerate() {
        write_note(&db, &format!("source-{index}"), title, "see [[Target]]");
    }
    let search = vault.search(None).expect("search");
    search.reindex().expect("the reindex");

    let backlinks: Vec<String> = search
        .backlinks("target".to_string(), BacklinkOrder::Title)
        .expect("backlinks")
        .into_iter()
        .map(|backlink| backlink.source_title)
        .collect();
    assert_eq!(backlinks, LOCALE_ORDER);

    let links_to: Vec<String> = search
        .links_to("target".to_string(), BacklinkOrder::Title)
        .expect("links to")
        .into_iter()
        .map(|row| row.source_title)
        .collect();
    assert_eq!(links_to, LOCALE_ORDER);
}

#[test]
fn outgoing_links_follow_locale_compare() {
    let (db, vault) = vault("outgoing-title-locale");
    let body = TITLES
        .iter()
        .map(|title| format!("[[{title}]]"))
        .collect::<Vec<_>>()
        .join(" ");
    write_note(&db, "source", "Source", &body);
    let search = vault.search(None).expect("search");
    search.reindex().expect("the reindex");

    let outgoing: Vec<String> = search
        .links_from("source".to_string())
        .expect("links from")
        .into_iter()
        .map(|link| link.target_title)
        .collect();
    assert_eq!(outgoing, LOCALE_ORDER);
}
