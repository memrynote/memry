//! [`rewrite_in_document`]: the inbound link repair of one source's document, for desktop's
//! source whose document is ahead of its file (an editor holding typing the write-back has not
//! written). Its file cannot take the rewrite without losing that typing, so the document takes
//! it in place: each `wikiLink` element's `target` is set, as iOS repairs every source
//! ([`super::rewrite_inbound`]), and a link a seed left as text (`[[Old]]` in a run, until an
//! editor promotes it) has only the characters that change replaced, with their marks, as the
//! file's rewrite reads the text ([`super::rewrite_text`]). The typing stays, a window holding
//! the note hears the change and keeps its blocks, and the write-back writes the file from the
//! document.

use rusqlite::Connection;
use yrs::types::text::YChange;
use yrs::{Any, Out, ReadTxn as _, Text as _, TransactionMut, XmlFragment as _, XmlOut};

use crate::api::errors::StorageError;
use crate::crdt::BODY_FRAGMENT;
use crate::crdt::errors::CrdtError;
use crate::domain::body_write;
use crate::domain::notes::journal_day::body_owner;
use crate::storage::nested_tx;

use super::{LinkNames, Rule, claimed, failed, rewrite_document, scan};

/// Re-points the links to `note_id`, named `from` and now `to`, in the document of `source_id`.
/// `true` when a link changed: the update is stored and queued. A locked source is refused
/// ([`CrdtError::Locked`]); one with no live note or day, or no such link, changes nothing, and
/// so does a new name with a `|`, `]` or `#`, which the file's rewrite may leave as spelling
/// another link ([`super::rewrite_text`]): the document then keeps every link, as the file does.
pub fn rewrite_in_document(
    conn: &Connection,
    source_id: &str,
    note_id: &str,
    (from, to): (&LinkNames, &LinkNames),
    device_id: &str,
    now_ms: i64,
) -> Result<bool, CrdtError> {
    let Some(rule) = Rule::of(note_id, from, to) else {
        return Ok(false);
    };
    if [&rule.to_title, &rule.to_stem]
        .iter()
        .any(|name| name.contains(['|', ']', '#']))
    {
        return Ok(false);
    }
    body_write::refuse_locked(conn, source_id)?;
    let Some(owner) = body_owner(conn, source_id)? else {
        return Ok(false);
    };
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let Some(update) = body_write::author_with(&tx, source_id, device_id, |document| {
        document.write(|txn| {
            rewrite_document(conn, txn, std::slice::from_ref(&rule))?;
            rewrite_runs(conn, txn, &rule)
        })?
    })?
    else {
        return Ok(false);
    };
    body_write::append_in(&tx, owner.item_type, source_id, &update, now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(true)
}

/// Re-points the links held as text in the body's runs, chunk by chunk: a link split by a
/// change of marks is not one the file's text holds either.
fn rewrite_runs(
    conn: &Connection,
    txn: &mut TransactionMut<'_>,
    rule: &Rule<'_>,
) -> Result<(), CrdtError> {
    let Some(fragment) = txn.get_xml_fragment(BODY_FRAGMENT) else {
        return Ok(());
    };
    let mut runs = Vec::new();
    let mut pending: Vec<XmlOut> = fragment.children(txn).collect();
    while let Some(node) = pending.pop() {
        match node {
            XmlOut::Element(element) if element.tag().as_ref() == "wikiLink" => {}
            XmlOut::Element(element) => pending.extend(element.children(txn)),
            XmlOut::Text(run) => runs.push(run),
            XmlOut::Fragment(_) => {}
        }
    }
    let other_claims =
        |title: &str| -> Result<bool, StorageError> { claimed(conn, title, rule.note_id) };
    for run in runs {
        let mut edits = Vec::new();
        let mut offset = 0usize;
        for chunk in run.diff(txn, YChange::identity) {
            let Out::Any(Any::String(text)) = &chunk.insert else {
                offset += 1;
                continue;
            };
            if let Some(next) = scan(text, rule, &other_claims, &mut 0)? {
                let (at, length, insert) = changed_span(text, &next);
                let attrs = chunk.attributes.map(|attrs| *attrs).unwrap_or_default();
                edits.push((offset + at, length, insert.to_owned(), attrs));
            }
            offset += text.len();
        }
        for (at, length, insert, attrs) in edits.into_iter().rev() {
            let at = u32::try_from(at).map_err(|_| too_long())?;
            let length = u32::try_from(length).map_err(|_| too_long())?;
            run.remove_range(txn, at, length);
            run.insert_with_attributes(txn, at, &insert, attrs);
        }
    }
    Ok(())
}

fn too_long() -> CrdtError {
    CrdtError::Storage {
        source: StorageError::Failed {
            what: "a text run longer than a document offset".to_owned(),
        },
    }
}

/// Where `old` and `new` differ: the byte offset and length in `old` and what replaces it, so an
/// edit typed beside a link is not deleted and written again.
fn changed_span<'a>(old: &str, new: &'a str) -> (usize, usize, &'a str) {
    let prefix = old
        .char_indices()
        .zip(new.chars())
        .find(|((_, a), b)| a != b)
        .map_or(old.len().min(new.len()), |((at, _), _)| at);
    let suffix = old[prefix..]
        .chars()
        .rev()
        .zip(new[prefix..].chars().rev())
        .take_while(|(a, b)| a == b)
        .map(|(a, _)| a.len_utf8())
        .sum::<usize>();
    (
        prefix,
        old.len() - prefix - suffix,
        &new[prefix..new.len() - suffix],
    )
}

#[cfg(test)]
mod tests {
    use super::changed_span;

    #[test]
    fn the_changed_span_is_the_target_alone() {
        assert_eq!(
            changed_span("See [[Plan]] now", "See [[Roadmap]] now"),
            (6, 4, "Roadmap")
        );
        assert_eq!(changed_span("[[Ab]]", "[[Abc]]"), (4, 0, "c"));
        assert_eq!(changed_span("[[été]]", "[[étés]]"), (7, 0, "s"));
    }
}
