//! Desktop's reads of the file text queue and pages ([`file_text`], [`file_text_reads`]), and
//! the note search row refresh after its runner saved text. The per-file writes and reads both
//! shells share are the FFI methods of `api/file_text.rs`.

use std::collections::{BTreeSet, HashSet};

use crate::api::errors::StorageError;
use crate::domain::file_text::{
    self, ExtractedTextMethod, FileTextJob, FileTextJobStatus, TextSource,
};

use crate::domain::file_text_reads::{self, AttachmentText, ExtractedPage};
use crate::domain::search;

use super::{Search, now_ms};

impl Search {
    pub fn file_text_jobs_with_status(
        &self,
        status: FileTextJobStatus,
    ) -> Result<Vec<FileTextJob>, StorageError> {
        self.index
            .read_blocking(move |index| file_text::jobs_with_status(index, status))
    }

    pub fn next_pending_file_text(&self) -> Result<Option<FileTextJob>, StorageError> {
        self.index.read_blocking(file_text::next_pending)
    }

    pub fn attachment_text_jobs(
        &self,
        note_ids: Option<Vec<String>>,
    ) -> Result<Vec<TextSource>, StorageError> {
        self.index
            .read_blocking(move |index| file_text::attachment_jobs(index, note_ids.as_deref()))
    }

    /// Batched load of every `file_text_jobs` row for `note_ids`, or every row when `None`.
    pub fn file_text_jobs_for(
        &self,
        note_ids: Option<Vec<String>>,
    ) -> Result<Vec<FileTextJob>, StorageError> {
        self.index
            .read_blocking(move |index| file_text::jobs_for(index, note_ids.as_deref()))
    }

    /// Batched lookup of `(owner, source)` pairs that have a stored part read with `method`.
    pub fn file_text_sources_with_method(
        &self,
        method: ExtractedTextMethod,
        note_ids: Option<Vec<String>>,
    ) -> Result<HashSet<TextSource>, StorageError> {
        self.index.read_blocking(move |index| {
            file_text::sources_with_method(index, method, note_ids.as_deref())
        })
    }

    /// Persisted attachment-reference scan cache stored in `index_meta`.
    pub fn load_file_text_scan_cache(&self) -> Result<Option<String>, StorageError> {
        self.index
            .read_blocking(file_text::load_attachment_scan_cache)
    }

    /// Saves the attachment-reference scan cache in `index_meta`.
    pub fn save_file_text_scan_cache(&self, value: String) -> Result<(), StorageError> {
        self.index
            .call_blocking(move |index| file_text::save_attachment_scan_cache(index, &value))
    }

    pub fn requeue_file_text(&self, of: TextSource) -> Result<(), StorageError> {
        self.index
            .call_blocking(move |index| file_text::requeue(index, &of, now_ms()))
    }

    pub fn set_file_text_page_count(
        &self,
        of: TextSource,
        page_count: u32,
    ) -> Result<(), StorageError> {
        self.index
            .call_blocking(move |index| file_text::set_page_count(index, &of, page_count))
    }

    /// Every note with a job or a part ([`file_text::note_ids`]).
    pub fn file_text_note_ids(&self) -> Result<Vec<String>, StorageError> {
        self.index.read_blocking(file_text::note_ids)
    }

    pub fn delete_notes_file_text(&self, note_ids: Vec<String>) -> Result<(), StorageError> {
        self.index
            .call_blocking(move |index| file_text::delete_notes(index, &note_ids))
    }

    pub fn extracted_parts(
        &self,
        of: TextSource,
        method: Option<ExtractedTextMethod>,
    ) -> Result<BTreeSet<u32>, StorageError> {
        self.index
            .read_blocking(move |index| file_text::stored_parts(index, &of, method))
    }

    /// [`file_text_reads::count_parts`].
    pub fn extracted_part_count(&self, of: TextSource) -> Result<u32, StorageError> {
        self.index
            .read_blocking(move |index| file_text_reads::count_parts(index, &of))
    }

    /// [`file_text_reads::read_pages`].
    pub fn extracted_pages(
        &self,
        note_id: &str,
        from_page: u32,
        max_chars: usize,
    ) -> Result<(Vec<ExtractedPage>, Option<u32>), StorageError> {
        self.index.read_blocking(|index| {
            file_text_reads::read_pages(index, note_id, from_page, max_chars)
        })
    }

    /// [`file_text_reads::read_attachment_text`].
    pub fn attachment_text(
        &self,
        note_id: &str,
        max_chars: usize,
    ) -> Result<(Vec<AttachmentText>, bool), StorageError> {
        self.index
            .read_blocking(|index| file_text_reads::read_attachment_text(index, note_id, max_chars))
    }

    /// Puts the text read out of `note_id`'s files into its search row, after the runner
    /// saved or dropped some. The text moves no `data.db` stamp, so a reindex would not
    /// reach the note; a full rebuild reads the text on its own.
    pub fn refresh_note_text(&self, note_id: &str) -> Result<(), StorageError> {
        let (index, files) = (self.index.clone(), self.files.clone());
        self.data.call_blocking(move |data| {
            index.call_blocking(|index| {
                search::refresh_note_text(data, index, files.as_deref(), note_id, now_ms())
                    .map(|_| ())
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::file_text::FileTextOwner;
    use crate::storage::Db;
    use crate::storage::test_support::temp_dir;

    #[test]
    fn a_part_saved_through_search_reaches_the_index_file() {
        let dir = temp_dir("search-file-text");
        let directory = dir.path().to_str().expect("utf-8").to_owned();
        let data = Db::open_in_memory().expect("data");
        let pdf = TextSource::new(FileTextOwner::note("n1"), file_text::OWN_FILE);
        {
            let search =
                Search::over(data.clone(), Default::default(), &directory, None).expect("search");
            search
                .reset_file_text(
                    pdf.owner.clone(),
                    pdf.source.clone(),
                    "1:1".into(),
                    "1.0.0".into(),
                )
                .expect("reset");
            search
                .save_extracted_text_part(
                    pdf.owner.clone(),
                    pdf.source.clone(),
                    1,
                    ExtractedTextMethod::PdfText,
                    "Rechnung".into(),
                )
                .expect("save");
            search
                .finish_file_text_job(
                    pdf.owner.clone(),
                    pdf.source.clone(),
                    FileTextJobStatus::Done,
                    None,
                    None,
                    None,
                )
                .expect("finish");
        }

        let reopened = Search::over(data, Default::default(), &directory, None).expect("reopen");
        assert_eq!(
            reopened
                .extracted_text_for(pdf.owner.clone())
                .expect("text"),
            "Rechnung"
        );
        let job = reopened
            .file_text_job(pdf.owner, pdf.source)
            .expect("job")
            .expect("row");
        assert_eq!(job.status, FileTextJobStatus::Done);
        assert!(reopened.next_pending_file_text().expect("next").is_none());
    }
}
