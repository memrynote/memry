//! The Notion importer: `apps/desktop/src/main/import/notion/notion-importer.ts`.
//!
//! The person picks the zips of a Notion HTML export. A scan walks every entry, nested
//! `…-Part-N.zip` parts included ([`Zips::walk`]): each page's id, title, parent folders and
//! times, and every other file as an attachment. Nothing is written until the scan ends, so an
//! export that cannot be read writes nothing. Then each page is converted in the export's order
//! under `Notion/`, in the folders of its parent pages: links to other pages of the export become
//! `[[Title]]`, the attachments a page uses are saved under its note, and its property table
//! becomes frontmatter and tags.
//!
//! Electron held every attachment's bytes from the scan until the import ended; here a page reads
//! the attachments it uses from the zip when it is imported.

mod page;
mod resolver;

use std::collections::{HashMap, HashSet};
use std::io;
use std::path::Path;

use jiff::tz::TimeZone;
use regex::{Captures, RegexBuilder};

pub use page::{get_notion_id, parse_parent_ids, strip_notion_id};
pub use resolver::attachment_lookups;
use resolver::{AttachmentInfo, Resolver};

use super::assets::{attachment_markdown, encode_attachment_url, percent_decode_ref};
use super::html_md::parse_html;
use super::messages::{ImportText, importing_item, status};
use super::zip::{EntryAt, Zips};
use super::{
    FileSpec, ImportContext, ImportError, ImportInput, ImportPhase, ImportSink, ImportedNote,
    Importer, ImporterMeta, MAX_SOURCE_BYTES,
};
use crate::attachments::{AttachmentKind, MAX_FILE_SIZE, SavedAttachment};

const ROOT: &str = "Notion";
const MARKDOWN_EXPORT: &str = "This looks like a Notion Markdown export. Please re-export as HTML.";

#[derive(Default)]
pub struct NotionImporter {
    /// The zone `new Date(text)` reads a page's times in; `None` is the system zone.
    pub local: Option<TimeZone>,
}

impl NotionImporter {
    fn local(&self) -> TimeZone {
        self.local.clone().unwrap_or_else(|| {
            TimeZone::try_system().unwrap_or_else(|_| {
                tracing::warn!(scope = "import", "system time zone unknown; reading UTC");
                TimeZone::UTC
            })
        })
    }
}

/// An HTML entry of the export, in walk order.
struct HtmlEntry {
    at: EntryAt,
    name: String,
    path: String,
}

