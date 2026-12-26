//! `note-store.ts`: read access to the Apple Notes `NoteStore.sqlite`, shared by the importer
//! and the dialog's folder picker. Every caller reads a read-only copy in a temp folder, which
//! goes when the [`NoteStore`] drops; the library itself is never opened.
//!
//! Columns are read as SQLite holds them, with JavaScript's reading of better-sqlite3's values:
//! the queries select `hex(...)` where Electron did, so an empty value and a NULL read alike.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use rusqlite::types::ValueRef;
use rusqlite::{Connection, ErrorCode, OpenFlags, Row};
use serde::Serialize;

const NOTE_CONTAINER_REL: &str = "Library/Group Containers/group.com.apple.notes";
const NOTE_DB: &str = "NoteStore.sqlite";

/// `ICFolder.ZFOLDERTYPE` of the trash and of a smart folder.
pub(super) const FOLDER_TYPE_TRASH: i64 = 1;
pub(super) const FOLDER_TYPE_SMART: i64 = 3;

/// `MAX_FOLDER_DEPTH`: the ZPARENT walk stops here, so a corrupt library builds no endless path.
pub(super) const MAX_FOLDER_DEPTH: usize = 32;

/// The nesting the folder picker's tree keeps. Electron recursed without a bound; a deeper
/// folder surfaces at its account's top level, as a folder of a ZPARENT cycle does.
pub(super) const MAX_TREE_DEPTH: usize = 64;

/// `ACCESS_DENIED_HINT`, without Electron's `(or "Electron" in development)`: no Tauri build runs
/// as an app named Electron.
pub const ACCESS_DENIED_HINT: &str = "Memry could not read the Apple Notes data. Click \u{201c}Select Apple Notes folder\u{201d} and choose the \u{201c}group.com.apple.notes\u{201d} folder when the picker opens \u{2014} that grants access without Full Disk Access. If it still fails, grant Full Disk Access to Memry in System Settings \u{2192} Privacy & Security, then reopen the app.";

/// `LOCKED_NOTES_FROM_WHERE` (`nd` the note data, `zcso` the note row); bind ICNote.
pub(super) const LOCKED_NOTES_FROM_WHERE: &str = "FROM zicnotedata AS nd JOIN ziccloudsyncingobject AS zcso ON zcso.z_pk = nd.znote WHERE zcso.z_ent = ? AND zcso.ztitle1 IS NOT NULL AND zcso.zispasswordprotected = 1";

/// A library that could not be read; the text is what the person sees.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct StoreError(pub String);

impl From<rusqlite::Error> for StoreError {
    fn from(error: rusqlite::Error) -> Self {
        if error.sqlite_error_code() == Some(ErrorCode::CannotOpen) {
            return Self(ACCESS_DENIED_HINT.to_owned());
        }
        Self(error.to_string())
    }
}

/// `defaultContainerDir`.
pub(super) fn default_container_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_default()
        .join(NOTE_CONTAINER_REL)
}

/// An open snapshot (`NoteStore`).
pub(super) struct NoteStore {
    pub db: Connection,
    /// What `Media/` resolves against.
    pub media_base: PathBuf,
    _snapshot: tempfile::TempDir,
}

/// `copyToTemp` and the open: the database and its WAL and SHM sidecars when present.
fn snapshot(db_path: &Path) -> io::Result<(tempfile::TempDir, PathBuf)> {
    let dir = tempfile::Builder::new()
        .prefix("memry-apple-notes-")
        .tempdir()?;
    let dest = dir.path().join(NOTE_DB);
    fs::copy(db_path, &dest)?;
    for suffix in ["-wal", "-shm"] {
        let mut from = db_path.as_os_str().to_owned();
        from.push(suffix);
        let mut to = dest.as_os_str().to_owned();
        to.push(suffix);
        // An absent sidecar is a checkpointed database. Any other failure would read a stale
        // snapshot without the notes the WAL holds, so the open fails with the sidecar named.
        if let Err(error) = fs::copy(&from, &to)
            && error.kind() != io::ErrorKind::NotFound
        {
            return Err(io::Error::new(
                error.kind(),
                format!("{}: {error}", Path::new(&from).display()),
            ));
        }
    }
    Ok((dir, dest))
}

