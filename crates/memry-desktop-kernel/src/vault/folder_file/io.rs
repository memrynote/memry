//! Disk IO for `<folder>/.folder.md`, split from `folder_file.rs` for the module line ceiling.

use std::io::{self, Read as _};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use super::{FOLDER_FILE, FolderFile, FolderFileError, MAX_FOLDER_FILE_BYTES, SCOPE, parse};
use crate::shell::file_open::{LinkPolicy, OpenError, is_plain_relative, open_under_root_with};
use crate::vault::fs_atomic::{self, RETRY_DELAYS_MS};
use crate::vault::note_file::{NoteFileError, still_contained, target};

/// The vault-relative path of `folder`'s file (`""` is the vault root).
fn rel_of(folder: &str) -> Result<String, NoteFileError> {
    if folder.is_empty() {
        return Ok(FOLDER_FILE.to_owned());
    }
    if !is_plain_relative(folder) {
        return Err(OpenError::Outside.into());
    }
    Ok(format!("{folder}/{FOLDER_FILE}"))
}

fn delays() -> [Duration; 3] {
    RETRY_DELAYS_MS.map(Duration::from_millis)
}

fn unreadable(rel: &str, message: impl Into<String>) -> FolderFileError {
    FolderFileError::Unreadable {
        path: rel.to_owned(),
        message: message.into(),
    }
}

fn write_failed(rel: &str, message: impl Into<String>) -> FolderFileError {
    FolderFileError::Write {
        path: rel.to_owned(),
        message: message.into(),
    }
}

/// The file's bytes, `None` when there is none.
fn load_bytes(vault: &Path, rel: &str) -> io::Result<Option<Vec<u8>>> {
    let file = match open_under_root_with(vault, rel, LinkPolicy::Allow) {
        Ok(Some(file)) => file,
        Ok(None) => return Ok(None),
        Err(OpenError::Io(error)) => return Err(error),
        Err(error) => return Err(io::Error::other(error.to_string())),
    };
    let mut bytes = Vec::new();
    file.take(MAX_FOLDER_FILE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_FOLDER_FILE_BYTES {
        return Err(io::Error::other(format!(
            "larger than {MAX_FOLDER_FILE_BYTES} bytes"
        )));
    }
    Ok(Some(bytes))
}

fn load(vault: &Path, rel: &str) -> Result<Option<String>, FolderFileError> {
    let bytes = fs_atomic::with_transient_retry(&delays(), || load_bytes(vault, rel))
        .map_err(|error| unreadable(rel, error.to_string()))?;
    bytes
        .map(String::from_utf8)
        .transpose()
        .map_err(|_| unreadable(rel, "not valid UTF-8"))
}

/// `folder`'s file (`""`: the vault root's), `None` when there is none. Blocks: call it on a
/// blocking thread.
pub fn read(vault: &Path, folder: &str) -> Result<Option<FolderFile>, FolderFileError> {
    let rel = rel_of(folder).map_err(|error| unreadable(folder, error.to_string()))?;
    match load(vault, &rel)? {
        None => Ok(None),
        Some(raw) => parse(&raw)
            .map(Some)
            .map_err(|message| unreadable(&rel, message)),
    }
}

static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Reads `folder`'s file, lets `change` edit it and writes it back, creating the folder as
/// `writeFolderConfig` does. A file that cannot be read stays as it is and is an error; a
/// missing one starts empty. Answers the file as written.
///
/// Holds a process-wide lock across file IO: call it on a blocking thread. `change` must not
/// call [`update`] (the lock is not reentrant) nor wait on another lock.
pub fn update(
    vault: &Path,
    folder: &str,
    change: impl FnOnce(&mut FolderFile),
) -> Result<FolderFile, FolderFileError> {
    try_update(vault, folder, |file| {
        change(file);
        Ok::<_, FolderFileError>(())
    })
}

/// [`update`] with a `change` that may refuse: a refusal writes nothing and is the answer.
pub fn try_update<E: From<FolderFileError>>(
    vault: &Path,
    folder: &str,
    change: impl FnOnce(&mut FolderFile) -> Result<(), E>,
) -> Result<FolderFile, E> {
    update_checked(vault, folder, change, &mut || {})
}

/// [`try_update`] with a hook that runs right before the rename's last check, so a test can
/// change the file there as another writer would.
#[doc(hidden)]
pub fn update_checked<E: From<FolderFileError>>(
    vault: &Path,
    folder: &str,
    change: impl FnOnce(&mut FolderFile) -> Result<(), E>,
    between: &mut dyn FnMut(),
) -> Result<FolderFile, E> {
    let rel = rel_of(folder).map_err(|error| write_failed(folder, error.to_string()))?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let raw = load(vault, &rel)?;
    let mut file = match &raw {
        None => FolderFile::default(),
        Some(raw) => parse(raw).map_err(|message| unreadable(&rel, message))?,
    };
    let lossy = file.lossy();
    change(&mut file)?;
    if let Some((key, _)) = lossy
        .iter()
        .find(|(key, stored)| file.data.get(key) != Some(stored))
    {
        let why = format!("its `{key}` holds what JSON cannot (bytes, a NaN, an infinity)");
        return Err(unreadable(&rel, why).into());
    }
    let bytes = file
        .serialize()
        .map_err(|message| write_failed(&rel, message))?;
    if bytes.as_deref() == raw.as_deref() {
        return Ok(file);
    }
    let (path, aimed_at) = target(vault, &rel).map_err(|e| write_failed(&rel, e.to_string()))?;
    let Some(bytes) = bytes else {
        if raw.is_some() {
            fs_atomic::with_transient_retry(&delays(), || match std::fs::remove_file(&path) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
                other => other,
            })
            .map_err(|error| write_failed(&rel, error.to_string()))?;
        }
        return Ok(file);
    };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|error| write_failed(&rel, error.to_string()))?;
    }
    let mut contained = still_contained(vault, &rel, &path, aimed_at, between);
    let mut unchanged = || {
        contained()?;
        let now = load_bytes(vault, &rel)?;
        if now.as_deref() == raw.as_deref().map(str::as_bytes) {
            Ok(())
        } else {
            Err(io::Error::other(
                "another writer changed the file since it was read",
            ))
        }
    };
    let written = match raw {
        Some(_) => {
            fs_atomic::atomic_replace_checked(&path, bytes.as_bytes(), &delays(), &mut unchanged)
        }
        None => {
            fs_atomic::atomic_create_checked(&path, bytes.as_bytes(), &delays(), &mut unchanged)
        }
    };
    written.map_err(|error| write_failed(&rel, error.source.to_string()))?;
    Ok(file)
}

/// `getFolderTemplate`: the template `folder` gives a new note, from its own file or the
/// nearest folder above it, up to the vault root's, that names one; none past a file with
/// `inherit: false`. A file that cannot be read names none and is passed, as Electron's
/// `readFolderConfig` reads it as no file; the failure is logged.
pub fn template_of(vault: &Path, folder: &str) -> Option<String> {
    let mut current = match folder {
        "." => "",
        folder => folder,
    };
    loop {
        match read(vault, current) {
            Ok(Some(file)) => {
                // `if (config.template)`: an empty one names none.
                if let Some(template) = file.template().filter(|t| !t.is_empty()) {
                    return Some(template.to_owned());
                }
                if !file.inherit() {
                    return None;
                }
            }
            Ok(None) => {}
            Err(error) => tracing::warn!(scope = SCOPE, "a folder's template is unread: {error}"),
        }
        if current.is_empty() {
            return None;
        }
        current = current.rsplit_once('/').map_or("", |(up, _)| up);
    }
}
