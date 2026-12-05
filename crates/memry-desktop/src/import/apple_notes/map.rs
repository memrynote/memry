//! `map-notes.ts` and `coretime.ts`: a note row's folder under the importer root and its dates.

use memry_core::markdown::frontmatter::{is_js_whitespace, js_trim};

use crate::import::google_keep::ms_to_iso;

/// `CORETIME_OFFSET`: seconds from the Unix epoch to 2001-01-01T00:00:00Z.
const CORETIME_OFFSET: f64 = 978_307_200.0;

/// `AppleNoteRow`.
#[derive(Debug, Clone, Default)]
pub(super) struct NoteRow<'a> {
    pub account_name: Option<&'a str>,
    /// Folder titles from the account root down to the note's folder.
    pub folder_path: &'a [String],
    pub created: Option<f64>,
    pub modified: Option<f64>,
}

/// `MappedNote`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct MappedNote {
    pub folder: String,
    pub created: Option<String>,
    pub modified: Option<String>,
}

/// `coreTimeToIso`: seconds since 2001-01-01 to `toISOString` text; a missing or non-positive
/// value is the Unix epoch. `Err` is `toISOString`'s `RangeError` past year 275760.
pub(super) fn core_time_to_iso(seconds: f64) -> Result<String, String> {
    if !seconds.is_finite() || seconds <= 0.0 {
        return ms_to_iso(0.0);
    }
    ms_to_iso(((seconds + CORETIME_OFFSET) * 1000.0).floor())
}

/// `sanitizeSegment`: separators become `-`, whitespace one space, leading dots and spaces go
/// (a `..` segment must not walk out of the importer root).
fn sanitize_segment(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut chars = name.chars().peekable();
    while let Some(c) = chars.next() {
        let run = |c: char| match c {
            '\\' | '/' => Some('-'),
            c if is_js_whitespace(c) => Some(' '),
            _ => None,
        };
        let Some(with) = run(c) else {
            out.push(c);
            continue;
        };
        while chars.peek().is_some_and(|&next| run(next) == Some(with)) {
            chars.next();
        }
        out.push(with);
    }
    js_trim(out.trim_start_matches(|c: char| c == '.' || is_js_whitespace(c))).to_owned()
}

/// `mapNote`: `root/[account/]folder/chain`, the account's default folder (a root-level
/// `Notes`) left out.
pub(super) fn map_note(
    root: &str,
    row: &NoteRow<'_>,
    multi_account: bool,
) -> Result<MappedNote, String> {
    let mut segments = vec![root.to_owned()];
    if multi_account && let Some(account) = row.account_name.filter(|name| !name.is_empty()) {
        let account = sanitize_segment(account);
        if !account.is_empty() {
            segments.push(account);
        }
    }
    for (index, raw) in row.folder_path.iter().enumerate() {
        let folder = sanitize_segment(raw);
        if folder.is_empty() || (index == 0 && folder.to_lowercase() == "notes") {
            continue;
        }
        segments.push(folder);
    }
    segments.retain(|segment| !segment.is_empty());
    Ok(MappedNote {
        folder: segments.join("/"),
        created: row.created.map(core_time_to_iso).transpose()?,
        modified: row.modified.map(core_time_to_iso).transpose()?,
    })
}