impl Importer for NotionImporter {
    fn meta(&self) -> ImporterMeta {
        ImporterMeta {
            id: "notion".to_owned(),
            name: "Notion".to_owned(),
            description_key: "import.sources.notion".to_owned(),
            file_spec: FileSpec {
                label: "Notion HTML export".to_owned(),
                extensions: vec!["zip".to_owned()],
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
        let local = self.local();
        let mut info = Resolver::default();
        let mut zips = Zips::default();
        let mut htmls = Vec::new();

        ctx.set_phase(ImportPhase::Scanning);
        ctx.status(status("scanningExport"));
        let cancel = ctx.cancel_token();
        for source in &input.source_paths {
            if ctx.is_cancelled() {
                return Ok(());
            }
            zips.walk(Path::new(source), &cancel, &mut |zips, entry| {
                if entry.name == "index.html" || entry.extension == "csv" {
                    return Ok(());
                }
                if entry.extension == "md" && get_notion_id(&entry.name).is_some() {
                    return Err(io::Error::other(MARKDOWN_EXPORT));
                }
                if entry.extension == "html" {
                    match scan_page(zips, entry.at, &entry.filepath, &local) {
                        Ok((id, page)) => info.insert_page(id, page),
                        Err(error) => {
                            ctx.report_skipped(&entry.filepath, Some(ImportText::Text(error)));
                        }
                    }
                    htmls.push(HtmlEntry {
                        at: entry.at,
                        name: entry.name,
                        path: entry.filepath,
                    });
                } else {
                    info.insert_attachment(AttachmentInfo {
                        name: strip_notion_id(&percent_decode_ref(&entry.name)),
                        path: entry.filepath,
                        at: entry.at,
                    });
                }
                ctx.report_progress(info.entry_count(), 0);
                Ok(())
            })?;
        }
        if ctx.is_cancelled() {
            return Ok(());
        }
        info.clean_duplicates();

        ctx.set_phase(ImportPhase::Importing);
        let total = info.page_count();
        let mut done = 0;
        for html in &htmls {
            if ctx.is_cancelled() {
                return Ok(());
            }
            let Some(id) = get_notion_id(&html.name) else {
                continue;
            };
            let Some(page) = info.page(&id).cloned() else {
                continue;
            };
            ctx.status(importing_item(&page.title));
            let imported = import_page(html.at, &page, &mut info, &mut zips, ctx, sink);
            match imported {
                Ok(()) => {
                    ctx.report_imported();
                    done += 1;
                    ctx.report_progress(done, total);
                }
                Err(error) => {
                    tracing::warn!(scope = "import", "Notion page import failed");
                    ctx.report_failed(&html.path, &error);
                }
            }
        }
        Ok(())
    }
}

/// An entry's text as `toString('utf8')` reads it, refused over [`MAX_SOURCE_BYTES`].
fn read_text(zips: &mut Zips, at: EntryAt) -> io::Result<(String, usize)> {
    let bytes = zips.read(at, MAX_SOURCE_BYTES)?;
    let len = bytes.len();
    Ok((String::from_utf8_lossy(&bytes).into_owned(), len))
}

fn scan_page(
    zips: &mut Zips,
    at: EntryAt,
    path: &str,
    local: &TimeZone,
) -> Result<(String, resolver::PageInfo), String> {
    let (html, _) = read_text(zips, at).map_err(|error| error.to_string())?;
    let mut doc = parse_html(&html).map_err(|error| error.to_string())?;
    page::parse_page_info(&mut doc, path, local)
}

/// One page, converted and written with its attachments. `Err` fails the page.
fn import_page(
    at: EntryAt,
    page: &resolver::PageInfo,
    info: &mut Resolver,
    zips: &mut Zips,
    ctx: &mut ImportContext,
    sink: &dyn ImportSink,
) -> Result<(), String> {
    let (html, len) = read_text(zips, at).map_err(|error| error.to_string())?;
    let mut doc = parse_html(&html).map_err(|error| error.to_string())?;
    let converted = page::convert_page(&mut doc, len, info)?;
    let folder = format!("{ROOT}/{}", info.path_for(page))
        .trim_end_matches('/')
        .to_owned();
    // Attachments are saved under the id first; the note is then written once, whole.
    let note_id = sink.new_note_id();
    let mut rewrites = Vec::new();
    let mut seen = HashSet::new();
    for reference in converted.assets {
        if !seen.insert(reference.clone()) {
            continue;
        }
        let Some(attachment) = info.attachment(&reference) else {
            continue;
        };
        let name = attachment.name.clone();
        let bytes = match zips.read(attachment.at, MAX_FILE_SIZE as u64) {
            Ok(bytes) => bytes,
            Err(error) => {
                ctx.report_skipped(&name, Some(ImportText::Text(error.to_string())));
                continue;
            }
        };
        match sink.save_attachment(&note_id, &name, &bytes) {
            Ok(saved) => {
                rewrites.push((reference, saved));
                ctx.report_attachment();
            }
            Err(error) => ctx.report_skipped(&name, Some(ImportText::Text(error.0))),
        }
    }
    let content = rewrite_refs(&converted.body, &rewrites)?;
    sink.create_note(ImportedNote {
        id: Some(note_id),
        title: page.title.clone(),
        content,
        folder: Some(folder),
        tags: converted.tags,
        properties: converted.properties,
        created: page.created.clone(),
        modified: page.modified.clone(),
    })
    .map_err(|error| error.0)
}

/// Each saved ref rewritten, in one pass over the body: an image's `](ref)` takes the saved
/// path, url-encoded; any other file's whole `![alt](ref)` or `[text](ref)` becomes its file
/// block. Electron replaced ref by ref, a pass over the body each.
fn rewrite_refs(body: &str, saved: &[(String, SavedAttachment)]) -> Result<String, String> {
    if saved.is_empty() {
        return Ok(body.to_owned());
    }
    let patterns: Vec<String> = saved
        .iter()
        .map(|(reference, saved)| {
            if saved.kind == AttachmentKind::Image {
                format!(r"\]\({}\)", regex::escape(reference))
            } else {
                format!(r"!?\[[^\]]*\]\({}\)", regex::escape(reference))
            }
        })
        .collect();
    let regex = RegexBuilder::new(&format!("(?:{})", patterns.join(")|(?:")))
        .size_limit(64 * 1024 * 1024)
        .build()
        .map_err(|_| "Too many attachments to import on one page".to_owned())?;
    let by_ref: HashMap<&str, &SavedAttachment> = saved
        .iter()
        .map(|(reference, saved)| (reference.as_str(), saved))
        .collect();
    Ok(regex
        .replace_all(body, |caps: &Captures<'_>| {
            let whole = &caps[0];
            // The text holds no `]`, so the ref follows the first `](`.
            let at = whole.find("](").map_or(0, |at| at + 2);
            let reference = &whole[at..whole.len() - 1];
            match by_ref.get(reference) {
                Some(saved) if saved.kind == AttachmentKind::Image => {
                    format!("]({})", encode_attachment_url(&saved.path))
                }
                Some(saved) => attachment_markdown(saved),
                None => whole.to_owned(),
            }
        })
        .into_owned())
}
