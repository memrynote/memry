use super::*;
use crate::domain::file_text::{ExtractedTextMethod, save_part};
use crate::storage::Db;
use crate::storage::migrations::{INDEX_MIGRATIONS, run};

fn index() -> Db {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| run(conn, INDEX_MIGRATIONS))
        .expect("migrate");
    db
}

fn save(conn: &Connection, source: &str, part: u32, text: &str) {
    let of = TextSource {
        note_id: "n1".into(),
        source: source.into(),
    };
    save_part(conn, &of, part, ExtractedTextMethod::PdfText, text).expect("save");
}

fn pages(found: &[ExtractedPage]) -> Vec<(u32, &str)> {
    found
        .iter()
        .map(|page| (page.page, page.text.as_str()))
        .collect()
}

#[test]
fn pages_stop_before_the_one_past_the_budget_and_name_it_next() {
    index()
        .call_blocking(|conn| {
            save(conn, OWN_FILE, 1, "aaaa");
            save(conn, OWN_FILE, 2, "");
            save(conn, OWN_FILE, 3, "bbbb");
            save(conn, OWN_FILE, 4, "cc");
            save(conn, "scan.png", 1, "attached");

            let (found, next) = read_pages(conn, "n1", 1, 9).expect("read");
            assert_eq!(pages(&found), [(1, "aaaa"), (3, "bbbb")]);
            assert_eq!(next, Some(4));

            let (found, next) = read_pages(conn, "n1", 3, 100).expect("read");
            assert_eq!(pages(&found), [(3, "bbbb"), (4, "cc")]);
            assert_eq!(next, None);

            // One oversized first page still comes back, cut to the budget.
            let (found, next) = read_pages(conn, "n1", 1, 2).expect("read");
            assert_eq!(pages(&found), [(1, "aa")]);
            assert_eq!(next, Some(3));

            let own = TextSource {
                note_id: "n1".into(),
                source: OWN_FILE.into(),
            };
            assert_eq!(count_parts(conn, &own).expect("count"), 4);
            Ok(())
        })
        .expect("db");
}

#[test]
fn pages_read_past_one_query_batch() {
    index()
        .call_blocking(|conn| {
            for part in 1..=150 {
                save(conn, OWN_FILE, part, "x");
            }
            let (found, next) = read_pages(conn, "n1", 1, 1000).expect("read");
            assert_eq!(found.len(), 150);
            assert_eq!(found.last().map(|page| page.page), Some(150));
            assert_eq!(next, None);
            Ok(())
        })
        .expect("db");
}

#[test]
fn attachment_text_joins_a_files_parts_and_cuts_at_the_budget() {
    index()
        .call_blocking(|conn| {
            save(conn, OWN_FILE, 1, "own");
            save(conn, "a.pdf", 1, "one");
            save(conn, "a.pdf", 2, "two");
            save(conn, "b.png", 1, "picture");

            let (files, truncated) = read_attachment_text(conn, "n1", 100).expect("read");
            let files: Vec<(&str, &str)> = files
                .iter()
                .map(|file| (file.file.as_str(), file.text.as_str()))
                .collect();
            assert_eq!(files, [("a.pdf", "one\n\ntwo"), ("b.png", "picture")]);
            assert!(!truncated);

            let (files, truncated) = read_attachment_text(conn, "n1", 5).expect("read");
            assert_eq!(files.len(), 1);
            assert_eq!(files[0].text, "one\n\ntw");
            assert!(truncated);
            Ok(())
        })
        .expect("db");
}

#[test]
fn sizes_count_utf16_units_like_javascript() {
    assert_eq!(utf16_len("a😀"), 3);
    assert_eq!(utf16_prefix("ab😀c", 3), "ab");
    assert_eq!(utf16_prefix("ab😀c", 4), "ab😀");
    assert_eq!(utf16_prefix("abc", 10), "abc");
}
