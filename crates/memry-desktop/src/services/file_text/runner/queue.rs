//! What a scan owes: the files of the given notes, or of every note, compared with their jobs
//! (`queueFiles`, `attachmentFiles` and the retry rules of `runner.ts`).

use std::collections::{BTreeSet, HashMap, HashSet};
use std::io;
use std::path::Path;
use std::sync::PoisonError;
use std::sync::atomic::Ordering;
use std::time::SystemTime;

use memry_core::domain::file_text::{
    ExtractedTextMethod, FileTextJob, FileTextJobStatus, FileTextOwner, OWN_FILE, TextSource,
};

use super::scan_cache::{CachedNoteAttachments, FastResolver};
use super::{
    ATTACHMENTS_DIR, FileTextRunner, RETRY_FAILED_AFTER_MS, TextFile, TextKind, attachment,
    attachment_kind, is_oversized, misses_ocr_language, text,
};
use crate::shell::file_open::is_plain_segment;
use crate::vault::note_file::read_note_lossy;

/// Lazily loaded sets of `(owner, source)` holding parts of a specific extraction method, shared
/// across every file in one scan so retry and OCR-language checks never issue per-file queries.
struct MethodSets<'a> {
    runner: &'a FileTextRunner,
    ids: Option<&'a [String]>,
    unreadable: Option<HashSet<TextSource>>,
    ocr: Option<HashSet<TextSource>>,
}

impl<'a> MethodSets<'a> {
    fn new(runner: &'a FileTextRunner, ids: Option<&'a [String]>) -> Self {
        Self {
            runner,
            ids,
            unreadable: None,
            ocr: None,
        }
    }

    fn has(&mut self, of: &TextSource, method: ExtractedTextMethod) -> Result<bool, String> {
        let slot = match method {
            ExtractedTextMethod::Unreadable => &mut self.unreadable,
            ExtractedTextMethod::Ocr => &mut self.ocr,
            _ => return Ok(!self.runner.parts_of(of, Some(method))?.is_empty()),
        };
        if slot.is_none() {
            let loaded = self
                .runner
                .deps
                .search
                .file_text_sources_with_method(method, self.ids.map(<[String]>::to_vec))
                .map_err(text)?;
            *slot = Some(loaded);
        }
        Ok(slot.as_ref().is_some_and(|set| set.contains(of)))
    }
}

fn directory_names(path: &Path, files_only: bool) -> io::Result<Vec<String>> {
    let entries = match std::fs::read_dir(path) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut names = Vec::new();
    for entry in entries {
        let entry = entry?;
        if (!files_only || entry.file_type()?.is_file())
            && let Ok(name) = entry.file_name().into_string()
        {
            names.push(name);
        }
    }
    Ok(names)
}

