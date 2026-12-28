//! Regression tests proving `yxml::write_fragment`, `markdown_seed`, and
//! `body_edit` subtree restore avoid `yrs::Branch::index_to_ptr`'s `O(N^2)`
//! linked-list walk by inserting siblings at a fixed index in reverse order.
//!
//! Each sibling's Yjs `BranchID::Nested(id).clock` directly records the order
//! it was inserted into its parent: strictly decreasing clocks prove every
//! insert landed at the fixed front/splice index (O(1) at index 0) rather than
//! walking past all previously inserted siblings.

use std::sync::Arc;

use memry_core::crdt::BODY_FRAGMENT;
use memry_core::crdt::blocks::extract_blocks;
use memry_core::crdt::body_edit::{self, BlockEdit};
use memry_core::crdt::canonical::canonical_fragment;
use memry_core::crdt::markdown_seed::{plan, seed_document};
use memry_core::crdt::registry::{Document, DocumentRegistry, UpdateSink};
use yrs::branch::BranchID;
use yrs::{
    Doc, ReadTxn as _, StateVector, Transact as _, Xml as _, XmlElementPrelim, XmlFragment as _,
    XmlOut, XmlTextPrelim,
};

fn open(device: &str, doc_id: &str) -> Arc<Document> {
    let sink: UpdateSink = Arc::new(|_, _| {});
    DocumentRegistry::new(device, sink)
        .get_or_open(doc_id)
        .expect("open")
}

fn child_clocks<T: yrs::ReadTxn, F: yrs::XmlFragment>(txn: &T, parent: &F) -> Vec<u32> {
    parent
        .children(txn)
        .map(|child| match child.id() {
            BranchID::Nested(id) => id.clock,
            BranchID::Root(_) => panic!("child cannot be a root branch"),
        })
        .collect()
}

fn assert_strictly_decreasing(what: &str, clocks: &[u32]) {
    assert!(
        clocks.len() >= 2,
        "{what}: expected at least 2 children, got {}",
        clocks.len()
    );
    assert!(
        clocks.windows(2).all(|w| w[0] > w[1]),
        "{what}: sibling clocks are not strictly decreasing (expected reverse fixed-index insert): {clocks:?}"
    );
}

#[cfg(feature = "markdown")]
#[test]
fn yxml_write_fragment_inserts_siblings_without_quadratic_scan() {
    use memry_core::markdown::convert::NoEmbeds;
    use memry_core::markdown::convert::api::Converter;
    use memry_core::markdown::convert::restore::SerializeOptions;
    use memry_core::markdown::schema::callout_types::CalloutTypes;

    let converter = Converter::new(CalloutTypes::default());

    let blocks_md: String = (0..40)
        .map(|i| format!("para {i}"))
        .collect::<Vec<_>>()
        .join("\n\n");
    let doc = open("dev-yxml-blocks", "note-yxml-blocks");
    assert!(converter.seed_body(&doc, &blocks_md, None, None, &NoEmbeds));
    doc.read(|txn| {
        let frag = txn.get_xml_fragment(BODY_FRAGMENT).expect("fragment");
        let XmlOut::Element(group) = frag.get(txn, 0).expect("blockGroup") else {
            panic!("expected blockGroup");
        };
        let clocks = child_clocks(txn, &group);
        assert_eq!(clocks.len(), 40);
        assert_strictly_decreasing("yxml blockGroup children", &clocks);
    })
    .expect("read");
    let rendered = converter
        .doc_to_markdown(&doc, BODY_FRAGMENT, &SerializeOptions::default())
        .expect("serialize");
    assert_eq!(rendered.markdown.trim(), blocks_md.trim());

    let wikis_md: String = (0..30).map(|i| format!("[[Note {i}]] ")).collect();
    let wiki_doc = open("dev-yxml-wikis", "note-yxml-wikis");
    assert!(converter.seed_body(&wiki_doc, &wikis_md, None, None, &NoEmbeds));
    wiki_doc
        .read(|txn| {
            let frag = txn.get_xml_fragment(BODY_FRAGMENT).expect("fragment");
            let XmlOut::Element(group) = frag.get(txn, 0).expect("blockGroup") else {
                panic!("expected blockGroup");
            };
            let XmlOut::Element(container) = group.get(txn, 0).expect("blockContainer") else {
                panic!("expected blockContainer");
            };
            let XmlOut::Element(para) = container.get(txn, 0).expect("paragraph") else {
                panic!("expected paragraph");
            };
            let clocks = child_clocks(txn, &para);
            assert!(clocks.len() >= 30);
            assert_strictly_decreasing("yxml inline siblings", &clocks);
        })
        .expect("read");
}

