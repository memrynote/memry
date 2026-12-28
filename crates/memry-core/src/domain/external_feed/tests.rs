//! Unit tests of the feed's helpers, equivalence proofs, and error invariants.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};

use yrs::{Any, Text as _, Xml as _, XmlElementPrelim, XmlFragment as _, XmlOut, XmlTextPrelim};

use super::*;
use crate::crdt::registry::{Document, client_id_from_device_id};
use crate::crdt::text_extract::extract_text;
use crate::crdt::{DocumentRegistry, update_log};
use crate::domain::notes;
use crate::markdown::bn::block_to_node::IdSource;
use crate::markdown::convert::NoEmbeds;
use crate::markdown::schema::callout_types::CalloutTypes;
use crate::markdown::shared::writing_tools::read_writing_frontmatter;
use crate::storage::{open_data, test_support::temp_dir};

struct CounterIds(AtomicUsize);

impl CounterIds {
    fn starting_at(start: usize) -> Self {
        Self(AtomicUsize::new(start))
    }
}

impl IdSource for CounterIds {
    fn next_id(&self) -> String {
        format!("blk-{}", self.0.fetch_add(1, Ordering::Relaxed))
    }
}

fn noop_sink() -> UpdateSink {
    Arc::new(|_, _| {})
}

fn open_doc(id: &str) -> Document {
    Document::open_unshared(id, client_id_from_device_id("dev-test"), noop_sink()).expect("open")
}

fn append_raw_block(txn: &mut yrs::TransactionMut, tag: &str, text: &str) {
    let fragment = yrs::WriteTxn::get_or_insert_xml_fragment(txn, BODY_FRAGMENT);
    let Some(XmlOut::Element(group)) = fragment.get(txn, 0) else {
        panic!("seeded body starts with blockGroup");
    };
    let container = group.push_back(txn, XmlElementPrelim::empty("blockContainer"));
    let block = container.push_back(txn, XmlElementPrelim::empty(tag));
    block.push_back(txn, XmlTextPrelim::new(text));
}

fn append_raw_paragraph(
    txn: &mut yrs::TransactionMut,
    attrs: &[(&str, &str)],
    text: &str,
    formats: &[(&str, Any)],
) {
    let fragment = yrs::WriteTxn::get_or_insert_xml_fragment(txn, BODY_FRAGMENT);
    let Some(XmlOut::Element(group)) = fragment.get(txn, 0) else {
        panic!("seeded body starts with blockGroup");
    };
    let container = group.push_back(txn, XmlElementPrelim::empty("blockContainer"));
    container.insert_attribute(txn, "id", "raw-block");
    let paragraph = container.push_back(txn, XmlElementPrelim::empty("paragraph"));
    for (k, v) in attrs {
        paragraph.insert_attribute(txn, *k, *v);
    }
    let run = paragraph.push_back(txn, XmlTextPrelim::new(""));
    let fmt: yrs::types::Attrs = formats
        .iter()
        .map(|(k, v)| (Arc::from(*k), v.clone()))
        .collect();
    run.insert_with_attributes(txn, 0, text, fmt);
}

#[test]
fn a_version_block_says_the_writing_data_of_its_body_and_keeps_its_byte_order_mark() {
    let block =
        "\u{feff}---\ntitle: t\nwriting: {alternatives: {k3x9q2: {versions: [two]}}}\n---\n";
    let rewritten = with_writing(Some(block), &WritingFrontmatter::default()).unwrap();
    assert_eq!(rewritten, "\u{feff}---\ntitle: t\n---\n");
    assert_eq!(
        with_writing(Some("---\ntitle: t\n---\n"), &WritingFrontmatter::default()).as_deref(),
        Some("---\ntitle: t\n---\n")
    );
    assert_eq!(with_writing(None, &WritingFrontmatter::default()), None);
}

#[test]
fn the_cap_is_on_the_packed_length_not_the_raw_one() {
    // Repetitive: 6 MiB raw packs far below the cap. Incompressible: 5 MiB raw packs above it.
    assert!(rides_as_one_update(&vec![b'a'; 6 * 1024 * 1024]));
    let mut state = 0x2545_F491_4F6C_DD1Du64;
    let noise: Vec<u8> = (0..MAX_UPDATE_BYTES)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state.to_le_bytes()[0]
        })
        .collect();
    assert!(!rides_as_one_update(&noise));
}