impl FileTextRunner {
    /// PDFs, images and HTML files in the attachments folders of the given notes, or of every
    /// note, that the note's body still embeds, and the notes whose body could not be read:
    /// their stored text is left alone.
    fn attachment_files(
        &self,
        ids: Option<&[String]>,
        resolver: &mut FastResolver,
    ) -> Result<(Vec<TextFile>, HashSet<String>), String> {
        let root = self.deps.vault_path.join(ATTACHMENTS_DIR);
        let folders: Vec<String> = match ids {
            Some(ids) => ids.to_vec(),
            None => match directory_names(&root, false) {
                Ok(folders) => folders,
                Err(error) => {
                    tracing::warn!(scope = "FileText", %error, "Could not list attachment folders");
                    let unread = self.deps.search.file_text_note_ids().map_err(text)?;
                    return Ok((Vec::new(), unread.into_iter().collect()));
                }
            },
        };
        let mut cache = self
            .scan_cache
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if !cache.loaded {
            let persisted = self
                .deps
                .search
                .load_file_text_scan_cache()
                .unwrap_or_else(|error| {
                    tracing::warn!(scope = "FileText", %error, "Could not load attachment scan cache");
                    None
                });
            cache.load_json(persisted.as_deref());
        }
        let mut dirty = false;
        let mut files = Vec::new();
        let mut unread = HashSet::new();
        if folders.is_empty() {
            if ids.is_none() && !cache.entries.is_empty() {
                cache.entries.clear();
                dirty = true;
            }
            if dirty {
                self.persist_scan_cache(&cache);
            }
            return Ok((files, unread));
        }

        let notes = self
            .deps
            .vault
            .note_files()
            .markdown_notes(folders)
            .map_err(text)?;
        let seen_notes: HashSet<&str> = notes.iter().map(|(id, _)| id.as_str()).collect();
        let attach_root = Path::new(ATTACHMENTS_DIR);
        let scan_started = SystemTime::now();

        for (note_id, note_path) in &notes {
            if self.stopped() {
                break;
            }
            let dir_stamp = is_plain_segment(note_id)
                .then(|| resolver.dir_stamp_if_direct(&attach_root.join(note_id)))
                .flatten();

            if let Some(dir_stamp) = dir_stamp.as_ref()
                && let Some(cached) = cache.entries.get(note_id)
                && cached.path == *note_path
                && cached.dir == *dir_stamp
            {
                let note_unchanged = match &cached.note {
                    None => true,
                    Some(cached_note) => resolver
                        .note_stamp_if_direct(note_path)
                        .is_some_and(|current| current == *cached_note),
                };
                if note_unchanged {
                    for name in &cached.matched {
                        files.push(attachment(note_id, name));
                    }
                    continue;
                }
            }

            let mut candidates = match directory_names(&root.join(note_id), true) {
                Ok(names) => names,
                Err(error) => {
                    tracing::warn!(scope = "FileText", note_id, %error, "Could not list note attachments");
                    unread.insert(note_id.clone());
                    dirty |= cache.entries.remove(note_id).is_some();
                    continue;
                }
            };
            candidates.retain(|name| !name.starts_with('.') && attachment_kind(name).is_some());
            if candidates.is_empty() {
                let updated = dir_stamp
                    .filter(|stamp| stamp.is_settled(scan_started))
                    .map(|dir| CachedNoteAttachments {
                        path: note_path.clone(),
                        dir,
                        note: None,
                        matched: Vec::new(),
                    });
                dirty |= update_cache_entry(&mut cache.entries, note_id, updated);
                continue;
            }

            let note_stamp = resolver.note_stamp_if_direct(note_path);
            self.note_reads.fetch_add(1, Ordering::SeqCst);
            let body = match read_note_lossy(&self.deps.vault_path, note_path) {
                Ok(Some(note)) => note.raw,
                Ok(None) => {
                    unread.insert(note_id.clone());
                    dirty |= cache.entries.remove(note_id).is_some();
                    continue;
                }
                Err(error) => {
                    tracing::warn!(scope = "FileText", note_id, %error, "Could not read a note body to match its attachments");
                    unread.insert(note_id.clone());
                    dirty |= cache.entries.remove(note_id).is_some();
                    continue;
                }
            };
            let mut matched = Vec::new();
            for name in candidates {
                // Every link shape a note uses for its attachments contains this run
                // (`vault/attachment-reference-scan.ts`).
                if body.contains(&format!("{ATTACHMENTS_DIR}/{note_id}/{name}")) {
                    files.push(attachment(note_id, &name));
                    matched.push(name);
                }
            }
            let updated = match (dir_stamp, note_stamp) {
                (Some(dir), Some(note))
                    if dir.is_settled(scan_started) && note.is_settled(scan_started) =>
                {
                    Some(CachedNoteAttachments {
                        path: note_path.clone(),
                        dir,
                        note: Some(note),
                        matched,
                    })
                }
                _ => None,
            };
            dirty |= update_cache_entry(&mut cache.entries, note_id, updated);
        }

        if !self.stopped() {
            match ids {
                None => {
                    let before = cache.entries.len();
                    cache
                        .entries
                        .retain(|id, _| seen_notes.contains(id.as_str()));
                    if cache.entries.len() != before {
                        dirty = true;
                    }
                }
                Some(ids) => {
                    for id in ids {
                        if !seen_notes.contains(id.as_str()) {
                            dirty |= cache.entries.remove(id).is_some();
                        }
                    }
                }
            }
            if dirty {
                self.persist_scan_cache(&cache);
            }
        }
        Ok((files, unread))
    }

    fn persist_scan_cache(&self, cache: &super::scan_cache::AttachmentScanCache) {
        if let Some(json) = cache.to_json()
            && let Err(error) = self.deps.search.save_file_text_scan_cache(json)
        {
            tracing::warn!(scope = "FileText", %error, "Could not save attachment scan cache");
        }
    }

