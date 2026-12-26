//! The first-import preview: `readwiseImporter.preview`
//! (`apps/desktop/src/main/import/readwise/readwise-importer.ts`) over `scanLibrary` and
//! `countReaderDocuments` (`readwise/sync-service.ts`). It counts what a first import would
//! bring per category and writes nothing: it reads the token, the options and Readwise, and
//! never asks the pull gate, writes a note or moves the run cursor.

use std::collections::HashSet;
use std::sync::Arc;

use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

use super::client::{ReadwiseError, ReadwiseErrorKind};
use super::limiter::RequestLimiter;
use super::options::ReadwiseOptions;
use super::scheduler::ReadwiseRuns;
use super::types::{ReadwiseBook, ReadwiseHighlight};
use crate::import::messages::codes;
use crate::import::{ImportMessage, ImportPreview, ImportText, PreviewCount, PreviewGroup};
use crate::web::extract::utils::js::trim as js_trim;

const SCOPE: &str = "ReadwiseImport";

/// `READWISE_PREVIEW_COUNT_KEYS`.
const BOOKS: &str = "import.preview.readwise.books";
const HIGHLIGHTS: &str = "import.preview.readwise.highlights";
const DOCUMENTS: &str = "import.preview.readwise.documents";

/// `SAMPLE_TITLES`.
const SAMPLE_TITLES: usize = 3;

/// `PreviewCategory`, in the preview's order: `READWISE_CATEGORIES`, then `other`.
const CATEGORIES: [&str; 6] = [
    "books",
    "articles",
    "tweets",
    "podcasts",
    "supplementals",
    "other",
];
const OTHER: usize = 5;

/// A preview that could not answer. Readwise's own failures are an error group, not this.
#[derive(Debug, thiserror::Error)]
pub enum PreviewFailure {
    #[error("the Readwise preview was cancelled")]
    Cancelled,
    #[error("{0}")]
    Failed(String),
}

/// `CategoryCount`.
#[derive(Default)]
struct Count {
    books: usize,
    highlights: usize,
    sample_titles: Vec<String>,
}

impl Count {
    fn add(&mut self, title: String) {
        self.books += 1;
        if self.sample_titles.len() < SAMPLE_TITLES {
            self.sample_titles.push(title);
        }
    }
}

enum ScanError {
    Readwise(ReadwiseError),
    Failed(String),
}

impl From<ReadwiseError> for ScanError {
    fn from(error: ReadwiseError) -> Self {
        Self::Readwise(error)
    }
}

/// `categoryOf`.
fn category_of(book: &ReadwiseBook) -> usize {
    let category = js_trim(book.category.as_deref().unwrap_or("")).to_lowercase();
    CATEGORIES[..OTHER]
        .iter()
        .position(|known| *known == category)
        .unwrap_or(OTHER)
}

/// `(text || '').trim() || 'Untitled'`.
fn or_untitled(text: &str) -> String {
    match js_trim(text) {
        "" => "Untitled".to_owned(),
        title => title.to_owned(),
    }
}

/// `bookTitle`: JS `||` skips an empty title, not a blank one.
fn book_title(book: &ReadwiseBook) -> String {
    let raw = [&book.readable_title, &book.title]
        .into_iter()
        .flatten()
        .find(|title| !title.is_empty());
    or_untitled(raw.map_or("", String::as_str))
}

/// `isLive`.
fn is_live(highlight: &ReadwiseHighlight) -> bool {
    highlight.is_deleted != Some(true) && highlight.is_discard != Some(true)
}

fn group(label: &str, counts: Vec<PreviewCount>, count: Count) -> PreviewGroup {
    PreviewGroup {
        label: label.to_owned(),
        counts,
        sample_titles: Some(count.sample_titles),
        warnings: None,
        error: None,
    }
}

fn count(label_key: &str, value: usize) -> PreviewCount {
    PreviewCount {
        label_key: label_key.to_owned(),
        value,
    }
}

/// `previewError`.
fn error_preview(code: &str, message: &str) -> ImportPreview {
    ImportPreview {
        groups: vec![PreviewGroup {
            label: "Readwise".to_owned(),
            counts: Vec::new(),
            sample_titles: None,
            warnings: None,
            error: Some(ImportText::Message(ImportMessage::coded(code, message))),
        }],
    }
}

