//! Streaming lenient base64 decoding + bounded file reader for `.enex` imports.

use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::Path;

use md5::{Digest, Md5};
use memry_core::markdown::frontmatter::js_trim;
use tempfile::NamedTempFile;

use super::{EnexError, scanned};
use crate::attachments::MAX_FILE_SIZE;
use crate::import::open_regular;
use crate::import::text_stream::LossyUtf8Reader;

pub(super) const BUF_CAPACITY: usize = 64 * 1024;
const INLINE_RESOURCE_CAP: usize = 64 * 1024;
/// Stop writing decoded bytes to disk past `MAX_FILE_SIZE + 1` while still finishing MD5 so
/// oversized attachments match their `<en-media>` hash and report as too large without filling
/// `/tmp`.
const SPILL_WRITE_CAP: usize = MAX_FILE_SIZE + 1;

/// Decoded bytes of one `<resource>`: inline for small assets, spilled to an auto-deleting
/// temp file for larger ones.
pub enum ResourcePayload {
    Inline(Vec<u8>),
    TempFile { file: NamedTempFile, len: usize },
}

impl ResourcePayload {
    pub fn len(&self) -> usize {
        match self {
            Self::Inline(bytes) => bytes.len(),
            Self::TempFile { len, .. } => *len,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// One resource decoded while streaming a `<note>`.
pub struct StreamedResource {
    pub md5: String,
    pub mime: String,
    pub file_name: Option<String>,
    pub payload: ResourcePayload,
}

/// One `<note>` yielded by [`super::stream_enex_file`]. Dropping it deletes any spilled temp files.
pub struct StreamedEnexNote {
    pub title: String,
    pub content_html: String,
    pub created: Option<String>,
    pub updated: Option<String>,
    pub tags: Vec<String>,
    pub resources: Vec<StreamedResource>,
}

/// Error from streaming an `.enex` file: a file/size I/O error, an ENEX date error, or cancel.
#[derive(Debug, thiserror::Error)]
pub enum StreamError {
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error(transparent)]
    Enex(#[from] EnexError),
    #[error("cancelled")]
    Cancelled,
}

/// A `Read` wrapper that enforces a strict byte cap (catching files that grow while read) and
/// counts scanned bytes for the complexity guard.
pub(super) struct CappedReader<R> {
    pub(super) inner: R,
    pub(super) cap: u64,
    pub(super) read: u64,
    pub(super) count_steps: bool,
}

impl<R: Read> Read for CappedReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.read = self.read.saturating_add(n as u64);
        if self.read > self.cap {
            return Err(io::Error::other(format!(
                "File is larger than {} MB",
                self.cap / (1024 * 1024)
            )));
        }
        if self.count_steps {
            scanned(n);
        }
        Ok(n)
    }
}

pub fn open_enex_file(path: &Path, cap: u64) -> io::Result<File> {
    let (file, size) = open_regular(path)?;
    if size > cap {
        return Err(io::Error::other(format!(
            "File is larger than {} MB",
            cap / (1024 * 1024)
        )));
    }
    Ok(file)
}

pub(super) fn wrap_capped_lossy<R: Read>(
    reader: R,
    cap: u64,
) -> BufReader<LossyUtf8Reader<CappedReader<R>>> {
    BufReader::with_capacity(
        BUF_CAPACITY,
        LossyUtf8Reader::new(CappedReader {
            inner: reader,
            cap,
            read: 0,
            count_steps: false,
        }),
    )
}

/// Streaming lenient base64 decoder (`Buffer.from(s, 'base64')`) feeding MD5 + inline/temp file.
pub(super) struct Base64Sink {
    acc: u32,
    bits: u8,
    stopped: bool,
    pub(super) has_non_ws: bool,
    hasher: Md5,
    decoded_len: usize,
    inline: Vec<u8>,
    temp: Option<BufWriter<NamedTempFile>>,
    spill_capped: bool,
}

impl Default for Base64Sink {
    fn default() -> Self {
        Self {
            acc: 0,
            bits: 0,
            stopped: false,
            has_non_ws: false,
            hasher: Md5::new(),
            decoded_len: 0,
            inline: Vec::new(),
            temp: None,
            spill_capped: false,
        }
    }
}

impl Base64Sink {
    pub(super) fn push_bytes(&mut self, bytes: &[u8]) -> io::Result<()> {
        if !self.has_non_ws {
            for &b in bytes {
                if !b.is_ascii_whitespace() {
                    if b < 0x80 || !js_trim(&String::from_utf8_lossy(bytes)).is_empty() {
                        self.has_non_ws = true;
                    }
                    break;
                }
            }
        }
        if self.stopped {
            return Ok(());
        }
        let mut out = [0u8; 4096];
        let mut out_len = 0usize;
        for &b in bytes {
            let value = match b {
                b'A'..=b'Z' => b - b'A',
                b'a'..=b'z' => b - b'a' + 26,
                b'0'..=b'9' => b - b'0' + 52,
                b'+' | b'-' => 62,
                b'/' | b'_' => 63,
                b'=' => {
                    self.stopped = true;
                    break;
                }
                _ => continue,
            };
            self.acc = (self.acc << 6) | u32::from(value);
            self.bits += 6;
            if self.bits >= 8 {
                self.bits -= 8;
                out[out_len] = (self.acc >> self.bits) as u8;
                self.acc &= (1 << self.bits) - 1;
                out_len += 1;
                if out_len == out.len() {
                    self.write_decoded(&out[..out_len])?;
                    out_len = 0;
                }
            }
        }
        if out_len > 0 {
            self.write_decoded(&out[..out_len])?;
        }
        Ok(())
    }

    fn write_decoded(&mut self, chunk: &[u8]) -> io::Result<()> {
        self.hasher.update(chunk);
        self.decoded_len = self.decoded_len.saturating_add(chunk.len());
        if self.spill_capped {
            return Ok(());
        }
        if self.temp.is_none() && self.inline.len() + chunk.len() <= INLINE_RESOURCE_CAP {
            self.inline.extend_from_slice(chunk);
            return Ok(());
        }
        if self.temp.is_none() {
            let file = NamedTempFile::new()?;
            let mut writer = BufWriter::with_capacity(BUF_CAPACITY, file);
            writer.write_all(&self.inline)?;
            self.inline.clear();
            self.inline.shrink_to_fit();
            self.temp = Some(writer);
        }
        if let Some(writer) = self.temp.as_mut() {
            let already = self.decoded_len - chunk.len();
            if already >= SPILL_WRITE_CAP {
                self.spill_capped = true;
            } else {
                let keep = (SPILL_WRITE_CAP - already).min(chunk.len());
                writer.write_all(&chunk[..keep])?;
                if keep < chunk.len() {
                    self.spill_capped = true;
                }
            }
        }
        Ok(())
    }

    pub(super) fn finish(self) -> io::Result<(String, ResourcePayload)> {
        let md5 = hex::encode(self.hasher.finalize());
        let payload = match self.temp {
            Some(mut writer) => {
                writer.flush()?;
                let file = writer
                    .into_inner()
                    .map_err(io::IntoInnerError::into_error)?;
                ResourcePayload::TempFile {
                    file,
                    len: self.decoded_len,
                }
            }
            None => ResourcePayload::Inline(self.inline),
        };
        Ok((md5, payload))
    }
}
