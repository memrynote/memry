//! UniFFI `file_text` surface on [`Search`]: persists on-device PDF text-layer
//! and Vision OCR output in `index.db`, refreshes single-owner FTS rows without
//! a full reindex, and enumerates locally-cached indexable attachments.

use crate::api::errors::StorageError;
use crate::api::search::{Search, now_ms};
use crate::domain::file_text::{
    self, ExtractedTextMethod, FileTextJob, FileTextJobStatus, FileTextOwner, TextSource,
};
use crate::domain::file_text_attachments::{self, IndexableAttachment};
use crate::domain::search as domain_search;

/// UniFFI record mirroring [`FileTextJob`].
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct FileTextJobRecord {
    pub owner: FileTextOwner,
    pub source: String,
    pub signature: String,
    pub status: FileTextJobStatus,
    pub page_count: Option<u32>,
    pub error: Option<String>,
    pub app_version: String,
    pub updated_at: String,
    pub ocr_languages: Option<String>,
}

impl From<FileTextJob> for FileTextJobRecord {
    fn from(job: FileTextJob) -> Self {
        Self {
            owner: job.owner,
            source: job.source,
            signature: job.signature,
            status: job.status,
            page_count: job.page_count,
            error: job.error,
            app_version: job.app_version,
            updated_at: job.updated_at,
            ocr_languages: job.ocr_languages,
        }
    }
}

/// One locally-cached image or PDF attachment eligible for on-device text
/// extraction.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct IndexableAttachmentRecord {
    pub owner: FileTextOwner,
    pub source: String,
    /// Resolved absolute path on disk so shells can open the file directly
    /// regardless of whether it lives under `images/` or `attachments/inbox/`.
    pub local_path: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub modified_ms: i64,
}

impl From<IndexableAttachment> for IndexableAttachmentRecord {
    fn from(item: IndexableAttachment) -> Self {
        Self {
            owner: item.owner,
            source: item.source,
            local_path: item.local_path,
            mime_type: item.mime_type,
            size_bytes: item.size_bytes,
            modified_ms: item.modified_ms,
        }
    }
}

#[uniffi::export]
impl Search {
    /// Returns the extraction job state for `(owner, source)`, if any.
    pub fn file_text_job(
        &self,
        owner: FileTextOwner,
        source: String,
    ) -> Result<Option<FileTextJobRecord>, StorageError> {
        let target = TextSource::new(owner, source);
        self.index
            .call_blocking(move |index| Ok(file_text::job(index, &target)?.map(Into::into)))
    }

    /// Clears stale parts for `(owner, source)` and queues a `pending` job for
    /// `signature`.
    pub fn reset_file_text(
        &self,
        owner: FileTextOwner,
        source: String,
        signature: String,
        app_version: String,
    ) -> Result<(), StorageError> {
        let target = TextSource::new(owner, source);
        let now = now_ms();
        self.index.call_blocking(move |index| {
            file_text::reset_file(index, &target, &signature, &app_version, now)
        })
    }

    /// Queues a failed job, or a done one with unreadable parts, again under
    /// the same signature: drops its unreadable parts and keeps the text it
    /// read, so the job resumes at the parts it has no row for.
    pub fn retry_file_text(
        &self,
        owner: FileTextOwner,
        source: String,
        app_version: String,
    ) -> Result<(), StorageError> {
        let target = TextSource::new(owner, source);
        let now = now_ms();
        self.index
            .call_blocking(move |index| file_text::retry(index, &target, &app_version, now))
    }

    /// Upserts normalized text for a 1-based page or image part.
    pub fn save_extracted_text_part(
        &self,
        owner: FileTextOwner,
        source: String,
        part: u32,
        method: ExtractedTextMethod,
        text: String,
    ) -> Result<(), StorageError> {
        let target = TextSource::new(owner, source);
        self.index
            .call_blocking(move |index| file_text::save_part(index, &target, part, method, &text))
    }

    /// Marks an existing extraction job `Done` or `Failed`.
    pub fn finish_file_text_job(
        &self,
        owner: FileTextOwner,
        source: String,
        status: FileTextJobStatus,
        page_count: Option<u32>,
        error: Option<String>,
        ocr_languages: Option<String>,
    ) -> Result<(), StorageError> {
        let target = TextSource::new(owner, source);
        let now = now_ms();
        self.index.call_blocking(move |index| {
            file_text::finish(
                index,
                &target,
                status,
                page_count,
                error.as_deref(),
                ocr_languages.as_deref(),
                now,
            )
        })
    }

    /// Returns all non-unreadable extracted text for `owner`, ordered by
    /// `(source, part)` and separated by `\n\n`.
    pub fn extracted_text_for(&self, owner: FileTextOwner) -> Result<String, StorageError> {
        self.index
            .call_blocking(move |index| file_text::extracted_text_for(index, &owner))
    }

    /// Returns the 1-based part numbers already saved for `(owner, source)` so
    /// an interrupted job can resume without re-running completed pages.
    pub fn stored_file_text_parts(
        &self,
        owner: FileTextOwner,
        source: String,
    ) -> Result<Vec<u32>, StorageError> {
        let target = TextSource::new(owner, source);
        self.index.call_blocking(move |index| {
            Ok(file_text::stored_parts(index, &target, None)?
                .into_iter()
                .collect())
        })
    }

    /// Whether `(owner, source)` has any part read as `method`, such as a
    /// page that was `Unreadable`.
    pub fn has_file_text_parts_read_as(
        &self,
        owner: FileTextOwner,
        source: String,
        method: ExtractedTextMethod,
    ) -> Result<bool, StorageError> {
        let target = TextSource::new(owner, source);
        self.index
            .call_blocking(move |index| file_text::has_parts_read_as(index, &target, method))
    }

    /// Removes all extracted parts and job state for `(owner, source)`.
    pub fn delete_file_text_source(
        &self,
        owner: FileTextOwner,
        source: String,
    ) -> Result<(), StorageError> {
        let target = TextSource::new(owner, source);
        self.index
            .call_blocking(move |index| file_text::delete_source(index, &target))
    }

    /// Refreshes just `owner`'s `fts_notes` or `fts_inbox` row so newly saved
    /// extracted text becomes searchable immediately without waiting for a
    /// full vault reindex.
    pub fn refresh_owner_fts(&self, owner: FileTextOwner) -> Result<(), StorageError> {
        let index = self.index.clone();
        let now = now_ms();
        self.data.call_blocking(move |data| {
            index.call_blocking(|index| domain_search::refresh_owner_fts(data, index, &owner, now))
        })
    }

    /// Returns every locally-cached image or PDF attachment for live notes,
    /// journal days, and inbox items, and prunes orphaned `extracted_text` and
    /// `file_text_jobs` rows for deleted owners.
    pub fn list_indexable_attachments(
        &self,
    ) -> Result<Vec<IndexableAttachmentRecord>, StorageError> {
        let index = self.index.clone();
        let vault_dir = self.directory.clone();
        let candidates = self.data.call_blocking(move |data| {
            index.call_blocking(|index| {
                file_text_attachments::collect_and_prune(data, index, &vault_dir)
            })
        })?;
        Ok(file_text_attachments::resolve_existing_files(candidates)
            .into_iter()
            .map(Into::into)
            .collect())
    }
}
