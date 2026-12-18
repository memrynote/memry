//! `notes export-html|export-pdf|export-markdown` (`apps/cli/src/cli-commands-vault.ts:247-292`;
//! `createExport*Service` and `renderNoteHtml` of `apps/cli/src/app-core/note-files.ts`). The
//! note is the record `notes get` prints; the file goes to the target as given, resolved against
//! the working directory, its folder made first. A note that is not found is a result, not an
//! error: `{"success":false,"error":"Note not found: <id>"}`.

use std::fs::File;
use std::io::{self, ErrorKind};
use std::path::Path;
use std::sync::LazyLock;

use memry_core::domain::note_list::ListedNote;
use memry_core::markdown::schema::html_export::mask_raw_html_for_export;
use memry_core::markdown::shared::task_block::strip_task_block_suffixes;
use memry_desktop::export::{escape_html, render_markdown};
use memry_desktop::shell::file_open::{OpenError, file_identity};
use memry_desktop::vault::paths::open_vault_file;
use regex::Regex;
use serde_json::{Value, json};

use crate::context::VaultContext;
use crate::export_pdf::{PageSize, render_note_pdf};
use crate::folders::node_error;
use crate::note_record::{OUTSIDE_VAULT, record, regex, wiki_link_label};
use crate::notes::find;
use crate::output::print;
use crate::parse::{Flags, ParsedCli};
use crate::values::require_first;
use crate::{CliError, CliIo, CliResult};

/// The note fields an export prints (`NotesService['get']`).
pub struct ExportNote {
    pub title: String,
    pub content: String,
    pub tags: Vec<String>,
    pub created_at: String,
    pub modified_at: String,
}

/// `ExportHtmlOptions`.
pub struct ExportOptions {
    pub include_metadata: bool,
    pub include_task_markers: bool,
}

/// Runs one of the three export subcommands; `None` when `subcommand` is none of them.
pub fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> Option<CliResult> {
    let subcommand = parsed.subcommand.as_deref()?;
    if !matches!(subcommand, "export-html" | "export-pdf" | "export-markdown") {
        return None;
    }
    Some(export(subcommand, parsed, io, vault))
}

fn export(
    subcommand: &str,
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
) -> CliResult {
    let id = require_first(&parsed.positionals, "note id")?;
    let target = parsed.positionals.get(1).map_or("", String::as_str);
    let options = (subcommand != "export-markdown")
        .then(|| options(&parsed.flags))
        .transpose()?;
    let Some(row) = find(&vault.vault, id)? else {
        let result = json!({ "success": false, "error": format!("Note not found: {id}") });
        print(io, parsed.json, Some(&result));
        return Ok(());
    };
    let file = vault.cwd.join(target);
    match options {
        Some(options) => {
            let note = note(vault, &row)?;
            let text = if subcommand == "export-pdf" {
                render_note_pdf(
                    &note,
                    &options,
                    PageSize::parse(parsed.flags.get("page-size"))?,
                )
            } else {
                render_note_html(&note, &options)
            };
            make_parent(target, &file)?;
            no_empty_target(target)
                .and_then(|()| std::fs::write(&file, text))
                .map_err(|error| open_error(&error, target, &file))?;
        }
        None => {
            let source = vault.root.join(&row.path);
            let mut input = open_vault_file(&vault.root, &row.path)
                .map_err(|error| match error {
                    OpenError::Io(error) => error,
                    OpenError::Outside => io::Error::other(OUTSIDE_VAULT),
                    OpenError::HardLinked => io::Error::other(
                        "note file has another hard link, which MemryNote does not open; copy it to a new file to use it",
                    ),
                    other => io::Error::other(other),
                })
                .and_then(|file| file.ok_or_else(|| ErrorKind::NotFound.into()))
                .map_err(|error| {
                    let message = node_error(&error, "copyfile", &source).0;
                    CliError(format!("{message} -> '{target}'"))
                })?;
            make_parent(target, &file)?;
            no_empty_target(target)
                .and_then(|()| copy_markdown(&mut input, &file))
                .map_err(|error| copy_error(&error, &source, target, &file))?;
        }
    }
    print(
        io,
        parsed.json,
        Some(&json!({ "success": true, "path": target })),
    );
    Ok(())
}

/// Copy from the checked handle. A target naming the note itself must not truncate it.
fn copy_markdown(input: &mut File, target: &Path) -> io::Result<()> {
    let permissions = input.metadata()?.permissions();
    let mut options = File::options();
    options.write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        options.mode(permissions.mode());
    }
    let mut output = options.open(target)?;
    if file_identity(input)?.0 == file_identity(&output)?.0 {
        return Ok(());
    }
    if output.metadata()?.is_file() {
        output.set_len(0)?;
        output.set_permissions(permissions)?;
    }
    io::copy(input, &mut output)?;
    Ok(())
}

/// The options of `export-html` and `export-pdf`: `--no-metadata` wins over
/// `--include-metadata [true|false]`, metadata on by default.
fn options(flags: &Flags) -> Result<ExportOptions, CliError> {
    let include_metadata = if flags.has("no-metadata") {
        false
    } else {
        parse_boolean_flag(flags, "include-metadata")?.unwrap_or(true)
    };
    Ok(ExportOptions {
        include_metadata,
        include_task_markers: flags.has("include-task-markers"),
    })
}

/// `parseBooleanFlag`: `parseCliValue` of the value must be a boolean, and `JSON.parse` reads
/// one inside JSON white space.
fn parse_boolean_flag(flags: &Flags, key: &str) -> Result<Option<bool>, CliError> {
    let Some(value) = flags.get(key) else {
        return Ok(None);
    };
    match value.trim_matches([' ', '\t', '\n', '\r']) {
        "true" => Ok(Some(true)),
        "false" => Ok(Some(false)),
        _ => Err(format!("Invalid boolean: --{key}").into()),
    }
}

