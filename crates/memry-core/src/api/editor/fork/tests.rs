//! The merge on scratch documents: its pinned bytes, its client, its refusals, and a copy that
//! keeps every block and converges between devices.

use std::collections::HashMap;
use std::sync::Arc;

use memry_test_kit::{assert_output_bounded, on_small_stack, proptest_config};
use proptest::prelude::*;
use sha2::{Digest as _, Sha256};
use yrs::branch::{Branch, BranchPtr};
use yrs::types::Attrs;
use yrs::updates::decoder::Decode as _;
use yrs::{
    Any, Array as _, ArrayRef, Doc, Map as _, ReadTxn as _, StateVector, Text as _, Transact as _,
    TransactionMut, Update, Xml as _, XmlElementPrelim, XmlElementRef, XmlFragment as _,
    XmlFragmentRef, XmlOut, XmlTextPrelim, XmlTextRef,
};

use super::tree::{MAX_MARKS_PER_TEXT, Node};
use super::{authored, roots, tree};
use crate::crdt::BODY_FRAGMENT;

/// SHA-256 of the merge of `fork(marked)`. A change here changes what a merge writes for the
/// same inputs: change `TAG` with it. A map value (a link's) is encoded in a `HashMap`'s order,
/// which differs between runs, so the pinned fork holds none: equal maps are equal items.
const GOLDEN: &str = "36839924dd5d65dc0080852dec1439cfb2915e6be0262798eb2dfb659b41a447";