#[test]
fn markdown_seed_inserts_blocks_tables_and_inline_siblings_in_linear_order() {
    let mut md = String::new();
    for i in 0..20 {
        md.push_str(&format!("- top {i}\n"));
    }
    md.push_str("- parent\n");
    for i in 0..10 {
        md.push_str(&format!("  - nested {i}\n"));
    }
    md.push_str("\n| A | B | C |\n| --- | --- | --- |\n");
    for i in 0..10 {
        md.push_str(&format!("| r{i}c0 | r{i}c1 | r{i}c2 |\n"));
    }
    md.push('\n');
    for i in 0..10 {
        md.push_str(&format!("[[Link {i}]] "));
    }

    let doc = open("dev-seed-linear", "note-seed-linear");
    let seeded = seed_document(&doc, &md).expect("seed");
    assert!(seeded.fallbacks.is_empty(), "{:?}", seeded.fallbacks);

    let blocks = extract_blocks(&doc).expect("blocks");
    assert_eq!(blocks[0].inline[0].text, "top 0");
    assert_eq!(blocks[19].inline[0].text, "top 19");
    assert_eq!(blocks[20].inline[0].text, "parent");
    assert_eq!(blocks[21].inline[0].text, "nested 0");
    assert_eq!(blocks[30].inline[0].text, "nested 9");

    doc.read(|txn| {
        let frag = txn.get_xml_fragment(BODY_FRAGMENT).expect("fragment");
        let XmlOut::Element(group) = frag.get(txn, 0).expect("blockGroup") else {
            panic!("expected blockGroup");
        };
        assert_strictly_decreasing("seed top-level blocks", &child_clocks(txn, &group));

        // Nested children under `- parent` (index 20).
        let XmlOut::Element(parent_container) = group.get(txn, 20).expect("parent") else {
            panic!("expected blockContainer");
        };
        let nested_group = parent_container
            .children(txn)
            .find_map(|c| match c {
                XmlOut::Element(e) if e.tag().as_ref() == "blockGroup" => Some(e),
                _ => None,
            })
            .expect("nested blockGroup");
        assert_strictly_decreasing("seed nested blocks", &child_clocks(txn, &nested_group));

        // Table rows and cells (index 21).
        let XmlOut::Element(table_container) = group.get(txn, 21).expect("table container") else {
            panic!("expected blockContainer");
        };
        let XmlOut::Element(table) = table_container.get(txn, 0).expect("table") else {
            panic!("expected table");
        };
        assert_strictly_decreasing("seed table rows", &child_clocks(txn, &table));
        let XmlOut::Element(row0) = table.get(txn, 0).expect("row0") else {
            panic!("expected tableRow");
        };
        assert_strictly_decreasing("seed table cells", &child_clocks(txn, &row0));

        // Paragraph with 10 wikiLinks (index 22).
        let XmlOut::Element(wiki_container) = group.get(txn, 22).expect("wiki container") else {
            panic!("expected blockContainer");
        };
        let XmlOut::Element(para) = wiki_container.get(txn, 0).expect("para") else {
            panic!("expected paragraph");
        };
        assert_strictly_decreasing("seed inline siblings", &child_clocks(txn, &para));
    })
    .expect("read");
}

