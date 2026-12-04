//! `vault_view_file` (FB-002): one image, or one page of a PDF, from the vault as image content
//! the model can look at. The port of Electron's `tools/file-view.ts`: images are downscaled by
//! the image service (`prepareViewImage`), PDF pages rendered by the worker the file text runner
//! reads with (`pdf-host.ts`).

use std::io::Read;
use std::path::PathBuf;
use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_media::MAX_IMAGE_BYTES;
use serde_json::{Map, Value, json};

use super::{DesktopToolHost, arg, internal};
use crate::agent::mcp::{ToolError, ToolErrorCode, ToolImage, ToolReply};
use crate::services::file_text::PdfReader;
use crate::services::image_processing::{ImageService, ViewImage};
use crate::session::OpenVault;
use crate::shell::file_open::{OpenError, Resolution};
use crate::vault::file_types::{extension, file_type_of_extension};
use crate::vault::paths::{open_vault_file, resolve_vault_file};

pub const TOOL: &str = "vault_view_file";

/// The long edge of every image sent to a model (FB-002 Decision 1).
pub const VIEW_IMAGE_MAX_EDGE: u32 = 1568;

/// Where a note's attachments live: `attachments/<noteId>/` (vault/attachments.ts).
const ATTACHMENTS_DIR: &str = "attachments";

/// What the tool reads with: the image service, and the PDF worker when the app has one.
#[derive(Clone)]
pub struct FileViewer {
    pub images: Arc<ImageService>,
    pub pdf: Option<Arc<dyn PdfReader>>,
}

/// The file to show, resolved and checked against the vault.
struct ViewTarget {
    id: String,
    title: String,
    attachment: Option<String>,
    /// Vault-relative, with forward slashes.
    file: String,
    file_type: &'static str,
}

impl DesktopToolHost {
    /// Gives the host what `vault_view_file` reads with; without it the tool is not available.
    pub fn with_file_view(mut self, viewer: FileViewer) -> Self {
        self.viewer = Some(viewer);
        self
    }

    pub(super) async fn view_file(&self, args: Value) -> Result<ToolReply, ToolError> {
        let open = self.open_vault()?;
        let Some(viewer) = self.viewer.clone() else {
            return Err(ToolError::new(
                ToolErrorCode::Internal,
                format!("{TOOL} is not available in this build yet."),
            ));
        };
        let id = arg(&args, "id").unwrap_or_default().to_owned();
        let attachment = arg(&args, "attachment").map(str::to_owned);
        let page = args
            .get("page")
            .and_then(Value::as_u64)
            .map(|page| u32::try_from(page).unwrap_or(u32::MAX));
        let row_open = open.clone();
        let row_id = id.clone();
        let row =
            tokio::task::spawn_blocking(move || row_open.vault.note_files().listed_by_id(&row_id))
                .await
                .map_err(internal)?
                .map_err(internal)?;
        let Some(row) = row else {
            return Err(error(
                ToolErrorCode::NotFound,
                format!("Note {id} not found"),
                json!({ "id": id }),
            ));
        };
        let file_type = if row.file_type.is_empty() {
            "markdown".to_owned()
        } else {
            row.file_type
        };
        let target = resolve_target(row.id, row.title, row.path, &file_type, attachment)?;
        if target.file_type == "image" {
            if let Some(page) = page {
                return Err(error(
                    ToolErrorCode::Validation,
                    "page is only for PDFs; leave it out for an image.",
                    json!({ "id": target.id, "page": page }),
                ));
            }
            view_image(&viewer, &open, target).await
        } else {
            view_pdf_page(&viewer, &open, target, page.unwrap_or(1)).await
        }
    }
}

fn error(code: ToolErrorCode, message: impl Into<String>, details: Value) -> ToolError {
    let details = match details {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    ToolError::new(code, message).with_details(details)
}

fn viewable_type(file_type: Option<&str>) -> Option<&'static str> {
    match file_type {
        Some("image") => Some("image"),
        Some("pdf") => Some("pdf"),
        _ => None,
    }
}

/// `isPlainFileName`: one name, no separators, not hidden. On Windows `path.basename` also drops
/// a drive prefix (`C:photo.png`), so a colon is refused there too.
fn is_plain_file_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.contains('/')
        && !name.contains('\\')
        && !(cfg!(windows) && name.contains(':'))
}

