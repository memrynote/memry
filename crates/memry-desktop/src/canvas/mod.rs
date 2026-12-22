//! Canvases on disk: each canvas is a plain `.excalidraw` file under `<vault>/canvases`, and the
//! vault's shapes library is `canvases/library.excalidrawlib` (Electron's `canvas/scene-file.ts`
//! and `canvas/library-file.ts`). The record and its sync live in
//! [`memry_core::domain::canvas`]; the file text in its `file_format`.

pub mod asset_release;
pub mod asset_sync;
pub mod assets;
pub mod dirs;
pub(crate) mod files;
pub mod folders;
pub mod library;
pub mod live;
pub mod mirror;
pub mod note_owned;
mod peek;
pub mod reconcile;
pub mod scene_file;
pub mod service;
pub mod settle;
mod update;
pub mod views;
pub mod watch;
