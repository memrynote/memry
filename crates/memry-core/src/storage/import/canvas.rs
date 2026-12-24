//! The device-local canvas state of the import, written after the canvas records: where this
//! device keeps each canvas's `.excalidraw` document and the point where it last agreed with the
//! record (`canvas_files`, data 0037, and `canvas_scene_marks`, data 0048), and Electron's image
//! dedup and GC index (`canvas_assets`, data 0037). Desktop's `canvas/files.rs` owns the first two
//! after the import, and reads them in the shape written here. Nothing here syncs.

use rusqlite::params;

use super::{ImportWriter, failed};
use crate::api::errors::StorageError;
use crate::storage::nested_tx;

/// A canvas document as the stage read it. `record_sha256` is the sha256 of the record's scene,
/// for a live canvas whose scene the stage took from this document; a deleted canvas whose
/// document is still on disk has none, and its row only keeps the document from being adopted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportCanvasFile {
    pub canvas_id: String,
    /// Vault-relative, as Electron's `canvases.file_path` holds it.
    pub file_path: String,
    /// The sha256 of the document's bytes.
    pub file_sha256: String,
    pub record_sha256: Option<String>,
}

/// One Electron `canvas_assets` row, every column unchanged; `created_at` in epoch ms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportCanvasAsset {
    pub vault_id: String,
    pub canvas_id: String,
    pub content_hash: String,
    pub attachment_id: String,
    pub file_id: String,
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: i64,
    /// JSON text, as stored.
    pub chunk_hashes: String,
    pub created_at: i64,
}

impl ImportWriter {
    /// Records each document and, for a live canvas, the agreement of document and record, in
    /// one transaction.
    pub fn put_canvas_files(
        &mut self,
        files: &[ImportCanvasFile],
        now_ms: i64,
    ) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for file in files {
            tx.execute(
                "INSERT INTO canvas_files (canvas_id, file_path, scene_sha256, written_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![file.canvas_id, file.file_path, file.file_sha256, now_ms],
            )
            .map_err(failed)?;
            if let Some(record_sha256) = &file.record_sha256 {
                tx.execute(
                    "INSERT INTO canvas_scene_marks (canvas_id, file_sha256, record_sha256)
                     VALUES (?1, ?2, ?3)",
                    params![file.canvas_id, file.file_sha256, record_sha256],
                )
                .map_err(failed)?;
            }
        }
        tx.commit().map_err(failed)
    }

    /// Copies `rows` in one transaction.
    pub fn put_canvas_assets(&mut self, rows: &[ImportCanvasAsset]) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for row in rows {
            tx.execute(
                "INSERT INTO canvas_assets (vault_id, canvas_id, content_hash, attachment_id,
                     file_id, filename, mime_type, size_bytes, chunk_hashes, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    row.vault_id,
                    row.canvas_id,
                    row.content_hash,
                    row.attachment_id,
                    row.file_id,
                    row.filename,
                    row.mime_type,
                    row.size_bytes,
                    row.chunk_hashes,
                    row.created_at
                ],
            )
            .map_err(failed)?;
        }
        tx.commit().map_err(failed)
    }
}
