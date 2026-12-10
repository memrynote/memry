//! The Microsoft Graph client of the OneNote importer (`onenote-graph.ts`): notebooks, section
//! groups, sections and pages (every `@odata.nextLink` followed), a page's HTML and InkML, and
//! the downloads of its images and files.
//!
//! Each request waits out a 429 for its `Retry-After` (a minute when absent, at most a minute,
//! ten rounds), retries a refused token once with a fresh one, and retries a failed connection or
//! a 5xx up to four times, a second longer each time. Only `https://graph.microsoft.com` receives
//! the token: a `nextLink` or download elsewhere is refused. Every body is read under a cap and
//! every request has a deadline.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc::UnboundedSender;
use tokio_util::sync::CancellationToken;

use super::auth::OneNoteAuth;
use super::error::OneNoteError;
use super::map_tree::{OneNoteNotebook, OneNotePage, OneNoteSection};
use super::page_dom::is_graph_resource_url;
use crate::http::{ReadError, read_capped};
use crate::uri::encode_uri_component;

pub const GRAPH_BASE: &str = "https://graph.microsoft.com/v1.0";
/// `MAX_BACKOFF_MS`.
const MAX_BACKOFF: Duration = Duration::from_secs(60);
/// `DEFAULT_BACKOFF_SECONDS`: OneNote rarely sends `Retry-After`; its limits reset per minute.
const DEFAULT_BACKOFF_SECONDS: f64 = 60.0;
pub const MAX_BACKOFF_ROUNDS: u32 = 10;
pub const MAX_TRANSIENT_RETRIES: u32 = 4;
/// Section groups nested deeper than this are not listed.
pub const MAX_GROUP_DEPTH: usize = 10;
/// `@odata.nextLink` pages of one listing: a server that links forever ends here.
pub const MAX_LIST_PAGES: usize = 1000;
/// One page of a listing (Graph pages at 20 to 100 items).
pub const MAX_LIST_BODY: usize = 16 * 1024 * 1024;
/// A page's HTML and InkML.
pub const MAX_PAGE_BODY: usize = 64 * 1024 * 1024;
/// One image or file attachment: the vault's attachment limit, so a larger one is refused by
/// its `Content-Length`, or as soon as its body passes the limit, instead of downloaded.
pub const MAX_BINARY_BODY: usize = crate::attachments::MAX_FILE_SIZE;
/// Each request, its body included: a listing, a page, an attachment. Electron's `fetch` had none.
const LIST_DEADLINE: Duration = Duration::from_secs(60);
const PAGE_DEADLINE: Duration = Duration::from_secs(120);
const BINARY_DEADLINE: Duration = Duration::from_secs(10 * 60);
/// The start of a failed answer's body that its error carries.
const ERROR_BODY_CHARS: usize = 200;
const SCOPE: &str = "OneNoteImport";

/// `OneNoteSectionSummaryDto`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OneNoteSectionSummaryDto {
    pub id: String,
    pub display_name: String,
}

/// `OneNoteSectionGroupDto`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OneNoteSectionGroupDto {
    pub id: String,
    pub display_name: String,
    pub sections: Vec<OneNoteSectionSummaryDto>,
    pub section_groups: Vec<OneNoteSectionGroupDto>,
}

/// `OneNoteNotebookDto`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OneNoteNotebookDto {
    pub id: String,
    pub display_name: String,
    pub sections: Vec<OneNoteSectionSummaryDto>,
    pub section_groups: Vec<OneNoteSectionGroupDto>,
}

impl OneNoteNotebookDto {
    /// `flattenNotebookSections`: every section of the notebook, each with the names of the
    /// section groups above it.
    pub fn sections(&self) -> Vec<OneNoteSection> {
        fn visit(
            notebook_id: &str,
            groups: &[OneNoteSectionGroupDto],
            own: &[OneNoteSectionSummaryDto],
            path: &[String],
            out: &mut Vec<OneNoteSection>,
        ) {
            out.extend(own.iter().map(|section| OneNoteSection {
                id: section.id.clone(),
                display_name: section.display_name.clone(),
                notebook_id: notebook_id.to_owned(),
                group_path: path.to_vec(),
            }));
            for group in groups {
                let mut path = path.to_vec();
                path.push(group.display_name.clone());
                visit(
                    notebook_id,
                    &group.section_groups,
                    &group.sections,
                    &path,
                    out,
                );
            }
        }
        let mut out = Vec::new();
        visit(
            &self.id,
            &self.section_groups,
            &self.sections,
            &[],
            &mut out,
        );
        out
    }
}

