//! The pure read of one canvas, Electron's `getCanvas`: the record and its document as they are.
//! [`CanvasService::get`] is the editor's read, which first settles an edit made on disk into the
//! record and the index; an agent's read writes nothing.

use memry_core::domain::canvas;
use memry_core::domain::canvas::file_format::strip_file_meta;
use rusqlite::Connection;

use super::files;
use super::service::{CanvasError, CanvasService, CanvasView, Found, summary};

impl CanvasService {
    /// One live canvas with the scene of its document, unsettled. A document linked out of the
    /// vault reads as `unreadable`, and a canvas with no document serves its synced scene, as
    /// [`CanvasService::get`] does.
    pub fn peek(&self, id: &str) -> Result<Option<CanvasView>, CanvasError> {
        self.canvases
            .db()
            .read_blocking(|conn| Ok(self.peek_in(conn, id)))
            .unwrap_or_else(|error| Err(error.into()))
    }

    fn peek_in(&self, conn: &Connection, id: &str) -> Result<Option<CanvasView>, CanvasError> {
        let Some(record) = canvas::get(conn, id)? else {
            return Ok(None);
        };
        let (scene, sha256, unreadable) = match self.locate(conn, id)? {
            Found::File { document, .. } => {
                let scene = strip_file_meta(&document.text);
                let token = files::scene_sha256(&scene);
                (scene, Some(token), None)
            }
            Found::Outside => (String::new(), None, Some(true)),
            Found::None => (record.scene.clone(), None, None),
        };
        Ok(Some(CanvasView {
            summary: summary(record),
            scene,
            sha256,
            unreadable,
        }))
    }
}