impl ReadwiseRuns {
    /// `readwiseImporter.preview`: the counts per category, an error group when Readwise is not
    /// connected or refuses, nothing written.
    pub async fn preview(
        self: &Arc<Self>,
        cancel: &CancellationToken,
    ) -> Result<ImportPreview, PreviewFailure> {
        let token = self
            .off_runtime(|runs| runs.parts().token.read().map_err(|e| e.to_string()))
            .await
            .map_err(PreviewFailure::Failed)?;
        let Some(token) = token.map(Zeroizing::new) else {
            return Ok(error_preview(
                codes::READWISE_TOKEN_MISSING,
                "Readwise is not connected",
            ));
        };
        match self.scan(&token, cancel).await {
            Ok(preview) => Ok(preview),
            Err(_) if cancel.is_cancelled() => Err(PreviewFailure::Cancelled),
            Err(ScanError::Readwise(error)) => {
                tracing::warn!(scope = SCOPE, kind = ?error.kind(), "Readwise preview failed");
                Ok(match error.kind() {
                    None => return Err(PreviewFailure::Cancelled),
                    Some(ReadwiseErrorKind::InvalidToken) => {
                        error_preview(codes::READWISE_TOKEN_INVALID, "Readwise rejected the token")
                    }
                    Some(_) => {
                        error_preview(codes::READWISE_UNREACHABLE, "Could not reach Readwise")
                    }
                })
            }
            Err(ScanError::Failed(error)) => Err(PreviewFailure::Failed(error)),
        }
    }

    async fn scan(
        self: &Arc<Self>,
        token: &str,
        cancel: &CancellationToken,
    ) -> Result<ImportPreview, ScanError> {
        let client = &self.parts().client;
        let mut counts: [Count; 6] = Default::default();
        let mut book_external_ids = HashSet::new();
        let mut pages = client.export_pages(token, None, false);
        while let Some(page) = pages.next(cancel).await? {
            for book in page {
                if book.is_deleted == Some(true) {
                    continue;
                }
                if let Some(id) = book.external_id.as_ref().filter(|id| !id.is_empty()) {
                    book_external_ids.insert(id.clone());
                }
                let entry = &mut counts[category_of(&book)];
                entry.highlights += book
                    .highlights
                    .iter()
                    .flatten()
                    .filter(|h| is_live(h))
                    .count();
                entry.add(book_title(&book));
            }
        }
        let options = self
            .off_runtime(|runs| {
                let group = runs.library().store().settings_group();
                group
                    .map(|group| ReadwiseOptions::from_group(&group))
                    .map_err(|e| e.to_string())
            })
            .await
            .map_err(ScanError::Failed)?;
        let mut groups: Vec<PreviewGroup> = CATEGORIES
            .iter()
            .zip(counts)
            .filter(|(label, count)| **label != "other" || count.books > 0)
            .map(|(label, entry)| {
                let counts = vec![
                    count(BOOKS, entry.books),
                    count(HIGHLIGHTS, entry.highlights),
                ];
                group(label, counts, entry)
            })
            .collect();
        if options.reader_documents {
            let mut reader = Count::default();
            let mut pages = client.reader_documents(token, None, false, RequestLimiter::reader());
            while let Some(page) = pages.next(cancel).await? {
                for document in page {
                    if !book_external_ids.contains(&document.id) {
                        reader.add(or_untitled(document.title.as_deref().unwrap_or("")));
                    }
                }
            }
            groups.push(group(
                "reader",
                vec![count(DOCUMENTS, reader.books)],
                reader,
            ));
        }
        Ok(ImportPreview { groups })
    }

    /// `read` on a blocking thread: the keychain and the data DB block.
    async fn off_runtime<T: Send + 'static>(
        self: &Arc<Self>,
        read: impl FnOnce(&Self) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let runs = Arc::clone(self);
        tokio::task::spawn_blocking(move || read(&runs))
            .await
            .map_err(|e| e.to_string())
            .and_then(|read| read)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bom_only_title_is_untitled_as_js_trim_strips_it() {
        assert_eq!(or_untitled("\u{feff}"), "Untitled");
        assert_eq!(or_untitled("\u{feff} Dune\u{feff}"), "Dune");
        // JS `trim` keeps U+0085, which Rust's `trim` strips.
        assert_eq!(or_untitled("\u{85}"), "\u{85}");
    }

    #[test]
    fn a_bom_prefixed_category_counts_in_its_own_slot() {
        let book = |category: &str| ReadwiseBook {
            category: Some(category.to_owned()),
            ..ReadwiseBook::default()
        };
        assert_eq!(CATEGORIES[category_of(&book("\u{feff}Books"))], "books");
        assert_eq!(CATEGORIES[category_of(&book("\u{85}books"))], "other");
    }
}
