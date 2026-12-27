//! The note record the `notes` commands print: `readNote` of `apps/cli/src/app-core/notes.ts:116-135`
//! over the vault's row and the note's file, with `wordCount` and `snippet` of
//! `packages/app-core/src/markdown.ts:145-176`.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use memry_core::domain::note_list::ListedNote;
use memry_core::domain::note_stats::{FiledNoteTagRow, header_tags};
use memry_core::markdown::frontmatter::{
    YamlMap, YamlValue, gray_matter_data, is_js_whitespace, iso_string, js_trim, number_to_string,
    parse_markdown_note, split_frontmatter_block,
};
use memry_desktop::notes::frontmatter::{to_json, user_properties};
use memry_desktop::shell::file_open::OpenError;
use memry_desktop::vault::note_file::{MAX_NOTE_BYTES, NoteFileError, read_note_lossy};
use regex::Regex;
use serde_json::{Map, Value, json};

use crate::CliError;
use crate::folders::node_error;

/// Maximum threads for parallel disk reads across `tags`, `journal`, `folder-view`, and
/// `note_links`.
const PARALLEL_READERS: usize = 8;

/// Runs `f` over `items` in parallel (up to [`PARALLEL_READERS`] threads), preserving order
/// and returning the first error in order.
pub(crate) fn read_parallel<T: Sync, R: Send>(
    items: &[T],
    f: impl Fn(&T) -> Result<R, CliError> + Sync,
) -> Result<Vec<R>, CliError> {
    if items.len() <= 1 {
        return items.iter().map(&f).collect();
    }
    let readers = std::thread::available_parallelism()
        .map_or(1, |n| n.get().min(PARALLEL_READERS))
        .min(items.len());
    let chunk = items.len().div_ceil(readers).max(1);
    let f = &f;
    let parts: Vec<Result<Vec<R>, CliError>> = std::thread::scope(|scope| {
        let threads: Vec<_> = items
            .chunks(chunk)
            .map(|part| scope.spawn(move || part.iter().map(f).collect()))
            .collect();
        threads
            .into_iter()
            .map(|thread| {
                thread
                    .join()
                    .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
            })
            .collect()
    });
    let mut out = Vec::with_capacity(items.len());
    for part in parts {
        out.extend(part?);
    }
    Ok(out)
}

/// Reads only the frontmatter `tags` list of the note file at `path` using the same
/// [`header_tags`] parser that populates `index.db` `note_stats`, skipping body parsing,
/// `user_properties`, `word_count`, and the 12 `strip_markup` regexes.
pub fn frontmatter_tags(root: &Path, path: &str) -> Result<Vec<String>, CliError> {
    let raw = read_raw(root, path)?;
    let split = split_frontmatter_block(&raw);
    let Some(block) = split.block else {
        return Ok(Vec::new());
    };
    let parsed = gray_matter_data(block).map_err(|error| CliError(error.to_string()))?;
    Ok(match &parsed {
        YamlValue::Map(map) => header_tags(map),
        _ => Vec::new(),
    })
}

/// Reads only the frontmatter `tags` list using [`tags`] (exact `record()["tags"]` parity),
/// skipping body parsing, `user_properties`, `word_count`, and the 12 `strip_markup` regexes.
pub fn frontmatter_tags_exact(root: &Path, path: &str) -> Result<Vec<String>, CliError> {
    let raw = read_raw(root, path)?;
    let split = split_frontmatter_block(&raw);
    let Some(block) = split.block else {
        return Ok(Vec::new());
    };
    let parsed = gray_matter_data(block).map_err(|error| CliError(error.to_string()))?;
    Ok(match &parsed {
        YamlValue::Map(map) => tags(map),
        _ => Vec::new(),
    })
}

/// Reads only the frontmatter user properties (`record()["properties"]`), skipping body
/// `word_count` and the 12 `strip_markup` regexes.
pub fn frontmatter_properties(root: &Path, path: &str) -> Result<Map<String, Value>, CliError> {
    let raw = read_raw(root, path)?;
    let split = split_frontmatter_block(&raw);
    let Some(block) = split.block else {
        return Ok(Map::new());
    };
    let parsed = gray_matter_data(block).map_err(|error| CliError(error.to_string()))?;
    Ok(match &parsed {
        YamlValue::Map(map) => user_properties(map)
            .iter()
            .map(|(name, value)| (name.to_owned(), to_json(value)))
            .collect(),
        _ => Map::new(),
    })
}

/// Counts words in the note file's body after the frontmatter block (`record()["wordCount"]`),
/// skipping YAML parsing, `user_properties`, and all 12 `strip_markup` regexes.
pub fn file_word_count(root: &Path, path: &str) -> Result<usize, CliError> {
    let raw = read_raw(root, path)?;
    let split = split_frontmatter_block(&raw);
    Ok(word_count(split.body))
}

