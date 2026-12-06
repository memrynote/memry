//! A forked body whose extra roots are exact copies of its first loses them on load (#5375's
//! repair, chapter 12 §12.5.0). Two devices that each seeded an empty body from the same
//! markdown merge into a fragment with two equal block groups; the reader and the editor show
//! the first one, so deleting the rest changes nothing a user sees, and two devices deleting the
//! same item converge.
//!
//! Exact: every live top-level child is a `blockGroup`, and each after the first is the same
//! tree as the first, element `id` attributes aside (two parses of one file mint different block
//! ids). A body with any other root is left as it is. Electron also requires both roots to have
//! null origins (`crdt-seed-duplicates.ts` `classifyBody`); `yrs` does not expose an item's
//! origins, so that check is not made here.

use yrs::types::text::YChange;
use yrs::{
    Any, Out, ReadTxn, Text as _, TransactionMut, Xml as _, XmlFragment as _, XmlOut, XmlTextRef,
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
            if txn.has_missing_updates() || fragment_too_deep(&*txn, &fragment) {
                return 0;
            }
            let copies = exact_copies(txn, &fragment.children(&*txn).collect::<Vec<_>>());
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
fn exact_copies(txn: &TransactionMut<'_>, roots: &[XmlOut]) -> u32 {
    let Some((first, rest)) = roots.split_first() else {
        return 0;
    };
    let is_group =
        |node: &XmlOut| matches!(node, XmlOut::Element(e) if e.tag().as_ref() == ROOT_TAG);
    if rest.is_empty()
        || !roots.iter().all(is_group)
        || !rest.iter().all(|root| same_tree(txn, first, root))
    {
        return 0;
    }
    u32::try_from(rest.len()).unwrap_or(0)
}

/// Equal trees: tags, attributes other than `id`, and text with its marks. A shared type held
/// as an attribute, an embed or a nested fragment never compares equal.
fn same_tree(txn: &TransactionMut<'_>, a: &XmlOut, b: &XmlOut) -> bool {
    match (a, b) {
        (XmlOut::Text(a), XmlOut::Text(b)) => same_text(txn, a, b),
        (XmlOut::Element(a), XmlOut::Element(b)) => {
            a.tag() == b.tag()
                && attributes(txn, a).is_some_and(|attrs| Some(attrs) == attributes(txn, b))
                && a.len(txn) == b.len(txn)
                && a.children(txn)
                    .zip(b.children(txn))
                    .all(|(a, b)| same_tree(txn, &a, &b))
        }
        _ => false,
    }
}

/// The attributes other than `id`, sorted; `None` when one is not plain data.
fn attributes(
    txn: &TransactionMut<'_>,
    element: &yrs::XmlElementRef,
) -> Option<Vec<(String, Any)>> {
    let mut attrs = element
        .attributes(txn)
        .filter(|(name, _)| *name != "id")
        .map(|(name, value)| match value {
            Out::Any(value) => Some((name.to_owned(), value)),
            _ => None,
        })
        .collect::<Option<Vec<_>>>()?;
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
