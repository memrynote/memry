//! Raindrop's `saveBookmark` (`raindrop-importer.ts:40-71`): the bookmark lands in the Inbox as
//! a `link` with its tags in one transaction with its outbox row (`insertItemWithTags`),
//! `complete` and captured by `api`, then goes into search and is announced
//! (`emitCapturedAndSync`). Only an `http://` or `https://` URL then queues the article job,
//! which later fills the item's text from the page and keeps the export's title and tags. A job
//! that is not queued leaves the export's note and excerpt as the text, with a warning: the
//! bookmark is in.

use std::sync::Arc;

use memry_core::api::inbox::Inbox;
use memry_core::domain::inbox::write::ImportedLink;
use serde_json::json;

use super::{CoreSink, failed};
use crate::import::task_writes::ImportWriteEvent;
use crate::import::{ImportedBookmark, SinkError};
use crate::services::inbox_jobs::{InboxJobType, InboxJobs};

/// The Inbox a run writes bookmarks into, and the job runner that fetches their articles;
/// `None` when the app runs none.
pub struct ImportInbox {
    pub inbox: Arc<Inbox>,
    pub jobs: Option<Arc<InboxJobs>>,
}

impl CoreSink {
    pub(super) fn bookmark(&self, bookmark: ImportedBookmark) -> Result<(), SinkError> {
        let meta = bookmark.metadata;
        let url = bookmark.source_url;
        let link = ImportedLink {
            title: bookmark.title,
            content: bookmark.content,
            source_url: url.clone(),
            created_at: bookmark.created_at,
            metadata: json!({
                "url": meta.url,
                "excerpt": meta.excerpt,
                "note": meta.note,
                "folder": meta.folder,
                "favorite": meta.favorite,
                "heroImage": meta.hero_image,
                "highlights": meta.highlights,
            }),
            tags: bookmark.tags,
            capture_source: "api".to_owned(),
        };
        let item = self.inbox.inbox.import_link(link).map_err(failed)?;
        if let Err(error) = self.open.search.refresh_inbox_item(&item.id) {
            tracing::warn!(scope = "import", item_id = item.id, %error, "an imported link is not in search yet");
        }
        self.writes.announce(ImportWriteEvent::InboxCaptured {
            item_id: item.id.clone(),
        });
        if is_web_url(&url) {
            self.queue_article(&item.id);
        }
        Ok(())
    }

    fn queue_article(&self, item_id: &str) {
        let Some(jobs) = &self.inbox.jobs else {
            tracing::warn!(
                scope = "import",
                item_id,
                "no job runner: an imported link's article is not fetched"
            );
            return;
        };
        if let Err(error) = jobs.enqueue(&self.open, item_id, InboxJobType::ArticleExtract) {
            tracing::warn!(scope = "import", item_id, %error, "an imported link's article job was not queued");
        }
    }
}

/// `/^https?:\/\//i`.
fn is_web_url(url: &str) -> bool {
    let starts = |scheme: &str| {
        url.get(..scheme.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(scheme))
    };
    starts("http://") || starts("https://")
}

#[cfg(test)]
mod tests {
    use super::is_web_url;

    #[test]
    fn only_an_http_or_https_url_fetches_its_article() {
        for url in ["http://a.example", "HTTPS://a.example/x", "hTtP://a"] {
            assert!(is_web_url(url), "{url}");
        }
        for url in [
            "ftp://a.example",
            " https://a.example",
            "https:/a.example",
            "javascript:alert(1)",
            "httpsé://a",
            "",
        ] {
            assert!(!is_web_url(url), "{url}");
        }
    }
}