/// One item of `tags notes`: the fields `tags notes` prints, without computing unused
/// `properties` or `snippet` (the 12 `strip_markup` regexes). Uses [`header_tags`] so
/// `tags` matches both indexed `note_stats` and unindexed disk fallback.
pub fn tag_note_item(root: &Path, row: &FiledNoteTagRow) -> Result<Value, CliError> {
    let raw = read_raw(root, &row.path)?;
    let split = split_frontmatter_block(&raw);
    let note_tags = match split.block {
        Some(block) => {
            match gray_matter_data(block).map_err(|error| CliError(error.to_string()))? {
                YamlValue::Map(map) => header_tags(&map),
                _ => Vec::new(),
            }
        }
        None => Vec::new(),
    };
    let date = |ms: Option<i64>| ms.map_or(Value::Null, |ms| Value::String(iso_string(ms)));
    Ok(json!({
        "id": row.id,
        "path": row.path,
        "title": row.title,
        "created": date(row.created_at),
        "modified": date(row.modified_at),
        "tags": note_tags,
        "wordCount": word_count(split.body),
        "isPinned": false,
        "pinnedAt": null,
        "emoji": row.emoji,
    }))
}

/// `readNote`: the body after the frontmatter, the `tags` list of the frontmatter, its user
/// properties, the row's dates as ISO text, and the body's word count and snippet.
pub fn record(root: &Path, row: &ListedNote) -> Result<Value, CliError> {
    let raw = read_raw(root, &row.path)?;
    let parsed = parse_markdown_note(&raw).map_err(|error| CliError(error.to_string()))?;
    let frontmatter = match &parsed.frontmatter {
        YamlValue::Map(map) => (**map).clone(),
        _ => YamlMap::new(),
    };
    let properties: Map<String, Value> = user_properties(&frontmatter)
        .iter()
        .map(|(name, value)| (name.to_owned(), to_json(value)))
        .collect();
    let date = |ms: Option<i64>| ms.map_or(Value::Null, |ms| Value::String(iso_string(ms)));
    let content = parsed.content;
    Ok(json!({
        "id": row.id,
        "path": row.path,
        "title": row.title,
        "content": content,
        "tags": tags(&frontmatter),
        "properties": properties,
        "emoji": row.emoji,
        "localOnly": row.local_only,
        "createdAt": date(row.created_at),
        "modifiedAt": date(row.modified_at),
        "journalDate": row.journal_date,
        "wordCount": word_count(&content),
        "snippet": snippet(&content),
    }))
}

/// Why a note file linked out of the vault is not read, and what the user can do.
pub const OUTSIDE_VAULT: &str = "note file resolves outside the vault, which MemryNote does not open; move the file into the vault to use it";

/// The text of the note file at `rel`, read as the app reads one ([`read_note_lossy`]): inside the
/// vault only, each invalid UTF-8 sequence one U+FFFD as Node decodes it, and a file over
/// `MAX_NOTE_BYTES` refused before it is read. A missing file keeps Node's `ENOENT` message; a
/// file the reader refuses (too large, a second hard link, a link out of the vault) says why and
/// what the user can do, in the command line's words, since the app's are about saving.
pub fn read_raw(root: &Path, rel: &str) -> Result<String, CliError> {
    let file = root.join(rel.split('/').collect::<PathBuf>());
    match read_note_lossy(root, rel) {
        Ok(Some(note)) => Ok(note.raw),
        Ok(None) => Err(node_error(&ErrorKind::NotFound.into(), "open", &file)),
        Err(NoteFileError::Io(error) | NoteFileError::Open(OpenError::Io(error))) => {
            Err(node_error(&error, "open", &file))
        }
        Err(error) => {
            let reason = match error {
                NoteFileError::TooLarge => format!(
                    "note file is larger than {MAX_NOTE_BYTES} bytes, which MemryNote does not open; split it into smaller notes to use it"
                ),
                NoteFileError::HardLinked => "note file has another hard link, which MemryNote does not open; copy it to a new file to use it".to_owned(),
                NoteFileError::Open(OpenError::Outside) => OUTSIDE_VAULT.to_owned(),
                error => error.to_string(),
            };
            Err(CliError(format!("{reason}, open '{}'", file.display())))
        }
    }
}

/// `tagsFromFrontmatter`: a `tags` list only, each `String(tag).trim()`, empty ones and
/// case-insensitive repeats dropped, the first casing kept.
pub fn tags(frontmatter: &YamlMap) -> Vec<String> {
    let Some(YamlValue::Seq(items)) = frontmatter.get("tags") else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for item in items.iter() {
        let text = match item {
            YamlValue::String(text) => text.clone(),
            YamlValue::Number(x) => number_to_string(*x),
            YamlValue::Bool(flag) => flag.to_string(),
            YamlValue::Null => "null".to_owned(),
            other => match to_json(other) {
                Value::String(text) => text,
                value => value.to_string(),
            },
        };
        let trimmed = js_trim(&text);
        if !trimmed.is_empty() && seen.insert(trimmed.to_lowercase()) {
            out.push(trimmed.to_owned());
        }
    }
    out
}

/// `wordCount`: the runs of non-white-space in the body.
fn word_count(content: &str) -> usize {
    content
        .split(is_js_whitespace)
        .filter(|word| !word.is_empty())
        .count()
}

