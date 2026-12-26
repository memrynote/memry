//! The untrusted-input guards (`crates/AGENTS.md`): a note body, a table payload and a crypto
//! envelope come from a library that syncs from other devices.

use std::io::Write;

use flate2::Compression;
use flate2::write::GzEncoder;
use memry_test_kit::{assert_steps_at_most, on_small_stack, output_bound, proptest_config};
use proptest::prelude::*;

use std::collections::HashMap;

use super::pb::{bytes, cat, document, int, note, run, style};
use crate::import::apple_notes::bplist::{self, PlistError, parse_binary_plist};
use crate::import::apple_notes::convert::{ATTACHMENT_TOKEN_PREFIX, MAX_INDENT, doc_to_markdown};
use crate::import::apple_notes::proto::{
    self, MAX_DECODE_STEPS, TABLE_TOO_LARGE, TOO_MANY_FIELDS, TOO_MANY_RUNS, decode_note,
};
use crate::import::apple_notes::splice::{MAX_NOTE_BYTES, NOTE_TOO_LARGE, TOKEN_START, splice};
use crate::import::apple_notes::table::{self, decode_table};
use crate::import::apple_notes::{MAX_INFLATED_BYTES, inflate};

#[test]
fn nested_groups_are_skipped_in_linear_steps_on_a_small_stack() {
    // 200,000 nested start-group tags of an unknown field, closed again: protobufjs's
    // `skipType` recursed once per level.
    let depth = 200_000;
    let mut bytes = vec![0x0b; depth];
    bytes.extend(vec![0x0c; depth]);
    let len = bytes.len();
    on_small_stack(move || {
        assert_steps_at_most("group skip", proto::steps, len + 10, || {
            assert!(decode_note(&bytes).is_ok());
        });
    });
}

#[test]
fn a_plist_that_shares_containers_stops_within_its_byte_budget() {
    // Forty levels, each an array holding the next level twice: under Electron's depth limit
    // of 64, so its reader visited 2^41 objects.
    let levels = 40u8;
    let mut bytes = b"bplist00".to_vec();
    let mut offsets = Vec::new();
    for level in 0..levels {
        offsets.push(bytes.len() as u8);
        bytes.extend([0xa2, level + 1, level + 1]);
    }
    offsets.push(bytes.len() as u8);
    bytes.extend([0x10, 0x00]);
    let table = bytes.len();
    bytes.extend(&offsets);
    let mut trailer = [0u8; 32];
    trailer[6] = 1;
    trailer[7] = 1;
    trailer[15] = levels + 1;
    trailer[31] = table as u8;
    bytes.extend(trailer);
    let len = bytes.len();
    on_small_stack(move || {
        assert_steps_at_most("plist visits", bplist::visits, len + 10, || {
            assert_eq!(parse_binary_plist(&bytes), Err(PlistError::Reference));
        });
    });
}

#[test]
fn runs_with_negative_lengths_do_not_repeat_the_text() {
    let text = "x".repeat(100);
    let runs: Vec<Vec<u8>> = (0..100)
        .map(|at| {
            run(
                if at % 2 == 0 {
                    100
                } else {
                    u64::from(u32::MAX - 99)
                },
                &[],
            )
        })
        .collect();
    let markdown = doc_to_markdown(&decode_note(&document(&text, &runs)).unwrap()).markdown;
    assert_eq!(markdown, text);
}

#[test]
fn an_indent_past_the_cap_writes_the_capped_indent() {
    // A first line, so the document's trim does not take the indent.
    let body = document(
        "a\nitem\n",
        &[
            run(2, &[]),
            run(5, &[style(&[int(1, 100), int(4, i32::MAX as u64)])]),
        ],
    );
    let markdown = doc_to_markdown(&decode_note(&body).unwrap()).markdown;
    assert_eq!(
        markdown.strip_prefix("a\n").unwrap(),
        format!("{}- item", "\t".repeat(MAX_INDENT as usize))
    );
}

