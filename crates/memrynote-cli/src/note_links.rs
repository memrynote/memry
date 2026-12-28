//! `notes links` and `notes unlinked-mentions` (`getLinks`, `apps/cli/src/app-core/notes.ts:497-518`;
//! `unlinkedMentions`, `note-tools.ts:285-318`).
//!
//! Freshly indexed notes are answered from `index.db` (`note_links` and `fts_notes` via
//! [`memry_core::api::search::Search::cli_link_scan`]) without opening their `.md` files, while
//! stale or unindexed files (including files just written by the command line) are read from disk
//! in parallel so recent edits are reflected immediately with identical output shape and ordering.

use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::sync::LazyLock;

use memry_core::domain::link_reads::LinkTarget;
use memry_core::domain::note_stats::MarkdownSource;
use memry_core::domain::task_filter::locale_compare;
use memry_core::domain::unlinked_mentions::MIN_MENTION_NAME_LENGTH;
use memry_core::markdown::frontmatter::{is_js_whitespace, js_trim, parse_markdown_note};
use memry_core::markdown::shared::mention_mask::find_unlinked_mentions;
use regex::Regex;
use serde_json::{Value, json};

use crate::CliError;
use crate::context::{VaultContext, storage_error};
use crate::note_record::{read_parallel, read_raw};
use crate::note_tools::{existing, search};

/// `[[Title]]`, `[[Title|text]]` and `[[Title#Heading]]`: the title half (`wikilinks`).
static WIKI_LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]").expect("valid regex"));

/// The text on either side of a mention in its snippet, in UTF-16 units.
const SNIPPET_RADIUS: usize = 60;

/// One disk-read note or journal day with its body and extracted wiki-link titles.
struct DiskNote {
    index: usize,
    content: String,
    links: Vec<String>,
}

/// `getLinks`: the links the note makes, each with the note it names, and the other notes and
/// days that link to it.
pub fn links(vault: &VaultContext, id_or_path: &str) -> Result<Value, CliError> {
    let note = existing(vault, id_or_path)?;
    let content = body_at(vault, &note.path)?;
    let outgoing_titles = wiki_links(&content);
    let outgoing_targets = resolve_titles(vault, &outgoing_titles)?;
    let outgoing: Vec<Value> = outgoing_titles
        .iter()
        .map(|title| {
            let target = outgoing_targets.get(title).and_then(Option::as_ref);
            json!({
                "title": title,
                "noteId": target.map(|target| &target.id),
                "path": target.and_then(|target| target.path.as_ref()),
            })
        })
        .collect();

    let scan = search(vault)?
        .cli_link_scan(&note.id, None)
        .map_err(storage_error)?;
    let stale_indices: Vec<usize> = scan
        .sources
        .iter()
        .enumerate()
        .filter_map(|(idx, source)| {
            (source.id != note.id && !scan.fresh_ids.contains(&source.id)).then_some(idx)
        })
        .collect();
    let stale_loaded = load_disk_sources(vault, &scan.sources, &stale_indices);
    let stale_backlinks: HashSet<usize> = if stale_loaded.is_empty() {
        HashSet::new()
    } else {
        let stale_titles: Vec<String> = stale_loaded
            .iter()
            .flat_map(|loaded| loaded.links.iter().cloned())
            .collect();
        let targets = resolve_titles(vault, &stale_titles)?;
        stale_loaded
            .iter()
            .filter(|loaded| links_to(&targets, &loaded.links, &note.id))
            .map(|loaded| loaded.index)
            .collect()
    };

    let backlinks: Vec<Value> = scan
        .sources
        .iter()
        .enumerate()
        .filter(|(idx, source)| {
            source.id != note.id
                && if scan.fresh_ids.contains(&source.id) {
                    scan.indexed_backlink_ids.contains(&source.id)
                } else {
                    stale_backlinks.contains(idx)
                }
        })
        .map(|(_, source)| json!({ "id": source.id, "title": source.title, "path": source.path }))
        .collect();
    Ok(json!({ "outgoing": outgoing, "backlinks": backlinks }))
}

/// `unlinkedMentions`: the other notes and days whose body spells the note's title or one of its
/// aliases (as its record holds them, `Vault::mention_names`) without linking to it, by title
/// (`localeCompare`), each with a snippet per mention.
pub fn unlinked_mentions(vault: &VaultContext, id_or_path: &str) -> Result<Value, CliError> {
    let target = existing(vault, id_or_path)?;
    // The names `link-mention` counts mentions of, so an ordinal listed here names the same one.
    let names = vault
        .vault
        .mention_names(&target.id)
        .map_err(storage_error)?;
    let searchable: Vec<&str> = names
        .iter()
        .map(|name| js_trim(name))
        .filter(|name| name.chars().count() >= MIN_MENTION_NAME_LENGTH)
        .collect();
    if searchable.is_empty() {
        return Ok(Value::Array(Vec::new()));
    }
    let fts_query = safe_fts_mention_query(&searchable);
    let scan = search(vault)?
        .cli_link_scan(&target.id, fts_query.as_deref())
        .map_err(storage_error)?;

    let candidate_indices: Vec<usize> = scan
        .sources
        .iter()
        .enumerate()
        .filter_map(|(idx, source)| {
            if source.id == target.id {
                return None;
            }
            if scan.fresh_ids.contains(&source.id) {
                if scan.indexed_backlink_ids.contains(&source.id) {
                    return None;
                }
                if let Some(fts_hits) = &scan.fts_candidate_ids
                    && !fts_hits.contains(&source.id)
                {
                    return None;
                }
            }
            Some(idx)
        })
        .collect();
    if candidate_indices.is_empty() {
        return Ok(Value::Array(Vec::new()));
    }

    let loaded = load_disk_sources(vault, &scan.sources, &candidate_indices);
    let titles: Vec<String> = loaded
        .iter()
        .flat_map(|item| item.links.iter().cloned())
        .collect();
    let targets = resolve_titles(vault, &titles)?;
    let mut out: Vec<(String, Value)> = Vec::new();
    for item in &loaded {
        if links_to(&targets, &item.links, &target.id) {
            continue;
        }
        let mentions = find_unlinked_mentions(&item.content, &names);
        if mentions.is_empty() {
            continue;
        }
        let source = &scan.sources[item.index];
        let contexts: Vec<Value> = mentions
            .iter()
            .map(|mention| snippet_around(&item.content, mention.start, mention.end))
            .collect();
        out.push((
            source.title.clone(),
            json!({
                "sourceId": source.id,
                "sourcePath": source.path,
                "sourceTitle": source.title,
                "contexts": contexts,
            }),
        ));
    }
    out.sort_by(|(a, _), (b, _)| locale_compare(a, b));
    Ok(Value::Array(
        out.into_iter().map(|(_, value)| value).collect(),
    ))
}