#[test]
fn serialize_note_body_checked_matches_serialize_and_reads_losslessly_across_shapes() {
    let converters = [
        Converter::new(CalloutTypes::new(Vec::new())),
        Converter::new(CalloutTypes::new(Vec::new())).with_logical_table_order(),
    ];
    let rich = concat!(
        "# Heading\n\n",
        "Paragraph with **bold**, `code`, and [link](https://example.com).\n\n",
        "- [ ] Open task\n",
        "- [x] Done task\n\n",
        "```rust\nlet x = 1;\n```\n\n",
        "> [!note]\n> Callout text\n\n",
        "| A | B |\n| --- | --- |\n| 1 | 2 |\n",
    );
    let writing = read_writing_frontmatter(
        &serde_json::json!({"alternatives": {"k3x9q2": {"versions": [{"text": "two"}, {"text": "zwei"}]}}}),
    );

    let cases: Vec<(&str, Document, bool)> = vec![
        ("empty", open_doc("empty"), true),
        (
            "rich_markdown",
            {
                let doc = open_doc("rich");
                assert!(converters[0].seed_body(&doc, rich, Some("a.md"), None, &NoEmbeds));
                doc
            },
            true,
        ),
        (
            "writing_alternatives",
            {
                let doc = open_doc("writing");
                assert!(converters[0].seed_body(
                    &doc,
                    "one <!--alt:k3x9q2-->two<!--/alt:k3x9q2--> three\n",
                    Some("a.md"),
                    writing.clone(),
                    &NoEmbeds,
                ));
                doc
            },
            true,
        ),
        (
            "critic_markup",
            {
                let doc = open_doc("critic");
                assert!(converters[0].seed_body(
                    &doc,
                    "before {++added++} and {--removed--} after\n",
                    Some("a.md"),
                    None,
                    &NoEmbeds,
                ));
                doc
            },
            true,
        ),
        (
            "multi_root_forked",
            {
                let doc = open_doc("forked");
                assert!(converters[0].seed_body(&doc, "root one", None, None, &NoEmbeds));
                doc.write(|txn| {
                    let frag = yrs::WriteTxn::get_or_insert_xml_fragment(txn, BODY_FRAGMENT);
                    let group = frag.push_back(txn, XmlElementPrelim::empty("blockGroup"));
                    let container = group.push_back(txn, XmlElementPrelim::empty("blockContainer"));
                    let p = container.push_back(txn, XmlElementPrelim::empty("paragraph"));
                    p.push_back(txn, XmlTextPrelim::new("root two"));
                })
                .unwrap();
                doc
            },
            false,
        ),
        (
            "unknown_block",
            {
                let doc = open_doc("future-block");
                assert!(converters[0].seed_body(&doc, "known", None, None, &NoEmbeds));
                doc.write(|txn| append_raw_block(txn, "futureBlock", "opaque"))
                    .unwrap();
                doc
            },
            false,
        ),
        (
            "unknown_mark",
            {
                let doc = open_doc("future-mark");
                assert!(converters[0].seed_body(&doc, "known", None, None, &NoEmbeds));
                doc.write(|txn| {
                    append_raw_paragraph(txn, &[], "marked", &[("futureMark", Any::Bool(true))]);
                })
                .unwrap();
                doc
            },
            false,
        ),
        (
            "unknown_element_attr",
            {
                let doc = open_doc("future-attr");
                assert!(converters[0].seed_body(&doc, "known", None, None, &NoEmbeds));
                doc.write(|txn| {
                    append_raw_paragraph(txn, &[("futureAttr", "v")], "plain", &[]);
                })
                .unwrap();
                doc
            },
            false,
        ),
        (
            "unknown_mark_attr",
            {
                let doc = open_doc("future-mark-attr");
                assert!(converters[0].seed_body(&doc, "known", None, None, &NoEmbeds));
                let link = Any::from(HashMap::from([
                    ("href".to_owned(), Any::from("https://example.com")),
                    ("futureAttr".to_owned(), Any::from("v")),
                ]));
                doc.write(|txn| append_raw_paragraph(txn, &[], "a link", &[("link", link)]))
                    .unwrap();
                doc
            },
            false,
        ),
        (
            "retired_link_attrs_stay_lossless",
            {
                let doc = open_doc("retired-link");
                assert!(converters[0].seed_body(&doc, "known", None, None, &NoEmbeds));
                let link = Any::from(HashMap::from([
                    ("href".to_owned(), Any::from("https://example.com")),
                    ("target".to_owned(), Any::from("_blank")),
                    ("rel".to_owned(), Any::from("noopener noreferrer nofollow")),
                ]));
                doc.write(|txn| append_raw_paragraph(txn, &[], "a link", &[("link", link)]))
                    .unwrap();
                doc
            },
            true,
        ),
        (
            "xml_text_attr",
            {
                let doc = open_doc("text-attr");
                assert!(converters[0].seed_body(&doc, "known", None, None, &NoEmbeds));
                doc.write(|txn| {
                    let frag = yrs::WriteTxn::get_or_insert_xml_fragment(txn, BODY_FRAGMENT);
                    let run = frag
                        .successors(txn)
                        .find_map(|n| match n {
                            XmlOut::Text(t) => Some(t),
                            _ => None,
                        })
                        .expect("text run");
                    run.insert_attribute(txn, "futureAttr", "v");
                })
                .unwrap();
                doc
            },
            false,
        ),
    ];

    let options = SerializeOptions {
        note_path: Some("a.md"),
        ..SerializeOptions::default()
    };
    for converter in &converters {
        for (name, doc, expected_lossless) in &cases {
            let legacy_body = converter.serialize_note_body(doc, BODY_FRAGMENT, &options);
            let legacy_lossless = converter.reads_losslessly(doc, BODY_FRAGMENT);
            let checked = converter.serialize_note_body_checked(doc, BODY_FRAGMENT, &options, 1);
            assert_eq!(
                checked.as_ref().map(|(body, _)| body),
                legacy_body.as_ref(),
                "body mismatch for case {name}"
            );
            let (_, checked_lossless) = checked.expect("serialized");
            assert_eq!(
                checked_lossless, legacy_lossless,
                "lossless mismatch for case {name}"
            );
            assert_eq!(
                checked_lossless, *expected_lossless,
                "unexpected losslessness for case {name}"
            );
        }
    }
}