/// The note `notes get` prints for `row`, read through the app's reader (`read_raw`).
fn note(vault: &VaultContext, row: &ListedNote) -> Result<ExportNote, CliError> {
    let note = record(&vault.root, row)?;
    let text = |key: &str| note[key].as_str().unwrap_or_default().to_owned();
    Ok(ExportNote {
        title: text("title"),
        content: text("content"),
        tags: note["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect(),
        created_at: text("createdAt"),
        modified_at: text("modifiedAt"),
    })
}

/// Node opens the empty path `''` and finds nothing; joined to the working directory it would
/// name that folder.
fn no_empty_target(target: &str) -> std::io::Result<()> {
    if target.is_empty() {
        return Err(ErrorKind::NotFound.into());
    }
    Ok(())
}

/// `fs.mkdir(path.dirname(target), { recursive: true })`.
fn make_parent(target: &str, file: &Path) -> CliResult {
    let Some(parent) = file.parent() else {
        return Ok(());
    };
    std::fs::create_dir_all(parent).map_err(|error| {
        let shown = Path::new(target).parent().unwrap_or(Path::new(""));
        let shown = if shown.as_os_str().is_empty() {
            Path::new(".")
        } else {
            shown
        };
        node_error(&error, "mkdir", shown)
    })
}

/// A failed `fs.writeFile`.
fn open_error(error: &std::io::Error, target: &str, file: &Path) -> CliError {
    target_error(error, file, "open", Path::new(target))
}

/// A failed `fs.copyFile`, which names both files.
fn copy_error(error: &std::io::Error, source: &Path, target: &str, file: &Path) -> CliError {
    let message = target_error(error, file, "copyfile", source).0;
    CliError(format!("{message} -> '{target}'"))
}

/// libuv names a folder target `EISDIR` on every platform, where Windows reports access denied.
fn target_error(error: &std::io::Error, file: &Path, call: &str, shown: &Path) -> CliError {
    if error.kind() == ErrorKind::PermissionDenied && file.is_dir() {
        return node_error(&ErrorKind::IsADirectory.into(), call, shown);
    }
    node_error(error, call, shown)
}

/// `wikiLinksToText`: each wiki link as its label, and the file comments the editor writes
/// dropped.
pub fn wiki_links_to_text(markdown: &str) -> String {
    static WIKI_LINK_RUN: LazyLock<Regex> =
        LazyLock::new(|| regex(r"\[\[([^\]|]+)(?:\|([^\]]+))?\]\]"));
    static FILE_COMMENT: LazyLock<Regex> = LazyLock::new(|| regex(r"<!--\s*file:\{[^}]+\}\s*-->"));
    let labels = WIKI_LINK_RUN.replace_all(markdown, |found: &regex::Captures<'_>| {
        wiki_link_label(&found[1], found.get(2).map(|alias| alias.as_str()))
    });
    FILE_COMMENT.replace_all(&labels, "").into_owned()
}

/// `exportedBody`: the task suffixes dropped unless asked for.
pub fn exported_body(content: &str, options: &ExportOptions) -> String {
    if options.include_task_markers {
        content.to_owned()
    } else {
        strip_task_block_suffixes(content)
    }
}

/// `renderNoteHtml`: the note as a document, its body rendered as `marked` (`gfm`, `breaks`)
/// renders it with raw HTML the editor shows as text kept as text.
pub fn render_note_html(note: &ExportNote, options: &ExportOptions) -> String {
    let mask = mask_raw_html_for_export(&exported_body(&note.content, options));
    let content = mask.finish(&render_markdown(&wiki_links_to_text(&mask.markdown)));
    let tags: String = note
        .tags
        .iter()
        .map(|tag| format!("<span class=\"tag\">#{}</span>", escape_html(tag)))
        .collect();
    let metadata = if options.include_metadata {
        let tags = if tags.is_empty() {
            String::new()
        } else {
            format!("<div class=\"note-tags\">{tags}</div>")
        };
        format!(
            "\n      <div class=\"note-meta\">\n        <span><strong>Created:</strong> {}</span>\n        <span><strong>Modified:</strong> {}</span>\n      </div>\n      {tags}\n    ",
            escape_html(date(&note.created_at)),
            escape_html(date(&note.modified_at)),
        )
    } else {
        String::new()
    };
    let title = escape_html(&note.title);
    format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="generator" content="Memry">
  <title>{title}</title>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; line-height: 1.6; color: #1a1a1a; max-width: 800px; margin: 0 auto; padding: 40px; }}
    .note-header {{ margin-bottom: 32px; padding-bottom: 24px; border-bottom: 1px solid #e5e5e5; }}
    .note-title {{ font-size: 32px; line-height: 1.2; margin: 0 0 16px; }}
    .note-meta {{ display: flex; flex-wrap: wrap; gap: 16px; color: #666; font-size: 14px; }}
    .note-tags {{ display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }}
    .tag {{ background: #f0f0f0; border-radius: 4px; color: #555; display: inline-block; font-size: 13px; padding: 4px 10px; }}
    img {{ max-width: 100%; height: auto; }}
    pre {{ overflow-x: auto; }}
  </style>
</head>
<body>
  <article>
    <header class="note-header">
      <h1 class="note-title">{title}</h1>
      {metadata}
    </header>
    <main class="note-content">
      {content}
    </main>
  </article>
</body>
</html>"#
    )
}

/// `slice(0, 10)` of an ISO timestamp: its date.
pub fn date(iso: &str) -> &str {
    iso.get(..10).unwrap_or(iso)
}
