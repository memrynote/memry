//! The name a stored attachment takes, and the refusals checked before anything is written.

use super::{AttachmentError, MAX_FILE_SIZE, extension, is_allowed_extension, is_note_id};

/// The name a stored file takes: the given one behind a fresh random prefix, or exactly the
/// given one ([`super::save_exact`]), never replacing a file there.
#[derive(Clone, Copy)]
pub(super) enum Name<'a> {
    Fresh(&'a str),
    Exact(&'a str),
    /// [`Name::Fresh`] that also takes the extensions listed ([`super::save_allowing`]).
    FreshAllowing(&'a str, &'a [&'a str]),
}

impl<'a> Name<'a> {
    pub(super) fn file_name(self) -> &'a str {
        match self {
            Self::Fresh(name) | Self::Exact(name) | Self::FreshAllowing(name, _) => name,
        }
    }
}

/// The refusals of a note id, a type or a size, before anything is written.
pub(super) fn check(note_id: &str, name: Name<'_>, size: usize) -> Result<(), AttachmentError> {
    if !is_note_id(note_id) {
        return Err(AttachmentError::InvalidNote);
    }
    let ext = extension(name.file_name()).to_ascii_lowercase();
    let extra = match name {
        Name::FreshAllowing(_, extra) => extra,
        Name::Fresh(_) | Name::Exact(_) => &[],
    };
    if !is_allowed_extension(&ext) && !extra.contains(&ext.as_str()) {
        return Err(AttachmentError::UnsupportedType(ext));
    }
    if size > MAX_FILE_SIZE {
        return Err(AttachmentError::TooLarge {
            size,
            limit: MAX_FILE_SIZE,
        });
    }
    Ok(())
}
