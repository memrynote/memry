//! `decode-convert.test.ts`, `decode-table.test.ts`, `map-notes.test.ts` and
//! `coretime.test.ts`.

use super::pb::{bytes, cat, document, int, note, run, style};
use crate::import::apple_notes::convert::doc_to_markdown;
use crate::import::apple_notes::map::{NoteRow, core_time_to_iso, map_note};
use crate::import::apple_notes::proto::decode_note;
use crate::import::apple_notes::table::{decode_table, table_to_markdown};

fn markdown(text: &str, runs: &[Vec<u8>]) -> String {
    doc_to_markdown(&decode_note(&document(text, runs)).unwrap()).markdown
}

#[test]
fn converts_titles_headings_and_plain_lines() {
    // 'converts a title into an H1 heading', 'converts heading + subheading lines'
    let md = markdown(
        "My Note\nHead\nSub\nbody\n",
        &[
            run(8, &[style(&[int(1, 0)])]),
            run(5, &[style(&[int(1, 1)])]),
            run(4, &[style(&[int(1, 2)])]),
            run(5, &[]),
        ],
    );
    assert_eq!(md, "# My Note\n## Head\n### Sub\nbody");
}

#[test]
fn applies_bold_italic_strikethrough_and_links() {
    // 'applies bold formatting to a single run', 'applies italic and strikethrough',
    // 'emits a markdown link for a linked run'
    let md = markdown(
        "a word it gone site\n",
        &[
            run(2, &[]),
            run(4, &[int(5, 1)]),
            run(1, &[]),
            run(2, &[int(5, 2)]),
            run(1, &[]),
            run(4, &[int(7, 1)]),
            run(1, &[]),
            run(4, &[bytes(9, b"https://example.com")]),
            run(1, &[]),
        ],
    );
    assert_eq!(md, "a **word** *it* ~~gone~~ [site](https://example.com)");
}

#[test]
fn converts_checkboxes_and_lists() {
    // 'converts checkbox runs into task list items', 'converts dashed and numbered lists'
    let md = markdown(
        "task\ndone\none\ntwo\nitem\n",
        &[
            run(5, &[style(&[int(1, 103)])]),
            run(5, &[style(&[int(1, 103), bytes(5, &int(2, 1))])]),
            run(8, &[style(&[int(1, 102)])]),
            run(5, &[style(&[int(1, 101), int(4, 1)])]),
        ],
    );
    assert_eq!(md, "- [ ] task\n- [x] done\n1. one\n2. two\n\t- item");
}

#[test]
fn wraps_monospaced_runs_in_a_fence() {
    // 'wraps monospaced runs in a fenced code block'
    let md = markdown(
        "intro\nlet x\n",
        &[run(6, &[]), run(6, &[style(&[int(1, 4)])])],
    );
    assert_eq!(md, "intro\n\n```\nlet x\n```");
}

#[test]
fn emits_attachment_tokens_on_their_own_line_and_marks_deferred_types() {
    // 'collects inline image attachment ids and emits a placeholder token', 'emits an attachment
    // on its own line without inheriting a heading/title prefix', 'marks still-deferred
    // attachment types (scans) without throwing'
    let image = bytes(12, &cat(&[bytes(1, b"IMG-1"), bytes(2, b"public.jpeg")]));
    let scan = bytes(
        12,
        &cat(&[bytes(1, b"SCAN-1"), bytes(2, b"com.apple.notes.gallery")]),
    );
    let tag = bytes(
        12,
        &cat(&[
            bytes(1, b"TAG"),
            bytes(2, b"com.apple.notes.inlinetextattachment.hashtag"),
        ]),
    );
    let doc = decode_note(&document(
        "\u{fffc}\n\u{fffc}\nx\u{fffc}\n",
        &[
            run(1, &[style(&[int(1, 0)]), image]),
            run(1, &[style(&[int(1, 0)])]),
            run(1, &[scan]),
            run(2, &[]),
            run(1, &[tag]),
            run(1, &[]),
        ],
    ))
    .unwrap();
    let converted = doc_to_markdown(&doc);
    assert_eq!(converted.attachment_ids, ["IMG-1"]);
    assert_eq!(
        converted.markdown,
        "![](apple-notes-attachment:IMG-1)\n *(unsupported attachment: com.apple.notes.gallery)* \nx"
    );
}

#[test]
fn handles_an_empty_note_body() {
    // 'handles an empty note body'
    assert_eq!(markdown("", &[]), "");
    assert_eq!(doc_to_markdown(&decode_note(&[]).unwrap()).markdown, "");
}

