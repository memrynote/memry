//! A media file that holds text instead of media (#5415), Electron's `mediaFileHoldsText`
//! (`apps/desktop/src/main/sync/media-signature.ts`). Before #5414 the CRDT write-back
//! serialized a binary note's doc to markdown over its downloaded image, PDF or recording;
//! uploading that file would replace the note's blob with markdown on every device.

use std::fs::File;
use std::io::{self, Read, Seek};
use std::path::Path;

/// Bytes the signature is looked for in.
const HEAD_BYTES: u64 = 1024;
/// Larger than any note body the write-back serialized; past it the file is not text we wrote.
const MAX_TEXT_BYTES: u64 = 16 * 1024 * 1024;

type Signature = fn(&[u8]) -> bool;

/// The leading bytes every file of each binary note type starts with. SVG is text by design,
/// so it has no entry and is never judged.
fn signature(extension: &str) -> Option<Signature> {
    Some(match extension.to_lowercase().as_str() {
        "png" => |head| head.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => |head| head.starts_with(&[0xff, 0xd8, 0xff]),
        "gif" => |head| head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a"),
        "webp" => |head| riff(head, b"WEBP"),
        // Readers accept the header anywhere in the first KiB.
        "pdf" => |head| head.windows(5).any(|bytes| bytes == b"%PDF-"),
        "mp3" => |head| head.starts_with(b"ID3") || mpeg_frame(head),
        "wav" => |head| riff(head, b"WAVE"),
        "ogg" => |head| head.starts_with(b"OggS"),
        "flac" => |head| head.starts_with(b"fLaC"),
        "aac" => |head| head.starts_with(b"ID3") || head.starts_with(b"ADIF") || mpeg_frame(head),
        "m4a" | "mp4" | "mov" => iso_media,
        "webm" | "mkv" => |head| head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
        "avi" => |head| riff(head, b"AVI "),
        _ => return None,
    })
}

fn riff(head: &[u8], form: &[u8]) -> bool {
    head.starts_with(b"RIFF") && head.get(8..12) == Some(form)
}

fn iso_media(head: &[u8]) -> bool {
    let boxes: [&[u8]; 7] = [
        b"ftyp", b"moov", b"mdat", b"free", b"skip", b"wide", b"pnot",
    ];
    head.get(4..8).is_some_and(|found| boxes.contains(&found))
}

fn mpeg_frame(head: &[u8]) -> bool {
    head.first() == Some(&0xff) && head.get(1).is_some_and(|byte| byte & 0xe0 == 0xe0)
}

/// Whether `file`, named `filename` and `size` bytes long, holds text instead of media:
///
/// - its extension has a known signature (SVG and unknown types are never judged),
/// - it does not start with that signature,
/// - it is at most 16 MiB, has no NUL byte and decodes as strict UTF-8.
///
/// A file the user replaced with real media of any format fails the second or third test, so
/// it is never refused.
pub(crate) fn holds_text(file: &File, filename: &str, size: u64) -> io::Result<bool> {
    let extension = Path::new(filename).extension().and_then(|ext| ext.to_str());
    let Some(signature) = extension.and_then(signature) else {
        return Ok(false);
    };
    if size > MAX_TEXT_BYTES {
        return Ok(false);
    }
    let mut reader = file;
    reader.rewind()?;
    let mut bytes = Vec::new();
    reader.take(size.min(HEAD_BYTES)).read_to_end(&mut bytes)?;
    if signature(&bytes) {
        return Ok(false);
    }
    let rest = size.saturating_sub(bytes.len() as u64);
    reader.take(rest).read_to_end(&mut bytes)?;
    Ok(!bytes.contains(&0) && std::str::from_utf8(&bytes).is_ok())
}

#[cfg(test)]
mod tests {
    use std::io::Write as _;

    use super::*;

    fn judged(name: &str, bytes: &[u8]) -> bool {
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(bytes).unwrap();
        holds_text(&file, name, bytes.len() as u64).unwrap()
    }

    const BODY: &[u8] = b"# Sunset\n\n![Sunset](attachments/sunset.png)\n";

    #[test]
    fn every_media_type_holding_a_note_body_is_text() {
        for ext in [
            "png", "jpg", "jpeg", "gif", "webp", "pdf", "mp3", "wav", "ogg", "m4a", "flac", "aac",
            "mp4", "webm", "mov", "avi", "mkv", "PNG", "Jpg",
        ] {
            assert!(judged(&format!("photo.{ext}"), BODY), "{ext}");
        }
    }

    #[test]
    fn a_file_that_starts_with_its_signature_is_media() {
        let iso = |kind: &[u8]| [&[0, 0, 0, 0x18][..], kind, b"isom text"].concat();
        let riff = |form: &[u8]| [&b"RIFF\x10\0\0\0"[..], form, b" text"].concat();
        let cases: [(&str, Vec<u8>); 18] = [
            ("png", b"\x89PNG\r\n\x1a\n".to_vec()),
            ("jpg", vec![0xff, 0xd8, 0xff, 0xe0]),
            ("gif", b"GIF89a text".to_vec()),
            ("gif", b"GIF87a text".to_vec()),
            ("webp", riff(b"WEBP")),
            ("wav", riff(b"WAVE")),
            ("avi", riff(b"AVI ")),
            ("pdf", b"\n\n%PDF-1.7 text".to_vec()),
            ("mp3", b"ID3 text".to_vec()),
            ("mp3", vec![0xff, 0xfb, 0x90]),
            ("aac", b"ADIF text".to_vec()),
            ("ogg", b"OggS text".to_vec()),
            ("flac", b"fLaC text".to_vec()),
            ("mp4", iso(b"ftyp")),
            ("mov", iso(b"moov")),
            ("m4a", iso(b"free")),
            ("mkv", vec![0x1a, 0x45, 0xdf, 0xa3]),
            ("webm", vec![0x1a, 0x45, 0xdf, 0xa3]),
        ];
        for (ext, bytes) in cases {
            assert!(!judged(&format!("a.{ext}"), &bytes), "{ext}");
        }
    }

    #[test]
    fn a_pdf_header_past_the_first_kib_is_not_seen() {
        let late = [vec![b' '; 1024], b"%PDF-1.7".to_vec()].concat();
        assert!(judged("a.pdf", &late));
    }

    #[test]
    fn other_bytes_without_the_signature_are_not_text() {
        assert!(!judged("a.png", b"not\0text"), "a NUL byte");
        assert!(!judged("a.png", &[0xc3, 0x28]), "invalid UTF-8");
        assert!(!judged("a.mp3", &[0xff]), "a lone frame byte, not text");
    }

    #[test]
    fn svg_unknown_and_missing_extensions_are_never_judged() {
        for name in ["a.svg", "a.md", "a.bin", "png", ".png", "a."] {
            assert!(!judged(name, BODY), "{name}");
        }
    }

    #[test]
    fn a_file_past_16_mib_is_never_text() {
        let file = tempfile::tempfile().unwrap();
        file.set_len(MAX_TEXT_BYTES + 1).unwrap();
        assert!(!holds_text(&file, "a.png", MAX_TEXT_BYTES + 1).unwrap());
    }
}