#[test]
fn paste_markdown_and_duplicate_insert_in_linear_order() {
    let raw = Doc::with_client_id(1);
    let frag = raw.get_or_insert_xml_fragment(BODY_FRAGMENT);
    let mut txn = raw.transact_mut();
    let group = frag.push_back(&mut txn, XmlElementPrelim::empty("blockGroup"));
    for (id, text) in [("before", "first"), ("after", "last")] {
        let c = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        c.insert_attribute(&mut txn, "id", id);
        let p = c.push_back(&mut txn, XmlElementPrelim::empty("paragraph"));
        p.push_back(&mut txn, XmlTextPrelim::new(text));
    }
    let state = txn.encode_state_as_update_v1(&StateVector::default());
    drop(txn);

    let doc = open("dev-paste-linear", "note-paste-linear");
    doc.apply_durable_update(&state).expect("apply");

    let md: String = (0..25).map(|i| format!("- item {i}\n")).collect();
    let count = plan(&md).blocks.len();
    let ids: Vec<String> = (0..count).map(|i| format!("p{i}")).collect();
    body_edit::apply(
        &doc,
        &BlockEdit::PasteMarkdown {
            block_id: "before".into(),
            at: 5,
            markdown: md,
            new_block_ids: ids.clone(),
        },
    )
    .expect("paste");

    let blocks = extract_blocks(&doc).expect("blocks");
    assert_eq!(blocks.len(), 27);
    assert_eq!(blocks[0].id.as_deref(), Some("before"));
    for (i, id) in ids.iter().enumerate() {
        assert_eq!(blocks[i + 1].id.as_deref(), Some(id.as_str()));
        assert_eq!(blocks[i + 1].inline[0].text, format!("item {i}"));
    }
    assert_eq!(blocks[26].id.as_deref(), Some("after"));

    doc.read(|txn| {
        let frag = txn.get_xml_fragment(BODY_FRAGMENT).expect("fragment");
        let XmlOut::Element(group) = frag.get(txn, 0).expect("blockGroup") else {
            panic!("expected blockGroup");
        };
        let clocks = child_clocks(txn, &group);
        assert_strictly_decreasing("pasted blocks", &clocks[1..26]);
    })
    .expect("read");

    // Duplicate a container with 20 nested children (`restore_subtree` / `restore_pieces`).
    let mut nested = String::from("- root\n");
    for i in 0..20 {
        nested.push_str(&format!("  - child {i}\n"));
    }
    let dup_doc = open("dev-dup-linear", "note-dup-linear");
    seed_document(&dup_doc, &nested).expect("seed");
    let root_id = extract_blocks(&dup_doc).expect("blocks")[0]
        .id
        .clone()
        .expect("id");
    body_edit::apply(
        &dup_doc,
        &BlockEdit::Duplicate {
            block_id: root_id,
            new_block_id: "dup-root".into(),
        },
    )
    .expect("duplicate");
    dup_doc
        .read(|txn| {
            let frag = txn.get_xml_fragment(BODY_FRAGMENT).expect("fragment");
            let XmlOut::Element(group) = frag.get(txn, 0).expect("blockGroup") else {
                panic!("expected blockGroup");
            };
            let XmlOut::Element(dup_container) = group.get(txn, 1).expect("dup container") else {
                panic!("expected blockContainer");
            };
            let nested_group = dup_container
                .children(txn)
                .find_map(|c| match c {
                    XmlOut::Element(e) if e.tag().as_ref() == "blockGroup" => Some(e),
                    _ => None,
                })
                .expect("dup nested group");
            assert_strictly_decreasing("duplicated children", &child_clocks(txn, &nested_group));
        })
        .expect("read");
}

