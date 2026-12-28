//! Vault source reading and `note_fold_chunks` cache lookup for [`super::service::FoldService`].

use std::sync::Arc;

use memry_core::api::errors::StorageError;
use memry_core::domain::fold_chunks::ChunkKey;
use memry_core::seams::secure_store::SecureStore;

use super::FoldLayers;
use super::engine::{Prepared, assemble};
use super::model::{ChunkAi, chunk_ai};
use super::queue::FoldWriter;
use super::sections::ParsedChunk;
use crate::journal;
use crate::notes::error::NotesError;
use crate::notes::read;
use crate::notes::service::NotesService;
use crate::session::OpenVault;

const SCOPE: &str = "NoteFold";

/// A note read and folded before its status is known.
pub(super) struct Folded {
    pub layers: FoldLayers,
    pub missing: Vec<ParsedChunk>,
    pub language: String,
}

/// The Markdown body of the note or live journal day; `None` when there is none.
pub(super) fn source(
    notes: &NotesService,
    store: &Arc<dyn SecureStore>,
    open: &OpenVault,
    note_id: &str,
) -> Result<Option<String>, NotesError> {
    if let Some(note) = read::get(open, note_id, None)? {
        return Ok(Some(note.content));
    }
    let writer = open.vault.notes_writer(store.clone())?;
    let Some(date) = writer.journal_date(note_id)? else {
        return Ok(None);
    };
    let days = notes.journal(open)?;
    if days.stamp(&date)?.is_none_or(|stamp| stamp.id != note_id) {
        return Ok(None);
    }
    Ok(journal::entry(open, &days, &date)?.map(|entry| entry.content))
}

/// `assemble` over the cache of `writer` (`lookupFor`): no writer reads nothing. A row that does
/// not read as this chunk's reply is deleted, so it is written again.
pub(super) fn fold(
    note_id: &str,
    open: &OpenVault,
    prepared: &Prepared,
    writer: Option<&FoldWriter>,
) -> Result<Folded, NotesError> {
    let mut failure: Option<StorageError> = None;
    let assembled = assemble(note_id, prepared, |chunk| {
        let writer = writer?;
        if failure.is_some() {
            return None;
        }
        let key = ChunkKey {
            chunk_hash: chunk.hash.clone(),
            language: prepared.language.clone(),
            model_id: writer.model_id.clone(),
        };
        let payload = match open.search.fold_chunk(&key) {
            Ok(payload) => payload?,
            Err(error) => {
                failure = Some(error);
                return None;
            }
        };
        let parsed: Result<ChunkAi, String> = serde_json::from_str(&payload)
            .map_err(|error| error.to_string())
            .and_then(|value| chunk_ai(&value, chunk));
        match parsed {
            Ok(ai) => Some(ai),
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    chunk_hash = chunk.hash,
                    "dropping unreadable fold cache row: {error}"
                );
                if let Err(error) = open.search.forget_fold_chunk(&key) {
                    failure = Some(error);
                }
                None
            }
        }
    });
    if let Some(error) = failure {
        return Err(error.into());
    }
    Ok(Folded {
        layers: assembled.layers,
        missing: assembled.missing.into_iter().cloned().collect(),
        language: prepared.language.clone(),
    })
}

pub(super) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, NotesError> + Send + 'static,
) -> Result<T, NotesError> {
    match tokio::task::spawn_blocking(work).await {
        Ok(outcome) => outcome,
        Err(error) => std::panic::resume_unwind(error.into_panic()),
    }
}
