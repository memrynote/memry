//! A note's attachments (`attach`, `attachments`, `attachment-rename`, `delete-attachment` of
//! `runNotes` and `runNoteTools`, `apps/cli/src/cli-commands-vault.ts:211-235` and
//! `apps/cli/src/commands/note-tools.ts:134-170`; `app-core/note-files.ts:439-563` and
//! `app-core/attachment-tools.ts`), each through the app's own operation in
//! `memry_desktop::attachments`: the stored name, the lock refusal, the folder checks and the
//! delete's reference scan are the app's.
//!
//! A write that changes a file and the note's body together never leaves one without the
//! other: a body the app's edit seam refuses takes the new file away again (`attach`) or moves
//! the file back (`attachment-rename`), and the command fails with the seam's reason.

use std::fs;
use std::io::Read;
use std::path::Path;
use std::sync::LazyLock;

use memry_core::markdown::frontmatter::parse_markdown_note;
use memry_desktop::attachments::{
    self, AttachmentError, AttachmentKind, MAX_FILE_SIZE, RemoteFailure, RemoteImages,
    SavedAttachment,
};
use memry_desktop::session::{HeadlessDomain, HeadlessWriter, OpenVault};
use memry_desktop::vault::layout::ATTACHMENTS_DIR;
use regex::Regex;
use serde_json::{Map, Value, json};

use crate::context::{VaultContext, storage_error};
use crate::note_record::read_raw;
use crate::note_tools::existing;
use crate::notes::find;
use crate::notes_write::{append, replace_body};
use crate::output::{print, stringify};
use crate::parse::ParsedCli;
use crate::values::require_first;
use crate::{CliError, CliIo, CliResult};

/// The subcommands this module answers.
pub const ATTACHMENTS: [&str; 4] = [
    "attach",
    "attachments",
    "attachment-rename",
    "delete-attachment",
];

/// Whether the command writes: everything but a listing.
pub fn writes(subcommand: &str) -> bool {
    subcommand != "attachments"
}