#[test]
fn reverse_inserted_seed_merges_without_interleaving_against_forward_peer() {
    // Peer A seeds with our reverse `push_front` implementation.
    let peer_a = open("device-alpha", "merge-note");
    seed_document(&peer_a, "A0\n\nA1\n\nA2\n\nA3").expect("seed A");
    let update_a = peer_a.encode_state().expect("encode A");

    // Peer B builds the same empty fragment in forward `push_back` order (older client).
    let peer_b = open("device-beta", "merge-note");
    peer_b
        .write(|txn| {
            let frag = yrs::WriteTxn::get_or_insert_xml_fragment(txn, BODY_FRAGMENT);
            let group = frag.push_back(txn, XmlElementPrelim::empty("blockGroup"));
            for i in 0..4 {
                let c = group.push_back(txn, XmlElementPrelim::empty("blockContainer"));
                c.insert_attribute(txn, "id", format!("b{i}"));
                let p = c.push_back(txn, XmlElementPrelim::empty("paragraph"));
                p.push_back(txn, XmlTextPrelim::new(format!("B{i}")));
            }
        })
        .expect("write B");
    let update_b = peer_b.encode_state().expect("encode B");

    peer_a.apply_durable_update(&update_b).expect("A <- B");
    peer_b.apply_durable_update(&update_a).expect("B <- A");

    assert_eq!(
        canonical_fragment(&peer_a).expect("canon A"),
        canonical_fragment(&peer_b).expect("canon B"),
        "both peers must converge to the exact same fragment"
    );
    let texts: Vec<String> = extract_blocks(&peer_a)
        .expect("blocks")
        .into_iter()
        .map(|b| b.inline.into_iter().map(|r| r.text).collect())
        .collect();
    let ab = vec!["A0", "A1", "A2", "A3", "B0", "B1", "B2", "B3"];
    let ba = vec!["B0", "B1", "B2", "B3", "A0", "A1", "A2", "A3"];
    assert!(
        texts == ab || texts == ba,
        "concurrent seeds interleaved: {texts:?}"
    );

    // Also verify concurrent splice into the SAME shared blockGroup (reverse PasteMarkdown vs forward insert).
    let base = open("device-base", "shared-merge-note");
    seed_document(&base, "anchor").expect("seed base");
    let base_state = base.encode_state().expect("encode base");
    let anchor_id = extract_blocks(&base).expect("blocks")[0]
        .id
        .clone()
        .expect("anchor id");

    let splice_a = open("device-alpha", "shared-merge-note");
    splice_a
        .apply_durable_update(&base_state)
        .expect("apply base A");
    body_edit::apply(
        &splice_a,
        &BlockEdit::PasteMarkdown {
            block_id: anchor_id.clone(),
            at: 6,
            markdown: "A0\n\nA1\n\nA2".into(),
            new_block_ids: vec!["a0".into(), "a1".into(), "a2".into()],
        },
    )
    .expect("paste A");

    let splice_b = open("device-beta", "shared-merge-note");
    splice_b
        .apply_durable_update(&base_state)
        .expect("apply base B");
    splice_b
        .write(|txn| {
            let frag = txn.get_xml_fragment(BODY_FRAGMENT).expect("frag");
            let XmlOut::Element(group) = frag.get(txn, 0).expect("group") else {
                panic!("expected group");
            };
            for i in 0..3u32 {
                let c = group.insert(txn, 1 + i, XmlElementPrelim::empty("blockContainer"));
                c.insert_attribute(txn, "id", format!("b{i}"));
                let p = c.push_back(txn, XmlElementPrelim::empty("paragraph"));
                p.push_back(txn, XmlTextPrelim::new(format!("B{i}")));
            }
        })
        .expect("write B");

    let ua = splice_a.encode_state().expect("encode A");
    let ub = splice_b.encode_state().expect("encode B");
    splice_a.apply_durable_update(&ub).expect("merge A <- B");
    splice_b.apply_durable_update(&ua).expect("merge B <- A");

    assert_eq!(
        canonical_fragment(&splice_a).expect("canon splice A"),
        canonical_fragment(&splice_b).expect("canon splice B"),
    );
    let merged: Vec<String> = extract_blocks(&splice_a)
        .expect("blocks")
        .into_iter()
        .map(|b| b.inline.into_iter().map(|r| r.text).collect())
        .collect();
    let expected_ab = vec!["anchor", "A0", "A1", "A2", "B0", "B1", "B2"];
    let expected_ba = vec!["anchor", "B0", "B1", "B2", "A0", "A1", "A2"];
    assert!(
        merged == expected_ab || merged == expected_ba,
        "concurrent same-group splice interleaved: {merged:?}"
    );
}
