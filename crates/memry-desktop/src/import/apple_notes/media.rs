//! `readMediaBytes`: a file attachment's bytes under the picked Notes folder.

use std::fs::File;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};

use super::store::ACCESS_DENIED_HINT;
use crate::import::{MAX_SOURCE_BYTES, open_regular};

/// `MediaRow`: a file attachment on disk.
pub(super) struct Media<'a> {
    pub id: &'a str,
    pub generation: &'a str,
    pub filename: &'a str,
}

/// `base` joined with `parts`, each a plain name (an empty one is left out, as `path.join`
/// drops it); `None` when a part would step out of its folder.
fn plain_join(base: &Path, parts: &[&str]) -> Option<PathBuf> {
    let mut path = base.to_path_buf();
    for part in parts.iter().filter(|part| !part.is_empty()) {
        let mut components = Path::new(part).components();
        match (components.next(), components.next()) {
            (Some(Component::Normal(name)), None) if name == *part => path.push(name),
            _ => return None,
        }
    }
    Some(path)
}

impl Media<'_> {
    /// `readMediaBytes`: under the account's `Media` folder, then the flat one. `Err` is the
    /// access hint when the system refused a read.
    ///
    /// The names come from the library, which syncs from other devices; Electron joined them
    /// as given, so a `..` in one read outside the Notes folder. A name that is not a plain
    /// file or folder name is not read here.
    pub(super) fn read(
        &self,
        base: &Path,
        account_id: Option<&str>,
    ) -> Result<Option<Vec<u8>>, String> {
        let mut candidates = Vec::new();
        if let Some(account) = account_id.filter(|account| !account.is_empty()) {
            candidates.push(plain_join(
                base,
                &[
                    "Accounts",
                    account,
                    "Media",
                    self.id,
                    self.generation,
                    self.filename,
                ],
            ));
        }
        candidates.push(plain_join(
            base,
            &["Media", self.id, self.generation, self.filename],
        ));
        let mut denied = false;
        for candidate in candidates.into_iter().flatten() {
            match read_capped(&candidate) {
                Ok(bytes) => return Ok(Some(bytes)),
                Err(error) => denied |= error.kind() == io::ErrorKind::PermissionDenied,
            }
        }
        if denied {
            return Err(ACCESS_DENIED_HINT.to_owned());
        }
        Ok(None)
    }
}

/// A regular file of at most [`MAX_SOURCE_BYTES`].
fn read_capped(path: &Path) -> io::Result<Vec<u8>> {
    let (file, size): (File, u64) = open_regular(path)?;
    if size > MAX_SOURCE_BYTES {
        return Err(io::Error::other("File is too large"));
    }
    let mut bytes = Vec::new();
    file.take(MAX_SOURCE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_SOURCE_BYTES {
        return Err(io::Error::other("File is too large"));
    }
    Ok(bytes)
}
