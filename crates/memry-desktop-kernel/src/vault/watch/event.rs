//! What the watcher reports. Facts about the vault folder, measured against `note_files`: the
//! consumer (the indexer, the write-back's ingest, the renderer events) decides what each
//! one means for notes. The watcher itself changes no row and no file.

use std::sync::Arc;

use crate::vault::file_types::FileType;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultEvent {
    /// A file no row names and nothing reported yet. Markdown carries its content hash; the
    /// event is held for a short grace, so a move whose removal is seen a moment later is a
    /// [`VaultEvent::Renamed`] instead.
    Added {
        path: String,
        file_type: FileType,
        size: u64,
        modified_ms: i64,
        content_hash: Option<String>,
    },
    /// A file a row names, with other content than the row holds (markdown by hash, other
    /// kinds by size or a newer modification time).
    Changed {
        note_id: String,
        path: String,
        /// `None` for a file that is not markdown.
        content_hash: Option<String>,
        size: u64,
        modified_ms: i64,
    },
    /// A note's file is gone for good: the rename window closed, the vault is there and the
    /// file is not on disk.
    Removed { note_id: String, path: String },
    /// A removed note's content appeared at another path, or the path was respelled (case or
    /// Unicode normalization): the note keeps its id. `content_hash` is `None` for a file that
    /// is not markdown.
    Renamed {
        note_id: String,
        old_path: String,
        new_path: String,
        content_hash: Option<String>,
    },
    /// The config path was touched. A hint to reread, not a note or an activity.
    ConfigTouched,
    /// A canvas document under `canvases/`, or a folder of them, is gone for good: the rename
    /// window closed, the vault is there and the path is not on disk. The canvas service decides
    /// which canvas, if any, that deletes (`canvas::watch`).
    CanvasGone { path: String },
    /// A folder is there that the OS reported touched: made or moved in, outside the app or by
    /// it (`addDir`). The consumer gives it, and each folder below it, a record when it has none.
    FolderFound { path: String },
    /// A path that was no file the watcher knew of is gone, and stayed gone for
    /// [`DIR_UNLINK_SETTLE`](super::folders::DIR_UNLINK_SETTLE) with the vault there, and the app
    /// did not remove it (`unlinkDir`). The watcher does not read `data.db`, so the consumer
    /// decides whether it was a folder: one with a record at that path or below it.
    FolderGone { path: String },
    /// A file of a type the vault does not index appeared.
    Unsupported { path: String },
    /// A file in a note's folder under the root `attachments/` (`attachments/<noteId>/<file>`)
    /// appeared or changed. The index takes none; the lock owner makes it read-only when its
    /// note is locked (`locks::Locks::protect_if_locked`).
    AttachmentFound { path: String },
    /// A file exists and could not be read (hard-linked, not UTF-8 is not checked here,
    /// permission, a lock). It is left alone.
    Unreadable { path: String, reason: String },
    /// The vault folder went away (an unplugged drive, a dropped share, a renamed folder).
    /// Removals are ignored until [`VaultEvent::Reachable`].
    Unreachable,
    /// The vault is back; a rescan with changes follows.
    Reachable,
    /// A full pass over the vault finished, and the windows it opened are over: the removals
    /// it found have stayed gone through the rename window (or turned out not to be gone) and
    /// the new files it held are out of their grace. A consumer orders its own walk after
    /// this. A file a writer touched again since restarted its window, and its event follows
    /// this one as a live event.
    Rescanned {
        /// Files the pass found missing, including the ones that turned out to be moves.
        missing: usize,
        /// `Removed` events of the notes the pass found missing, reported before this signal.
        removed: usize,
        added: usize,
        changed: usize,
        /// Too many files were missing at once (20 and 25 % of the rows), or the walk was cut
        /// short: no removal was reported, so no delete reaches the other devices. The rows
        /// are checked again at the next open.
        removals_withheld: bool,
    },
    /// The OS watcher failed or could not start. `limit` is the Linux inotify watch limit
    /// (the user can raise it).
    WatchFailed { message: String, limit: bool },
}

impl VaultEvent {
    /// The variant's name, for a log line: paths and ids are the user's and stay out of logs.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Added { .. } => "added",
            Self::Changed { .. } => "changed",
            Self::Removed { .. } => "removed",
            Self::Renamed { .. } => "renamed",
            Self::ConfigTouched => "config_touched",
            Self::CanvasGone { .. } => "canvas_gone",
            Self::FolderFound { .. } => "folder_found",
            Self::FolderGone { .. } => "folder_gone",
            Self::Unsupported { .. } => "unsupported",
            Self::AttachmentFound { .. } => "attachment_found",
            Self::Unreadable { .. } => "unreadable",
            Self::Unreachable => "unreachable",
            Self::Reachable => "reachable",
            Self::Rescanned { .. } => "rescanned",
            Self::WatchFailed { .. } => "watch_failed",
        }
    }
}

/// Where events go. Called on the watcher's thread: it must not block.
pub type EventSink = Arc<dyn Fn(VaultEvent) + Send + Sync>;