/// Builds an FTS5 phrase OR query only when every searchable name is pure ASCII alphanumeric /
/// spaces, where FTS5's `porter unicode61` tokenizer folds `A-Z` <-> `a-z` identically to
/// `FoldedChar::of`. Any non-ASCII name (e.g. Greek `ς`/`σ`, Unicode 7–15 case pairs such as
/// Georgian Mtavruli / Adlam / Cherokee, or combining marks) or punctuation-bearing name returns
/// `None` so the caller falls back to scanning disk files in parallel.
///
/// Like core `unlinked_mentions::unlinked_mentions`, `fts_notes.content` indexes Desktop's
/// `visible_text` (excluding raw `<...>` HTML tag markup), while final offsets and snippets come
/// from exact `find_unlinked_mentions` over the candidate `.md` body on disk.
fn safe_fts_mention_query(searchable: &[&str]) -> Option<String> {
    let all_safe = searchable.iter().all(|name| {
        name.bytes().any(|b| b.is_ascii_alphanumeric())
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b' ')
    });
    if !all_safe {
        return None;
    }
    let phrases: Vec<String> = searchable
        .iter()
        .map(|name| format!("\"{name}\""))
        .collect();
    Some(format!("content : ({})", phrases.join(" OR ")))
}

/// Reads the specified markdown sources from disk in parallel, preserving source order and
/// printing the exact warning to stderr for any file that cannot be read.
fn load_disk_sources(
    vault: &VaultContext,
    sources: &[MarkdownSource],
    indices: &[usize],
) -> Vec<DiskNote> {
    if indices.is_empty() {
        return Vec::new();
    }
    let results = read_parallel(indices, |&idx| {
        let source = &sources[idx];
        match body_at(vault, &source.path) {
            Ok(content) => {
                let links = wiki_links(&content);
                Ok(Ok(DiskNote {
                    index: idx,
                    content,
                    links,
                }))
            }
            Err(CliError(reason)) => Ok(Err((source.path.as_str(), reason))),
        }
    })
    .expect("disk read closures wrap errors as Ok(Err(_))");

    let mut loaded = Vec::with_capacity(results.len());
    for outcome in results {
        match outcome {
            Ok(note) => loaded.push(note),
            Err((path, reason)) => {
                // Straight to the process's stderr, as `warn_config` warns: the output stays as
                // the TypeScript's, which skipped such a file without a word.
                let _ = writeln!(
                    std::io::stderr().lock(),
                    "Warning: {path} was not read ({reason}); it takes no part.",
                );
            }
        }
    }
    loaded
}

fn body_at(vault: &VaultContext, path: &str) -> Result<String, CliError> {
    let raw = read_raw(&vault.root, path)?;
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

/// What each distinct title in `titles` names, in one `data.db` lookup (without opening `index.db`).
fn resolve_titles(
    vault: &VaultContext,
    titles: &[String],
) -> Result<HashMap<String, Option<LinkTarget>>, CliError> {
    if titles.is_empty() {
        return Ok(HashMap::new());
    }
    let mut distinct: Vec<String> = titles.to_vec();
    distinct.sort();
    distinct.dedup();
    let found = vault
        .vault
        .resolve_link_titles(distinct.clone())
        .map_err(storage_error)?;
    Ok(distinct.into_iter().zip(found).collect())
}

fn links_to(targets: &HashMap<String, Option<LinkTarget>>, links: &[String], id: &str) -> bool {
    links.iter().any(|title| {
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

    #[test]
    fn safe_fts_mention_query_accepts_only_pure_ascii_alnum_and_spaces() {
        assert_eq!(
            safe_fts_mention_query(&["Alpha", "Budget Review 2025"]).as_deref(),
            Some("content : (\"Alpha\" OR \"Budget Review 2025\")")
        );
        assert!(safe_fts_mention_query(&["   "]).is_none());
        assert!(safe_fts_mention_query(&["---"]).is_none());
        assert!(safe_fts_mention_query(&["Alpha", "Quote \"Name\""]).is_none());
        assert!(safe_fts_mention_query(&["Alpha", "C++"]).is_none());
        assert!(safe_fts_mention_query(&["Alpha", "οδος"]).is_none());
        assert!(safe_fts_mention_query(&["Alpha", "ᲑᲐᲠ"]).is_none());
    }
}
