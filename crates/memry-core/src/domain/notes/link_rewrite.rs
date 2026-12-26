//! Inbound `[[wiki link]]` repair when a note is renamed or moved, or a folder
//! above it is (#1711).
//!
//! A link names its note by title or by vault path, never by id, so a rename
//! disconnects every `[[Old Title]]` and a move every `[[Folder/Old]]`.
//! Desktop's `rewriteWikiLinksToNote` (`packages/shared/src/rewrite-wiki-links.ts`)
//! decides which links follow; [`rewrite_target`] is the same decision:
//!
//!   * a title-form link follows the title, and a path-form link the path;
//!   * a leading `/` and everything from the first `#` on are kept
//!     byte-for-byte, and the node's `alias` is never touched;
//!   * `[[Sprint #4]]` follows a renamed `Sprint #4` only when no other note
//!     is titled `Sprint`, because split resolution would have won;
//!   * `[[#Heading]]` names the note it sits in and is never rewritten.
//!
//! **Sources are found by scanning bodies, not `note_links`.** The index is a
//! cache in `index.db`, which a writer never opens and which lags any write
//! made since the last reindex. The update log in `data.db` is the authority,
//! so every live markdown note and journal is a candidate, and a byte search
//! of its log for the old title or path skips the ones that cannot hold a
//! matching link before any document is replayed: a link target is one
//! attribute string, stored whole in some update.
//!
//! **Only the `target` attribute is set**, on the existing `wikiLink` element,
//! through the same author-and-append path every body edit takes
//! ([`body_write`]), so the update is logged and queued for the other devices
//! and a concurrent edit to the same paragraph survives the merge.
//!
//! A locked source is left as it is. The rename already committed, so a
//! source that fails is reported on stderr and skipped: repairing nine links
//! of ten beats failing a rename.
//!
//! **Desktop rewrites the text of a source's file instead** (`rewrite_file`, the body through
//! [`rewrite_text`]), as `rewriteInboundWikiLinks` does: the vault file is the note there, and
//! its vault tier writes the file and feeds the document from it. The same [`rewrite_target`]
//! decides each link, so the two shells follow a rename alike. A desktop source whose document
//! is ahead of its file (typing not written yet) takes the rewrite in its document alone
//! ([`rewrite_in_document`]), which the write-back then writes to its file.
//!
//! Untrusted input: [`rewrite_text`] reads vault files. Its scan looks at each byte a bounded
//! number of times ([`text_steps`]), and the text grows by at most the new name per link.

use std::cell::Cell;

use rusqlite::{Connection, OptionalExtension as _, params};
use yrs::{ReadTxn as _, TransactionMut, Xml as _, XmlElementRef, XmlFragment as _, XmlOut};

use crate::api::errors::StorageError;
use crate::crdt::errors::CrdtError;
use crate::crdt::{BODY_FRAGMENT, update_log};
use crate::domain::{body_write, journal, wiki_target};
use crate::storage::nested_tx;

use super::failed;

#[cfg(feature = "markdown")]
mod document;
#[cfg(feature = "markdown")]
mod file;
#[cfg(feature = "markdown")]
pub use document::rewrite_in_document;
#[cfg(feature = "markdown")]
pub use file::{FileRewrite, rewrite_file};

/// What a link can name a note by.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkNames {
    pub title: String,
    /// `None` is the vault root.
    pub folder: Option<String>,
    /// Whether the note is a markdown file. Without [`Self::file_stem`] only a markdown note
    /// has a path stem a link spells: an attachment's extension is not projected, so its path
    /// form cannot be rebuilt from the folder and title.
    pub markdown: bool,
    /// Desktop's `noteLinkStem` of the note's file, which a path link spells where it is set:
    /// the path without `.md`, or a PDF's or an image's whole path (`Docs/spec.pdf`). `None`
    /// spells the folder and title.
    pub file_stem: Option<String>,
}

