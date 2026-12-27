//! `updateCanvas` ([`CanvasService::update`]): the title, placement, icon and scene of a live
//! canvas, with the conflict copy that keeps a document changed on disk since the saver read it.

use std::collections::{BTreeSet, HashSet};

use memry_core::api::errors::StorageError;
use memry_core::domain::canvas::file_format::{
    extra_key_goes_last, format_compact_object, format_file_with_meta, parse_canonical_scene,
    recanonicalize_map, strip_file_meta, with_file_meta,
};
use memry_core::domain::canvas::scene_refs::refs_and_edges_from_elements;
use memry_core::domain::canvas::{self, Canvas, CanvasEdit, NewCanvas, Updated, canonical_scene};
use memry_core::domain::search::pdf_highlights::extract_canvas_highlight_ids_from_elements;
use rusqlite::Connection;
use serde_json::{Map, Value};
use sha2::{Digest as _, Sha256};

use super::assets;
use super::file_hash::{FileFingerprint, hash_canvas_file};
use super::files::{self, FileRow, read_token};
use super::scene_file::{
    CanvasDocument, Expect, ReadError, allocate_canvas_path, folder_of_canvas_path,
    rename_canvas_file, write_canvas_file, write_canvas_file_with_stat,
};
use super::service::{
    CanvasError, CanvasService, CanvasUpdateInput, Found, Update, Written, file_stem, held_bytes,
    meta, stored_folder, summary,
};
use super::settle::Settled;

struct PreparedScene {
    map: Map<String, Value>,
    compact: String,
    token: String,
    /// SHA-256 of `compact` before its final `}`, cloned to compute both
    /// `token` and `record_sha256` in a single pass when `memryAssets` goes last.
    prefix_hasher: Sha256,
    record_sha256: String,
    inject_sidecar: bool,
}