#[test]
fn replace_unshared_body_matches_rehearsed_replace_body_byte_for_byte() {
    let initial = "# Old\n\nOld paragraph.\n\n- [ ] Old item\n";
    let replacement = concat!(
        "# New\n\n",
        "Updated **text** with `inline` and [link](https://example.com).\n\n",
        "- [x] Checked item\n\n",
        "```rust\nfn main() {}\n```\n\n",
        "> [!note]\n> Callout body\n",
    );
    let client_id = client_id_from_device_id("dev-eq");

    let (sink_a, updates_a) = collecting_sink();
    let doc_a = DocumentRegistry::with_client_id(client_id, sink_a)
        .get_or_open("note-eq")
        .unwrap();
    let seed_conv_a = Converter::with_ids(
        CalloutTypes::new(Vec::new()),
        Box::new(CounterIds::starting_at(0)),
    );
    assert!(seed_conv_a.seed_body(&doc_a, initial, Some("a.md"), None, &NoEmbeds));
    updates_a.lock().unwrap().clear();

    // Rehearsed replace_body consumes block IDs during rehearsal and then again on the live doc.
    let counter_rehearsed = Arc::new(AtomicUsize::new(1000));
    struct SharedCounter(Arc<AtomicUsize>);
    impl IdSource for SharedCounter {
        fn next_id(&self) -> String {
            format!("blk-{}", self.0.fetch_add(1, Ordering::Relaxed))
        }
    }
    let conv_a = Converter::with_ids(
        CalloutTypes::new(Vec::new()),
        Box::new(SharedCounter(Arc::clone(&counter_rehearsed))),
    );
    let outcome_a = conv_a.replace_body(
        &doc_a,
        replacement,
        ReplaceOptions {
            note_path: Some("a.md"),
            ..ReplaceOptions::default()
        },
    );
    assert_eq!(outcome_a, ReplaceOutcome::Replaced);
    let consumed_total = counter_rehearsed.load(Ordering::Relaxed) - 1000;
    assert_eq!(consumed_total % 2, 0);
    let live_id_start = 1000 + consumed_total / 2;

    // Replay the exact same initial durable state into an unshared Document and start its
    // block ID counter where the rehearsed path's live write started.
    let (sink_b, updates_b) = collecting_sink();
    let doc_b = Document::open_unshared("note-eq", client_id, sink_b).unwrap();
    let initial_seed_conv = Converter::with_ids(
        CalloutTypes::new(Vec::new()),
        Box::new(CounterIds::starting_at(0)),
    );
    let temp = Document::open_unshared("note-eq", client_id, noop_sink()).unwrap();
    assert!(initial_seed_conv.seed_body(&temp, initial, Some("a.md"), None, &NoEmbeds));
    let initial_state = temp.encode_state().unwrap();
    doc_b.apply_durable_update(&initial_state).unwrap();

    let conv_b = Converter::with_ids(
        CalloutTypes::new(Vec::new()),
        Box::new(CounterIds::starting_at(live_id_start)),
    );
    let outcome_b = conv_b.replace_unshared_body(
        doc_b,
        replacement,
        ReplaceOptions {
            note_path: Some("a.md"),
            ..ReplaceOptions::default()
        },
    );
    assert_eq!(outcome_b, ReplaceOutcome::Replaced);

    let emitted_a = updates_a.lock().unwrap().clone();
    let emitted_b = updates_b.lock().unwrap().clone();
    assert_eq!(emitted_a.len(), 1);
    assert_eq!(emitted_b.len(), 1);
    assert_eq!(
        emitted_b[0].len(),
        emitted_a[0].len(),
        "authored Yjs update byte lengths must match exactly"
    );

    let replay_b = Document::open_unshared("note-eq", client_id, noop_sink()).unwrap();
    replay_b.apply_durable_update(&initial_state).unwrap();
    replay_b.apply_durable_update(&emitted_b[0]).unwrap();
    assert_eq!(
        replay_b.state_vector().unwrap(),
        doc_a.state_vector().unwrap()
    );
    let plain = Converter::new(CalloutTypes::new(Vec::new()));
    assert_eq!(
        plain.blocks(&replay_b, BODY_FRAGMENT),
        plain.blocks(&doc_a, BODY_FRAGMENT)
    );
    assert_eq!(
        plain.serialize_note_body(&replay_b, BODY_FRAGMENT, &SerializeOptions::default()),
        plain.serialize_note_body(&doc_a, BODY_FRAGMENT, &SerializeOptions::default())
    );
    let source_a = doc_a
        .read(|txn| crate::markdown::convert::roots::read_markdown_source_record(txn))
        .unwrap();
    let source_b = replay_b
        .read(|txn| crate::markdown::convert::roots::read_markdown_source_record(txn))
        .unwrap();
    assert_eq!(source_b, source_a);

    // Also prove exact raw byte-for-byte Yjs update equality on a house-style body
    // (where no HashMap-keyed markdownSource entry is written).
    let house_style = "Plain house style paragraph";
    let (sink_ha, updates_ha) = collecting_sink();
    let doc_ha = DocumentRegistry::with_client_id(client_id, sink_ha)
        .get_or_open("note-eq-house")
        .unwrap();
    let counter_ha = Arc::new(AtomicUsize::new(2000));
    let conv_ha = Converter::with_ids(
        CalloutTypes::new(Vec::new()),
        Box::new(SharedCounter(Arc::clone(&counter_ha))),
    );
    assert_eq!(
        conv_ha.replace_body(&doc_ha, house_style, ReplaceOptions::default()),
        ReplaceOutcome::Replaced
    );
    let live_ha_start = 2000 + (counter_ha.load(Ordering::Relaxed) - 2000) / 2;
    let (sink_hb, updates_hb) = collecting_sink();
    let doc_hb = Document::open_unshared("note-eq-house", client_id, sink_hb).unwrap();
    let conv_hb = Converter::with_ids(
        CalloutTypes::new(Vec::new()),
        Box::new(CounterIds::starting_at(live_ha_start)),
    );
    assert_eq!(
        conv_hb.replace_unshared_body(doc_hb, house_style, ReplaceOptions::default()),
        ReplaceOutcome::Replaced
    );
    assert_eq!(
        *updates_hb.lock().unwrap(),
        *updates_ha.lock().unwrap(),
        "raw Yjs update bytes must be identical"
    );
}