/// What `f` wrote to `doc`'s body.
fn write(doc: &Doc, f: impl FnOnce(&mut TransactionMut<'_>, &XmlFragmentRef)) -> Vec<u8> {
    let body = doc.get_or_insert_xml_fragment(BODY_FRAGMENT);
    let before = doc.transact().state_vector();
    f(&mut doc.transact_mut(), &body);
    doc.transact().encode_diff_v1(&before)
}

/// One seed's first content: a root block group `fill` writes into.
fn seed(client: u64, fill: impl FnOnce(&mut TransactionMut<'_>, &XmlElementRef)) -> Vec<u8> {
    write(&Doc::with_client_id(client), |txn, body| {
        let group = body.push_back(txn, XmlElementPrelim::empty("blockGroup"));
        fill(txn, &group);
    })
}

fn block(txn: &mut TransactionMut<'_>, group: &XmlElementRef, id: &str, text: &str) -> XmlTextRef {
    let container = group.push_back(txn, XmlElementPrelim::empty("blockContainer"));
    container.insert_attribute(txn, "id", id);
    let paragraph = container.push_back(txn, XmlElementPrelim::empty("paragraph"));
    paragraph.push_back(txn, XmlTextPrelim::new(text))
}

fn first() -> Vec<u8> {
    seed(9, |txn, group| {
        block(txn, group, "block-a", "first root");
    })
}

/// A document holding `updates`, applied in order.
fn holding(updates: &[&[u8]]) -> Doc {
    let doc = Doc::with_client_id(77);
    doc.get_or_insert_xml_fragment(BODY_FRAGMENT);
    for update in updates {
        apply(&doc, update);
    }
    doc
}

fn state(updates: &[&[u8]]) -> Vec<u8> {
    let doc = holding(updates);
    doc.transact()
        .encode_state_as_update_v1(&StateVector::default())
}

/// Whether `update` changed `doc`.
fn apply(doc: &Doc, update: &[u8]) -> bool {
    let mut txn = doc.transact_mut();
    let update = Update::decode_v1(update).expect("decode");
    txn.apply_update(update).expect("apply");
    !txn.insert_set().is_empty() || !txn.delete_set().is_empty()
}

/// [`first`] forked with a second root `fill` writes.
fn fork(fill: impl FnOnce(&mut TransactionMut<'_>, &XmlElementRef)) -> Vec<u8> {
    state(&[&first(), &seed(10, fill)])
}

fn link(href: &str) -> Any {
    Any::Map(Arc::new(HashMap::from([
        ("href".to_owned(), Any::from(href)),
        ("target".to_owned(), Any::from("_blank")),
    ])))
}

/// A paragraph whose second run is bold and linked, the link a value of two keys.
fn linked(txn: &mut TransactionMut<'_>, group: &XmlElementRef) {
    let text = block(txn, group, "block-b", "plain ");
    let marks = Attrs::from([
        (Arc::from("bold"), Any::Bool(true)),
        (Arc::from("link"), link("https://memrynote.com")),
    ]);
    text.insert_with_attributes(txn, 6, "linked", marks);
}

/// A paragraph whose second run holds five marks.
fn marked(txn: &mut TransactionMut<'_>, group: &XmlElementRef) {
    let text = block(txn, group, "block-b", "plain ");
    let marks = Attrs::from([
        (Arc::from("bold"), Any::Bool(true)),
        (Arc::from("italic"), Any::Bool(true)),
        (Arc::from("strike"), Any::Bool(true)),
        (Arc::from("underline"), Any::Bool(true)),
        (Arc::from("textColor"), Any::from("red")),
    ]);
    text.insert_with_attributes(txn, 6, "marked", marks);
}

/// The one client a merge writes items under.
fn client_of(update: &[u8]) -> u64 {
    let clients: Vec<u64> = Update::decode_v1(update)
        .expect("decode")
        .state_vector()
        .iter()
        .map(|(client, _)| client.get())
        .collect();
    assert_eq!(clients.len(), 1, "{clients:?}");
    clients[0]
}

/// The blocks of the one root `doc` holds.
fn only_root(doc: &Doc) -> Vec<Node> {
    let txn = doc.transact();
    let body = txn.get_xml_fragment(BODY_FRAGMENT).expect("a body");
    assert_eq!(body.len(&txn), 1, "one root left");
    let Some(XmlOut::Element(root)) = body.get(&txn, 0) else {
        panic!("the root is an element");
    };
    tree::blocks(&txn, &root).expect("readable")
}

#[test]
fn a_merge_writes_the_pinned_bytes() {
    let update = authored(&fork(marked), 1).expect("merged");

    assert_eq!(hex::encode(Sha256::digest(&update)), GOLDEN);
}

/// Two devices, each decoding the fork into its own maps, write the same bytes. Red while the
/// marks of one run went in one format call: its keys were written in a `HashMap`'s order, so
/// two devices wrote different items under the same ids.
#[test]
fn two_devices_merging_one_fork_write_the_same_items() {
    let (a, b) = (first(), seed(10, marked));

    let x = authored(&state(&[&a, &b]), 21).expect("merged");
    let y = authored(&state(&[&b, &a]), 22).expect("merged");

    assert_eq!(x, y);
}

/// A link's value is a map, which `yrs` encodes in a `HashMap`'s order: the bytes may differ, the
/// items do not, and the second merge to arrive adds nothing.
#[test]
fn a_linked_run_is_copied_whole_and_the_second_merge_adds_nothing() {
    let (a, b) = (first(), seed(10, linked));
    let x = authored(&state(&[&a, &b]), 21).expect("merged");
    let y = authored(&state(&[&b, &a]), 22).expect("merged");

    let doc = holding(&[&a, &b]);
    assert!(apply(&doc, &x));
    assert!(!apply(&doc, &y), "the second merge adds nothing");
    assert_eq!(client_of(&x), client_of(&y));
    let blocks = only_root(&doc);
    let Node::Element { children, .. } = &blocks[2] else {
        panic!("a block");
    };
    let Node::Element { children, .. } = &children[0] else {
        panic!("a paragraph");
    };
    let Node::Text { text, marks } = &children[0] else {
        panic!("its text");
    };
    assert_eq!(text, "plain linked");
    let keys: Vec<(&str, u32, u32)> = marks
        .iter()
        .map(|mark| (mark.key.as_str(), mark.start, mark.len))
        .collect();
    assert_eq!(keys, [("bold", 6, 6), ("link", 6, 6)]);
}

/// Paragraphs carrying BlockNote's three props and a map value, each element's attributes held
/// in a `HashMap` that every decode of the fork orders its own way.
fn attributed(txn: &mut TransactionMut<'_>, group: &XmlElementRef) {
    for at in 0..4 {
        let container = group.push_back(txn, XmlElementPrelim::empty("blockContainer"));
        container.insert_attribute(txn, "id", Any::from(format!("block-{at}")));
        let paragraph = container.push_back(txn, XmlElementPrelim::empty("paragraph"));
        paragraph.insert_attribute(txn, "textColor", Any::from("red"));
        paragraph.insert_attribute(txn, "backgroundColor", Any::from("yellow"));
        paragraph.insert_attribute(txn, "textAlignment", Any::from("center"));
        paragraph.insert_attribute(txn, "source", link("https://memrynote.com"));
        paragraph.push_back(txn, XmlTextPrelim::new(format!("words {at}")));
    }
}

/// Every device that merges one fork writes under one client, so Yjs takes the copy once. Red
/// without the attribute sort in `tree::attributes`: each decode hashed the attributes in its
/// own order, wrote under another client, and the second merge to arrive copied the text again.
#[test]
fn attributes_in_any_order_give_one_client_and_one_copy() {
    let (a, b) = (first(), seed(10, attributed));
    let merges: Vec<Vec<u8>> = (0..8)
        .map(|device| {
            let forked = match device % 2 {
                0 => state(&[&a, &b]),
                _ => state(&[&b, &a]),
            };
            authored(&forked, 21 + device).expect("merged")
        })
        .collect();

    let doc = holding(&[&a, &b]);
    let copied = {
        let txn = doc.transact();
        let (_, roots) = roots(&txn).expect("a fork");
        tree::blocks(&txn, &roots[1]).expect("read")
    };
    assert!(apply(&doc, &merges[0]));
    for merge in &merges[1..] {
        assert_eq!(client_of(merge), client_of(&merges[0]));
        assert!(!apply(&doc, merge), "a later merge adds nothing");
    }
    assert_eq!(without_ids(&only_root(&doc)[2..]), without_ids(&copied));
}

#[test]
fn a_first_root_with_another_tail_gives_another_client() {
    let a = Doc::with_client_id(9);
    let seed_a = write(&a, |txn, body| {
        let group = body.push_back(txn, XmlElementPrelim::empty("blockGroup"));
        block(txn, &group, "block-a", "first root");
    });
    let tail = write(&a, |txn, body| {
        let Some(XmlOut::Element(group)) = body.get(txn, 0) else {
            panic!("a root");
        };
        block(txn, &group, "block-c", "a later block");
    });
    let b = seed(10, linked);

    let short = authored(&state(&[&seed_a, &b]), 1).expect("merged");
    let long = authored(&state(&[&seed_a, &tail, &b]), 1).expect("merged");

    assert_ne!(client_of(&short), client_of(&long));
}

fn plain_value(txn: &mut TransactionMut<'_>, group: &XmlElementRef) {
    ArrayRef::from(BranchPtr::from(AsRef::<Branch>::as_ref(group))).push_back(txn, "a plain value");
}

fn shared_id(txn: &mut TransactionMut<'_>, group: &XmlElementRef) {
    let container = group.push_back(txn, XmlElementPrelim::empty("blockContainer"));
    container.insert_attribute(txn, "id", XmlTextPrelim::new("text held in an id"));
}

fn text_attribute(txn: &mut TransactionMut<'_>, group: &XmlElementRef) {
    let text = block(txn, group, "block-b", "words");
    text.insert_attribute(txn, "kept", "only on the copy");
}

fn embed(txn: &mut TransactionMut<'_>, group: &XmlElementRef) {
    let text = block(txn, group, "block-b", "words");
    text.insert_embed(txn, 0, Any::Bool(true));
}

fn deep_value(txn: &mut TransactionMut<'_>, group: &XmlElementRef) {
    let mut value = Any::Null;
    for _ in 0..40 {
        value = Any::Array(Arc::from(vec![value]));
    }
    let container = group.push_back(txn, XmlElementPrelim::empty("blockContainer"));
    container.insert_attribute(txn, "textColor", value);
}

/// One mark more than a merge formats: every other run bold.
fn many_marks(txn: &mut TransactionMut<'_>, group: &XmlElementRef) {
    let text = block(txn, group, "block-b", "");
    for run in 0..(MAX_MARKS_PER_TEXT + 1) * 2 {
        let marks = match run % 2 {
            0 => Attrs::from([(Arc::from("bold"), Any::Bool(true))]),
            _ => Attrs::new(),
        };
        let at = text.len(txn);
        text.insert_with_attributes(txn, at, "x", marks);
    }
}

type Fill = fn(&mut TransactionMut<'_>, &XmlElementRef);

/// Each refusal names what the copy could not carry; red without its guard in `tree.rs`.
#[test]
fn a_root_a_copy_could_not_carry_is_not_merged() {
    let cases: [(&str, Fill); 6] = [
        ("a child that is not an XML node", plain_value),
        ("an attribute holds a shared type", shared_id),
        ("a text node holds attributes", text_attribute),
        ("a text embeds a value", embed),
        ("an attribute value nests too deep", deep_value),
        ("more marks than a merge formats", many_marks),
    ];
    for (why, fill) in cases {
        let refused = authored(&fork(fill), 1).expect_err(why);
        assert!(refused.contains(why), "{why}: {refused}");
    }
}

#[test]
fn a_merge_whose_client_already_writes_is_refused() {
    let (a, b) = (first(), seed(10, linked));
    let client = client_of(&authored(&state(&[&a, &b]), 1).expect("merged"));
    let other = Doc::with_client_id(client);
    let map = other.get_or_insert_map("elsewhere");
    let before = other.transact().state_vector();
    map.insert(&mut other.transact_mut(), "key", "value");
    let taken = other.transact().encode_diff_v1(&before);

    let refused = authored(&state(&[&a, &b, &taken]), 1).expect_err("refused");
    assert!(refused.contains("already writes"), "{refused}");
    let refused = authored(&state(&[&a, &b]), client).expect_err("refused");
    assert!(refused.contains("already writes"), "{refused}");
}

/// The copy recurses once per level. Overflows the 2 MiB stack without the depth check.
#[test]
fn a_fork_nested_too_deep_is_refused_on_a_small_stack() {
    let deep = seed(10, |txn, group| {
        let mut group = group.clone();
        for _ in 0..20_000 {
            group = group.push_back(txn, XmlElementPrelim::empty("blockGroup"));
        }
        group.push_back(txn, XmlTextPrelim::new("deep"));
    });
    let state = state(&[&first(), &deep]);

    let refused = on_small_stack(move || authored(&state, 1)).expect_err("refused");
    assert!(refused.contains("too deep"), "{refused}");
}

/// One generated block: whether it reuses the first root's id, and its runs (text, bold, link).
type Spec = Vec<(bool, Vec<(String, bool, Option<String>)>)>;

fn fill(txn: &mut TransactionMut<'_>, group: &XmlElementRef, spec: &Spec) {
    for (at, (reuse, runs)) in spec.iter().enumerate() {
        let id = if *reuse {
            "block-a".to_owned()
        } else {
            format!("block-{at}")
        };
        let text = block(txn, group, &id, "");
        for (run, bold, href) in runs {
            let mut marks = Attrs::new();
            if *bold {
                marks.insert(Arc::from("bold"), Any::Bool(true));
            }
            if let Some(href) = href {
                marks.insert(Arc::from("link"), link(href));
            }
            let end = text.len(txn);
            text.insert_with_attributes(txn, end, run, marks);
        }
    }
}

/// `nodes` without their block ids, which a copy may change.
fn without_ids(nodes: &[Node]) -> Vec<Node> {
    nodes
        .iter()
        .map(|node| match node {
            Node::Element {
                tag,
                attrs,
                children,
            } => Node::Element {
                tag: tag.clone(),
                attrs: attrs.iter().filter(|(k, _)| k != "id").cloned().collect(),
                children: without_ids(children),
            },
            text => text.clone(),
        })
        .collect()
}

fn ids(nodes: &[Node], out: &mut Vec<String>) {
    for node in nodes {
        if let Node::Element {
            attrs, children, ..
        } = node
        {
            out.extend(attrs.iter().filter_map(|(k, v)| match v {
                Any::String(id) if k == "id" => Some(id.to_string()),
                _ => None,
            }));
            ids(children, out);
        }
    }
}

fn spec() -> impl Strategy<Value = Spec> {
    let run = (
        "[a-zé日 ]{1,5}",
        any::<bool>(),
        proptest::option::of("[a-z]{1,3}"),
    );
    let block = (any::<bool>(), proptest::collection::vec(run, 0..4));
    proptest::collection::vec(block, 1..4)
}

proptest! {
    #![proptest_config(proptest_config(256))]

    /// The first root keeps its blocks, then a blank paragraph, then every block of the second
    /// root, text and marks as they were, each block id unique; a second device's merge of the
    /// same fork adds nothing to it.
    #[test]
    fn a_merge_copies_every_block_and_converges(spec in spec()) {
        let (a, b) = (first(), seed(10, |txn, group| fill(txn, group, &spec)));
        let forked = state(&[&a, &b]);
        let x = authored(&forked, 21).expect("merged");
        let y = authored(&state(&[&b, &a]), 22).expect("merged");
        assert_output_bounded("a fork's merge", forked.len(), x.len());

        let doc = holding(&[&a, &b]);
        let (survivor, copied) = {
            let txn = doc.transact();
            let (_, roots) = roots(&txn).expect("a fork");
            (tree::blocks(&txn, &roots[0]).expect("read"), tree::blocks(&txn, &roots[1]).expect("read"))
        };
        prop_assert!(apply(&doc, &x));
        prop_assert!(!apply(&doc, &y), "the second merge adds nothing");

        let merged = only_root(&doc);
        prop_assert_eq!(&merged[..1], &survivor[..]);
        let blank = matches!(&merged[1], Node::Element { tag, children, .. }
            if tag == "blockContainer" && children.len() == 1);
        prop_assert!(blank, "a blank paragraph leads the copy");
        prop_assert_eq!(without_ids(&merged[2..]), without_ids(&copied));
        let mut all = Vec::new();
        ids(&merged, &mut all);
        let count = all.len();
        all.sort();
        all.dedup();
        prop_assert_eq!(all.len(), count, "every block id is unique");
    }
}