impl CanvasService {
    /// `updateCanvas`: the title, placement, icon and scene. A title or folder change moves the
    /// document and the title follows a renumbered file name. A scene saved over a document whose
    /// scene is not the one its reader got (`expected_sha256`, a [`read_token`]) first keeps it: a
    /// drawing as a conflict-copy canvas, anything else as a file beside it, so the save then
    /// writes a new document. A move rewrites only the file meta, which the token leaves out.
    pub fn update(&self, input: &CanvasUpdateInput, now_ms: i64) -> Result<Update, CanvasError> {
        let (prepared, extracted_edges) = match input.scene.as_deref() {
            Some(raw) => {
                let mut map = parse_canonical_scene(raw)?;
                let extracted = match map.get("elements").and_then(Value::as_array) {
                    Some(elements) => {
                        let (refs, edges) = refs_and_edges_from_elements(elements);
                        let highlights = extract_canvas_highlight_ids_from_elements(elements);
                        (refs, edges, highlights)
                    }
                    None => (Vec::new(), Vec::new(), BTreeSet::new()),
                };
                map.shift_remove("memryAssets");
                let compact = format_compact_object(&map, raw.len() + 64);
                let mut prefix_hasher = Sha256::new();
                let bytes = compact.as_bytes();
                let token = if bytes.last() == Some(&b'}') {
                    prefix_hasher.update(&bytes[..bytes.len() - 1]);
                    let mut token_hasher = prefix_hasher.clone();
                    token_hasher.update(b"}");
                    hex::encode(token_hasher.finalize())
                } else {
                    files::scene_sha256(&compact)
                };
                (
                    Some(PreparedScene {
                        map,
                        compact,
                        record_sha256: token.clone(),
                        token,
                        prefix_hasher,
                        inject_sidecar: !raw.is_empty(),
                    }),
                    Some(extracted),
                )
            }
            None => (None, None),
        };
        let id = input.id.as_str();
        let (outcome, settled) = self.write::<_, CanvasError>(|conn| {
            let Some(meta_canvas) = canvas::get_meta(conn, id)? else {
                return Ok((Update::NotFound, None));
            };
            if input
                .expected_updated_at
                .is_some_and(|expected| expected != meta_canvas.updated_at)
            {
                return Ok((Update::Conflict, None));
            }
            // `injectSceneAssetSidecar` (`canvas-handlers.ts:139`); an empty save stays empty.
            let prepared = match prepared {
                Some(mut prep) if prep.inject_sidecar => {
                    let descriptors = assets::descriptors_for_scene(conn, id, &prep.map)?;
                    let descriptors_json =
                        serde_json::to_string(&descriptors).map_err(|error| {
                            StorageError::Failed {
                                what: format!("canvas_assets: {error}"),
                            }
                        })?;
                    let descriptors_value =
                        serde_json::to_value(&descriptors).map_err(|error| {
                            StorageError::Failed {
                                what: format!("canvas_assets: {error}"),
                            }
                        })?;
                    if extra_key_goes_last(&prep.map, "memryAssets") {
                        prep.compact.pop();
                        prep.compact.push_str(r#","memryAssets":"#);
                        prep.compact.push_str(&descriptors_json);
                        prep.compact.push('}');
                        prep.prefix_hasher.update(br#","memryAssets":"#);
                        prep.prefix_hasher.update(descriptors_json.as_bytes());
                        prep.prefix_hasher.update(b"}");
                        prep.record_sha256 = hex::encode(prep.prefix_hasher.clone().finalize());
                        prep.map.insert("memryAssets".to_owned(), descriptors_value);
                    } else {
                        prep.map.insert("memryAssets".to_owned(), descriptors_value);
                        prep.map = recanonicalize_map(prep.map);
                        prep.compact = format_compact_object(
                            &prep.map,
                            prep.compact.len() + descriptors_json.len() + 32,
                        );
                        prep.record_sha256 = files::scene_sha256(&prep.compact);
                    }
                    Some(prep)
                }
                other => other,
            };

            // Fast path for a clean scene save: neither the record nor the file on disk
            // moved since the last agreement, and the saver's `expected_sha256` matches
            // our cached token. Skips reading/parsing the old 1 MB payload and the on-disk text.
            if let Some(prep) = &prepared
                && let Some(agreed) = files::get(conn, id)?
                && let Some(stamp) = canvas::record_stamp(conn, id)?
                && let Some(cached_rec_sha) = self.cached_record_sha(id, &stamp)
                && agreed.record_sha256.as_deref() == Some(cached_rec_sha.as_str())
                && input.expected_sha256.is_some()
                && input.expected_sha256 == self.cached_token(id, &agreed.sha256)
            {
                let cached_fp = self.cached_file_fp(id, &agreed.path, &agreed.sha256);
                match hash_canvas_file(
                    &self.vault,
                    &agreed.path,
                    cached_fp.map(|fp| (fp, agreed.sha256.as_str())),
                ) {
                    Err(ReadError::Outside) => return Err(ReadError::Outside.into()),
                    Ok(Some((disk_sha, disk_fp))) if disk_sha == agreed.sha256 => {
                        return self
                            .update_clean_fast(
                                conn,
                                id,
                                input,
                                &meta_canvas,
                                prep,
                                agreed.path,
                                disk_sha,
                                disk_fp,
                                now_ms,
                            )
                            .map(|outcome| (outcome, None));
                    }
                    Ok(_) | Err(_) => {}
                }
            }

            let Some(canvas) = canvas::get(conn, id)? else {
                return Ok((Update::NotFound, None));
            };
            // A scene that reached the record or the document without passing through the
            // reader (a synced edit, an edit on disk) is settled first, so the save cannot
            // overwrite it unseen: it is kept as a conflict copy below.
            let (settled, kept_found) = match &prepared {
                Some(_) => {
                    let (settled, kept) =
                        self.settle_in(conn, &canvas, self.locate(conn, id)?, now_ms, false)?;
                    (Some(settled), kept)
                }
                None => (None, None),
            };
            let stale = settled.as_ref().is_some_and(Settled::scene_changed);
            let canvas = match stale {
                true => canvas::get(conn, id)?.unwrap_or(canvas),
                false => canvas,
            };
            let located = match kept_found {
                Some(found) => found,
                None => self.locate(conn, id)?,
            };
            let found = match located {
                Found::Outside => return Err(ReadError::Outside.into()),
                Found::File { path, document } => Some((path, document)),
                Found::None => None,
            };
            let mut conflict_copy = None;
            // `None` once the document at the path was set aside: the save writes a new one.
            let mut expected = found.as_ref().map(|(_, document)| document.sha256.clone());
            if let (Some(prep), Some((path, document))) = (&prepared, &found) {
                let current_token = self.cached_token(id, &document.sha256).unwrap_or_else(|| {
                    let token = read_token(&document.text);
                    self.cache_token(id, &document.sha256, &token);
                    token
                });
                if stale || input.expected_sha256 != Some(current_token) {
                    match canonical_scene(&strip_file_meta(&document.text)) {
                        // The save writes the scene the document holds (only its sidecars moved on:
                        // the file meta a rename refreshes, the asset list a save injects): nothing
                        // to keep.
                        Ok(on_disk)
                            if assets::with_sidecar(conn, id, &on_disk)? == prep.compact => {}
                        Ok(_) => {
                            conflict_copy = Some(Box::new(
                                self.conflict_copy(conn, &canvas, document, now_ms)?,
                            ));
                        }
                        Err(_) => {
                            self.set_aside(&canvas, path)?;
                            expected = None;
                        }
                    }
                }
            }

            let mut title = input.title.clone().unwrap_or(canvas.title.clone());
            let mut folder = match &input.folder {
                Some(folder) => stored_folder(conn, folder.as_deref())?,
                None => canvas.folder.clone(),
            };
            let mut moved = false;
            let mut file = None;
            if let Some((path, document)) = found {
                let mut path = path;
                let retitled = input.title.is_some() && title != canvas.title;
                if retitled || folder != canvas.folder {
                    let target = allocate_canvas_path(
                        &self.vault,
                        title.as_deref(),
                        &HashSet::new(),
                        Some(&path),
                        folder.as_deref(),
                    )?;
                    let landed = rename_canvas_file(&self.vault, &path, &target);
                    if landed != path {
                        moved = true;
                        path = landed;
                        if title.is_some() {
                            title = Some(file_stem(&path));
                        }
                    }
                }
                // The record describes where the document is, a failed move included.
                folder = folder_of_canvas_path(&path);
                file = Some((path, document));
            }

            // The token of the document now on disk (the saver's next `expected_sha256`), and
            // the agreement point to record, if this save moved it.
            let agreed = files::get(conn, id)?;
            let mut written_fp: Option<FileFingerprint> = None;
            let (token, stamp) = match (&prepared, file) {
                (Some(prep), Some((path, _))) => {
                    let text = format_file_with_meta(
                        &prep.map,
                        &meta(id, canvas.created_at, now_ms),
                        prep.compact.len(),
                    );
                    let expect = expected.as_deref().map_or(Expect::New, Expect::Unchanged);
                    let (sha256, fp) =
                        write_canvas_file_with_stat(&self.vault, &path, &text, expect, None)?;
                    written_fp = fp;
                    self.cache_token(id, &sha256, &prep.token);
                    (
                        Some(prep.token.clone()),
                        Some(FileRow::unmarked(path, sha256)),
                    )
                }
                (Some(prep), None) => {
                    let path = allocate_canvas_path(
                        &self.vault,
                        title.as_deref(),
                        &HashSet::new(),
                        None,
                        folder.as_deref(),
                    )?;
                    folder = folder_of_canvas_path(&path);
                    let text = format_file_with_meta(
                        &prep.map,
                        &meta(id, canvas.created_at, now_ms),
                        prep.compact.len(),
                    );
                    let (sha256, fp) =
                        write_canvas_file_with_stat(&self.vault, &path, &text, Expect::New, None)?;
                    written_fp = fp;
                    self.cache_token(id, &sha256, &prep.token);
                    (
                        Some(prep.token.clone()),
                        Some(FileRow::unmarked(path, sha256)),
                    )
                }
                (None, Some((path, document))) if moved => {
                    // Refresh the moved document's sidecar, unless its text is not a drawing
                    // (rewriting it would turn it into an empty board).
                    let current = strip_file_meta(&document.text);
                    let sha256 = match canonical_scene(&current) {
                        Ok(_) => write_canvas_file(
                            &self.vault,
                            &path,
                            &with_file_meta(&current, &meta(id, canvas.created_at, now_ms)),
                            Expect::Unchanged(&document.sha256),
                        )?,
                        Err(_) => document.sha256.clone(),
                    };
                    // The agreement follows the document, and its new bytes only when the bytes
                    // moved were the agreed ones: a disk edit no settle has seen stays unseen.
                    let row = agreed.map(|agreed| FileRow {
                        path,
                        sha256: match agreed.sha256 == document.sha256 {
                            true => sha256,
                            false => agreed.sha256,
                        },
                        record_sha256: agreed.record_sha256,
                    });
                    // The meta refresh leaves the scene, so the token is the moved document's.
                    (Some(read_token(&document.text)), row)
                }
                (None, Some((_, document))) => (Some(read_token(&document.text)), None),
                (None, None) => (None, None),
            };

            let edit = CanvasEdit {
                title: (input.title.is_some() || moved).then_some(title.as_deref()),
                folder: (input.folder.is_some() || moved).then_some(folder.as_deref()),
                icon: input.icon.as_ref().map(Option::as_deref),
                icon_color: input.icon_color.as_ref().map(Option::as_deref),
                scene: prepared.as_ref().map(|prep| prep.compact.as_str()),
                // Checked above; a settle since has moved `updated_at` on.
                expected_updated_at: input.expected_updated_at.filter(|_| !stale),
                ..CanvasEdit::default()
            };
            let saved =
                match canvas::update_canonical(conn, id, &edit, self.canvases.device_id(), now_ms)?
                {
                    Updated::Saved(saved) => saved,
                    Updated::Conflict => return Ok((Update::Conflict, settled)),
                };
            if let Some(mut row) = stamp {
                // A scene saved: the document and the record now hold the same one.
                if let Some(prep) = &prepared {
                    row.record_sha256 = Some(prep.record_sha256.clone());
                }
                files::put(conn, id, &row, now_ms)?;
                if let Some(prep) = &prepared {
                    let rec_stamp = canvas::record_stamp(conn, id)?;
                    self.cache_saved_state(
                        id,
                        Some((&row.path, &row.sha256, written_fp)),
                        Some((&row.sha256, &prep.token)),
                        rec_stamp.map(|s| (s, prep.record_sha256.as_str())),
                    );
                }
            }
            let outcome = Update::Saved {
                too_large: held_bytes(saved.sync),
                sha256: token,
                summary: Box::new(summary(saved.canvas)),
                conflict_copy,
            };
            Ok((outcome, settled))
        })?;
        if let Some(settled) = &settled {
            self.index_settled_copy(settled)?;
        }
        if let Update::Saved { conflict_copy, .. } = &outcome {
            if let Some((refs, edges, highlight_ids)) = &extracted_edges {
                self.rewrite_edges_extracted(id, refs, edges, highlight_ids)?;
            }
            if let Some(copy) = conflict_copy {
                self.rewrite_edges(&copy.canvas.summary.id, &copy.canvas.scene)?;
            }
        }
        Ok(outcome)
    }

    #[allow(clippy::too_many_arguments)]
    fn update_clean_fast(
        &self,
        conn: &Connection,
        id: &str,
        input: &CanvasUpdateInput,
        canvas: &Canvas,
        prep: &PreparedScene,
        mut path: String,
        disk_sha: String,
        disk_fp: FileFingerprint,
        now_ms: i64,
    ) -> Result<Update, CanvasError> {
        let mut title = input.title.clone().unwrap_or(canvas.title.clone());
        let mut folder = match &input.folder {
            Some(folder) => stored_folder(conn, folder.as_deref())?,
            None => canvas.folder.clone(),
        };
        let mut moved = false;
        let retitled = input.title.is_some() && title != canvas.title;
        if retitled || folder != canvas.folder {
            let target = allocate_canvas_path(
                &self.vault,
                title.as_deref(),
                &HashSet::new(),
                Some(&path),
                folder.as_deref(),
            )?;
            let landed = rename_canvas_file(&self.vault, &path, &target);
            if landed != path {
                moved = true;
                path = landed;
                if title.is_some() {
                    title = Some(file_stem(&path));
                }
            }
        }
        folder = folder_of_canvas_path(&path);

        let text = format_file_with_meta(
            &prep.map,
            &meta(id, canvas.created_at, now_ms),
            prep.compact.len(),
        );
        let (sha256, new_fp) = write_canvas_file_with_stat(
            &self.vault,
            &path,
            &text,
            Expect::Unchanged(&disk_sha),
            Some(disk_fp),
        )?;

        let edit = CanvasEdit {
            title: (input.title.is_some() || moved).then_some(title.as_deref()),
            folder: (input.folder.is_some() || moved).then_some(folder.as_deref()),
            icon: input.icon.as_ref().map(Option::as_deref),
            icon_color: input.icon_color.as_ref().map(Option::as_deref),
            scene: Some(prep.compact.as_str()),
            expected_updated_at: input.expected_updated_at,
            ..CanvasEdit::default()
        };
        let saved =
            match canvas::update_canonical(conn, id, &edit, self.canvases.device_id(), now_ms)? {
                Updated::Saved(saved) => saved,
                Updated::Conflict => return Ok(Update::Conflict),
            };
        let row = FileRow {
            path: path.clone(),
            sha256: sha256.clone(),
            record_sha256: Some(prep.record_sha256.clone()),
        };
        files::put(conn, id, &row, now_ms)?;
        let rec_stamp = canvas::record_stamp(conn, id)?;
        self.cache_saved_state(
            id,
            Some((&path, &sha256, new_fp)),
            Some((&sha256, &prep.token)),
            rec_stamp.map(|s| (s, prep.record_sha256.as_str())),
        );
        Ok(Update::Saved {
            too_large: held_bytes(saved.sync),
            sha256: Some(prep.token.clone()),
            summary: Box::new(summary(saved.canvas)),
            conflict_copy: None,
        })
    }

    /// Files the drawing found edited on disk as a new canvas beside the original.
    pub(super) fn conflict_copy(
        &self,
        conn: &Connection,
        canvas: &Canvas,
        document: &CanvasDocument,
        now_ms: i64,
    ) -> Result<Written, CanvasError> {
        let scene = strip_file_meta(&document.text);
        let title = conflict_title(canvas);
        tracing::warn!(
            scope = "CanvasStore",
            "a canvas document changed on disk since it was read; keeping it as a conflict copy"
        );
        self.create_in(
            conn,
            &NewCanvas {
                title: Some(&title),
                scene: Some(&scene),
                folder: canvas.folder.as_deref(),
                icon: canvas.icon.as_deref(),
                icon_color: canvas.icon_color.as_deref(),
                ..NewCanvas::default()
            },
            now_ms,
        )
    }

    /// Moves a document that is no longer a drawing to `"<title> (conflict copy)"` beside it,
    /// bytes untouched, where Electron would overwrite it. Refuses the save when it cannot move.
    fn set_aside(&self, canvas: &Canvas, path: &str) -> Result<(), CanvasError> {
        let target = allocate_canvas_path(
            &self.vault,
            Some(&conflict_title(canvas)),
            &HashSet::new(),
            None,
            folder_of_canvas_path(path).as_deref(),
        )?;
        if rename_canvas_file(&self.vault, path, &target) == path {
            return Err(CanvasError::ChangedUnreadable);
        }
        tracing::warn!(
            scope = "CanvasStore",
            "a canvas document is no longer a drawing; keeping it beside the saved canvas"
        );
        Ok(())
    }
}

fn conflict_title(canvas: &Canvas) -> String {
    format!(
        "{} (conflict copy)",
        canvas.title.as_deref().unwrap_or("Canvas")
    )
}