/// `openNoteStore`: `selected` is the `group.com.apple.notes` folder, or a `.sqlite` file.
pub(super) fn open_note_store(selected: &str) -> Result<NoteStore, StoreError> {
    let source = if selected.is_empty() {
        default_container_dir()
    } else {
        PathBuf::from(selected)
    };
    let is_db_file = source.to_string_lossy().to_lowercase().ends_with(".sqlite");
    let (db_path, media_base) = if is_db_file {
        let base = source.parent().map(Path::to_path_buf).unwrap_or_default();
        (source, base)
    } else {
        (source.join(NOTE_DB), source)
    };
    let (snapshot, temp) = snapshot(&db_path).map_err(|error| match error.kind() {
        io::ErrorKind::PermissionDenied => StoreError(ACCESS_DENIED_HINT.to_owned()),
        io::ErrorKind::NotFound => StoreError(format!(
            "Apple Notes database not found at {}. Open the Notes app once to create it, or select the \u{201c}group.com.apple.notes\u{201d} folder.",
            db_path.display()
        )),
        _ => StoreError(error.to_string()),
    })?;
    let db = Connection::open_with_flags(
        &temp,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    Ok(NoteStore {
        db,
        media_base,
        _snapshot: snapshot,
    })
}

/// A column as JavaScript reads better-sqlite3's value: an integer or a whole real.
pub(super) fn int(row: &Row<'_>, at: usize) -> rusqlite::Result<Option<i64>> {
    Ok(match row.get_ref(at)? {
        ValueRef::Integer(value) => Some(value),
        ValueRef::Real(value) if value.fract() == 0.0 => Some(value as i64),
        _ => None,
    })
}

/// A number column.
pub(super) fn number(row: &Row<'_>, at: usize) -> rusqlite::Result<Option<f64>> {
    Ok(match row.get_ref(at)? {
        ValueRef::Integer(value) => Some(value as f64),
        ValueRef::Real(value) => Some(value),
        _ => None,
    })
}

/// A text column; an integer reads as its digits.
pub(super) fn text(row: &Row<'_>, at: usize) -> rusqlite::Result<Option<String>> {
    Ok(match row.get_ref(at)? {
        ValueRef::Text(bytes) | ValueRef::Blob(bytes) => {
            Some(String::from_utf8_lossy(bytes).into_owned())
        }
        ValueRef::Integer(value) => Some(value.to_string()),
        ValueRef::Real(value) => Some(value.to_string()),
        ValueRef::Null => None,
    })
}

/// A `hex(...)` column as `Buffer.from(hex, 'hex')`; `None` for `''`, which a NULL gives.
pub(super) fn hex_bytes(row: &Row<'_>, at: usize) -> rusqlite::Result<Option<Vec<u8>>> {
    Ok(text(row, at)?
        .filter(|hex| !hex.is_empty())
        .and_then(|hex| hex::decode(hex).ok()))
}

/// JavaScript truthiness of a column.
pub(super) fn truthy(row: &Row<'_>, at: usize) -> rusqlite::Result<bool> {
    Ok(match row.get_ref(at)? {
        ValueRef::Null => false,
        ValueRef::Integer(value) => value != 0,
        ValueRef::Real(value) => value != 0.0 && !value.is_nan(),
        ValueRef::Text(text) => !text.is_empty(),
        ValueRef::Blob(_) => true,
    })
}

/// `hasColumn`: the schema grew over macOS releases.
pub(super) fn has_column(db: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let mut statement = db.prepare(&format!("PRAGMA table_info({table})"))?;
    let names = statement.query_map([], |row| row.get::<_, String>("name"))?;
    for name in names {
        if name?.eq_ignore_ascii_case(column) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// `PrimaryKeys`: the entity ids, -1 for one the library lacks.
#[derive(Debug, Clone, Copy)]
pub(super) struct PrimaryKeys {
    pub account: i64,
    pub folder: i64,
    pub note: i64,
}

pub(super) fn load_primary_keys(db: &Connection) -> rusqlite::Result<PrimaryKeys> {
    let mut statement = db.prepare("SELECT z_ent AS ent, z_name AS name FROM z_primarykey")?;
    let mut by_name = HashMap::new();
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        if let (Some(ent), Some(name)) = (int(row, 0)?, text(row, 1)?) {
            by_name.insert(name, ent);
        }
    }
    let get = |name: &str| by_name.get(name).copied().unwrap_or(-1);
    Ok(PrimaryKeys {
        account: get("ICAccount"),
        folder: get("ICFolder"),
        note: get("ICNote"),
    })
}

/// `AccountRow`.
#[derive(Debug, Clone)]
pub(super) struct Account {
    pub pk: Option<i64>,
    pub name: Option<String>,
    pub identifier: Option<String>,
}

pub(super) fn load_accounts(db: &Connection, keys: PrimaryKeys) -> rusqlite::Result<Vec<Account>> {
    let mut statement = db.prepare(
        "SELECT z_pk AS pk, zname AS name, zidentifier AS identifier FROM ziccloudsyncingobject WHERE z_ent = ?",
    )?;
    statement
        .query_map([keys.account], |row| {
            Ok(Account {
                pk: int(row, 0)?,
                name: text(row, 1)?,
                identifier: text(row, 2)?,
            })
        })?
        .collect()
}

/// `FolderRow`.
#[derive(Debug, Clone)]
pub(super) struct Folder {
    pub pk: i64,
    pub title: Option<String>,
    pub parent: Option<i64>,
    pub identifier: Option<String>,
    pub folder_type: Option<i64>,
    pub owner: Option<i64>,
}

pub(super) fn load_folders(db: &Connection, keys: PrimaryKeys) -> rusqlite::Result<Vec<Folder>> {
    let mut statement = db.prepare(
        "SELECT z_pk AS pk, ztitle2 AS title, zparent AS parent, zidentifier AS identifier, zfoldertype AS folderType, zowner AS owner FROM ziccloudsyncingobject WHERE z_ent = ?",
    )?;
    let rows = statement.query_map([keys.folder], |row| {
        let Some(pk) = int(row, 0)? else {
            return Ok(None);
        };
        Ok(Some(Folder {
            pk,
            title: text(row, 1)?,
            parent: int(row, 2)?,
            identifier: text(row, 3)?,
            folder_type: int(row, 4)?,
            owner: int(row, 5)?,
        }))
    })?;
    rows.filter_map(Result::transpose).collect()
}

/// `folderDisplayName`: the default folder ("Notes") and a nameless one map to the root.
fn folder_display_name(folder: &Folder) -> Option<&str> {
    let title = folder.title.as_deref().filter(|title| !title.is_empty())?;
    if folder
        .identifier
        .as_deref()
        .is_some_and(|id| id.starts_with("DefaultFolder"))
    {
        return None;
    }
    Some(title)
}

/// `folderPath`: folder titles from the account root down to `folder`, cached per folder.
/// Stops at [`MAX_FOLDER_DEPTH`] or on a ZPARENT cycle, keeping the deepest segments; the
/// trash contributes no segment, and default-folder naming applies to the leaf only.
pub(super) fn folder_path(
    folder: &Folder,
    by_pk: &HashMap<i64, Folder>,
    cache: &mut HashMap<i64, Vec<String>>,
) -> Vec<String> {
    if let Some(cached) = cache.get(&folder.pk) {
        return cached.clone();
    }
    let mut segments = Vec::new();
    let mut seen = Vec::new();
    let mut current = Some(folder);
    while let Some(at) = current {
        if segments.len() >= MAX_FOLDER_DEPTH || seen.contains(&at.pk) {
            break;
        }
        seen.push(at.pk);
        let title = if at.folder_type == Some(FOLDER_TYPE_TRASH) {
            None
        } else if seen.len() == 1 {
            folder_display_name(at)
        } else {
            at.title.as_deref()
        };
        if let Some(title) = title.filter(|title| !title.is_empty()) {
            segments.insert(0, title.to_owned());
        }
        current = at.parent.and_then(|parent| by_pk.get(&parent));
    }
    cache.insert(folder.pk, segments.clone());
    segments
}

/// `AppleNotesFolderNode`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppleNotesFolderNode {
    pub id: String,
    pub title: String,
    pub note_count: u32,
    pub total_note_count: u32,
    pub children: Vec<AppleNotesFolderNode>,
}

/// `AppleNotesAccountNode`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct AppleNotesAccountNode {
    pub id: String,
    pub name: String,
    pub folders: Vec<AppleNotesFolderNode>,
}