impl LinkNames {
    /// The names a live note has now, or `None` when there is no such note.
    pub(crate) fn of(conn: &Connection, note_id: &str) -> Result<Option<Self>, StorageError> {
        conn.query_row(
            "SELECT title, folder_path, file_type FROM notes \
             WHERE id = ?1 AND deleted_at IS NULL",
            params![note_id],
            |row| {
                Ok(Self {
                    title: row.get(0)?,
                    folder: row
                        .get::<_, Option<String>>(1)?
                        .filter(|folder| !folder.is_empty()),
                    markdown: row.get::<_, String>(2)? == "markdown",
                    file_stem: None,
                })
            },
        )
        .optional()
        .map_err(failed)
    }

    /// Desktop's `noteLinkStem`: the vault-relative path without `.md`, or
    /// empty when the note has no path form to follow.
    pub(crate) fn path_stem(&self) -> String {
        match (&self.folder, self.markdown, &self.file_stem) {
            (_, _, Some(stem)) => stem.clone(),
            (_, false, None) => String::new(),
            (Some(folder), true, None) => format!("{folder}/{}", self.title),
            (None, true, None) => self.title.clone(),
        }
    }
}

/// One note whose names changed.
#[derive(Debug, Clone)]
pub(crate) struct Renamed {
    pub note_id: String,
    pub from: LinkNames,
    pub to: LinkNames,
}

/// The names a link is compared against, once per pass.
struct Rule<'a> {
    note_id: &'a str,
    from_title: String,
    to_title: String,
    from_stem: String,
    to_stem: String,
    /// Whether the note is markdown, whose path link may spell its `.md`.
    markdown: bool,
}

impl<'a> Rule<'a> {
    /// The rule for one note, or `None` when neither its title nor its path changed.
    fn of(note_id: &'a str, from: &LinkNames, to: &LinkNames) -> Option<Self> {
        let rule = Rule {
            note_id,
            from_title: from.title.trim().to_owned(),
            to_title: to.title.clone(),
            from_stem: from.path_stem(),
            to_stem: to.path_stem(),
            markdown: from.markdown,
        };
        (rule.title_changed() || rule.stem_changed()).then_some(rule)
    }

    fn title_changed(&self) -> bool {
        !self.from_title.is_empty() && self.from_title != self.to_title
    }

    fn stem_changed(&self) -> bool {
        !self.from_stem.is_empty() && self.from_stem != self.to_stem
    }
}

/// Re-points every inbound link to the `renamed` notes at their new names.
/// Never fails: see the module comment.
pub(crate) fn rewrite_inbound(
    conn: &Connection,
    renamed: &[Renamed],
    device_id: &str,
    now_ms: i64,
) {
    let rules: Vec<Rule<'_>> = renamed
        .iter()
        .filter_map(|note| Rule::of(&note.note_id, &note.from, &note.to))
        .collect();
    if rules.is_empty() {
        return;
    }
    let needles: Vec<String> = rules
        .iter()
        .flat_map(|rule| {
            [
                rule.title_changed().then(|| rule.from_title.to_lowercase()),
                rule.stem_changed().then(|| rule.from_stem.to_lowercase()),
            ]
        })
        .flatten()
        .collect();

    let sources = match sources(conn) {
        Ok(sources) => sources,
        Err(error) => {
            eprintln!("memry-core: inbound wiki-link rewrite skipped, sources unreadable: {error}");
            return;
        }
    };
    for (id, item_type) in sources {
        if let Err(error) =
            rewrite_source(conn, &id, item_type, &rules, &needles, device_id, now_ms)
        {
            eprintln!(
                "memry-core: inbound wiki-link rewrite skipped {item_type}/{id} after a rename or move: {error}"
            );
        }
    }
}

/// Every live body a link can sit in: markdown notes and journal days.
fn sources(conn: &Connection) -> Result<Vec<(String, &'static str)>, StorageError> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT id, 0 FROM notes WHERE deleted_at IS NULL AND file_type = 'markdown' \
                 AND {} \
                 UNION ALL SELECT id, 1 FROM journal_entries WHERE deleted_at IS NULL \
                 ORDER BY 1",
            journal::not_a_journal_day("id")
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            let kind = if row.get::<_, i64>(1)? == 0 {
                super::ITEM_TYPE
            } else {
                journal::ITEM_TYPE
            };
            Ok((row.get::<_, String>(0)?, kind))
        })
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

