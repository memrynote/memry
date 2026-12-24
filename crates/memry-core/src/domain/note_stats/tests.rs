use super::*;

#[test]
fn code_is_not_counted_and_an_empty_span_is_text() {
    assert_eq!(word_count("one ```two\nthree``` four `five six` seven"), 3);
    assert_eq!(word_count("a `` b ```c"), 2);
    assert_eq!(word_count("`open only"), 2);
}

/// A deliberate divergence from Electron, approved by Kaan on 31 Oct (#3786): Electron's
/// `stringifyScalar` makes a map or a `!!binary` value one tag (its JSON, the decoded
/// bytes), and `extractTags` throws on a list item that is not a string, which fails the
/// note's whole sync. Here a map or binary is no tag, such an item is skipped, and the
/// note's other stats are still stored.
#[test]
fn map_and_binary_tags_are_none_and_non_string_items_are_skipped() {
    let tags_of = |yaml: &str| measure(&format!("---\n{yaml}---\nbody\n")).header_tags;
    assert_eq!(tags_of("tags:\n  a: 1\n"), Vec::<String>::new());
    assert_eq!(tags_of("tags: !!binary aGk=\n"), Vec::<String>::new());
    assert_eq!(
        tags_of("tags:\n  - one\n  - 2\n  - true\n  - {a: 1}\n  - [x]\n  - null\n  - two\n"),
        vec!["one".to_owned(), "two".to_owned()]
    );
    let odd = measure("---\ntags:\n  - 2\n  - {a: 1}\n---\nthree words here\n");
    assert_eq!(odd.word_count, 3, "the counts are kept");
}

/// A block that does not parse is not "no tags" (#3825): an outside edit is never read
/// against it.
#[test]
fn a_header_that_does_not_parse_or_is_not_a_map_is_not_read() {
    let read = |text: &str| measure(text).header_read;
    assert!(read("no block\n"));
    assert!(read("---\n---\nempty block\n"));
    assert!(read("---\ntags: [walk]\n---\nbody\n"));
    assert!(!read("---\ntags: [walk, \n---\nhalf typed\n"));
    assert!(!read("---\n- a list\n---\nbody\n"));
}

/// Migration 0006: an older row with no header tags may be a block that did not parse.
#[test]
fn an_older_row_with_no_header_tags_is_not_taken_as_read() {
    use crate::storage::migrations::{INDEX_MIGRATIONS, run_atomic};
    let mut index = Connection::open_in_memory().unwrap();
    run_atomic(&mut index, &INDEX_MIGRATIONS[..5]).unwrap();
    for (id, tags) in [("none", "[]"), ("some", "[\"a\"]")] {
        index
            .execute(
                "INSERT INTO note_stats (note_id, word_count, character_count, snippet,
                     task_ids, header_tags, indexed_at) VALUES (?1, 0, 0, '', '[]', ?2, 0)",
                params![id, tags],
            )
            .unwrap();
    }
    run_atomic(&mut index, INDEX_MIGRATIONS).unwrap();
    let read = |id| read(&index, id).unwrap().unwrap().stats.header_read;
    assert!(!read("none"));
    assert!(read("some"));
}

#[test]
fn a_cover_is_a_wash_a_url_or_an_image_path() {
    let cover_of = |text: &str| cover(&YamlValue::String(text.to_owned()));
    assert_eq!(cover_of("wash:sage").as_deref(), Some("wash:sage"));
    assert_eq!(cover_of("wash:teal"), None);
    assert!(cover_of("HTTPS://x.test/a").is_some());
    assert!(cover_of("covers/A.PNG?v=2").is_some());
    assert_eq!(cover_of("Hardback"), None);
    assert_eq!(cover_of(""), None);
}
