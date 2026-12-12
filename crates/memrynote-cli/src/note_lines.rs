//! `notes read-lines` and `notes grep` (`readLines` and `grep` of
//! `apps/cli/src/app-core/note-tools.ts:472-532`): a vault file of any size, read a line at a time.
//! They make no domain decision, so they stay in the command line (#3552 audit K8). The file is
//! the note an id or path names, else the vault file at that path, opened as the app opens a vault
//! file ([`open_vault_file`]).

use std::fs::File;
use std::io::{BufRead, BufReader, Read};

use memry_desktop::shell::file_open::OpenError;
use memry_desktop::vault::paths::open_vault_file;
use serde_json::{Value, json};

use crate::CliError;
use crate::context::VaultContext;
use crate::folders::{node_error, normalize_path};

/// The longest line returned, in UTF-16 units, as the app's large-file viewer cuts it (64 KB).
const MAX_LINE_UNITS: usize = 64 * 1024;
const MAX_READ_LINES: f64 = 2000.0;
const MAX_SEARCH_HITS: usize = 2000;
const MAX_QUERY_UNITS: usize = 200;
/// The longest line read, in bytes: a longer one fails the command rather than fill memory.
const MAX_LINE_BYTES: usize = 32 * 1024 * 1024;

/// `readLines`: `count` lines from line `from` (0-based), each cut at [`MAX_LINE_UNITS`].
pub fn read_lines(
    vault: &VaultContext,
    id_or_path: &str,
    from: f64,
    count: f64,
) -> Result<Value, CliError> {
    if from.fract() != 0.0 || from < 0.0 {
        return Err("--from must be 0 or more".into());
    }
    if count.fract() != 0.0 || !(1.0..=MAX_READ_LINES).contains(&count) {
        return Err(format!("--count must be between 1 and {MAX_READ_LINES}").into());
    }
    let (from, count) = (from as usize, count as usize);
    let mut lines = Vec::new();
    let mut truncated = Vec::new();
    let mut file = Lines::new(open(vault, id_or_path, "read lines")?);
    for line in 0.. {
        if line >= from && lines.len() == count {
            break;
        }
        let Some(text) = file.next() else {
            break;
        };
        let text = text?;
        if line < from {
            continue;
        }
        match cut(&text) {
            Some(head) => {
                lines.push(head);
                truncated.push(line);
            }
            None => lines.push(text),
        }
    }
    // Whether a line follows the last one returned, without reading it.
    let end_of_file = file.at_end()?;
    Ok(json!({
        "startLine": from,
        "lines": lines,
        "truncated": truncated,
        "endOfFile": end_of_file,
    }))
}

/// `grep`: every literal, ASCII-case-insensitive, non-overlapping hit of `query`, as a line and
/// the hit's place on it, the first [`MAX_SEARCH_HITS`] listed.
pub fn grep(vault: &VaultContext, id_or_path: &str, query: &str) -> Result<Value, CliError> {
    if query.is_empty() || query.encode_utf16().count() > MAX_QUERY_UNITS {
        return Err(format!("Query must be 1 to {MAX_QUERY_UNITS} characters").into());
    }
    if query.contains(['\r', '\n']) {
        return Err("Query cannot span lines".into());
    }
    let needle = query.to_ascii_lowercase();
    let mut hits = Vec::new();
    let mut total = 0usize;
    for (line, text) in Lines::new(open(vault, id_or_path, "search file")?).enumerate() {
        let haystack = text?.to_ascii_lowercase();
        for (ordinal, _) in haystack.match_indices(&needle).enumerate() {
            total += 1;
            if hits.len() < MAX_SEARCH_HITS {
                hits.push(json!({ "line": line, "ordinal": ordinal }));
            }
        }
    }
    let limited = total > hits.len();
    Ok(json!({
        "status": "complete",
        "query": query,
        "hits": hits,
        "total": total,
        "limited": limited,
    }))
}