fn resolve_target(
    id: String,
    title: String,
    path: String,
    file_type: &str,
    attachment: Option<String>,
) -> Result<ViewTarget, ToolError> {
    let Some(name) = attachment else {
        if let Some(viewable) = viewable_type(Some(file_type)) {
            return Ok(ViewTarget {
                file: path,
                id,
                title,
                attachment: None,
                file_type: viewable,
            });
        }
        let what = if file_type == "markdown" {
            "a markdown note".to_owned()
        } else {
            format!("a filed {file_type} file, not an image or PDF")
        };
        return Err(error(
            ToolErrorCode::Validation,
            format!(
                "{id} is {what}. vault_view_file shows filed images and PDF pages; for an image or \
                 PDF a markdown note embeds, pass the note id and its file name as attachment."
            ),
            json!({ "id": id, "file_type": file_type }),
        ));
    };

    if file_type != "markdown" {
        return Err(error(
            ToolErrorCode::Validation,
            format!(
                "attachment needs the id of a markdown note; {id} is a filed {file_type} file."
            ),
            json!({ "id": id, "file_type": file_type }),
        ));
    }
    if !is_plain_file_name(&name) {
        return Err(error(
            ToolErrorCode::Validation,
            "attachment must be a file name in the note's attachments folder, such as \"photo.png\".",
            json!({ "id": id, "attachment": name }),
        ));
    }
    let kind = file_type_of_extension(&extension(&name));
    let Some(viewable) = viewable_type(kind.map(|kind| kind.as_str())) else {
        return Err(error(
            ToolErrorCode::Validation,
            format!("{name} is not an image or a PDF. vault_view_file shows images and PDF pages."),
            json!({ "id": id, "attachment": name }),
        ));
    };
    Ok(ViewTarget {
        file: format!("{ATTACHMENTS_DIR}/{id}/{name}"),
        id,
        title,
        attachment: Some(name),
        file_type: viewable,
    })
}

impl ViewTarget {
    fn details(&self) -> Value {
        let mut details = json!({ "id": self.id });
        if let Some(attachment) = &self.attachment {
            details["attachment"] = json!(attachment);
        }
        details
    }

    fn outside_vault(&self) -> ToolError {
        error(
            ToolErrorCode::PermissionDenied,
            format!(
                "{} points outside the vault. vault_view_file reads only files inside the vault.",
                self.file
            ),
            self.details(),
        )
    }

    fn not_in_vault(&self) -> ToolError {
        error(
            ToolErrorCode::NotFound,
            format!("{} is not in the vault.", self.file),
            self.details(),
        )
    }

    fn unreadable(&self, reason: impl std::fmt::Display) -> ToolError {
        error(
            ToolErrorCode::Validation,
            format!("{} could not be read: {reason}", self.file),
            json!({ "id": self.id }),
        )
    }

    /// `identity`: what the reply says it shows.
    fn identity(&self) -> Map<String, Value> {
        let mut reply = Map::new();
        reply.insert("id".to_owned(), json!(self.id));
        reply.insert("title".to_owned(), json!(self.title));
        if let Some(attachment) = &self.attachment {
            reply.insert("attachment".to_owned(), json!(attachment));
        }
        reply.insert("file".to_owned(), json!(self.file));
        reply.insert("file_type".to_owned(), json!(self.file_type));
        reply
    }
}

/// An image's bytes, read through the file the vault check opened. Read up to one byte past the
/// decoder's cap, so a larger file fails the decode rather than filling memory.
fn read_image(vault: &std::path::Path, target: &ViewTarget) -> Result<Vec<u8>, ToolError> {
    let file = match open_vault_file(vault, &target.file) {
        Ok(Some(file)) => file,
        Ok(None) | Err(OpenError::NotRegular) => return Err(target.not_in_vault()),
        Err(OpenError::Outside) => return Err(target.outside_vault()),
        Err(other) => return Err(target.unreadable(other)),
    };
    let mut bytes = Vec::new();
    file.take(MAX_IMAGE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| target.unreadable(error))?;
    Ok(bytes)
}

/// `locatePdf`: the PDF's path for the worker, which opens it by name.
fn locate_pdf(vault: &std::path::Path, target: &ViewTarget) -> Result<PathBuf, ToolError> {
    match resolve_vault_file(vault, &target.file) {
        Ok(Resolution::Outside) => Err(target.outside_vault()),
        Ok(Resolution::Inside(path)) if path.is_file() => Ok(path),
        _ => Err(target.not_in_vault()),
    }
}

fn image_part(image: &ViewImage) -> ToolImage {
    ToolImage {
        data: STANDARD.encode(&image.data),
        mime_type: image.mime_type.to_owned(),
    }
}