#[test]
fn a_body_that_inflates_past_the_cap_is_refused() {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
    let chunk = vec![0u8; 1024 * 1024];
    for _ in 0..=(MAX_INFLATED_BYTES / chunk.len() as u64) {
        encoder.write_all(&chunk).unwrap();
    }
    let gzipped = encoder.finish().unwrap();
    assert!(
        inflate(&gzipped, false)
            .unwrap_err()
            .contains("larger than")
    );
}

#[test]
fn a_body_past_the_step_cap_is_refused() {
    // Empty runs (`2a 00`, two bytes each): Electron kept an object for each.
    let body = bytes(3, &[0x2a, 0x00].repeat(MAX_DECODE_STEPS));
    assert_steps_at_most("decode cap", proto::steps, MAX_DECODE_STEPS + 1, || {
        assert_eq!(decode_note(&body), Err(TOO_MANY_FIELDS));
    });
}

#[test]
fn runs_of_no_length_are_dropped_at_decode() {
    let mut runs = vec![run(0, &[]); 1000];
    runs.push(run(3, &[]));
    let doc = decode_note(&document("abc", &runs)).unwrap();
    assert_eq!(doc.runs.len(), 1);
    assert_eq!(doc.runs[0].length, 3);
}

#[test]
fn a_note_with_more_runs_than_text_units_is_refused() {
    let runs = vec![run(1, &[]); 4];
    assert_eq!(decode_note(&document("ab", &runs)), Err(TOO_MANY_RUNS));
    assert!(decode_note(&document("ab", &runs[..3])).is_ok());
}

fn token(id: &str) -> String {
    format!("![]({ATTACHMENT_TOKEN_PREFIX}{id})")
}

#[test]
fn the_token_start_is_the_converters_placeholder() {
    assert!(token("x").starts_with(TOKEN_START));
}

#[test]
fn the_splice_reads_each_token_once_and_never_splices_a_replacement() {
    // Electron replaced id after id over the whole body, so `a`'s text was searched for `b`.
    let body = format!(
        "{} {} {}( {}",
        token("a"),
        token("b"),
        token("a"),
        TOKEN_START
    );
    let resolved = HashMap::from([
        ("a".to_owned(), format!("[{}]", token("b"))),
        ("b".to_owned(), "B".to_owned()),
    ]);
    let tb = token("b");
    assert_eq!(
        splice(&body, &resolved).unwrap(),
        format!("[{tb}] B [{tb}]( {TOKEN_START}")
    );
    // An unknown id, a token start with no `)`, and one whose `)` lies past the next start stay.
    let body = format!("{}{}{}", token("zz"), TOKEN_START, token("b"));
    assert_eq!(
        splice(&body, &resolved).unwrap(),
        format!("{}{TOKEN_START}B", token("zz"))
    );
}

#[test]
fn a_note_past_the_size_cap_is_refused() {
    // One attachment written three times, its text half the cap.
    let body = [token("t"), token("t"), token("t")].concat();
    let resolved = HashMap::from([("t".to_owned(), "x".repeat(MAX_NOTE_BYTES / 2))]);
    assert_eq!(splice(&body, &resolved), Err(NOTE_TOO_LARGE));
}

