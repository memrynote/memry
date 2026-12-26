//! The Evernote importer: `apps/desktop/src/main/import/evernote/evernote-importer.ts` and
//! `packages/importers/src/evernote/{enml,resources}.ts`.
//!
//! Each `.enex` file is a notebook: its notes go to `Evernote/<file name>`. The ENML of a note
//! is converted to Markdown; each `<en-media>` resolves by the MD5 of its resource's bytes,
//! which is saved as an attachment of the note.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::LazyLock;

use memry_core::markdown::frontmatter::{YamlMap, js_trim};
use regex::{Captures, Regex};

use super::assets::attachment_markdown;
use super::enex::{
    ResourcePayload, StreamError, StreamedEnexNote, prescan_enex_file, stream_enex_file,
};
use super::html_md::{HtmlHooks, html_to_markdown, parse_html};
use super::messages::{ImportText, importing_item, status};
use super::{
    FileSpec, ImportContext, ImportError, ImportInput, ImportPhase, ImportSink, ImportedNote,
    Importer, ImporterMeta, base_name,
};
use crate::attachments::{AttachmentError, MAX_FILE_SIZE};
use crate::shell::file_open::is_reserved_device_name;

const ROOT: &str = "Evernote";
const ENEX_SCHEME: &str = "memry-enex:";
/// An export holds its notebook's attachments, so it is read up to V8's string limit, which
/// bounded Electron's `readFileSync(path, 'utf8')`.
pub const MAX_ENEX_BYTES: u64 = 512 * 1024 * 1024;

