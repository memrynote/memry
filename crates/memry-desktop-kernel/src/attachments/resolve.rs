//! `resolveAttachment` (`vault/attachment-actions.ts`): the file of this vault an attachment
//! block's `url` names, for the actions of its block menu.
//!
//! A `url` comes in three shapes: note-relative (`../attachments/<noteId>/<file>`, written by
//! desktop), root-relative (`attachments/<noteId>/<file>`, written by mobile), and the legacy
//! absolute `memry-file://local/<path>`, possibly written on another device whose vault sits
//! elsewhere. The url is renderer input and the note body it came from is peer input, so the
//! result is a vault-relative path that [`resolve_under_root`] keeps inside the vault, links
//! included: no url hands the caller a path outside it. Electron joined strings and followed
//! links out of the vault; this refuses them.

use std::io;
use std::path::{Path, PathBuf};

use memry_core::markdown::shared::attachment_ref;

use super::AttachmentError;
use crate::shell::file_open::{Resolution, resolve_under_root};
use crate::shell::file_service::heal;
use crate::shell::local_scheme::{
    LocalScheme, locate, normalize_absolute, remap_cross_device, resolve_requested_path,
};

const MEMRY_FILE_PREFIX: &str = "memry-file://local/";

/// Where a block's url points in this vault.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedAttachment {
    /// Vault-relative with `/`: the path the url names.
    pub named: String,
    /// Vault-relative with `/`: [`Self::named`], or the file self-heal found in its place.
    pub rel: String,
    /// What is there, its real location inside the vault; `None` when nothing is.
    pub path: Option<PathBuf>,
}

/// Resolves `url` from the block of the note at `note_path`. A missing file is looked for again
/// in its note's folder by its prefix or its name (`healAttachmentPath`, #1713); the url keeps
/// naming the old file.
pub fn resolve(
    vault: &Path,
    note_id: &str,
    note_path: &str,
    url: &str,
) -> Result<ResolvedAttachment, AttachmentError> {
    let rel = if url.starts_with(MEMRY_FILE_PREFIX) {
        legacy_rel(vault, url, cfg!(windows))?
    } else if attachment_ref::has_scheme(url) || url.starts_with(['/', '\\']) {
        // `http:`, `data:`, an absolute path: a note may well show a remote image, but it is
        // not a file of the vault.
        return Err(AttachmentError::NotVaultRelative);
    } else {
        resolve_vault_ref(vault, note_path, Some(note_id), url)
            .ok_or(AttachmentError::OutsideVault)?
    };
    match resolve_under_root(vault, &rel)? {
        Resolution::Inside(path) => Ok(ResolvedAttachment {
            named: rel.clone(),
            rel,
            path: Some(path),
        }),
        Resolution::Outside => Err(AttachmentError::OutsideVault),
        Resolution::Missing => {
            if let Some(healed) = heal(vault, &rel)
                && let Resolution::Inside(path) = resolve_under_root(vault, &healed)?
            {
                return Ok(ResolvedAttachment {
                    named: rel,
                    rel: healed,
                    path: Some(path),
                });
            }
            Ok(ResolvedAttachment {
                named: rel.clone(),
                rel,
                path: None,
            })
        }
    }
}

pub(crate) fn resolve_vault_ref(
    vault: &Path,
    note_path: &str,
    note_id: Option<&str>,
    reference: &str,
) -> Option<String> {
    attachment_ref::resolve(
        note_path,
        note_id,
        reference,
        |rel| match resolve_under_root(vault, rel)? {
            Resolution::Inside(_) => Ok(true),
            Resolution::Missing => Ok(false),
            Resolution::Outside => Err(io::ErrorKind::PermissionDenied.into()),
        },
    )
}

/// The vault-relative path of a `memry-file:` url: its path when it is in this vault, else the
/// `attachments/...` tail of a path written on another device (`remapCrossDeviceAttachmentPath`).
fn legacy_rel(vault: &Path, url: &str, windows: bool) -> Result<String, AttachmentError> {
    let requested = resolve_requested_path(url, LocalScheme::File, windows)
        .ok_or(AttachmentError::OutsideVault)?;
    let root = normalize_absolute(&vault.to_string_lossy(), windows)
        .ok_or(AttachmentError::OutsideVault)?;
    match locate(&requested, std::slice::from_ref(&root), windows) {
        Some(found) if !found.rel.is_empty() => Ok(found.rel),
        _ => remap_cross_device(&requested).ok_or(AttachmentError::OutsideVault),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_windows_vault_takes_the_tail_of_a_url_a_mac_wrote() {
        let url = "memry-file://local/Users/else/Vault/attachments/n1/k3f9x2-a.pdf";
        let vault = Path::new("C:\\Users\\me\\Vault");
        assert_eq!(
            legacy_rel(vault, url, true).unwrap(),
            "attachments/n1/k3f9x2-a.pdf"
        );
    }
}