/// A 2x1 table (`decode-table.test.ts`'s fixture shape): rows `r0`, `r1`, column `c0`.
pub(super) fn table_payload(cells: [&str; 2]) -> Vec<u8> {
    let object_id = |index: u64| int(6, index);
    let element = |key: u64, value: u64| {
        bytes(
            1,
            &cat(&[bytes(1, &object_id(key)), bytes(2, &object_id(value))]),
        )
    };
    let map_entry = |key: u64, value: Vec<u8>| bytes(3, &cat(&[int(1, key), bytes(2, &value)]));
    let custom_map =
        |kind: u64, entries: Vec<Vec<u8>>| bytes(13, &cat(&[vec![int(1, kind)], entries].concat()));
    let ordered = |uuids: &[u8], pairs: &[u64]| {
        let array: Vec<Vec<u8>> = uuids
            .iter()
            .map(|uuid| bytes(2, &bytes(2, &[*uuid; 16])))
            .collect();
        let contents: Vec<Vec<u8>> = pairs.iter().map(|at| element(*at, *at)).collect();
        bytes(
            16,
            &bytes(
                1,
                &cat(&[bytes(1, &array.concat()), bytes(2, &contents.concat())]),
            ),
        )
    };
    let wrapper = |uuid_index: u64| custom_map(1, vec![map_entry(3, int(2, uuid_index))]);
    let cell = |text: &str| {
        bytes(
            10,
            &note(text, &[run(text.encode_utf16().count() as u64, &[])]),
        )
    };
    let objects = [
        custom_map(
            0,
            vec![
                map_entry(0, object_id(1)),
                map_entry(1, object_id(2)),
                map_entry(2, object_id(3)),
            ],
        ),
        ordered(&[0xa0, 0xa1], &[4, 5]),
        ordered(&[0xc0], &[6]),
        bytes(6, &element(6, 7)),
        wrapper(0),
        wrapper(1),
        wrapper(2),
        bytes(6, &cat(&[element(4, 8), element(5, 9)])),
        cell(cells[0]),
        cell(cells[1]),
    ];
    let mut data: Vec<u8> = objects.iter().flat_map(|object| bytes(3, object)).collect();
    for key in ["crRows", "crColumns", "cellColumns", "UUIDIndex"] {
        data.extend(bytes(4, key.as_bytes()));
    }
    for kind in ["com.apple.notes.ICTable", "com.apple.CRDT.NSUUID"] {
        data.extend(bytes(5, kind.as_bytes()));
    }
    for uuid in [0xa0u8, 0xa1, 0xc0] {
        data.extend(bytes(6, &[uuid; 16]));
    }
    bytes(2, &bytes(3, &data))
}

#[test]
fn rebuilds_a_table_and_escapes_its_pipes_and_backslashes() {
    // 'rebuilds a grid in row/column order', 'keeps a pipe inside a cell from splitting the
    // row', 'escapes a backslash so it cannot escape the pipe escape'
    let rows = decode_table(&table_payload(["A|b", "x\\"]))
        .unwrap()
        .unwrap();
    assert_eq!(rows, [["A\\|b"], ["x\\\\"]]);
    assert_eq!(table_to_markdown(&rows), "| A\\|b |\n| --- |\n| x\\\\ |");
}

#[test]
fn a_payload_without_a_table_decodes_to_nothing() {
    // 'returns null for a payload that carries no table', 'renders nothing for an empty table'
    assert_eq!(decode_table(&bytes(2, &bytes(3, &[]))).unwrap(), None);
    assert_eq!(decode_table(&[]).unwrap(), None);
    assert_eq!(table_to_markdown(&[]), "");
}

#[test]
fn maps_folder_chains_accounts_and_dates() {
    // map-notes.test.ts: nesting, the account default folder, account nesting, sanitizing,
    // dot-only segments, CoreTime dates
    let chain = |path: &[&str], account: Option<&str>, multi: bool| {
        let path: Vec<String> = path.iter().map(|segment| (*segment).to_owned()).collect();
        let row = NoteRow {
            account_name: account,
            folder_path: &path,
            created: None,
            modified: None,
        };
        map_note("Apple Notes", &row, multi).unwrap().folder
    };
    assert_eq!(
        chain(&["Work", "Clients"], None, false),
        "Apple Notes/Work/Clients"
    );
    assert_eq!(
        chain(&["Notes", "Work", "Notes"], None, false),
        "Apple Notes/Work/Notes"
    );
    assert_eq!(chain(&[], Some("iCloud"), true), "Apple Notes/iCloud");
    assert_eq!(chain(&["Work"], Some("iCloud"), false), "Apple Notes/Work");
    assert_eq!(
        chain(&["a/b\\c", "  x   y "], None, false),
        "Apple Notes/a-b-c/x y"
    );
    assert_eq!(
        chain(&["..", "../..", ".hidden"], None, false),
        "Apple Notes/-../hidden"
    );

    let row = NoteRow {
        created: Some(700_000_000.0),
        modified: Some(0.0),
        ..NoteRow::default()
    };
    let mapped = map_note("Apple Notes", &row, false).unwrap();
    assert_eq!(mapped.created.as_deref(), Some("2023-03-08T20:26:40.000Z"));
    assert_eq!(mapped.modified.as_deref(), Some("1970-01-01T00:00:00.000Z"));
}

#[test]
fn converts_coretime_from_the_2001_reference_date() {
    // coretime.test.ts
    assert_eq!(core_time_to_iso(1.0).unwrap(), "2001-01-01T00:00:01.000Z");
    assert_eq!(core_time_to_iso(-5.0).unwrap(), "1970-01-01T00:00:00.000Z");
    assert_eq!(
        core_time_to_iso(f64::NAN).unwrap(),
        "1970-01-01T00:00:00.000Z"
    );
    assert_eq!(core_time_to_iso(1e300).unwrap_err(), "Invalid time value");
}

#[test]
fn a_table_in_the_older_column_is_read_when_the_newer_one_is_empty() {
    // Electron's `COALESCE(hex(a.zmergeabledata1), hex(a.zmergeabledata))` read `''` here
    // (`apple-notes-importer.ts:113-119`) and dropped the table.
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch(
        "CREATE TABLE ziccloudsyncingobject (z_pk INTEGER PRIMARY KEY, zmergeabledata1 BLOB, zmergeabledata BLOB);
         INSERT INTO ziccloudsyncingobject VALUES (1, NULL, x'0102');",
    )
    .unwrap();
    let expression = crate::import::apple_notes::table_data_expression(&db).unwrap();
    let data: String = db
        .query_row(
            &format!("SELECT {expression} FROM ziccloudsyncingobject AS a"),
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(data, "0102");
}