static XML_DECL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<\?xml[^?]*\?>").expect("valid regex"));
static DOCTYPE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<!DOCTYPE[^>]*>").expect("valid regex"));
static EN_NOTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)<en-note(?:\s[^>]*)?>([\s\S]*?)</en-note>").expect("valid regex")
});
/// `checked` is optional: ENML's default is unchecked. Electron's regex required it, and a
/// bare `<en-todo/>` stayed an unknown element that html5ever nests every later todo inside.
static TODO: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<en-todo(?:\s+checked="(true|false)")?\s*/>"#).expect("valid regex")
});
/// Where a todo's label ends: the lookahead of `convertTodos`.
static TODO_END: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<en-todo|</div>|</p>|<br\s*/?>").expect("valid regex"));
static EN_MEDIA: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<en-media(?-u:\b)([^>]*?)/?>").expect("valid regex"));
static HASH_ATTR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"hash="([^"]+)""#).expect("valid regex"));
static TYPE_ATTR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"type="([^"]+)""#).expect("valid regex"));
/// A placeholder token, image or link, resolved or not.
static PLACEHOLDER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"!?\[[^\]]*\]\(memry-enex:([^)]*)\)").expect("valid regex"));

/// `prepareEnml`: the inner HTML of `<en-note>`, todos as checkbox items.
pub fn prepare_enml(content: &str) -> String {
    let stripped = XML_DECL.replace_all(content, "");
    let stripped = DOCTYPE.replace_all(&stripped, "");
    let inner = EN_NOTE
        .captures(&stripped)
        .map_or_else(|| stripped.to_string(), |caps| caps[1].to_owned());
    convert_todos(&inner)
}

/// `convertTodos`: `<en-todo checked="..."/>label` becomes a one-item checkbox list.
fn convert_todos(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut pos = 0;
    while let Some(caps) = TODO.captures_at(html, pos) {
        let head = caps.get(0).expect("group 0");
        let end = TODO_END
            .find_at(html, head.end())
            .map_or(html.len(), |m| m.start());
        out.push_str(&html[pos..head.start()]);
        let checked = if caps.get(1).is_some_and(|c| c.as_str() == "true") {
            " checked"
        } else {
            ""
        };
        let label = js_trim(&html[head.end()..end]);
        out.push_str(&format!(
            r#"<ul><li><input type="checkbox"{checked}>{label}</li></ul>"#
        ));
        pos = end;
    }
    out.push_str(&html[pos..]);
    out
}

/// `substituteEnMedia`: an image `<en-media>` becomes `<img src="memry-enex:H">`, any other a
/// link to it, before the HTML is parsed.
pub fn substitute_en_media(html: &str) -> String {
    EN_MEDIA
        .replace_all(html, |caps: &Captures<'_>| {
            let attrs = &caps[1];
            let hash = HASH_ATTR
                .captures(attrs)
                .map_or("", |c| c.get(1).map_or("", |m| m.as_str()));
            let mime = TYPE_ATTR
                .captures(attrs)
                .map_or("", |c| c.get(1).map_or("", |m| m.as_str()));
            if hash.is_empty() {
                String::new()
            } else if mime.starts_with("image/") {
                format!(r#"<img src="{ENEX_SCHEME}{hash}" alt="">"#)
            } else {
                format!(r#"<a href="{ENEX_SCHEME}{hash}">[attachment]</a>"#)
            }
        })
        .into_owned()
}

/// `sanitizeFilename` of `lib/export-utils.ts`.
pub fn sanitize_filename(name: &str) -> String {
    let kept: String = name
        .chars()
        .filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
        .collect();
    let collapsed = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut units = 0;
    js_trim(&collapsed)
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= 200
        })
        .collect()
}

/// The vault folder of a notebook: `Evernote/<name>`, or `Evernote` for an empty name.
/// `sanitizeFilename` keeps names Windows cannot create as given: it drops a trailing dot or
/// space, so `Misc.` landed in `Misc` while the notes recorded `Misc.`, and it refuses a device
/// name such as `Con`, which failed the whole notebook. A name left empty by the trim (`..`)
/// stays at the root instead of escaping it.
fn notebook_folder(notebook: &str) -> String {
    let name = notebook.trim_end_matches([' ', '.']);
    if name.is_empty() {
        return ROOT.to_owned();
    }
    if is_reserved_device_name(name) {
        // After the stem, the part Windows checks: `Con.x` becomes `Con_.x`.
        let (stem, rest) = name.split_at(name.find('.').unwrap_or(name.len()));
        return format!("{ROOT}/{stem}_{rest}");
    }
    format!("{ROOT}/{name}")
}

/// `Buffer.from(base64, 'base64')`: both alphabets, anything else skipped, stop at `=`.
pub fn decode_base64_lenient(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut acc, mut bits) = (0u32, 0);
    for b in text.bytes() {
        let value = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        };
        acc = (acc << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}

/// A resource's fallback name from its MIME type.
fn resource_file_name(mime: &str, hash: &str) -> String {
    let ext = match mime.split('/').nth(1) {
        Some(sub) => {
            let sub = sub.split(';').next().unwrap_or("");
            sub.split_once('+').map_or(sub, |(head, _)| head).to_owned()
        }
        None => "bin".to_owned(),
    };
    format!("{}.{ext}", &hash[..hash.len().min(8)])
}

/// Collects the `memry-enex:` refs and keeps their placeholder tokens. A link's token has an
/// empty label: `[[attachment]](memry-enex:H)`, Electron's, matched neither its rewrite nor its
/// strip regex, so the note kept the internal link. The label never reaches the note: the
/// token becomes the attachment or nothing.
#[derive(Default)]
struct EnexHooks {
    refs: Vec<String>,
}

impl HtmlHooks for EnexHooks {
    fn image(&mut self, src: &str, _alt: &str, _assets: &mut Vec<String>) -> Option<String> {
        let hash = src.strip_prefix(ENEX_SCHEME)?;
        self.refs.push(hash.to_owned());
        Some(format!("![]({src})"))
    }

    fn anchor(&mut self, href: &str, _text: &str, _assets: &mut Vec<String>) -> Option<String> {
        let hash = href.strip_prefix(ENEX_SCHEME)?;
        self.refs.push(hash.to_owned());
        Some(format!("[]({href})"))
    }
}

pub struct EvernoteImporter;

impl Importer for EvernoteImporter {
    fn meta(&self) -> ImporterMeta {
        ImporterMeta {
            id: "evernote".to_owned(),
            name: "Evernote".to_owned(),
            description_key: "import.sources.evernote".to_owned(),
            file_spec: FileSpec {
                label: "Evernote export".to_owned(),
                extensions: vec!["enex".to_owned()],
                allow_multiple: true,
                ..FileSpec::default()
            },
            supports_preview: false,
            account_based: false,
        }
    }

    fn run(
        &self,
        input: &ImportInput,
        ctx: &mut ImportContext,
        sink: &dyn ImportSink,
    ) -> Result<(), ImportError> {
        ctx.set_phase(ImportPhase::Scanning);
        ctx.status(status("evernoteScanning"));
        let mut files = Vec::new();
        for source in &input.source_paths {
            if ctx.is_cancelled() {
                return Ok(());
            }
            let base = base_name(Path::new(source));
            // `path.basename(p, '.enex')`.
            let stem = match base.strip_suffix(".enex") {
                Some(stem) if !stem.is_empty() => stem,
                _ => &base,
            };
            files.push((source, sanitize_filename(stem)));
        }
        ctx.set_phase(ImportPhase::Importing);
        let cancel = ctx.cancel_token();
        for (source, notebook) in files {
            if ctx.is_cancelled() {
                return Ok(());
            }
            let path = Path::new(source);
            let total = match prescan_enex_file(path, MAX_ENEX_BYTES, &cancel) {
                Ok(total) => total,
                Err(StreamError::Cancelled) => return Ok(()),
                Err(StreamError::Enex(error)) => {
                    tracing::warn!(scope = "import", "enex parse failed");
                    ctx.report_failed(source, &error.to_string());
                    continue;
                }
                Err(StreamError::Io(error)) => {
                    ctx.report_failed(source, &error.to_string());
                    continue;
                }
            };
            if total == 0 {
                continue;
            }
            let folder = notebook_folder(&notebook);
            let mut done = 0;
            let streamed = stream_enex_file(path, MAX_ENEX_BYTES, &cancel, |note| {
                ctx.status(importing_item(&note.title));
                let title = note.title.clone();
                match import_note(note, &folder, ctx, sink) {
                    Ok(()) => {
                        ctx.report_imported();
                        done += 1;
                        ctx.report_progress(done, total);
                    }
                    Err(error) => {
                        tracing::warn!(scope = "import", "evernote note import failed");
                        ctx.report_failed(&title, &error);
                    }
                }
                Ok(())
            });
            match streamed {
                Ok(()) | Err(StreamError::Cancelled) => {}
                Err(StreamError::Enex(error)) => {
                    tracing::warn!(scope = "import", "enex parse failed");
                    ctx.report_failed(source, &error.to_string());
                }
                Err(StreamError::Io(error)) => {
                    ctx.report_failed(source, &error.to_string());
                }
            }
        }
        Ok(())
    }
}

fn import_note(
    note: StreamedEnexNote,
    folder: &str,
    ctx: &mut ImportContext,
    sink: &dyn ImportSink,
) -> Result<(), String> {
    // `resourceByHash`: the MD5 of each resource's bytes; a later duplicate wins.
    let mut by_hash = HashMap::new();
    for resource in note.resources {
        by_hash.insert(resource.md5.clone(), resource);
    }
    let media = substitute_en_media(&prepare_enml(&note.content_html));
    let html = format!("<html><body>{media}</body></html>");
    let mut doc = parse_html(&html).map_err(|e| e.to_string())?;
    let nodes = doc.body().map(|b| doc.child_nodes(b)).unwrap_or_default();
    let mut hooks = EnexHooks::default();
    let converted =
        html_to_markdown(&doc, &nodes, html.len(), &mut hooks).map_err(|e| e.to_string())?;
    let note_id = sink.new_note_id();
    let mut saved: HashMap<String, String> = HashMap::new();
    let mut seen = HashSet::new();
    for hash in hooks.refs {
        if !seen.insert(hash.clone()) {
            continue;
        }
        let Some(resource) = by_hash.remove(&hash) else {
            continue;
        };
        let name = resource
            .file_name
            .unwrap_or_else(|| resource_file_name(&resource.mime, &hash));
        let len = resource.payload.len();
        if len > MAX_FILE_SIZE {
            let err = AttachmentError::TooLarge {
                size: len,
                limit: MAX_FILE_SIZE,
            };
            ctx.report_skipped(&name, Some(ImportText::Text(err.to_string())));
            continue;
        }
        let bytes: Cow<'_, [u8]> = match &resource.payload {
            ResourcePayload::Inline(bytes) => Cow::Borrowed(bytes.as_slice()),
            ResourcePayload::TempFile { file, .. } => match fs::read(file.path()) {
                Ok(bytes) => Cow::Owned(bytes),
                Err(error) => {
                    ctx.report_skipped(&name, Some(ImportText::Text(error.to_string())));
                    continue;
                }
            },
        };
        match sink.save_attachment(&note_id, &name, &bytes) {
            Ok(result) => {
                saved.insert(hash, attachment_markdown(&result));
                ctx.report_attachment();
            }
            Err(error) => ctx.report_skipped(&name, Some(ImportText::Text(error.0))),
        }
    }
    // Every placeholder in one pass: a saved one becomes its attachment, any other is dropped
    // so the internal scheme never reaches the note.
    let content = PLACEHOLDER
        .replace_all(&converted.markdown, |caps: &Captures<'_>| {
            saved.get(&caps[1]).cloned().unwrap_or_default()
        })
        .into_owned();
    sink.create_note(ImportedNote {
        id: Some(note_id),
        title: note.title,
        content,
        folder: Some(folder.to_owned()),
        tags: note.tags,
        properties: YamlMap::new(),
        created: note.created,
        modified: note.updated,
    })
    .map_err(|e| e.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notebook_folder_is_creatable_on_windows() {
        assert_eq!(notebook_folder("Misc."), "Evernote/Misc");
        assert_eq!(notebook_folder("Misc . ."), "Evernote/Misc");
        assert_eq!(notebook_folder("Con"), "Evernote/Con_");
        assert_eq!(notebook_folder("nul"), "Evernote/nul_");
        assert_eq!(notebook_folder("Com1.backup"), "Evernote/Com1_.backup");
        assert_eq!(notebook_folder("Work"), "Evernote/Work");
        assert_eq!(notebook_folder("v1.2 notes"), "Evernote/v1.2 notes");
        assert_eq!(notebook_folder(""), "Evernote");
        assert_eq!(notebook_folder(".."), "Evernote");
    }
}
