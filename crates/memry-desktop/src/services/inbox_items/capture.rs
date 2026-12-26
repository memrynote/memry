//! The link capture commands of `ipc/inbox-handlers.ts`: `inbox:capture-link`
//! (`CaptureLinkSchema`, then `createInboxCommands().captureLink` of `domain-inbox/commands.ts`),
//! the checks of `inbox:retry-metadata` (`retryMetadata`), and the answer of `inbox:preview-link`.
//! The row and the job queue are the core's; the fetch is `InboxJobs`'.

use memry_core::api::errors::StorageError;
use memry_core::domain::inbox::urls;
use serde::{Deserialize, Serialize};

use super::{CAPTURE_SOURCES, CaptureResponse, InboxItems, invalid, respond, units};
use crate::services::web_fetch::{UrlMetadata, is_bot_page_title};

/// `CaptureLinkSchema`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CaptureLinkInput {
    pub url: String,
    #[serde(default)]
    #[specta(optional)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub force: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub source: Option<String>,
}

/// `CaptureLinkSchema.parse`: a refusal rejects the call, as zod's throw does.
pub fn check_capture_link(input: &CaptureLinkInput) -> Result<(), StorageError> {
    if units(&input.url) > 2000 {
        return Err(invalid("url must be at most 2000 characters"));
    }
    if let Some(tags) = &input.tags {
        if tags.len() > 20 {
            return Err(invalid("at most 20 tags"));
        }
        if tags.iter().any(|tag| units(tag) > 50) {
            return Err(invalid("a tag is at most 50 characters"));
        }
    }
    if let Some(source) = &input.source
        && !CAPTURE_SOURCES.contains(&source.as_str())
    {
        return Err(invalid(format!("`{source}` is not a capture source")));
    }
    Ok(())
}

/// The answer of `inbox:preview-link`: a field the page did not give is absent.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreviewView {
    pub title: String,
    pub domain: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub favicon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub site_name: Option<String>,
}

/// `inbox:preview-link` (`inbox-handlers.ts:203-226`): the page's title unless it is empty or a
/// bot page, else `titleFromUrl`; with no metadata (the fetch failed) only the title and domain.
pub fn link_preview(url: &str, metadata: Option<UrlMetadata>) -> LinkPreviewView {
    let domain = urls::domain(url).unwrap_or_else(|| url.to_owned());
    let Some(metadata) = metadata else {
        return LinkPreviewView {
            title: urls::title_from_url(url),
            domain,
            ..LinkPreviewView::default()
        };
    };
    let title = metadata
        .title
        .filter(|title| !title.is_empty() && !is_bot_page_title(title))
        .unwrap_or_else(|| urls::title_from_url(url));
    LinkPreviewView {
        title,
        domain,
        favicon: metadata.logo,
        image: metadata.image,
        description: metadata.description,
        site_name: metadata.publisher,
    }
}

impl InboxItems {
    /// `captureLink` after [`check_capture_link`]: a duplicate of a live capture answers it
    /// unless `force`; else a `link` (pending its metadata) or a `social` capture (complete).
    pub fn capture_link(&self, input: CaptureLinkInput) -> CaptureResponse {
        let outcome = self.inbox.capture_link_tagged(
            input.url,
            input.source,
            input.tags.unwrap_or_default(),
            input.force.unwrap_or(false),
        );
        self.indexed(respond(&self.shape(), outcome, "link capture refused"))
    }

    /// `retryMetadata`'s checks: the refusal Electron answers, or `None` when the capture is a
    /// link with a source URL.
    pub fn retry_metadata_refusal(&self, id: String) -> Result<Option<&'static str>, StorageError> {
        Ok(match self.inbox.get(id)? {
            None => Some("Item not found"),
            Some(item) if item.item_type != "link" => Some("Item is not a link"),
            Some(item) if item.source_url.as_deref().is_none_or(str::is_empty) => {
                Some("Item has no source URL")
            }
            Some(_) => None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_preview_takes_the_pages_fields_and_falls_back_to_the_url_for_a_bot_title() {
        let url = "https://www.example.com/posts/hello-world";
        let page = UrlMetadata {
            title: Some("Hello".into()),
            description: Some("About".into()),
            image: Some("https://cdn.example.com/a.png".into()),
            publisher: Some("Example".into()),
            logo: Some("https://example.com/icon.png".into()),
            ..UrlMetadata::default()
        };
        assert_eq!(
            link_preview(url, Some(page.clone())),
            LinkPreviewView {
                title: "Hello".into(),
                domain: "example.com".into(),
                favicon: Some("https://example.com/icon.png".into()),
                image: Some("https://cdn.example.com/a.png".into()),
                description: Some("About".into()),
                site_name: Some("Example".into()),
            }
        );
        for title in [Some("Just a moment...".into()), Some(String::new()), None] {
            let page = UrlMetadata {
                title,
                ..page.clone()
            };
            assert_eq!(link_preview(url, Some(page)).title, "Hello World");
        }
        let failed = link_preview(url, None);
        assert_eq!(
            (failed.title.as_str(), failed.domain.as_str()),
            ("Hello World", "example.com")
        );
        assert_eq!(failed.favicon, None);
        assert_eq!(link_preview("not a url", None).domain, "not a url");
    }
}