/// A listing, on the domain open: the app's listings take its `OpenVault`.
pub fn list(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let value = match parsed.flags.has("all") {
        true => list_vault(&domain.open)?,
        false => list_note(
            vault,
            &domain.open,
            require_first(&parsed.positionals, "note id")?,
        )?,
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// The writes on the headless writer.
pub fn write(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let positionals = &parsed.positionals;
    let second = positionals.get(1).map_or("", String::as_str);
    let value = match parsed.subcommand.as_deref() {
        Some("attach") => attach(parsed, vault, writer)?,
        Some("attachment-rename") => {
            let id = require_first(positionals, "note id")?;
            rename(
                vault,
                writer,
                id,
                second,
                &positionals[2.min(positionals.len())..].join(" "),
            )?
        }
        Some("delete-attachment") => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete an attachment".into());
            }
            delete(writer, require_first(positionals, "note id")?, second)?
        }
        _ => unreachable!("`writes` routes only these here"),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn attach(
    parsed: &ParsedCli,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> Result<Value, CliError> {
    let (existing_ref, url) = (parsed.flags.get("existing"), parsed.flags.get("url"));
    if existing_ref.is_some() && url.is_some() {
        return Err("Use --existing or --url, not both".into());
    }
    let note_ref = require_first(&parsed.positionals, "note id")?;
    if let Some(url) = url {
        let note = existing(vault, note_ref)?;
        let (name, bytes) = fetch(url)?;
        let saved = attachments::save_fetched(&writer.open, &note.id, &name, &bytes);
        return embed_saved(vault, writer, &note.id, &name, saved);
    }
    if let Some(reference) = existing_ref {
        let Some((owner, filename)) = reference
            .split_once('/')
            .filter(|(owner, file)| !owner.is_empty() && !file.is_empty())
        else {
            return Err("--existing takes <owner-note-id>/<stored-filename>".into());
        };
        return attach_existing(vault, writer, note_ref, owner, filename);
    }
    let source = parsed.positionals.get(1).map_or("", String::as_str);
    let note =
        find(&vault.vault, note_ref)?.ok_or_else(|| format!("Note not found: {note_ref}"))?;
    let name = base_name(source);
    let ext = attachments::extension(name).to_ascii_lowercase();
    if !attachments::is_allowed_extension(&ext) {
        return Ok(
            json!({ "success": false, "error": format!("File type \".{ext}\" is not allowed") }),
        );
    }
    let bytes = match read_capped(Path::new(source))? {
        Some(bytes) => bytes,
        None => return Ok(json!({ "success": false, "error": too_large() })),
    };
    let saved = attachments::upload(&writer.open, &note.id, name, &bytes);
    embed_saved(vault, writer, &note.id, name, saved)
}

fn too_large() -> String {
    format!(
        "File too large. Maximum size is {} MB",
        MAX_FILE_SIZE / 1024 / 1024
    )
}

/// The file at `path`, read no further than [`MAX_FILE_SIZE`]; `None` past it.
fn read_capped(path: &Path) -> Result<Option<Vec<u8>>, CliError> {
    let fail = |error: std::io::Error| CliError(format!("{}: {error}", path.display()));
    let file = fs::File::open(path).map_err(fail)?;
    if file.metadata().map_err(fail)?.len() > MAX_FILE_SIZE as u64 {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE_SIZE as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(fail)?;
    Ok((bytes.len() <= MAX_FILE_SIZE).then_some(bytes))
}

/// The image at `url`, through the app's fetch (`attachUrl`): its name and bytes.
fn fetch(url: &str) -> Result<(String, Vec<u8>), CliError> {
    // The app installs the provider at boot; the command line has no boot.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let remote = RemoteImages::new(memry_desktop::http::builder())
        .map_err(|error| CliError(format!("Could not fetch {url}: {error}")))?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| CliError(error.to_string()))?;
    let fetched = runtime
        .block_on(remote.fetch(url))
        .map_err(|failure| match failure {
            RemoteFailure::NotAnImage => "The URL is not an image (jpeg, png, webp or gif)".into(),
            RemoteFailure::TooLarge => "Image is too large (25 MB max)".into(),
            _ => CliError(format!("Could not fetch {url}")),
        })?;
    Ok((fetched.filename, fetched.bytes))
}

/// The embed of a file the app just saved, appended to the note; the file goes again when the
/// body is refused.
fn embed_saved(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    note_id: &str,
    name: &str,
    saved: Result<SavedAttachment, AttachmentError>,
) -> Result<Value, CliError> {
    let saved = match saved {
        Ok(saved) => saved,
        Err(AttachmentError::UnsupportedType(ext)) => {
            return Ok(
                json!({ "success": false, "error": format!("File type \".{ext}\" is not allowed") }),
            );
        }
        Err(AttachmentError::TooLarge { .. }) => {
            return Ok(json!({ "success": false, "error": too_large() }));
        }
        Err(error) => return Err(attachment_error(error)),
    };
    let filename = file_name(&saved.disk_path);
    let rel = format!("{ATTACHMENTS_DIR}/{note_id}/{filename}");
    let embed = embed(&saved.path, name, saved.size, saved.mime_type, saved.kind);
    if let Err(error) = append(vault, writer, note_id, &embed) {
        if let Err(removed) = fs::remove_file(&saved.disk_path) {
            return Err(CliError(format!(
                "{} The new file {} stays: {removed}",
                error.0,
                saved.disk_path.display()
            )));
        }
        return Err(error);
    }
    Ok(json!({
        "success": true,
        "path": rel,
        "absolutePath": saved.disk_path.to_string_lossy(),
        "filename": filename,
        "name": name,
        "size": saved.size,
        "mimeType": saved.mime_type,
        "type": kind(saved.kind),
        "ref": saved.path,
    }))
}

/// `attachExisting`: embeds a file another note stores (the app's `insert_existing`); nothing
/// is copied.
fn attach_existing(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    note_ref: &str,
    owner: &str,
    filename: &str,
) -> Result<Value, CliError> {
    let note = existing(vault, note_ref)?;
    let inserted = attachments::insert_existing(&writer.open, &note.id, owner, filename)
        .map_err(attachment_error)?;
    let size = usize::try_from(inserted.size).unwrap_or(usize::MAX);
    let embed = embed(
        &inserted.url,
        &inserted.name,
        size,
        inserted.mime_type,
        inserted.kind,
    );
    append(vault, writer, &note.id, &embed)?;
    let rel = format!("{ATTACHMENTS_DIR}/{owner}/{filename}");
    Ok(json!({
        "success": true,
        "path": rel,
        "absolutePath": vault.root.join(ATTACHMENTS_DIR).join(owner).join(filename).to_string_lossy(),
        "filename": filename,
        "name": inserted.name,
        "size": inserted.size,
        "mimeType": inserted.mime_type,
        "type": kind(inserted.kind),
        "ref": inserted.url,
    }))
}

/// `attachmentEmbed` (`note-files.ts:190-203`): an image inline, any other file the file block
/// marker.
fn embed(
    reference: &str,
    name: &str,
    size: usize,
    mime_type: &str,
    kind: AttachmentKind,
) -> String {
    if kind == AttachmentKind::Image {
        return format!(
            "![{}]({})",
            name.replace(['[', ']'], ""),
            encode_url(reference)
        );
    }
    let props = json!({
        "url": reference,
        "name": name.replace(['{', '}'], ""),
        "size": size,
        "mimeType": mime_type,
    });
    format!("<!-- file:{} -->", stringify(&props, None))
}

/// `encodeAttachmentUrl`.
fn encode_url(url: &str) -> String {
    url.replace(' ', "%20")
        .replace('(', "%28")
        .replace(')', "%29")
}

fn kind(kind: AttachmentKind) -> &'static str {
    match kind {
        AttachmentKind::Image => "image",
        AttachmentKind::File => "file",
    }
}

/// `list`: the files of the note's attachments folder (the app's listing). A path names the
/// note through its row; anything else is taken as the folder's id.
fn list_note(vault: &VaultContext, open: &OpenVault, note_ref: &str) -> Result<Value, CliError> {
    let owner = find(&vault.vault, note_ref)?.map_or_else(|| note_ref.to_owned(), |note| note.id);
    if !attachments::is_note_id(&owner) {
        return Err(
            format!("Refusing to list attachments: \"{note_ref}\" is not a note id.").into(),
        );
    }
    let files = attachments::list(open, &owner).map_err(attachment_error)?;
    let folder = format!("{ATTACHMENTS_DIR}/{owner}");
    let listed = files.into_iter().map(|file| {
        json!({
            "path": format!("{folder}/{}", file.filename),
            "absolutePath": vault.root.join(ATTACHMENTS_DIR).join(&owner).join(&file.filename).to_string_lossy(),
            "size": file.size,
            "mimeType": file.mime_type,
            "type": kind(file.kind),
            "filename": file.filename,
        })
    });
    Ok(Value::Array(listed.map(reorder_listing).collect()))
}

/// `AttachmentInfo`'s key order: `filename` first.
fn reorder_listing(value: Value) -> Value {
    let Value::Object(mut map) = value else {
        return value;
    };
    let mut ordered = Map::new();
    for key in [
        "filename",
        "path",
        "absolutePath",
        "size",
        "mimeType",
        "type",
    ] {
        if let Some(item) = map.remove(key) {
            ordered.insert(key.to_owned(), item);
        }
    }
    Value::Object(ordered)
}

/// `listVault`: every attachment of the vault, newest first (the app's `list_vault`).
fn list_vault(open: &OpenVault) -> Result<Value, CliError> {
    let entries = attachments::list_vault(open).map_err(attachment_error)?;
    Ok(Value::Array(
        entries
            .into_iter()
            .map(|entry| {
                json!({
                    "ownerNoteId": entry.owner_note_id,
                    "ownerNoteTitle": entry.owner_note_title,
                    "filename": entry.filename,
                    "displayName": entry.display_name,
                    "size": entry.size,
                    "mimeType": entry.mime_type,
                    "type": kind(entry.kind),
                    "modifiedAt": entry.modified_at,
                })
            })
            .collect(),
    ))
}

/// `rename` (`attachment-tools.ts:152-212`): the app's rename of the file, then the note's
/// refs and file block names follow it; a refused body moves the file back.
fn rename(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    note_ref: &str,
    filename: &str,
    new_name: &str,
) -> Result<Value, CliError> {
    let note = existing(vault, note_ref)?;
    if new_name.trim().is_empty() {
        return Err("New attachment name is empty".into());
    }
    let current = base_name(filename);
    if current.is_empty() || matches!(current, "." | "..") || current.ends_with(['.', ' ']) {
        return Err("Invalid attachment filename".into());
    }
    let folder = vault.root.join(ATTACHMENTS_DIR).join(&note.id);
    if !folder.join(current).exists() {
        return Err(format!("Attachment not found for note {}: {current}", note.id).into());
    }
    let old_rel = format!("{ATTACHMENTS_DIR}/{}/{current}", note.id);
    let url = attachments::relative_ref(&note.path, &old_rel);
    let renamed =
        attachments::rename(&writer.open, &note.id, &url, new_name).map_err(attachment_error)?;
    let result = json!({ "storedFilename": renamed.stored_filename, "url": renamed.url, "name": renamed.name });
    if renamed.stored_filename == current {
        return Ok(result);
    }
    let new_rel = format!("{ATTACHMENTS_DIR}/{}/{}", note.id, renamed.stored_filename);
    let body = body_of(vault, &note.path)?;
    let rewritten = rewrite_refs(&body, &old_rel, &new_rel, &renamed.name);
    if rewritten != body
        && let Err(error) = replace_body(vault, writer, &note.id, &rewritten)
    {
        let (to, from) = (folder.join(current), folder.join(&renamed.stored_filename));
        if to.exists() || fs::rename(&from, &to).is_err() {
            return Err(CliError(format!(
                "{} The file is now {}; the note still names {current}, which MemryNote finds again by its prefix.",
                error.0, renamed.stored_filename
            )));
        }
        return Err(error);
    }
    Ok(result)
}

fn body_of(vault: &VaultContext, path: &str) -> Result<String, CliError> {
    let raw = read_raw(&vault.root, path)?;
    let parsed = parse_markdown_note(&raw).map_err(|error| CliError(error.to_string()))?;
    Ok(parsed.content)
}

static FILE_MARKER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<!-- file:(\{.*?\}) -->").expect("regex"));

/// The body with `old` named as `new`, raw and url-encoded, and each file block marker whose
/// url ends with `new` given the name `display` (`attachment-tools.ts:186-201`).
fn rewrite_refs(body: &str, old: &str, new: &str, display: &str) -> String {
    let body = body
        .replace(old, new)
        .replace(&encode_url(old), &encode_url(new));
    FILE_MARKER
        .replace_all(&body, |caps: &regex::Captures<'_>| {
            let Ok(Value::Object(mut props)) = serde_json::from_str::<Value>(&caps[1]) else {
                return caps[0].to_owned();
            };
            if !props
                .get("url")
                .and_then(Value::as_str)
                .is_some_and(|url| url.ends_with(new))
            {
                return caps[0].to_owned();
            }
            props.insert(
                "name".to_owned(),
                Value::String(display.replace(['{', '}'], "")),
            );
            format!("<!-- file:{} -->", stringify(&Value::Object(props), None))
        })
        .into_owned()
}

/// `delete`: the app's delete, which moves the file to the trash only when it is sure no other
/// note embeds it, and keeps it otherwise; a kept file fails the command.
fn delete(writer: &HeadlessWriter, note_id: &str, filename: &str) -> Result<Value, CliError> {
    if !attachments::is_note_id(note_id) {
        return Err(format!(
            "Refusing to delete attachment \"{filename}\": \"{note_id}\" is not a note id."
        )
        .into());
    }
    let name = base_name(filename);
    if name.is_empty() || matches!(name, "." | "..") || name.ends_with(['.', ' ']) {
        return Err(format!("Refusing to delete attachment \"{filename}\": \"{filename}\" is not an attachment file name.").into());
    }
    let rows = writer.notes.rows();
    let deleted = attachments::delete(&writer.open, &rows, note_id, name, &writer.notes.trash())
        .map_err(attachment_error)?;
    if deleted.deleted {
        return Ok(json!({ "success": true }));
    }
    Err(match deleted.referenced_by.as_slice() {
        [] => format!("Kept {name}: MemryNote could not confirm that no other note embeds it. Delete it in MemryNote."),
        notes => format!("Kept {name}: these notes still embed it: {}.", notes.join(", ")),
    }
    .into())
}

/// The message of an attachment operation's error: [`storage_error`]'s for core's, the rest as
/// the app words them.
fn attachment_error(error: AttachmentError) -> CliError {
    match error {
        AttachmentError::Storage(error) => storage_error(error),
        error => CliError(error.to_string()),
    }
}

/// `path.basename`.
fn base_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}
