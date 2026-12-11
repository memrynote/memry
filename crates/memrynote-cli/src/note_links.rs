//! `notes links` and `notes unlinked-mentions` (`getLinks`, `apps/cli/src/app-core/notes.ts:497-518`;
//! `unlinkedMentions`, `note-tools.ts:286-320`), read from the notes' files as the TypeScript read
//! them. The app's own readers (`memry_desktop::notes::links`, `notes::mentions`) answer from the
//! link index its note index fills, which the command line never runs: right after a command line
//! write they would miss every link. A link names the note the app resolves it to
//! ([`memry_core::api::search::Search::resolve_link_titles`]), and a mention is the app's match
//! (`mention_mask::find_unlinked_mentions`).

use std::collections::HashMap;
use std::io::Write;
use std::sync::LazyLock;

use memry_core::domain::link_reads::LinkTarget;
use memry_core::domain::note_list::{ListedNote, NoteListQuery, NoteSort};
use memry_core::domain::notes::names::normalize_aliases;
use memry_core::domain::task_filter::locale_compare;
use memry_core::markdown::frontmatter::{YamlValue, is_js_whitespace, parse_markdown_note};
use memry_core::markdown::shared::mention_mask::find_unlinked_mentions;
use memry_desktop::notes::frontmatter::aliases;
use regex::Regex;
use serde_json::{Value, json};

use crate::CliError;
use crate::context::VaultContext;
use crate::note_record::read_raw;
use crate::note_tools::{existing, search};

/// `[[Title]]`, `[[Title|text]]` and `[[Title#Heading]]`: the title half (`wikilinks`).
static WIKI_LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]").expect("valid regex"));

/// The text on either side of a mention in its snippet, in UTF-16 units.
const SNIPPET_RADIUS: usize = 60;

/// A note or journal day with its body.
struct Loaded {
    note: ListedNote,
    content: String,
    links: Vec<String>,
}

/// `getLinks`: the links the note makes, each with the note it names, and the other notes and
/// days that link to it.
pub fn links(vault: &VaultContext, id_or_path: &str) -> Result<Value, CliError> {
    let note = existing(vault, id_or_path)?;
    let all = load_all(vault)?;
    let content = body(vault, &note)?;
    let outgoing = wiki_links(&content);
    let targets = resolve(vault, &all, &outgoing)?;
    let outgoing: Vec<Value> = outgoing
        .iter()
        .map(|title| {
            let target = targets.get(title).and_then(Option::as_ref);
            json!({
                "title": title,
                "noteId": target.map(|target| &target.id),
                "path": target.and_then(|target| target.path.as_ref()),
            })
        })
        .collect();
    let backlinks: Vec<Value> = all
        .iter()
        .filter(|source| source.note.id != note.id && links_to(&targets, source, &note.id))
        .map(|source| {
            json!({ "id": source.note.id, "title": source.note.title, "path": source.note.path })
        })
        .collect();
    Ok(json!({ "outgoing": outgoing, "backlinks": backlinks }))
}

/// `unlinkedMentions`: the other notes and days whose body spells the note's title or one of its
/// aliases without linking to it, by title (`localeCompare`), each with a snippet per mention.
pub fn unlinked_mentions(vault: &VaultContext, id_or_path: &str) -> Result<Value, CliError> {
    let target = existing(vault, id_or_path)?;
    let all = load_all(vault)?;
    let mut names = vec![target.title.clone()];
    if let Ok(raw) = read_raw(&vault.root, &target.path)
        && let Ok(parsed) = parse_markdown_note(&raw)
        && let YamlValue::Map(map) = &parsed.frontmatter
    {
        names.extend(normalize_aliases(&target.title, &aliases(map)));
    }
    let titles: Vec<String> = all.iter().flat_map(|loaded| loaded.links.clone()).collect();
    let targets = resolve(vault, &all, &titles)?;
    let mut out: Vec<(String, Value)> = Vec::new();
    for source in &all {
        if source.note.id == target.id || links_to(&targets, source, &target.id) {
            continue;
        }
        let mentions = find_unlinked_mentions(&source.content, &names);
        if mentions.is_empty() {
            continue;
        }
        let contexts: Vec<Value> = mentions
            .iter()
            .map(|mention| snippet_around(&source.content, mention.start, mention.end))
            .collect();
        out.push((
            source.note.title.clone(),
            json!({
                "sourceId": source.note.id,
                "sourcePath": source.note.path,
                "sourceTitle": source.note.title,
                "contexts": contexts,
            }),
        ));
    }
    out.sort_by(|(a, _), (b, _)| locale_compare(a, b));
    Ok(Value::Array(
        out.into_iter().map(|(_, value)| value).collect(),
    ))
}

