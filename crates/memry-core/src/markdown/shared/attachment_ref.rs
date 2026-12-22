//! Vault-relative note refs (Electron's `vault/attachment-ref.ts`). The caller
//! supplies a probe through its vault adapter and still checks the actual open.

use std::io;

pub fn has_scheme(reference: &str) -> bool {
    let mut chars = reference.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars
            .find(|c| !c.is_ascii_alphanumeric() && !matches!(c, '+' | '-' | '.'))
            .is_some_and(|c| c == ':')
}

/// `decodeURIComponent` with the raw spelling as the fallback for a literal percent.
fn decode(reference: &str) -> String {
    let bytes = reference.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let Some(hex) = reference
                .get(i + 1..i + 3)
                .filter(|hex| hex.as_bytes().iter().all(u8::is_ascii_hexdigit))
            else {
                return reference.to_owned();
            };
            out.push(u8::from_str_radix(hex, 16).expect("two hex digits"));
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| reference.to_owned())
}

/// Resolve an own-folder ref from the vault root and everything else from the
/// note's folder. A missing `attachments/…` ref can fall back to the vault's
/// shared folder. An unreadable local file does not silently select other bytes.
pub fn resolve(
    note_path: &str,
    note_id: Option<&str>,
    reference: &str,
    present: impl Fn(&str) -> io::Result<bool>,
) -> Option<String> {
    let absolute = |text: &str| text.starts_with(['/', '\\']) || has_scheme(text);
    if reference.is_empty() || absolute(reference) {
        return None;
    }
    let decoded = decode(reference);
    if absolute(&decoded) {
        // A percent-encoded colon in an ordinary numbered POSIX filename is literal.
        // Keep URL delimiters, filesystem roots and drive designators out of this case.
        let numbered_basename = !cfg!(windows)
            && !decoded.contains(['/', '\\', '?', '#', '@', '\0'])
            && decoded.split_once(':').is_some_and(|(stem, suffix)| {
                stem.len() > 1
                    && suffix.split_once('.').is_some_and(|(number, extension)| {
                        !number.is_empty()
                            && number.bytes().all(|byte| byte.is_ascii_digit())
                            && !extension.is_empty()
                            && extension.bytes().all(|byte| byte.is_ascii_alphanumeric())
                    })
            });
        if !numbered_basename {
            return None;
        }
    }
    let reference = decoded.replace('\\', "/");
    let own_folder = note_id.is_some_and(|id| {
        reference
            .strip_prefix("attachments/")
            .and_then(|rest| rest.split('/').next())
            == Some(id)
    });
    let dir = if own_folder {
        ""
    } else {
        note_path
            .rsplit_once(['/', '\\'])
            .map_or("", |(dir, _)| dir)
    };
    let segments = |part: &str| !part.is_empty() && part != ".";
    let mut parts = Vec::new();
    for part in dir
        .split(['/', '\\'])
        .chain(reference.split('/'))
        .filter(|part| segments(part))
    {
        if part.contains('\0')
            || matches!(part.as_bytes(), [drive, b':', ..] if drive.is_ascii_alphabetic())
            || (cfg!(windows) && part.contains(':'))
        {
            return None;
        }
        if part == ".." {
            parts.pop()?;
        } else {
            parts.push(part);
        }
    }
    if parts.is_empty() {
        return None;
    }
    let local = parts.join("/");
    if dir.is_empty() {
        return Some(local);
    }
    let mut shared = reference.split('/').filter(|part| segments(part));
    if shared.next() == Some("attachments")
        && !shared.any(|part| part == "..")
        && matches!(present(&local), Ok(false))
    {
        let root = reference
            .split('/')
            .filter(|part| segments(part))
            .collect::<Vec<_>>()
            .join("/");
        if matches!(present(&root), Ok(true)) {
            return Some(root);
        }
    }
    Some(local)
}