async fn prepare(
    viewer: &FileViewer,
    target: &ViewTarget,
    bytes: Vec<u8>,
) -> Result<ViewImage, ToolError> {
    viewer
        .images
        .prepare_view_image(bytes, VIEW_IMAGE_MAX_EDGE)
        .await
        .map_err(|error| target.unreadable(error))
}

async fn view_image(
    viewer: &FileViewer,
    open: &OpenVault,
    target: ViewTarget,
) -> Result<ToolReply, ToolError> {
    let vault = open.path.clone();
    let (bytes, target) =
        tokio::task::spawn_blocking(move || (read_image(&vault, &target), target))
            .await
            .map_err(internal)?;
    let image = prepare(viewer, &target, bytes?).await?;
    let downscaled = if image.width != image.source_width || image.height != image.source_height {
        format!(
            ", downscaled from {} x {} px",
            image.source_width, image.source_height
        )
    } else {
        String::new()
    };
    let mut reply = target.identity();
    reply.insert("mime_type".to_owned(), json!(image.mime_type));
    reply.insert("width".to_owned(), json!(image.width));
    reply.insert("height".to_owned(), json!(image.height));
    reply.insert("source_width".to_owned(), json!(image.source_width));
    reply.insert("source_height".to_owned(), json!(image.source_height));
    reply.insert(
        "message".to_owned(),
        json!(format!(
            "The image follows as image content at {} x {} px{downscaled}.",
            image.width, image.height
        )),
    );
    Ok(ToolReply {
        image: Some(image_part(&image)),
        ..ToolReply::new(Value::Object(reply))
    })
}

/// What the worker answered for one page.
enum Rendered {
    Png { png: Vec<u8>, page_count: u32 },
    PastEnd { page_count: u32 },
}

async fn view_pdf_page(
    viewer: &FileViewer,
    open: &OpenVault,
    target: ViewTarget,
    page: u32,
) -> Result<ToolReply, ToolError> {
    let vault = open.path.clone();
    let pdf = viewer.pdf.clone();
    let (rendered, target) = tokio::task::spawn_blocking(move || {
        (render(pdf.as_deref(), &vault, &target, page), target)
    })
    .await
    .map_err(internal)?;
    let (png, page_count) = match rendered? {
        Rendered::Png { png, page_count } => (png, page_count),
        Rendered::PastEnd { page_count } => {
            return Err(error(
                ToolErrorCode::Validation,
                format!(
                    "{} has {page_count} pages; page {page} does not exist.",
                    target.file
                ),
                json!({ "id": target.id, "page": page, "page_count": page_count }),
            ));
        }
    };
    let image = prepare(viewer, &target, png).await?;
    let mut reply = target.identity();
    reply.insert("page".to_owned(), json!(page));
    reply.insert("page_count".to_owned(), json!(page_count));
    reply.insert("mime_type".to_owned(), json!(image.mime_type));
    reply.insert("width".to_owned(), json!(image.width));
    reply.insert("height".to_owned(), json!(image.height));
    reply.insert(
        "message".to_owned(),
        json!(format!(
            "Page {page} of {page_count} follows as image content at {} x {} px.",
            image.width, image.height
        )),
    );
    Ok(ToolReply {
        image: Some(image_part(&image)),
        ..ToolReply::new(Value::Object(reply))
    })
}

/// Holds the PDF reader out of background QoS until dropped ([`PdfReader::foreground`]).
struct Lifted<'a>(&'a dyn PdfReader);

impl Drop for Lifted<'_> {
    fn drop(&mut self) {
        self.0.foreground(false);
    }
}

/// Opens the PDF, renders `page` at the view edge and closes it, whatever happened. The worker's
/// child runs in background QoS for the file text runner, and the agent waits on this view, so
/// the child is lifted until the document is closed.
fn render(
    pdf: Option<&dyn PdfReader>,
    vault: &std::path::Path,
    target: &ViewTarget,
    page: u32,
) -> Result<Rendered, ToolError> {
    let path = locate_pdf(vault, target)?;
    let Some(pdf) = pdf else {
        return Err(target.unreadable("PDF reading is not available in this build"));
    };
    pdf.foreground(true);
    let _lifted = Lifted(pdf);
    let document = pdf.open(&path).map_err(|error| target.unreadable(error))?;
    let page_count = document.page_count();
    let rendered = if page > page_count {
        Ok(Rendered::PastEnd { page_count })
    } else {
        document
            .render_page(page, VIEW_IMAGE_MAX_EDGE)
            .map(|png| Rendered::Png { png, page_count })
            .map_err(internal)
    };
    if let Err(error) = document.close() {
        tracing::warn!(scope = "AgentTools", %error, "closing a viewed PDF failed");
    }
    rendered
}
