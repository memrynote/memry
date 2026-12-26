//! `importPage`: one fetched page to one note, its images, files and ink saved first under the
//! note's id. The note is created once, with its final body. When the page fails after saving
//! attachments, they are discarded so no file stays that no note names.

use std::future::Future;

use base64::Engine;
use base64::alphabet::STANDARD;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use memry_core::markdown::frontmatter::YamlMap;

use super::{EXTRA_EXTENSIONS, Run};
use crate::attachments::{
    AttachmentKind, MAX_FILE_SIZE, SavedAttachment, extension, format_size, is_allowed_extension,
};
use crate::import::assets::attachment_markdown;
use crate::import::html_md::HtmlMdError;
use crate::import::messages::{self, ImportText};
use crate::import::onenote::error::OneNoteError;
use crate::import::onenote::inkml::inkml_to_svg;
use crate::import::onenote::map_tree::PagePlan;
use crate::import::onenote::multipart::split_page_content;
use crate::import::onenote::page_dom::{PageDom, sanitize_ocr_text};
use crate::import::onenote::page_html::{
    extension_for_mime, extract_data_images, prepare_page_html,
};
use crate::import::{ImportedNote, SinkError};

const SCOPE: &str = "OneNoteImport";

pub(super) enum PageError {
    Cancelled,
    /// The page's failed-item error.
    Failed(String),
}

impl From<HtmlMdError> for PageError {
    fn from(error: HtmlMdError) -> Self {
        Self::Failed(error.to_string())
    }
}

/// What a page saved and skipped, reported once its note is written.
#[derive(Default)]
struct Assets {
    saved: Vec<SavedAttachment>,
    skipped: Vec<(String, String)>,
}

impl Assets {
    /// Tracks a file as soon as the sink has saved it, before any step that can fail the page,
    /// so the page's cleanup always finds it.
    fn kept(
        &mut self,
        saved: Result<SavedAttachment, SinkError>,
    ) -> Result<SavedAttachment, String> {
        let saved = saved.map_err(|error| error.0)?;
        self.saved.push(saved.clone());
        Ok(saved)
    }

    fn skip(&mut self, item: &str, reason: impl Into<String>) {
        self.skipped.push((item.to_owned(), reason.into()));
    }
}