/// `AppleNotesFoldersResult`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppleNotesFolders {
    pub accounts: Vec<AppleNotesAccountNode>,
    pub unfiled_note_count: u32,
    pub locked_note_count: u32,
}

fn count(value: i64) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

/// `loadNoteCounts`: notes per folder pk, `None` for notes outside any folder. No body is read.
fn load_note_counts(
    db: &Connection,
    keys: PrimaryKeys,
) -> rusqlite::Result<HashMap<Option<i64>, i64>> {
    let mut statement = db.prepare(
        "SELECT zcso.zfolder AS folder, COUNT(*) AS count FROM zicnotedata AS nd JOIN ziccloudsyncingobject AS zcso ON zcso.z_pk = nd.znote WHERE zcso.z_ent = ? AND zcso.ztitle1 IS NOT NULL GROUP BY zcso.zfolder",
    )?;
    let rows = statement.query_map([keys.note], |row| Ok((int(row, 0)?, row.get::<_, i64>(1)?)))?;
    let mut counts = HashMap::new();
    for row in rows {
        let (folder, count) = row?;
        *counts.entry(folder).or_default() += count;
    }
    Ok(counts)
}

fn count_locked_notes(db: &Connection, keys: PrimaryKeys) -> rusqlite::Result<i64> {
    db.query_row(
        &format!("SELECT COUNT(*) AS count {LOCKED_NOTES_FROM_WHERE}"),
        [keys.note],
        |row| row.get(0),
    )
}