#[test]
fn failed_unshared_replace_in_external_feed_commits_nothing_and_preserves_body() {
    let dir = temp_dir("ext-feed-fail-unshared");
    let db = open_data(&dir.path().join("data.db")).expect("open data.db");
    let converter = Converter::new(CalloutTypes::new(Vec::new()));
    let failing_table = "<table><tr><td rowspan=\"50\">x</td></tr></table>";

    db.call_blocking(|conn| {
        let id = "keep-note";
        notes::create(
            conn,
            &notes::NewNote {
                id,
                title: "Keep Me",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            },
            "dev-a",
            1_000,
        )?;
        let feed_in = |md: &'static str| FeedInput {
            note_id: id,
            markdown: md,
            note_path: Some("keep.md"),
            writing: None,
            frontmatter: None,
            embeds: None,
        };
        assert_eq!(
            feed_external_edit(
                conn,
                &converter,
                feed_in("original body\n\n- [ ] task"),
                "dev-a",
                1_001
            )
            .expect("seed feed"),
            FeedOutcome::Fed
        );
        let updates_before: i64 = conn
            .query_row("SELECT COUNT(*) FROM yjs_updates", [], |r| r.get(0))
            .unwrap();
        let outbox_before: i64 = conn
            .query_row("SELECT COUNT(*) FROM outbox", [], |r| r.get(0))
            .unwrap();

        let outcome = feed_external_edit(conn, &converter, feed_in(failing_table), "dev-a", 1_002)
            .expect("refused feed");
        assert_eq!(outcome, FeedOutcome::Refused(Refusal::FileNotConvertible));

        let updates_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM yjs_updates", [], |r| r.get(0))
            .unwrap();
        let outbox_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM outbox", [], |r| r.get(0))
            .unwrap();
        let snapshots: i64 = conn
            .query_row("SELECT COUNT(*) FROM note_snapshots", [], |r| r.get(0))
            .unwrap();
        assert_eq!(updates_after, updates_before, "no partial update stored");
        assert_eq!(outbox_after, outbox_before, "no partial outbox row queued");
        assert_eq!(snapshots, 0, "no version kept for a failed replace");
        assert!(owed_file_body::owes(conn, id)?);

        let replayed = open_doc(id);
        let plan = update_log::load_plan(conn, id).unwrap();
        replayed.apply_durable_updates(plan.blobs()).unwrap();
        let body = converter
            .doc_to_canonical_markdown(&replayed, BODY_FRAGMENT)
            .unwrap();
        assert!(
            body.contains("original body") && body.contains("task"),
            "{body}"
        );
        Ok(())
    })
    .expect("call");
}