/// A 1x1 table whose cell dictionary is listed `column_refs` times, each listing the same cell
/// `cell_refs` times, every cell pointing at one content object of `text`. Each uuid wrapper
/// holds `padding` other entries before its `UUIDIndex`.
fn shared_table(column_refs: usize, cell_refs: usize, text: &str, padding: usize) -> Vec<u8> {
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
    let ordered = |uuid: u8, pair: u64| {
        let array = bytes(2, &bytes(2, &[uuid; 16]));
        bytes(
            16,
            &bytes(1, &cat(&[bytes(1, &array), bytes(2, &element(pair, pair))])),
        )
    };
    let wrapper = |uuid_index: u64| {
        let mut entries = vec![map_entry(0, int(2, 0)); padding];
        entries.push(map_entry(3, int(2, uuid_index)));
        custom_map(1, entries)
    };
    let content = bytes(
        10,
        &note(text, &[run(text.encode_utf16().count() as u64, &[])]),
    );
    let objects = [
        custom_map(
            0,
            vec![
                map_entry(0, object_id(1)),
                map_entry(1, object_id(2)),
                map_entry(2, object_id(3)),
            ],
        ),
        ordered(0xa0, 4),
        ordered(0xc0, 5),
        bytes(6, &element(5, 6).repeat(column_refs)),
        wrapper(0),
        wrapper(1),
        bytes(6, &element(4, 7).repeat(cell_refs)),
        content,
    ];
    let mut data: Vec<u8> = objects.iter().flat_map(|object| bytes(3, object)).collect();
    for key in ["crRows", "crColumns", "cellColumns", "UUIDIndex"] {
        data.extend(bytes(4, key.as_bytes()));
    }
    for kind in ["com.apple.notes.ICTable", "com.apple.CRDT.NSUUID"] {
        data.extend(bytes(5, kind.as_bytes()));
    }
    for uuid in [0xa0u8, 0xc0] {
        data.extend(bytes(6, &[uuid; 16]));
    }
    bytes(2, &bytes(3, &data))
}

#[test]
fn a_table_that_shares_its_cells_stops_at_the_visit_cap() {
    assert_eq!(
        decode_table(&shared_table(2, 3, "x", 0)).unwrap(),
        Some(vec![vec!["x".to_owned()]])
    );
    // 1,000 columns x 1,001 cells: past the million-visit cap from 10,000 fields.
    let payload = shared_table(1000, 1001, "x", 0);
    assert_eq!(decode_table(&payload), Err(TABLE_TOO_LARGE));
}

#[test]
fn a_table_that_copies_one_cell_past_the_text_cap_is_refused() {
    // 600,000 visits under the visit cap, each copying 128 bytes: 76.8 MB.
    let payload = shared_table(600, 1000, &"x".repeat(128), 0);
    assert_eq!(decode_table(&payload), Err(TABLE_TOO_LARGE));
}

#[test]
fn a_wrapper_referenced_many_times_is_scanned_once() {
    // Two wrappers of 1,001 entries, referenced 116 times: Electron scanned a wrapper for each
    // reference, 116,116 entries from a 16 KB payload.
    let payload = shared_table(10, 10, "x", 1000);
    assert_steps_at_most("uuid index", table::steps, payload.len(), || {
        assert_eq!(
            decode_table(&payload).unwrap(),
            Some(vec![vec!["x".to_owned()]])
        );
    });
}

#[test]
fn a_content_shared_by_many_cells_is_converted_once() {
    // 10,000 cells of one content object from a 2 KB payload: Electron converted it for each.
    let payload = shared_table(100, 100, "x", 0);
    assert_steps_at_most("cell cache", table::steps, payload.len(), || {
        assert_eq!(
            decode_table(&payload).unwrap(),
            Some(vec![vec!["x".to_owned()]])
        );
    });
}

proptest! {
    #![proptest_config(proptest_config(256))]

    #[test]
    fn note_bodies_decode_in_linear_steps_and_bounded_output(bytes in proptest::collection::vec(any::<u8>(), 0..512)) {
        let before = proto::steps();
        if let Ok(doc) = decode_note(&bytes) {
            let markdown = doc_to_markdown(&doc).markdown;
            // Runs repeat text by their own lengths; each costs at least two input bytes, and
            // the decorations of one run are bounded by its link and the indent cap.
            prop_assert!(markdown.len() <= output_bound(bytes.len()) * (1 + MAX_INDENT as usize));
        }
        prop_assert!(proto::steps() - before <= bytes.len() + 1);
    }

    #[test]
    fn table_payloads_and_plists_never_panic(bytes in proptest::collection::vec(any::<u8>(), 0..512)) {
        let _ = decode_table(&bytes);
        let before = bplist::visits();
        let mut plist = b"bplist00".to_vec();
        plist.extend(&bytes);
        let _ = parse_binary_plist(&plist);
        prop_assert!(bplist::visits() - before <= plist.len() + 1);
    }
}