/// The markdown notes, newest first, then the journal days with a file, with their bodies, as
/// `loadAll` reads them: a file that cannot be read (gone, or too large for the app to open as a
/// note) takes no part.
fn load_all(vault: &VaultContext) -> Result<Vec<Loaded>, CliError> {
    let page = vault
        .vault
        .note_files()
        .list_notes(NoteListQuery {
            sort: NoteSort::Modified,
            limit: u32::MAX,
            include_journals: true,
            ..NoteListQuery::default()
        })
        .map_err(|error| CliError(error.to_string()))?;
    let (notes, days): (Vec<_>, Vec<_>) = page
        .notes
        .into_iter()
        .partition(|note| note.journal_date.is_none());
    let mut loaded = Vec::new();
    for note in notes.into_iter().chain(days) {
        if note.file_type != "markdown" {
            continue;
        }
        let content = match body(vault, &note) {
            Ok(content) => content,
            Err(CliError(reason)) => {
                // Straight to the process's stderr, as `warn_config` warns: the output stays as
                // the TypeScript's, which skipped such a file without a word.
                let _ = writeln!(
                    std::io::stderr().lock(),
                    "Warning: {} was not read ({reason}); it takes no part.",
                    note.path
                );
                continue;
            }
        };
        let links = wiki_links(&content);
        loaded.push(Loaded {
            note,
            content,
            links,
        });
    }
    Ok(loaded)
}

fn body(vault: &VaultContext, note: &ListedNote) -> Result<String, CliError> {
    let raw = read_raw(&vault.root, &note.path)?;
    Ok(parse_markdown_note(&raw)
        .map_err(|error| CliError(error.to_string()))?
        .content)
}

/// `wikilinks`: the title half of each wiki link, trimmed, in order, repeats kept.
fn wiki_links(content: &str) -> Vec<String> {
    WIKI_LINK
        .captures_iter(content)
        .map(|found| found[1].trim_matches(is_js_whitespace).to_owned())
        .filter(|title| !title.is_empty())
        .collect()
}

/// What each of `titles`, and every link of `all`, names, in one lookup.
fn resolve(
    vault: &VaultContext,
    all: &[Loaded],
    titles: &[String],
) -> Result<HashMap<String, Option<LinkTarget>>, CliError> {
    let mut distinct: Vec<String> = titles
        .iter()
        .chain(all.iter().flat_map(|loaded| &loaded.links))
        .cloned()
        .collect();
    distinct.sort();
    distinct.dedup();
    let found = search(vault)?
        .resolve_link_titles(distinct.clone())
        .map_err(|error| CliError(error.to_string()))?;
    Ok(distinct.into_iter().zip(found).collect())
}

fn links_to(targets: &HashMap<String, Option<LinkTarget>>, source: &Loaded, id: &str) -> bool {
    source.links.iter().any(|title| {
        targets
            .get(title)
            .and_then(Option::as_ref)
            .is_some_and(|target| target.id == id)
    })
}

/// `snippetAround`: the mention at bytes `start..end` with up to [`SNIPPET_RADIUS`] UTF-16 units
/// either side, `…` where the body goes on, white space as spaces; the offsets are UTF-16 units.
fn snippet_around(body: &str, start: usize, end: usize) -> Value {
    let units: Vec<u16> = body.encode_utf16().collect();
    let start = body[..start].encode_utf16().count();
    let end = body[..end].encode_utf16().count();
    let from = start.saturating_sub(SNIPPET_RADIUS);
    let to = (end + SNIPPET_RADIUS).min(units.len());
    let lead = if from > 0 { "…" } else { "" };
    let tail = if to < units.len() { "…" } else { "" };
    let raw: String = String::from_utf16_lossy(&units[from..to])
        .chars()
        .map(|ch| if is_js_whitespace(ch) { ' ' } else { ch })
        .collect();
    let lead_units = lead.encode_utf16().count();
    json!({
        "snippet": format!("{lead}{raw}{tail}"),
        "linkStart": lead_units + start - from,
        "linkEnd": lead_units + end - from,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_snippet_counts_utf16_units_and_marks_the_cut_ends() {
        let body = format!("{}😀 Beta\there{}", "x".repeat(70), "y".repeat(70));
        let start = body.find("Beta").unwrap();
        let context = snippet_around(&body, start, start + 4);
        let snippet = context["snippet"].as_str().unwrap();
        assert!(snippet.starts_with('…') && snippet.ends_with('…'));
        assert!(snippet.contains("😀 Beta here"));
        let units: Vec<u16> = snippet.encode_utf16().collect();
        let (from, to) = (
            context["linkStart"].as_u64().unwrap() as usize,
            context["linkEnd"].as_u64().unwrap() as usize,
        );
        assert_eq!(String::from_utf16(&units[from..to]).unwrap(), "Beta");
    }

    #[test]
    fn wiki_links_keep_the_title_half() {
        assert_eq!(
            wiki_links("[[ A ]] [[B|b]] [[C#h]] [[#only]] [[]]"),
            ["A", "B", "C"]
        );
    }
}