#[derive(Deserialize)]
struct ListAnswer<T> {
    value: Option<Vec<T>>,
    #[serde(rename = "@odata.nextLink")]
    next_link: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Named {
    id: String,
    display_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPage {
    id: String,
    title: Option<String>,
    created_date_time: Option<String>,
    last_modified_date_time: Option<String>,
    level: Option<f64>,
}

enum Parent<'a> {
    Notebook(&'a str),
    Group(&'a str),
}

#[derive(Clone)]
pub struct GraphClient {
    auth: Arc<OneNoteAuth>,
    cancel: CancellationToken,
    rate_limited: Option<UnboundedSender<()>>,
}

impl GraphClient {
    /// Every request stops with [`OneNoteError::Cancelled`] once `cancel` fires.
    pub fn new(auth: Arc<OneNoteAuth>, cancel: CancellationToken) -> Self {
        Self {
            auth,
            cancel,
            rate_limited: None,
        }
    }

    /// `onRateLimited`: `notice` gets a message each time a request starts waiting out a 429.
    pub fn with_rate_limit_notice(mut self, notice: UnboundedSender<()>) -> Self {
        self.rate_limited = Some(notice);
        self
    }

    async fn pause(&self, wait: Duration) -> Result<(), OneNoteError> {
        tokio::select! {
            () = tokio::time::sleep(wait) => Ok(()),
            () = self.cancel.cancelled() => Err(OneNoteError::Cancelled),
        }
    }

    /// `request`: one GET, with the retries above.
    async fn request(
        &self,
        url: &str,
        deadline: Duration,
    ) -> Result<reqwest::Response, OneNoteError> {
        // Graph's host on its default port only: the page mapper's check (a vector contract)
        // admits any port.
        let default_port = url::Url::parse(url).is_ok_and(|u| u.port().is_none());
        if !is_graph_resource_url(url) || !default_port {
            tracing::warn!(
                scope = SCOPE,
                "refused a Graph request off graph.microsoft.com:443"
            );
            return Err(OneNoteError::InvalidResponse);
        }
        let (mut rate_limited, mut transient, mut auth_retried) = (0, 0, false);
        let mut stale = None;
        loop {
            if self.cancel.is_cancelled() {
                return Err(OneNoteError::Cancelled);
            }
            let token = self.auth.access_token(stale.take().as_deref()).await?;
            let sent = tokio::select! {
                sent = self.auth.http.get(url).timeout(deadline).bearer_auth(token.as_str()).send() => sent,
                () = self.cancel.cancelled() => return Err(OneNoteError::Cancelled),
            };
            let response = match sent {
                Ok(response) => response,
                Err(error) => {
                    transient += 1;
                    if transient > MAX_TRANSIENT_RETRIES {
                        return Err(OneNoteError::Network(error.without_url()));
                    }
                    tracing::warn!(
                        scope = SCOPE,
                        attempt = transient,
                        "OneNote request failed, retrying"
                    );
                    self.pause(Duration::from_secs(transient.into())).await?;
                    continue;
                }
            };
            let status = response.status().as_u16();
            if status == 429 {
                rate_limited += 1;
                if rate_limited > MAX_BACKOFF_ROUNDS {
                    return Err(OneNoteError::RateLimited);
                }
                let wait = retry_after(response.headers().get(reqwest::header::RETRY_AFTER));
                if let Some(notice) = &self.rate_limited {
                    // A run that has stopped listening has nothing to show it on.
                    let _ = notice.send(());
                }
                tracing::warn!(
                    scope = SCOPE,
                    wait_ms = wait.as_millis() as u64,
                    "OneNote rate-limited"
                );
                self.pause(wait).await?;
                continue;
            }
            // Usually a token that expired mid-import: one retry with a fresh one.
            if status == 401 && !auth_retried {
                auth_retried = true;
                stale = Some(token.to_string());
                continue;
            }
            if status >= 500 && transient < MAX_TRANSIENT_RETRIES {
                transient += 1;
                tracing::warn!(scope = SCOPE, status, "OneNote server error, retrying");
                self.pause(Duration::from_secs(transient.into())).await?;
                continue;
            }
            return Ok(response);
        }
    }

    /// `requireOk`, then the body under `cap`.
    async fn read_ok(
        &self,
        url: &str,
        what: &'static str,
        cap: usize,
        deadline: Duration,
    ) -> Result<Vec<u8>, OneNoteError> {
        let response = self.request(url, deadline).await?;
        let status = response.status();
        let read = tokio::select! {
            read = read_capped(response, cap) => read,
            () = self.cancel.cancelled() => return Err(OneNoteError::Cancelled),
        };
        let body = match read {
            Ok(body) => body,
            Err(ReadError::TooLarge { cap }) if status.is_success() => {
                return Err(OneNoteError::TooLarge { cap });
            }
            Err(ReadError::Transport(error)) if status.is_success() => {
                return Err(OneNoteError::Network(error.without_url()));
            }
            Err(_) => Vec::new(),
        };
        if !status.is_success() {
            let body: String = String::from_utf8_lossy(&body)
                .chars()
                .take(ERROR_BODY_CHARS)
                .collect();
            return Err(OneNoteError::Http {
                what,
                status: status.as_u16(),
                body,
            });
        }
        Ok(body)
    }

    /// `listAll`: every item of every `@odata.nextLink` page.
    async fn list_all<T: DeserializeOwned>(&self, first: String) -> Result<Vec<T>, OneNoteError> {
        let mut out = Vec::new();
        let mut next = Some(first);
        let mut pages = 0;
        while let Some(url) = next {
            pages += 1;
            if pages > MAX_LIST_PAGES {
                tracing::warn!(
                    scope = SCOPE,
                    "a Graph listing linked past {MAX_LIST_PAGES} pages"
                );
                return Err(OneNoteError::InvalidResponse);
            }
            let body = self
                .read_ok(&url, "Graph request", MAX_LIST_BODY, LIST_DEADLINE)
                .await?;
            let answer: ListAnswer<T> =
                serde_json::from_slice(&body).map_err(|_| OneNoteError::InvalidResponse)?;
            out.extend(answer.value.unwrap_or_default());
            next = answer.next_link;
        }
        Ok(out)
    }

    async fn sections(
        &self,
        parent: Parent<'_>,
    ) -> Result<Vec<OneNoteSectionSummaryDto>, OneNoteError> {
        let base = match parent {
            Parent::Notebook(id) => format!(
                "{GRAPH_BASE}/me/onenote/notebooks/{}",
                encode_uri_component(id)
            ),
            Parent::Group(id) => format!(
                "{GRAPH_BASE}/me/onenote/sectionGroups/{}",
                encode_uri_component(id)
            ),
        };
        let raw: Vec<Named> = self
            .list_all(format!("{base}/sections?$select=id,displayName"))
            .await?;
        Ok(raw
            .into_iter()
            .map(|s| OneNoteSectionSummaryDto {
                id: s.id,
                display_name: s
                    .display_name
                    .unwrap_or_else(|| "Untitled Section".to_owned()),
            })
            .collect())
    }

    async fn child_groups(&self, parent: Parent<'_>) -> Result<Vec<Named>, OneNoteError> {
        let base = match parent {
            Parent::Notebook(id) => format!(
                "{GRAPH_BASE}/me/onenote/notebooks/{}",
                encode_uri_component(id)
            ),
            Parent::Group(id) => format!(
                "{GRAPH_BASE}/me/onenote/sectionGroups/{}",
                encode_uri_component(id)
            ),
        };
        self.list_all(format!("{base}/sectionGroups?$select=id,displayName"))
            .await
    }

    /// `buildGroupTree`: the groups under `depth` [`MAX_GROUP_DEPTH`] list their children.
    fn group_tree(
        &self,
        group: Named,
        depth: usize,
    ) -> Pin<Box<dyn Future<Output = Result<OneNoteSectionGroupDto, OneNoteError>> + Send + '_>>
    {
        Box::pin(async move {
            let mut node = OneNoteSectionGroupDto {
                sections: self.sections(Parent::Group(&group.id)).await?,
                section_groups: Vec::new(),
                display_name: group
                    .display_name
                    .unwrap_or_else(|| "Untitled Group".to_owned()),
                id: group.id,
            };
            if depth < MAX_GROUP_DEPTH {
                for child in self.child_groups(Parent::Group(&node.id)).await? {
                    node.section_groups
                        .push(self.group_tree(child, depth + 1).await?);
                }
            }
            Ok(node)
        })
    }

    /// `listNotebooks`.
    pub async fn notebooks(&self) -> Result<Vec<OneNoteNotebook>, OneNoteError> {
        let raw: Vec<Named> = self
            .list_all(format!(
                "{GRAPH_BASE}/me/onenote/notebooks?$select=id,displayName"
            ))
            .await?;
        Ok(raw
            .into_iter()
            .map(|n| OneNoteNotebook {
                id: n.id,
                display_name: n
                    .display_name
                    .unwrap_or_else(|| "Untitled Notebook".to_owned()),
            })
            .collect())
    }

    /// `listNotebookTrees`: notebook, section group and section tree for the picker and the run.
    pub async fn notebook_trees(&self) -> Result<Vec<OneNoteNotebookDto>, OneNoteError> {
        let mut trees = Vec::new();
        for notebook in self.notebooks().await? {
            let mut tree = OneNoteNotebookDto {
                sections: self.sections(Parent::Notebook(&notebook.id)).await?,
                section_groups: Vec::new(),
                id: notebook.id,
                display_name: notebook.display_name,
            };
            for group in self.child_groups(Parent::Notebook(&tree.id)).await? {
                tree.section_groups.push(self.group_tree(group, 1).await?);
            }
            trees.push(tree);
        }
        Ok(trees)
    }

    /// `listPages`: a section's pages in OneNote's order, with their indent level.
    pub async fn pages(&self, section_id: &str) -> Result<Vec<OneNotePage>, OneNoteError> {
        let query = url::form_urlencoded::Serializer::new(String::new())
            .append_pair(
                "$select",
                "id,title,createdDateTime,lastModifiedDateTime,level",
            )
            .append_pair("$orderby", "order")
            .append_pair("pagelevel", "true")
            .finish();
        let url = format!(
            "{GRAPH_BASE}/me/onenote/sections/{}/pages?{query}",
            encode_uri_component(section_id)
        );
        let raw: Vec<RawPage> = self.list_all(url).await?;
        Ok(raw
            .into_iter()
            .map(|p| OneNotePage {
                id: p.id,
                title: p.title.unwrap_or_else(|| "Untitled".to_owned()),
                section_id: section_id.to_owned(),
                created_date_time: p.created_date_time,
                last_modified_date_time: p.last_modified_date_time,
                level: p.level,
            })
            .collect())
    }

    /// `getPageContent`: the multipart HTML and InkML of a page.
    pub async fn page_content(&self, page_id: &str) -> Result<String, OneNoteError> {
        let url = format!(
            "{GRAPH_BASE}/me/onenote/pages/{}/content?includeInkML=true",
            encode_uri_component(page_id)
        );
        let body = self
            .read_ok(&url, "Fetching page content", MAX_PAGE_BODY, PAGE_DEADLINE)
            .await?;
        Ok(String::from_utf8_lossy(&body).into_owned())
    }

    /// `fetchBinary`: an image or file attachment on Graph.
    pub async fn binary(&self, url: &str) -> Result<Vec<u8>, OneNoteError> {
        self.read_ok(
            url,
            "Downloading attachment",
            MAX_BINARY_BODY,
            BINARY_DEADLINE,
        )
        .await
    }
}

/// `Retry-After` in seconds (`0` retries at once; an empty value is `0`, as `Number('')`), else
/// a minute; at most [`MAX_BACKOFF`].
fn retry_after(header: Option<&reqwest::header::HeaderValue>) -> Duration {
    let seconds = header
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            let v = v.trim();
            if v.is_empty() {
                Some(0.0)
            } else {
                v.parse::<f64>().ok()
            }
        })
        .filter(|s| s.is_finite() && *s >= 0.0)
        .unwrap_or(DEFAULT_BACKOFF_SECONDS);
    Duration::from_secs_f64(seconds).min(MAX_BACKOFF)
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::HeaderValue;

    #[test]
    fn retry_after_reads_seconds_and_falls_back_to_a_minute() {
        let at = |v: &str| retry_after(Some(&HeaderValue::from_str(v).unwrap()));
        assert_eq!(retry_after(None), Duration::from_secs(60));
        assert_eq!(at("0"), Duration::ZERO);
        assert_eq!(at(""), Duration::ZERO);
        assert_eq!(at("2.5"), Duration::from_millis(2500));
        assert_eq!(at("3600"), MAX_BACKOFF);
        for fallback in ["-1", "Wed, 21 Oct 2015 07:28:00 GMT", "inf"] {
            assert_eq!(at(fallback), Duration::from_secs(60), "{fallback}");
        }
    }
}
