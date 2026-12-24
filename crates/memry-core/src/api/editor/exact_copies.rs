//! A forked body whose extra roots are exact copies of its first loses them on load (#5375's
//! repair, chapter 12 §12.5.0). Two devices that each seeded an empty body from the same
//! markdown merge into a fragment with two equal block groups; the reader and the editor show
//! the first one, so deleting the rest changes nothing a user sees, and two devices deleting the
//! same item converge.
//!
//! Exact: every live top-level child is a `blockGroup`, and each after the first is the same
//! tree as the first, `id` attributes aside (two parses of one file mint different block ids). A
//! body with any other top-level child is left as it is. Electron also requires both roots to
//! have null origins (`crdt-seed-duplicates.ts` `classifyBody`); `yrs` does not expose an item's
//! origins, so that check is not made here.
//!
//! The log must be the whole body for "exact" to mean anything: [`collapse`] leaves a document
//! holding an update it cannot apply yet, and `Editor::load` does not call it for an owed one.

use yrs::types::text::YChange;
use yrs::{
    Any, Out, ReadTxn, Text as _, TransactionMut, Xml, XmlElementRef, XmlFragment as _,
    XmlFragmentRef, XmlOut, XmlTextRef,
};

use crate::crdt::BODY_FRAGMENT;
use crate::crdt::registry::Document;
use crate::markdown::limits::fragment_too_deep;

const ROOT_TAG: &str = "blockGroup";

/// Deletes `document`'s exact-copy roots in one write; the number deleted. A document holding
/// an update it cannot apply yet is left alone: that update may edit a copy.
pub(super) fn collapse(document: &Document) -> u32 {
    document
        .write(|txn| {
            let Some(fragment) = txn.get_xml_fragment(BODY_FRAGMENT) else {
                return 0;
            };
            // Counted first: nearly every body holds one root, and the depth check walks it all.
            if fragment.len(&*txn) < 2
                || txn.has_missing_updates()
                || fragment_too_deep(&*txn, &fragment)
            {
                return 0;
            }
            let copies = exact_copies(txn, &fragment);
            if copies > 0 {
                fragment.remove_range(txn, 1, copies);
            }
            copies
        })
        .unwrap_or_else(|err| {
            eprintln!(
                "memry editor: {} exact-copy check skipped: {err}",
                document.id()
            );
            0
        })
}

/// How many roots after the first are exact copies of it, when all of them are; else 0.
fn exact_copies(txn: &TransactionMut<'_>, fragment: &XmlFragmentRef) -> u32 {
    let roots: Vec<_> = fragment.children(txn).collect();
    let Some((first, rest)) = roots.split_first() else {
        return 0;
    };
    let is_group =
        |node: &XmlOut| matches!(node, XmlOut::Element(e) if e.tag().as_ref() == ROOT_TAG);
    // `children` ends at a child that is not an XML node, and `len` counts that child (as in
    // `same_children`): fewer roots than `len` is a body holding such a child.
    if u32::try_from(roots.len()) != Ok(fragment.len(txn))
        || !roots.iter().all(is_group)
        || !rest.iter().all(|root| same_tree(txn, first, root))
    {
        return 0;
    }
    u32::try_from(rest.len()).unwrap_or(0)
}

/// Equal trees: tags, attributes other than `id`, text with its marks, and every child. A
/// shared type held as an attribute (as an `id` too), an embed, a nested fragment and a child
/// that is not an XML node never compare equal: `yrs` deletes each with its root, and neither
/// this comparison nor the depth check reads into one.
pub(super) fn same_tree(txn: &TransactionMut<'_>, a: &XmlOut, b: &XmlOut) -> bool {
    match (a, b) {
        (XmlOut::Text(a), XmlOut::Text(b)) => same_attributes(txn, a, b) && same_text(txn, a, b),
        (XmlOut::Element(a), XmlOut::Element(b)) => {
            a.tag() == b.tag() && same_attributes(txn, a, b) && same_children(txn, a, b)
        }
        _ => false,
    }
}

/// Every child of `a` equal to `b`'s at its place. `children` ends at a child that is not an XML
/// node (a plain value, another shared type) while `len` counts every live child, so the pairs
/// compared are counted against `len`: an element holding such a child never compares equal.
fn same_children(txn: &TransactionMut<'_>, a: &XmlElementRef, b: &XmlElementRef) -> bool {
    let len = a.len(txn);
    if len != b.len(txn) {
        return false;
    }
    let mut compared = 0;
    let same = a.children(txn).zip(b.children(txn)).all(|(a, b)| {
        compared += 1;
        same_tree(txn, &a, &b)
    });
    same && compared == len
}

fn same_attributes<X: Xml>(txn: &TransactionMut<'_>, a: &X, b: &X) -> bool {
    attributes(txn, a).is_some_and(|attrs| Some(attrs) == attributes(txn, b))
}

/// The attributes other than `id`, sorted; `None` when one, `id` included, is not plain data.
fn attributes<X: Xml>(txn: &TransactionMut<'_>, node: &X) -> Option<Vec<(String, Any)>> {
    let mut attrs = node
        .attributes(txn)
        .map(|(name, value)| match value {
            Out::Any(value) => Some((name.to_owned(), value)),
            _ => None,
        })
        .collect::<Option<Vec<_>>>()?;
    attrs.retain(|(name, _)| name != "id");
    attrs.sort_by(|a, b| a.0.cmp(&b.0));
    Some(attrs)
}

fn same_text(txn: &TransactionMut<'_>, a: &XmlTextRef, b: &XmlTextRef) -> bool {
    let (a, b) = (
        a.diff(txn, YChange::identity),
        b.diff(txn, YChange::identity),
    );
    a.len() == b.len()
        && a.iter().zip(&b).all(|(a, b)| {
            matches!((&a.insert, &b.insert), (Out::Any(x), Out::Any(y)) if x == y)
                && a.attributes == b.attributes
        })
}