/// `resolveFile` then `assertFile`: the note an id or path names, else the vault file at the path
/// as given; `Note not found` when that is not a file.
fn open(vault: &VaultContext, id_or_path: &str, action: &str) -> Result<File, CliError> {
    let files = vault.vault.note_files();
    let fail = |error: memry_core::api::errors::StorageError| CliError(error.to_string());
    let normalized = normalize_path(id_or_path);
    let row = match files.entry_by_id(id_or_path).map_err(fail)? {
        Some(row) => Some(row),
        None => match files.entry_by_path(&normalized).map_err(fail)? {
            Some(row) => Some(row),
            None if !normalized.ends_with(".md") => files
                .entry_by_path(&format!("{normalized}.md"))
                .map_err(fail)?,
            None => None,
        },
    };
    let rel = row.map_or(normalized, |row| row.path);
    let not_found = || CliError(format!("Note not found: {id_or_path}"));
    if rel.is_empty() || rel == "." {
        return Err(outside(action, id_or_path));
    }
    let file = match open_vault_file(&vault.root, &rel) {
        Ok(Some(file)) => file,
        Ok(None) | Err(OpenError::NotRegular) => return Err(not_found()),
        Err(OpenError::Outside) => return Err(outside(action, id_or_path)),
        Err(OpenError::Io(error)) => {
            return Err(node_error(&error, "open", &vault.root.join(&rel)));
        }
        Err(error) => {
            return Err(CliError(format!(
                "Refusing to {action} \"{id_or_path}\": {error}"
            )));
        }
    };
    match file.metadata() {
        Ok(meta) if meta.is_file() => Ok(file),
        _ => Err(not_found()),
    }
}

fn outside(action: &str, requested: &str) -> CliError {
    CliError(format!(
        "Refusing to {action}: \"{requested}\" is the vault itself or outside it."
    ))
}

/// `iterateFileLines`: the file split on `\n` alone, a trailing `\r` dropped from each line, no
/// empty line after a final newline; invalid UTF-8 reads as U+FFFD, as Node decodes it. A line
/// over [`MAX_LINE_BYTES`] is an error.
struct Lines {
    reader: BufReader<File>,
    line: usize,
}

impl Lines {
    fn new(file: File) -> Self {
        Self {
            reader: BufReader::new(file),
            line: 0,
        }
    }

    /// Whether no line is left.
    fn at_end(&mut self) -> Result<bool, CliError> {
        let left = self.reader.fill_buf();
        Ok(left
            .map_err(|error| CliError(error.to_string()))?
            .is_empty())
    }
}

impl Iterator for Lines {
    type Item = Result<String, CliError>;

    fn next(&mut self) -> Option<Self::Item> {
        let mut bytes = Vec::new();
        let mut bounded = (&mut self.reader).take(MAX_LINE_BYTES as u64 + 1);
        let line = self.line;
        self.line += 1;
        match bounded.read_until(b'\n', &mut bytes) {
            Ok(0) => None,
            Ok(read) if read > MAX_LINE_BYTES && bytes.last() != Some(&b'\n') => {
                Some(Err(CliError(format!(
                    "Line {line} is longer than {MAX_LINE_BYTES} bytes, which the command line does not read."
                ))))
            }
            Ok(_) => {
                if bytes.last() == Some(&b'\n') {
                    bytes.pop();
                }
                if bytes.last() == Some(&b'\r') {
                    bytes.pop();
                }
                Some(Ok(String::from_utf8_lossy(&bytes).into_owned()))
            }
            Err(error) => Some(Err(CliError(error.to_string()))),
        }
    }
}

/// The first [`MAX_LINE_UNITS`] UTF-16 units of `text`, `None` when it is no longer than that. A
/// cut through a surrogate pair drops the pair (JavaScript's `slice` keeps half of it).
fn cut(text: &str) -> Option<String> {
    let mut units = 0;
    let head: String = text
        .chars()
        .take_while(|ch| {
            units += ch.len_utf16();
            units <= MAX_LINE_UNITS
        })
        .collect();
    (head.len() < text.len()).then_some(head)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_is_cut_at_the_unit_bound() {
        assert_eq!(cut(&"a".repeat(MAX_LINE_UNITS)), None);
        assert_eq!(
            cut(&"a".repeat(MAX_LINE_UNITS + 1)).map(|head| head.len()),
            Some(MAX_LINE_UNITS)
        );
        let pairs = "😀".repeat(MAX_LINE_UNITS / 2 + 1);
        assert_eq!(
            cut(&pairs).map(|head| head.chars().count()),
            Some(MAX_LINE_UNITS / 2)
        );
    }
}
