//! `Inbox` article extraction and writes (`domain::inbox::ingest`): the browser
//! extension's capture, desktop's article-extract job, and native on-device
//! article extraction for mobile shells. Split from `inbox_write.rs`
//! (600-line ceiling).

use memry_web::web::extract::{ExtractionStatus, extract_article_sync};

use crate::api::errors::StorageError;
use crate::api::inbox::Inbox;
use crate::api::inbox_records::InboxItemRecord;
use crate::api::inbox_write::InboxCaptureOutcome;
use crate::domain::inbox::ingest::{
    self, InboxArticle, InboxArticleFiles, InboxArticleProperties, InboxExtractionStatus,
};

/// `MAX_HTML_SIZE`: matches desktop's `web_fetch::MAX_HTML_BYTES` and iOS's
/// `PageHeadFetch.articleLimit` (10 MiB). Inputs past this cap fail closed
/// (`None`) before DOM parsing allocates.
pub const MAX_ARTICLE_HTML_BYTES: usize = 10 * 1024 * 1024;

/// Dedicated 2 MiB stack for DOM/Defuddle recursion (matching `memry-web`'s
/// `on_small_stack` depth guards). iOS Swift Concurrency worker threads have a
/// 512 KiB stack, which deep HTML at `PAGE_MAX_DEPTH` can exhaust in Debug builds.
const ARTICLE_EXTRACT_STACK_BYTES: usize = 2 * 1024 * 1024;

/// Extract a readable article from fetched HTML with `memry-web` (Defuddle,
/// `useAsync: false`, no network). Returns `None` when `html` is blank or
/// exceeds [`MAX_ARTICLE_HTML_BYTES`], when extraction fails, or when no
/// non-empty markdown is produced.
#[uniffi::export]
pub fn extract_article_html(html: String, url: String, now: String) -> Option<InboxArticle> {
    if html.len() > MAX_ARTICLE_HTML_BYTES {
        tracing::warn!(
            bytes = html.len(),
            limit = MAX_ARTICLE_HTML_BYTES,
            "article HTML exceeds size limit"
        );
        return None;
    }
    if html.trim().is_empty() {
        return None;
    }
    let handle = std::thread::Builder::new()
        .name("memry-article-extract".to_owned())
        .stack_size(ARTICLE_EXTRACT_STACK_BYTES)
        .spawn(move || extract_article_sync(&html, &url, &now))
        .map_err(|error| {
            tracing::error!(%error, "could not spawn article extraction thread");
        })
        .ok()?;
    let capture = handle.join().ok()?;
    if capture.extraction_status == ExtractionStatus::Failed
        || capture.content_markdown.trim().is_empty()
    {
        return None;
    }
    Some(InboxArticle {
        url: capture.url,
        content_markdown: capture.content_markdown,
        excerpt: capture.excerpt,
        extraction_status: match capture.extraction_status {
            ExtractionStatus::Full => InboxExtractionStatus::Full,
            ExtractionStatus::Partial => InboxExtractionStatus::Partial,
            ExtractionStatus::Failed => InboxExtractionStatus::Failed,
        },
        properties: InboxArticleProperties {
            title: capture.properties.title,
            source: capture.properties.source,
            author: capture.properties.author,
            published: capture.properties.published,
            created: capture.properties.created,
            description: capture.properties.description,
        },
        hero_image: capture.hero_image,
    })
}

#[uniffi::export]
impl Inbox {
    /// A new capture `item_id` from an article whose files the shell stored
    /// under `attachments/inbox/<item_id>/` (mint the id with `new_id`).
    /// `tags` `nil` gives `clippings`. A retry with an id already captured
    /// returns that capture unchanged with `duplicate = true`.
    pub fn capture_article(
        &self,
        item_id: String,
        article: InboxArticle,
        files: InboxArticleFiles,
        tags: Option<Vec<String>>,
        capture_source: String,
    ) -> Result<InboxCaptureOutcome, StorageError> {
        self.write(move |conn, device, now| {
            ingest::capture_article(
                conn,
                &item_id,
                &article,
                &files,
                tags.as_deref(),
                &capture_source,
                device,
                now,
            )
            .map(Into::into)
        })
    }

    /// The live capture `item_id` enriched with an article; `hero_path` is
    /// the downloaded hero under its folder, if any.
    pub fn enrich_article(
        &self,
        item_id: String,
        article: InboxArticle,
        hero_path: Option<String>,
    ) -> Result<InboxItemRecord, StorageError> {
        self.item(move |conn, device, now| {
            ingest::enrich_article(conn, &item_id, &article, hero_path.as_deref(), device, now)
        })
    }
}
