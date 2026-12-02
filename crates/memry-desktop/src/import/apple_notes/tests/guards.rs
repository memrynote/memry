//! The untrusted-input guards (`crates/AGENTS.md`): a note body, a table payload and a crypto
//! envelope come from a library that syncs from other devices.

use std::io::Write;

use flate2::Compression;
use flate2::write::GzEncoder;
use memry_test_kit::{assert_steps_at_most, on_small_stack, output_bound, proptest_config};
use proptest::prelude::*;

use super::pb::{document, int, run, style};
use crate::import::apple_notes::bplist::{self, PlistError, parse_binary_plist};
use crate::import::apple_notes::convert::{MAX_INDENT, doc_to_markdown};
use crate::import::apple_notes::proto::{self, decode_note};
use crate::import::apple_notes::table::decode_table;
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