fn rewrite_source(
    conn: &Connection,
    id: &str,
    item_type: &str,
    rules: &[Rule<'_>],
    needles: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<(), CrdtError> {
    // A locked source keeps its links, as Electron's `landSourceRewrite` leaves it.
    if body_write::is_locked(conn, id)? {
        return Ok(());
    }
    let plan = update_log::load_plan(conn, id)?;
    let may_link = plan.blobs().iter().any(|blob| {
        let text = String::from_utf8_lossy(blob).to_lowercase();
        needles.iter().any(|needle| text.contains(needle.as_str()))
    });
    if !may_link {
        return Ok(());
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let Some(update) = body_write::author_with(&tx, id, device_id, |document| {
        document.write(|txn| rewrite_document(conn, txn, rules))?
    })?
    else {
        return Ok(());
    };
    body_write::append_in(&tx, item_type, id, &update, now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(())
}

/// Sets `target` on every `wikiLink` element a rule re-points.
fn rewrite_document(
    conn: &Connection,
    txn: &mut TransactionMut<'_>,
    rules: &[Rule<'_>],
) -> Result<(), CrdtError> {
    let Some(fragment) = txn.get_xml_fragment(BODY_FRAGMENT) else {
        return Ok(());
    };
    let mut links = Vec::new();
    for child in fragment.children(txn) {
        if let XmlOut::Element(element) = child {
            collect_links(txn, &element, &mut links);
        }
    }
    for (element, target) in links {
        let next = rules
            .iter()
            .map(|rule| rewrite_target(&target, rule, |title| claimed(conn, title, rule.note_id)))
            .find_map(Result::transpose)
            .transpose()?;
        if let Some(next) = next {
            element.insert_attribute(txn, "target", next);
        }
    }
    Ok(())
}

fn collect_links(
    txn: &TransactionMut<'_>,
    element: &XmlElementRef,
    out: &mut Vec<(XmlElementRef, String)>,
) {
    if element.tag().as_ref() == "wikiLink" {
        if let Some(target) = element.get_attribute(txn, "target") {
            out.push((element.clone(), target.to_string(txn)));
        }
        return;
    }
    for child in element.children(txn) {
        if let XmlOut::Element(inner) = child {
            collect_links(txn, &inner, out);
        }
    }
}

thread_local! {
    static TEXT_STEPS: Cell<usize> = const { Cell::new(0) };
}

/// Bytes [`rewrite_text`] has looked at on this thread, for the complexity tests.
#[doc(hidden)]
pub fn text_steps() -> usize {
    TEXT_STEPS.with(Cell::get)
}

fn text_step(n: usize) {
    TEXT_STEPS.with(|steps| steps.set(steps.get() + n));
}

/// `text`, a whole vault file, with every `[[target]]` and `[[target|alias]]` that names the
/// note once called `from` re-pointed at `to` (desktop `rewriteWikiLinksToNote`), or `None`
/// when no link changed. The alias, a leading `/` and the heading half are kept, and the rest
/// of the text byte for byte. `other_claims` answers whether a title names a note other than
/// `note_id` now (the `[[Sprint #4]]` rule).
///
/// A link is the reference's `\[\[([^\]|]+)(\|[^\]]+)?\]\]`, flag `g`: leftmost first, links do
/// not overlap, and a failed one moves on. A failed candidate rules out every candidate that
/// starts before the bracket it stopped at, so the scan resumes there.
///
/// A link the new name would turn into another link is left as it was (see [`spells_another`]).
/// An embed `![[target]]` is the link `[[target]]` after a `!`, as the reference's regex reads
/// it, so it follows as the link does (#6105).
pub fn rewrite_text(
    text: &str,
    note_id: &str,
    from: &LinkNames,
    to: &LinkNames,
    other_claims: impl Fn(&str) -> Result<bool, StorageError>,
) -> Result<Option<String>, StorageError> {
    let Some(rule) = Rule::of(note_id, from, to) else {
        return Ok(None);
    };
    scan(text, &rule, &other_claims, &mut 0)
}

/// [`rewrite_text`] under `rule`, counting into `skipped` the links [`spells_another`] keeps.
fn scan(
    text: &str,
    rule: &Rule<'_>,
    other_claims: &impl Fn(&str) -> Result<bool, StorageError>,
    skipped: &mut usize,
) -> Result<Option<String>, StorageError> {
    let bytes = text.as_bytes();
    // The first byte at or after `from` that is one of `stops`, or the length.
    let scan = |from: usize, stops: &[u8]| {
        let at = bytes[from..]
            .iter()
            .position(|b| stops.contains(b))
            .map_or(bytes.len(), |i| from + i);
        text_step(at - from + 1);
        at
    };
    let mut out = String::new();
    let mut copied = 0;
    let mut at = 0;
    while let Some(found) = text[at..].find("[[") {
        text_step(found + 2);
        let open = at + found;
        let start = open + 2;
        let end_target = scan(start, b"]|");
        if end_target == bytes.len() {
            break;
        }
        if end_target == start {
            at = open + 1;
            continue;
        }
        let (close, alias) = if bytes[end_target] == b']' {
            (end_target, "")
        } else {
            let close = scan(end_target + 1, b"]");
            if close == bytes.len() {
                break;
            }
            if close == end_target + 1 {
                at = close;
                continue;
            }
            (close, &text[end_target..close])
        };
        if bytes.get(close + 1) != Some(&b']') {
            at = close;
            continue;
        }
        at = close + 2;
        let target = &text[start..end_target];
        if let Some(next) = rewrite_target(target, rule, other_claims)? {
            if spells_another(target, rule, other_claims)? {
                *skipped += 1;
                continue;
            }
            out.push_str(&text[copied..open]);
            out.push_str("[[");
            out.push_str(&next);
            out.push_str(alias);
            out.push_str("]]");
            copied = at;
        }
    }
    if copied == 0 {
        return Ok(None);
    }
    out.push_str(&text[copied..]);
    Ok(Some(out))
}

/// Whether the name `target` is re-pointed at would spell another link: a `|` or a `]` ends the
/// target early, and a `#` starts a heading, so the link names what comes before it: a path, a
/// title another note holds (the `[[Sprint #4]]` rule), or, beside a heading, never the note.
fn spells_another(
    target: &str,
    rule: &Rule<'_>,
    other_claims: &impl Fn(&str) -> Result<bool, StorageError>,
) -> Result<bool, StorageError> {
    let path = wiki_target::path_stem(wiki_target::split(target.trim()).0).is_some();
    let name = if path { &rule.to_stem } else { &rule.to_title };
    if name.contains(['|', ']']) {
        return Ok(true);
    }
    match name.split_once('#') {
        None => Ok(false),
        Some(_) if path => Ok(true),
        Some((head, _)) => Ok(target.contains('#') || other_claims(head.trim())?),
    }
}

/// Whether `title` now names something other than `renamed`.
fn claimed(conn: &Connection, title: &str, renamed: &str) -> Result<bool, StorageError> {
    Ok(wiki_target::resolve(conn, title)?.is_some_and(|found| found.id != renamed))
}

/// The target `target` becomes under `rule`, or `None` when it does not name
/// the renamed note. `other_claims` answers desktop's
/// `otherNoteWithTitleExists`.
fn rewrite_target(
    target: &str,
    rule: &Rule<'_>,
    other_claims: impl Fn(&str) -> Result<bool, StorageError>,
) -> Result<Option<String>, StorageError> {
    let raw = target.trim();
    let (note, heading) = wiki_target::split(raw);
    if note.is_empty() {
        return Ok(None);
    }
    let suffix = raw.find('#').map_or("", |at| &raw[at..]);

    if let Some(stem) = wiki_target::path_stem(note) {
        if !rule.stem_changed() {
            return Ok(None);
        }
        let lead = if note.starts_with('/') { "/" } else { "" };
        // Desktop compares the stem whole, so `[[Folder/Note.md]]` goes stale
        // there. It resolves to the same note here, so it follows, `.md` kept.
        // `[[Docs/spec.pdf.md]]` names a note, not the PDF `Docs/spec.pdf`.
        let md_at = stem.len().checked_sub(3).filter(|&at| {
            rule.markdown && stem.is_char_boundary(at) && stem[at..].eq_ignore_ascii_case(".md")
        });
        let (bare, ext) = match md_at {
            Some(at) if !same(stem, &rule.from_stem) => stem.split_at(at),
            _ => (stem, ""),
        };
        return Ok(
            same(bare, &rule.from_stem).then(|| format!("{lead}{}{ext}{suffix}", rule.to_stem))
        );
    }

    if !rule.title_changed() {
        return Ok(None);
    }
    if heading.is_some() {
        if same(note, &rule.from_title) {
            return Ok(Some(format!("{}{suffix}", rule.to_title)));
        }
        if same(raw, &rule.from_title) && !other_claims(note)? {
            return Ok(Some(rule.to_title.clone()));
        }
        return Ok(None);
    }
    Ok(same(raw, &rule.from_title).then(|| rule.to_title.clone()))
}

fn same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(from: (&str, Option<&str>), to: (&str, Option<&str>)) -> Rule<'static> {
        let names = |(title, folder): (&str, Option<&str>)| LinkNames {
            title: title.to_owned(),
            folder: folder.map(str::to_owned),
            markdown: true,
            file_stem: None,
        };
        let (from, to) = (names(from), names(to));
        Rule {
            note_id: "renamed",
            from_title: from.title.clone(),
            to_title: to.title.clone(),
            from_stem: from.path_stem(),
            to_stem: to.path_stem(),
            markdown: true,
        }
    }

    fn rewrite(target: &str, rule: &Rule<'_>, claimed: bool) -> Option<String> {
        rewrite_target(target, rule, |_| Ok(claimed)).expect("no storage")
    }

    #[test]
    fn the_cases_desktop_pins() {
        let renamed = rule(("Old", Some("Work")), ("New", Some("Work")));
        assert_eq!(rewrite("old", &renamed, false).as_deref(), Some("New"));
        assert_eq!(
            rewrite("Old#H1#H2", &renamed, false).as_deref(),
            Some("New#H1#H2")
        );
        assert_eq!(rewrite("#Old", &renamed, false), None);
        assert_eq!(rewrite("Older", &renamed, false), None);
        assert_eq!(
            rewrite("/work/old#Goals", &renamed, false).as_deref(),
            Some("/Work/New#Goals")
        );
        assert_eq!(
            rewrite("Work/Old.MD", &renamed, false).as_deref(),
            Some("Work/New.MD")
        );
        assert_eq!(rewrite("Home/Old", &renamed, false), None);
    }

    #[test]
    fn a_hash_title_follows_only_when_split_resolution_would_miss() {
        let renamed = rule(("Sprint #4", None), ("Sprint #5", None));
        assert_eq!(
            rewrite("Sprint #4", &renamed, false).as_deref(),
            Some("Sprint #5")
        );
        assert_eq!(rewrite("Sprint #4", &renamed, true), None);
    }

    #[test]
    fn an_embed_follows_as_the_link_inside_it() {
        let names = |folder: &str| LinkNames {
            title: "img".to_owned(),
            folder: Some(folder.to_owned()),
            markdown: false,
            file_stem: Some(format!("{folder}/img.png")),
        };
        let text = "![[Assets/img.png|300]], ![[img.png]] and [[Assets/img.png]]\n";
        let moved = rewrite_text(text, "img", &names("Assets"), &names("Shelf"), |_| {
            Ok(false)
        });
        assert_eq!(
            moved.expect("no storage").as_deref(),
            Some("![[Shelf/img.png|300]], ![[img.png]] and [[Shelf/img.png]]\n")
        );
    }

    #[test]
    fn a_move_leaves_title_links_alone() {
        let moved = rule(("Plan", Some("Work")), ("Plan", Some("Archive")));
        assert_eq!(rewrite("Plan", &moved, false), None);
        assert_eq!(
            rewrite("Work/Plan", &moved, false).as_deref(),
            Some("Archive/Plan")
        );
    }
}