/// The folder picker's tree builder.
struct Tree<'a> {
    children_of: HashMap<i64, Vec<&'a Folder>>,
    counts: &'a HashMap<Option<i64>, i64>,
    visited: Vec<bool>,
    index_of: HashMap<i64, usize>,
}

impl Tree<'_> {
    fn visit(&mut self, pk: i64) {
        let at = self.index_of[&pk];
        self.visited[at] = true;
    }

    fn seen(&self, pk: i64) -> bool {
        self.visited[self.index_of[&pk]]
    }

    /// `toNode`.
    fn node(&mut self, folder: &Folder, depth: usize) -> AppleNotesFolderNode {
        self.visit(folder.pk);
        let mut children = Vec::new();
        if depth < MAX_TREE_DEPTH {
            for child in self
                .children_of
                .get(&folder.pk)
                .cloned()
                .unwrap_or_default()
            {
                if !self.seen(child.pk) {
                    children.push(self.node(child, depth + 1));
                }
            }
        }
        let note_count = count(self.counts.get(&Some(folder.pk)).copied().unwrap_or(0));
        let total = children.iter().fold(note_count, |sum: u32, child| {
            sum.saturating_add(child.total_note_count)
        });
        AppleNotesFolderNode {
            id: folder
                .identifier
                .clone()
                .unwrap_or_else(|| folder.pk.to_string()),
            title: folder.title.clone().unwrap_or_default(),
            note_count,
            total_note_count: total,
            children,
        }
    }
}

/// `scanAppleNotesFolders`: account, folder and subfolder tree with note counts, smart folders
/// and the trash left out; a folder whose parent is missing or in a ZPARENT cycle surfaces at
/// the top level.
pub fn scan_folders(source_path: &str) -> Result<AppleNotesFolders, StoreError> {
    let store = open_note_store(source_path)?;
    let db = &store.db;
    let keys = load_primary_keys(db)?;
    let accounts = load_accounts(db, keys)?;
    let counts = load_note_counts(db, keys)?;
    let folders: Vec<Folder> = load_folders(db, keys)?
        .into_iter()
        .filter(|folder| {
            !matches!(
                folder.folder_type,
                Some(FOLDER_TYPE_SMART | FOLDER_TYPE_TRASH)
            )
        })
        .collect();

    let mut index_of = HashMap::new();
    for (at, folder) in folders.iter().enumerate() {
        index_of.entry(folder.pk).or_insert(at);
    }
    let is_root = |folder: &Folder| {
        folder
            .parent
            .is_none_or(|parent| !index_of.contains_key(&parent))
    };
    let mut children_of: HashMap<i64, Vec<&Folder>> = HashMap::new();
    for folder in &folders {
        if let Some(parent) = folder.parent.filter(|_| !is_root(folder)) {
            children_of.entry(parent).or_default().push(folder);
        }
    }
    let mut tree = Tree {
        children_of,
        counts: &counts,
        visited: vec![false; folders.len()],
        index_of: index_of.clone(),
    };
    let mut by_account: Vec<(i64, Vec<AppleNotesFolderNode>)> = Vec::new();
    // Roots first; anything left is in a ZPARENT cycle or below the depth cap.
    let order = folders
        .iter()
        .filter(|folder| is_root(folder))
        .chain(folders.iter());
    for folder in order {
        if tree.seen(folder.pk) {
            continue;
        }
        let owner = folder.owner.unwrap_or(-1);
        let node = tree.node(folder, 0);
        match by_account.iter_mut().find(|(held, _)| *held == owner) {
            Some((_, nodes)) => nodes.push(node),
            None => by_account.push((owner, vec![node])),
        }
    }

    let account_nodes = by_account
        .into_iter()
        .map(|(owner, folders)| {
            let account = accounts.iter().find(|account| account.pk == Some(owner));
            AppleNotesAccountNode {
                id: account
                    .and_then(|account| account.identifier.clone())
                    .unwrap_or_else(|| owner.to_string()),
                name: account
                    .and_then(|account| account.name.clone())
                    .unwrap_or_default(),
                folders,
            }
        })
        .collect();
    Ok(AppleNotesFolders {
        accounts: account_nodes,
        unfiled_note_count: count(counts.get(&None).copied().unwrap_or(0)),
        locked_note_count: count(count_locked_notes(db, keys)?),
    })
}