    /// Queue every file of the given notes, or of every note, whose bytes differ from the ones
    /// its stored text came from, and forget attachments the note no longer has.
    pub(super) fn queue_files(&self, ids: Option<&[String]>) -> Result<(), String> {
        let search = &self.deps.search;
        let filed = self
            .deps
            .vault
            .note_files()
            .filed_text_files(ids.map(<[String]>::to_vec))
            .map_err(text)?;
        let mut resolver = FastResolver::new(&self.deps.vault_path).map_err(text)?;
        let (attachments, unread) = self.attachment_files(ids, &mut resolver)?;
        if self.stopped() {
            return Ok(());
        }
        if ids.is_none() {
            self.forget_gone_notes()?;
        }

        let mut jobs: HashMap<TextSource, FileTextJob> = search
            .file_text_jobs_for(ids.map(<[String]>::to_vec))
            .map_err(text)?
            .into_iter()
            .map(|job| (TextSource::new(job.owner.clone(), job.source.clone()), job))
            .collect();

        let kept: HashSet<&TextSource> = attachments.iter().map(|file| &file.of).collect();
        let stale: Vec<TextSource> = jobs
            .keys()
            .filter(|source| {
                source.source != OWN_FILE
                    && !unread.contains(source.owner.id())
                    && !kept.contains(*source)
            })
            .cloned()
            .collect();
        for source in stale {
            let note_id = source.owner.id().to_owned();
            search
                .delete_file_text_source(source.owner.clone(), source.source.clone())
                .map_err(text)?;
            jobs.remove(&source);
            (self.deps.text_changed)(&note_id);
        }

        let filed = filed.into_iter().map(|file| TextFile {
            of: TextSource::new(FileTextOwner::note(file.note_id), OWN_FILE),
            path: file.path,
            kind: if file.file_type == "image" {
                TextKind::Image
            } else {
                TextKind::Pdf
            },
        });
        let now_ms = (self.deps.now_ms)();
        let languages = (self.deps.ocr_languages)();
        let mut methods = MethodSets::new(self, ids);

        for file in filed.chain(attachments.iter().cloned()) {
            if self.stopped() {
                return Ok(());
            }
            self.compared.fetch_add(1, Ordering::SeqCst);
            let Some(current) = resolver.file_signature_for(&file.path).map_err(text)? else {
                continue;
            };
            let job = jobs.get(&file.of);
            if let Some(job) = job.filter(|job| job.signature == current.signature) {
                if is_oversized(&file, current.size) {
                    continue;
                }
                if self.is_due_for_retry(job, &file, now_ms, &mut methods)? {
                    search
                        .retry_file_text(
                            file.of.owner.clone(),
                            file.of.source.clone(),
                            self.deps.app_version.clone(),
                        )
                        .map_err(text)?;
                } else if self.is_missing_ocr_language(job, &file, &languages, &mut methods)? {
                    search.requeue_file_text(file.of.clone()).map_err(text)?;
                }
                continue;
            }
            search
                .reset_file_text(
                    file.of.owner.clone(),
                    file.of.source.clone(),
                    current.signature,
                    self.deps.app_version.clone(),
                )
                .map_err(text)?;
            if job.is_some() {
                (self.deps.text_changed)(file.of.owner.id());
            }
        }
        Ok(())
    }

    /// Every job and part of a note that is gone: Electron's `note_cache` cascade. The gone
    /// notes have no search row to refresh.
    fn forget_gone_notes(&self) -> Result<(), String> {
        let ids = self.deps.search.file_text_note_ids().map_err(text)?;
        if ids.is_empty() {
            return Ok(());
        }
        let gone = self.deps.vault.note_files().gone_notes(ids).map_err(text)?;
        if gone.is_empty() {
            return Ok(());
        }
        self.deps.search.delete_notes_file_text(gone).map_err(text)
    }

    /// A failed job, or a finished one with parts it could not read, under another app version
    /// or a day after it last ran. An `updated_at` that does not parse is never a day old, as
    /// `Date.parse` gives `NaN`. A job that failed for want of OCR waits for a build with OCR: a
    /// day changes nothing for it.
    fn is_due_for_retry(
        &self,
        job: &FileTextJob,
        file: &TextFile,
        now_ms: i64,
        methods: &mut MethodSets<'_>,
    ) -> Result<bool, String> {
        if job.status == FileTextJobStatus::Pending {
            return Ok(false);
        }
        let aged = memry_core::storage::repositories::instants::to_epoch_ms(&job.updated_at)
            .is_some_and(|at| now_ms - at >= RETRY_FAILED_AFTER_MS)
            && !(self.deps.recognize.is_none()
                && job.error.as_deref() == Some(super::extract::OCR_UNAVAILABLE));
        if job.app_version == self.deps.app_version && !aged {
            return Ok(false);
        }
        Ok(job.status == FileTextJobStatus::Failed
            || methods.has(&file.of, ExtractedTextMethod::Unreadable)?)
    }

    /// A done job with OCR text read before a language was chosen. A failed one waits for its
    /// retry.
    fn is_missing_ocr_language(
        &self,
        job: &FileTextJob,
        file: &TextFile,
        languages: &[String],
        methods: &mut MethodSets<'_>,
    ) -> Result<bool, String> {
        Ok(job.status == FileTextJobStatus::Done
            && misses_ocr_language(job.ocr_languages.as_deref(), languages)
            && methods.has(&file.of, ExtractedTextMethod::Ocr)?)
    }

    pub(super) fn parts(
        &self,
        file: &TextFile,
        method: Option<ExtractedTextMethod>,
    ) -> Result<BTreeSet<u32>, String> {
        self.parts_of(&file.of, method)
    }

    fn parts_of(
        &self,
        of: &TextSource,
        method: Option<ExtractedTextMethod>,
    ) -> Result<BTreeSet<u32>, String> {
        self.deps
            .search
            .extracted_parts(of.clone(), method)
            .map_err(text)
    }
}

fn update_cache_entry(
    entries: &mut HashMap<String, CachedNoteAttachments>,
    note_id: &str,
    next: Option<CachedNoteAttachments>,
) -> bool {
    match next {
        Some(value) => {
            if entries.get(note_id) == Some(&value) {
                false
            } else {
                entries.insert(note_id.to_owned(), value);
                true
            }
        }
        None => entries.remove(note_id).is_some(),
    }
}