/// JavaScript's `\s`, which Rust's differs from (U+FEFF in, U+0085 out).
const WS: &str = r"[\t\n\x0B\x0C\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}]";

pub(crate) fn regex(pattern: &str) -> Regex {
    Regex::new(&pattern.replace(r"\s", WS)).expect("valid regex")
}

static COMMENT: LazyLock<Regex> = LazyLock::new(|| regex(r"(?s)<!--.*?-->"));
static WIKI_LINK_RUN: LazyLock<Regex> =
    LazyLock::new(|| regex(r"\[\[([^\]|]+)(?:\|([^\]]+))?\]\]"));
static FENCE: LazyLock<Regex> = LazyLock::new(|| regex(r"(?s)```.*?```"));
static INLINE_CODE: LazyLock<Regex> = LazyLock::new(|| regex(r"`([^`]+)`"));
static IMAGE: LazyLock<Regex> = LazyLock::new(|| regex(r"!\[([^\]]*)\]\([^)]+\)"));
static LINK: LazyLock<Regex> = LazyLock::new(|| regex(r"\[([^\]]+)\]\([^)]+\)"));
static HEADING: LazyLock<Regex> = LazyLock::new(|| regex(r"(?m)^#{1,6}\s+"));
static QUOTE: LazyLock<Regex> = LazyLock::new(|| regex(r"(?m)^>\s?"));
static BULLET: LazyLock<Regex> = LazyLock::new(|| regex(r"(?m)^\s*[-*+]\s+"));
static ORDERED: LazyLock<Regex> = LazyLock::new(|| regex(r"(?m)^\s*[0-9]+\.\s+"));
static EMPHASIS: LazyLock<Regex> = LazyLock::new(|| regex(r"[*_~]{1,3}"));
static RUN: LazyLock<Regex> = LazyLock::new(|| regex(r"\s+"));

/// The longest `snippet`, in UTF-16 units (`slice(0, 180)`).
const SNIPPET_UNITS: usize = 180;

/// `snippet`: the body without markup, white space runs as one space, trimmed, its first 180
/// UTF-16 units. A cut through a surrogate pair drops the pair.
fn snippet(content: &str) -> String {
    let stripped = strip_markup(content);
    let flat = RUN.replace_all(&stripped, " ");
    let mut units = 0;
    js_trim(&flat)
        .chars()
        .take_while(|ch| {
            units += ch.len_utf16();
            units <= SNIPPET_UNITS
        })
        .collect()
}

/// `stripMarkup`.
fn strip_markup(markdown: &str) -> String {
    // One pass can form a new comment from the text either side of a removed one.
    let mut text = markdown.to_owned();
    loop {
        let next = COMMENT.replace_all(&text, "").into_owned();
        if next == text {
            break;
        }
        text = next;
    }
    let text = WIKI_LINK_RUN.replace_all(&text, |found: &regex::Captures<'_>| {
        wiki_link_label(&found[1], found.get(2).map(|alias| alias.as_str()))
    });
    let text = FENCE.replace_all(&text, |found: &regex::Captures<'_>| {
        found[0].replace("```", "")
    });
    let text = INLINE_CODE.replace_all(&text, "$1");
    let text = IMAGE.replace_all(&text, "$1");
    let text = LINK.replace_all(&text, "$1");
    let text = HEADING.replace_all(&text, "");
    let text = QUOTE.replace_all(&text, "");
    let text = BULLET.replace_all(&text, "");
    let text = ORDERED.replace_all(&text, "");
    EMPHASIS.replace_all(&text, "").into_owned()
}

/// `wikiLinkLabel` (`packages/shared/src/wiki-target.ts:114-122`): the alias when it has text,
/// else the note half, else the heading half.
pub(crate) fn wiki_link_label(target: &str, alias: Option<&str>) -> String {
    let chosen = alias.map(js_trim).unwrap_or("");
    if !chosen.is_empty() {
        return chosen.to_owned();
    }
    let raw = js_trim(target);
    let Some(hash) = raw.find('#') else {
        return raw.to_owned();
    };
    let note = js_trim(&raw[..hash]);
    if !note.is_empty() {
        return note.to_owned();
    }
    js_trim(raw[hash + 1..].rsplit('#').next().unwrap_or("")).to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    /// The expected values are the TypeScript `snippet` and `wordCount` run on the same input.
    fn word_count_and_snippet_read_the_body_as_the_typescript_does() {
        assert_eq!(word_count("  one\ttwo\u{feff}three \n"), 3);
        assert_eq!(word_count(""), 0);
        let body = "# Title\n\n- **bold** item\n1. [link](http://x) and ![alt](i.png)\n> [[Note|alias]] [[Other#Head]] [[#Only]]\n```\ncode\n```\n<!-- a <!-- b --> -->`tick`";
        assert_eq!(
            snippet(body),
            "Title bold item link and alt alias Other Only code -->tick"
        );
        let long = "é".repeat(200);
        assert_eq!(snippet(&long).chars().count(), 180);
        assert_eq!(snippet(&"😀".repeat(100)).chars().count(), 90);
    }
}