impl Run<'_> {
    pub(super) fn page(&mut self, plan: &PagePlan) -> Result<(), PageError> {
        let graph = self.graph.clone();
        let raw = self.call(graph.page_content(&plan.page_id))?;
        let note_id = self.sink.new_note_id();
        let mut assets = Assets::default();
        let written = self.write_page(plan, &raw, &note_id, &mut assets);
        if written.is_err() {
            if !assets.saved.is_empty() {
                self.sink.discard_attachments(&note_id, &assets.saved);
            }
            return written;
        }
        // Per-file outcomes only after the note landed, so a page that fails later leaves no
        // counts behind.
        for _ in &assets.saved {
            self.ctx.report_attachment();
        }
        for (item, reason) in assets.skipped {
            self.ctx
                .report_skipped(&item, Some(ImportText::Text(reason)));
        }
        Ok(())
    }

    /// A Graph call waited on from this thread; a cancelled one is [`PageError::Cancelled`].
    fn call<T>(
        &mut self,
        call: impl Future<Output = Result<T, OneNoteError>>,
    ) -> Result<T, PageError> {
        match Self::wait(self.ctx, &mut self.notices, &self.runtime, call) {
            Ok(answer) => Ok(answer),
            Err(OneNoteError::Cancelled) => Err(PageError::Cancelled),
            Err(error) => Err(PageError::Failed(error.to_string())),
        }
    }

    fn cancelled(&self) -> Result<(), PageError> {
        if self.ctx.is_cancelled() {
            return Err(PageError::Cancelled);
        }
        Ok(())
    }

    /// `persistAttachment`: downloads and saves one file; `None` when the download failed.
    fn download(
        &mut self,
        assets: &mut Assets,
        note_id: &str,
        url: &str,
        file_name: &str,
        extra_allowed: bool,
    ) -> Result<Option<Result<SavedAttachment, String>>, PageError> {
        let graph = self.graph.clone();
        let bytes = match Self::wait(
            self.ctx,
            &mut self.notices,
            &self.runtime,
            graph.binary(url),
        ) {
            Ok(bytes) => bytes,
            Err(OneNoteError::Cancelled) => return Err(PageError::Cancelled),
            // Refused by its length before the rest is read: no file over the limit is saved.
            Err(OneNoteError::TooLarge { .. }) => {
                let limit = format_size(MAX_FILE_SIZE);
                return Ok(Some(Err(format!("attachment is over the {limit} limit"))));
            }
            Err(error) => {
                tracing::warn!(scope = SCOPE, "attachment download failed: {error}");
                return Ok(None);
            }
        };
        let saved = if extra_allowed {
            self.sink
                .save_attachment_allowing(note_id, file_name, &bytes, EXTRA_EXTENSIONS)
        } else {
            self.sink.save_attachment(note_id, file_name, &bytes)
        };
        Ok(Some(assets.kept(saved)))
    }

    fn write_page(
        &mut self,
        plan: &PagePlan,
        raw: &str,
        note_id: &str,
        assets: &mut Assets,
    ) -> Result<(), PageError> {
        let parts = split_page_content(raw);
        let prepared = prepare_page_html(&parts.html);
        let (html, data_images) = extract_data_images(&prepared);
        let mut page = PageDom::parse(&html)?;
        let tags = page.transform()?;
        let include = self.options.include_incompatible_attachments;

        // ---- File attachments (`<object data-attachment>`) ----
        for file in page.collect_file_attachments()? {
            self.cancelled()?;
            let name = &file.original_name;
            let ext = extension(name).to_ascii_lowercase();
            let extra_ok = include && EXTRA_EXTENSIONS.contains(&ext.as_str());
            if !is_allowed_extension(&ext) && !extra_ok {
                assets.skip(
                    name,
                    if include {
                        format!("attachment type \".{ext}\" is not supported")
                    } else {
                        format!(
                            "attachment type \".{ext}\" needs \"include incompatible attachments\""
                        )
                    },
                );
                page.doc.remove(file.el);
                continue;
            }
            self.ctx
                .status(messages::onenote_downloading_attachment(name));
            match self.download(assets, note_id, &file.url, name, extra_ok)? {
                Some(Ok(saved)) => {
                    // Images embed inline; other files become a file block.
                    page.replace_with_paragraph_text(file.el, &attachment_markdown(&saved))?;
                }
                outcome => {
                    assets.skip(name, failure(outcome));
                    page.doc.remove(file.el);
                }
            }
        }

        // ---- Remote images (Graph resources) ----
        for (n, image) in page.collect_remote_images()?.into_iter().enumerate() {
            self.cancelled()?;
            let ext = match image.mime.as_deref() {
                Some(mime) if !mime.is_empty() => extension_for_mime(mime),
                _ => "png".to_owned(),
            };
            let file_name = format!("{} image {}.{ext}", plan.title, n + 1);
            self.ctx
                .status(messages::onenote_downloading_attachment(&file_name));
            match self.download(assets, note_id, &image.url, &file_name, include)? {
                Some(Ok(saved)) => {
                    if saved.kind == AttachmentKind::Image {
                        page.doc.set_attribute(image.el, "src", &saved.path);
                        let alt = if image.alt.is_empty() {
                            "image"
                        } else {
                            &image.alt
                        };
                        page.doc.set_attribute(image.el, "alt", alt);
                    } else {
                        // A format the editor cannot show (EMF/TIFF clipboard art) stays a file
                        // block, not a broken image.
                        page.replace_with_paragraph_text(image.el, &attachment_markdown(&saved))?;
                    }
                }
                outcome => {
                    assets.skip(&file_name, failure(outcome));
                    page.doc.remove(image.el);
                }
            }
        }

        // ---- Inline data-URI images, lifted by the pre-pass ----
        let placeholders: Vec<String> = data_images.iter().map(|i| i.placeholder.clone()).collect();
        let found = page.placeholder_images(&placeholders)?;
        for (image, el) in data_images.iter().zip(found) {
            self.cancelled()?;
            let file_name = format!("{}.{}", image.placeholder, extension_for_mime(&image.mime));
            let Some(el) = el else {
                // An earlier pass dropped the placeholder: no bytes nothing names.
                assets.skip(&file_name, "image was removed during conversion");
                continue;
            };
            let saved = node_base64(&image.base64)
                .map_err(|_| "could not save image".to_owned())
                .and_then(|bytes| {
                    assets.kept(self.sink.save_attachment(note_id, &file_name, &bytes))
                });
            match saved {
                Ok(saved) => {
                    page.doc.set_attribute(el, "src", &saved.path);
                    let raw_alt = page.doc.get_attribute(el, "alt").unwrap_or_default();
                    let alt = sanitize_ocr_text(&raw_alt);
                    let alt = if alt.is_empty() {
                        "image".to_owned()
                    } else {
                        alt
                    };
                    page.doc.set_attribute(el, "alt", &alt);
                }
                Err(reason) => {
                    page.doc.remove(el);
                    assets.skip(&file_name, reason);
                }
            }
        }

        // ---- Handwriting and drawings: InkML to one SVG attachment ----
        let mut ink = String::new();
        if !parts.inkml.is_empty()
            && let Some(svg) = inkml_to_svg(&parts.inkml)
        {
            let ink_name = format!("{} - Ink.svg", plan.title);
            let saved = self
                .sink
                .save_attachment(note_id, &ink_name, svg.as_bytes());
            match assets.kept(saved) {
                // OneNote merges a page's ink into one block; it goes after the text.
                Ok(saved) => ink = format!("\n\n{}", attachment_markdown(&saved)),
                Err(reason) => assets.skip(&ink_name, reason),
            }
        }

        let content = page.to_markdown()? + &ink;
        self.sink
            .create_note(ImportedNote {
                id: Some(note_id.to_owned()),
                title: plan.title.clone(),
                content,
                folder: Some(plan.folder.clone()),
                tags,
                properties: YamlMap::new(),
                created: plan.created.clone(),
                modified: plan.modified.clone(),
            })
            .map_err(|error| PageError::Failed(error.0))
    }
}

/// `Buffer.from(text, 'base64')`: white space and other bytes outside the alphabet are
/// skipped, the URL-safe `-` and `_` read as `+` and `/`, the first `=` ends the data, padding
/// is optional, and a lone trailing character is dropped.
fn node_base64(text: &str) -> Result<Vec<u8>, base64::DecodeError> {
    let mut clean: Vec<u8> = Vec::with_capacity(text.len());
    for b in text.bytes() {
        match b {
            b'=' => break,
            b'-' => clean.push(b'+'),
            b'_' => clean.push(b'/'),
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'+' | b'/' => clean.push(b),
            _ => {}
        }
    }
    if clean.len() % 4 == 1 {
        clean.pop();
    }
    let lenient = GeneralPurposeConfig::new()
        .with_decode_padding_mode(DecodePaddingMode::RequireNone)
        .with_decode_allow_trailing_bits(true);
    GeneralPurpose::new(&STANDARD, lenient).decode(clean)
}

/// The skip reason of a download that saved nothing.
fn failure(outcome: Option<Result<SavedAttachment, String>>) -> String {
    match outcome {
        Some(Err(reason)) => reason,
        _ => "download failed".to_owned(),
    }
}