#[test]
fn seed_unshared_body_matches_seed_body_and_drops_on_failure() {
    let converter = Converter::new(CalloutTypes::new(Vec::new()));
    let rich = "# Title\n\nParagraph with **bold**.\n\n- [ ] Item\n\n```rs\nlet a = 1;\n```\n";
    let failing = "<table><tr><td rowspan=\"50\">x</td></tr></table>";

    let ref_doc = open_doc("ref");
    assert!(converter.seed_body(&ref_doc, rich, Some("a.md"), None, &NoEmbeds));

    let text_doc = converter
        .seed_unshared_body(open_doc("text"), rich, Some("a.md"), None, &NoEmbeds, false)
        .expect("seeded without source");
    assert_eq!(
        extract_text(&text_doc).unwrap(),
        extract_text(&ref_doc).unwrap()
    );

    let full_doc = converter
        .seed_unshared_body(open_doc("full"), rich, Some("a.md"), None, &NoEmbeds, true)
        .expect("seeded with source");
    assert_eq!(
        converter.serialize_note_body(&full_doc, BODY_FRAGMENT, &SerializeOptions::default()),
        converter.serialize_note_body(&ref_doc, BODY_FRAGMENT, &SerializeOptions::default())
    );

    assert!(
        converter
            .seed_unshared_body(
                open_doc("bad"),
                failing,
                Some("a.md"),
                None,
                &NoEmbeds,
                false
            )
            .is_none()
    );
}
