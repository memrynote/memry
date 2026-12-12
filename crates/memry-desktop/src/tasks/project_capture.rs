//! The shapes and the note text of `tasks:project-capture-url` (`tasks/capture-url.ts`) and
//! `tasks:project-import-files` (`tasks/import-files-to-project.ts`); Step 21, #3538, and the
//! page title a captured link takes. The app's commands live in the Tauri shell, which owns the
//! web client, the import dialog's grants and the event fan-out; the command line's
//! `projects capture-url` reads the title here too.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::services::web_fetch::{WebFetch, is_reddit_url, metascrape};

/// `ProjectCaptureUrlSchema`.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCaptureUrlInput {
    pub project_id: String,
    pub url: String,
}

/// `CaptureUrlResult`.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CaptureUrlResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub note_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub error: Option<String>,
}

/// `ProjectImportFilesSchema`.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ProjectImportFilesInput {
    pub project_id: String,
    pub source_paths: Vec<String>,
    #[serde(default)]
    pub plain_checklists: Option<bool>,
}

/// One entry of `ImportFilesToProjectResult.failed`: `path` is empty for a file the copy never
/// placed.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct ProjectImportFailure {
    pub path: String,
    pub error: String,
}

/// `ImportFilesToProjectResult`.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct ImportFilesToProjectResult {
    pub success: bool,
    pub linked: Vec<String>,
    pub failed: Vec<ProjectImportFailure>,
}

/// `INDEX_ATTEMPTS` and `INDEX_INTERVAL_MS`: how long one imported file waits for the indexer.
pub const INDEX_ATTEMPTS: u32 = 20;
pub const INDEX_INTERVAL: Duration = Duration::from_millis(250);

/// The error of a file that was copied in but never indexed in time.
pub const NOT_INDEXED: &str = "File was imported but the indexer has not assigned an id yet";

/// `fetchUrlMetadata(url).title` through `web`: Reddit's JSON first for a Reddit link, else the
/// page scraped. A page that cannot be read leaves no title.
pub async fn page_title(web: &WebFetch, url: &str) -> Option<String> {
    if is_reddit_url(url)
        && let Some(metadata) = web.reddit_metadata(url).await
    {
        return metadata.title;
    }
    let html = match web.metadata_page(url).await {
        Ok(html) => html,
        Err(error) => {
            tracing::warn!(scope = "IPC:Tasks", %error, "a captured link's page was not read");
            return None;
        }
    };
    let page_url = url.to_owned();
    match tokio::task::spawn_blocking(move || metascrape(&html, &page_url)).await {
        Ok(Ok(metadata)) => metadata.title,
        Ok(Err(error)) => {
            tracing::warn!(scope = "IPC:Tasks", %error, "a captured link's page was not scraped");
            None
        }
        Err(error) => {
            tracing::error!(scope = "IPC:Tasks", %error, "the page scrape did not finish");
            None
        }
    }
}

/// The title and body of the note a captured link becomes: the page's title, else the URL's
/// host and path; the body is one markdown link to the URL.
pub fn capture_note(page_title: Option<&str>, url: &str) -> (String, String) {
    let page_title = page_title.map(str::trim).filter(|title| !title.is_empty());
    let link_text = page_title.unwrap_or(url);
    let title = page_title.map_or_else(|| title_from_url(url), str::to_owned);
    let content = format!(
        "[{}]({})\n",
        escape_link_text(link_text),
        markdown_destination(url)
    );
    (title, content)
}

/// `titleFromUrl`: the host plus the path without its trailing slash and without the scheme,
/// or the text itself when it is not a URL.
pub fn title_from_url(url: &str) -> String {
    let Ok(parsed) = url::Url::parse(url) else {
        return url.to_owned();
    };
    let mut host = parsed.host_str().unwrap_or_default().to_owned();
    if let Some(port) = parsed.port() {
        host = format!("{host}:{port}");
    }
    let path = match parsed.path() {
        "/" => "",
        path => path.strip_suffix('/').unwrap_or(path),
    };
    format!("{host}{path}")
}

/// `escapeLinkText`: a `[`, `]` or `\` in a page title would end the link text early.
fn escape_link_text(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '\\' | '[' | ']') {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
}

/// `markdownDestination`: a URL with whitespace, a paren or an angle bracket goes inside angle
/// brackets, its own `<` and `>` percent-encoded.
fn markdown_destination(url: &str) -> String {
    if !url
        .chars()
        .any(|c| c.is_whitespace() || matches!(c, '(' | ')' | '<' | '>'))
    {
        return url.to_owned();
    }
    format!("<{}>", url.replace('<', "%3C").replace('>', "%3E"))
}

#[cfg(test)]
mod tests {
    use super::{capture_note, title_from_url};

    #[test]
    fn the_fallback_title_is_the_host_and_path() {
        assert_eq!(title_from_url("https://example.com/"), "example.com");
        assert_eq!(
            title_from_url("https://example.com/docs/spec"),
            "example.com/docs/spec"
        );
        assert_eq!(title_from_url("https://example.com/a/"), "example.com/a");
        assert_eq!(title_from_url("http://h.test:8080/x"), "h.test:8080/x");
        assert_eq!(title_from_url("not a url"), "not a url");
    }

    #[test]
    fn the_note_links_the_url_by_its_page_title() {
        assert_eq!(
            capture_note(Some("  A [b] \\c "), "https://x.com/a"),
            (
                "A [b] \\c".to_owned(),
                "[A \\[b\\] \\\\c](https://x.com/a)\n".to_owned()
            )
        );
        assert_eq!(
            capture_note(None, "https://en.wikipedia.org/wiki/Yjs_(CRDT)"),
            (
                "en.wikipedia.org/wiki/Yjs_(CRDT)".to_owned(),
                "[https://en.wikipedia.org/wiki/Yjs_(CRDT)](<https://en.wikipedia.org/wiki/Yjs_(CRDT)>)\n"
                    .to_owned()
            )
        );
        assert_eq!(
            capture_note(Some(" "), "https://a.b/<x> y").1,
            "[https://a.b/<x> y](<https://a.b/%3Cx%3E y>)\n"
        );
    }
}
