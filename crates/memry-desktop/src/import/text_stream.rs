//! Streaming UTF-8 lossy decoding and JSON lone-surrogate sanitization `Read` adapters.
//!
//! Both adapters operate over fixed 8 KiB heap buffers so importers match Node's
//! `readFile(path, 'utf8')` (invalid UTF-8 -> `U+FFFD`) and `JSON.parse` (unpaired UTF-16
//! surrogates `\ud800`..`\udfff` -> `\ufffd`) while keeping RAM O(1).

use std::io::{self, Read};

const STAGE_CAP: usize = 8 * 1024;
const REPLACEMENT: &[u8; 3] = b"\xef\xbf\xbd"; // U+FFFD
const ESCAPED_REPLACEMENT: &[u8; 6] = b"\\ufffd";

/// Streaming equivalent of `String::from_utf8_lossy`: valid UTF-8 passes through unchanged
/// while invalid byte sequences become `U+FFFD` using Rust's exact maximal-subpart rule.
pub(crate) struct LossyUtf8Reader<R> {
    inner: R,
    raw: Box<[u8]>,
    raw_pos: usize,
    valid_end: usize,
    raw_len: usize,
    pending: [u8; 3],
    pending_pos: usize,
    pending_len: usize,
    eof: bool,
}

impl<R: Read> LossyUtf8Reader<R> {
    pub(crate) fn new(inner: R) -> Self {
        Self {
            inner,
            raw: vec![0u8; STAGE_CAP].into_boxed_slice(),
            raw_pos: 0,
            valid_end: 0,
            raw_len: 0,
            pending: [0u8; 3],
            pending_pos: 0,
            pending_len: 0,
            eof: false,
        }
    }

    fn refill(&mut self) -> io::Result<usize> {
        let rem = self.raw_len - self.raw_pos;
        if rem > 0 && self.raw_pos > 0 {
            self.raw.copy_within(self.raw_pos..self.raw_len, 0);
        }
        self.raw_pos = 0;
        self.valid_end = 0;
        self.raw_len = rem;
        let n = self.inner.read(&mut self.raw[self.raw_len..])?;
        if n == 0 {
            self.eof = true;
        } else {
            self.raw_len += n;
        }
        Ok(n)
    }
}

impl<R: Read> Read for LossyUtf8Reader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        let mut written = 0usize;
        while written < buf.len() {
            if self.pending_pos < self.pending_len {
                let take = (self.pending_len - self.pending_pos).min(buf.len() - written);
                buf[written..written + take]
                    .copy_from_slice(&self.pending[self.pending_pos..self.pending_pos + take]);
                self.pending_pos += take;
                written += take;
                continue;
            }
            if self.raw_pos < self.valid_end {
                let take = (self.valid_end - self.raw_pos).min(buf.len() - written);
                buf[written..written + take]
                    .copy_from_slice(&self.raw[self.raw_pos..self.raw_pos + take]);
                self.raw_pos += take;
                written += take;
                continue;
            }
            if self.raw_pos == self.raw_len {
                if self.eof || written > 0 {
                    break;
                }
                if self.refill()? == 0 {
                    break;
                }
            }
            match std::str::from_utf8(&self.raw[self.raw_pos..self.raw_len]) {
                Ok(_) => {
                    self.valid_end = self.raw_len;
                }
                Err(err) => {
                    let valid_up_to = err.valid_up_to();
                    if valid_up_to > 0 {
                        self.valid_end = self.raw_pos + valid_up_to;
                    } else if let Some(invalid_len) = err.error_len() {
                        self.raw_pos += invalid_len;
                        self.valid_end = self.raw_pos;
                        self.pending.copy_from_slice(REPLACEMENT);
                        self.pending_pos = 0;
                        self.pending_len = REPLACEMENT.len();
                    } else if self.eof {
                        self.raw_pos = self.raw_len;
                        self.valid_end = self.raw_len;
                        self.pending.copy_from_slice(REPLACEMENT);
                        self.pending_pos = 0;
                        self.pending_len = REPLACEMENT.len();
                    } else if written > 0 {
                        break;
                    } else {
                        self.refill()?;
                    }
                }
            }
        }
        Ok(written)
    }
}

/// Streaming JSON reader that replaces unpaired UTF-16 surrogate escapes (`\uD800`..`\uDFFF`)
/// inside JSON string literals with `\ufffd`, preserving valid surrogate pairs and escaped
/// backslashes (`\\uD83D`).
pub(crate) struct JsonSurrogateSanitizingReader<R> {
    inner: R,
    raw: Box<[u8]>,
    raw_pos: usize,
    raw_len: usize,
    pending: [u8; 12],
    pending_pos: usize,
    pending_len: usize,
    in_string: bool,
    eof: bool,
}

impl<R: Read> JsonSurrogateSanitizingReader<R> {
    pub(crate) fn new(inner: R) -> Self {
        Self {
            inner,
            raw: vec![0u8; STAGE_CAP].into_boxed_slice(),
            raw_pos: 0,
            raw_len: 0,
            pending: [0u8; 12],
            pending_pos: 0,
            pending_len: 0,
            in_string: false,
            eof: false,
        }
    }

    fn queue_pending(&mut self, bytes: &[u8]) {
        self.pending[..bytes.len()].copy_from_slice(bytes);
        self.pending_pos = 0;
        self.pending_len = bytes.len();
    }

    fn fill_at_least(&mut self, min_bytes: usize) -> io::Result<()> {
        while self.raw_len - self.raw_pos < min_bytes && !self.eof {
            let rem = self.raw_len - self.raw_pos;
            if rem > 0 && self.raw_pos > 0 {
                self.raw.copy_within(self.raw_pos..self.raw_len, 0);
            }
            self.raw_pos = 0;
            self.raw_len = rem;
            let n = self.inner.read(&mut self.raw[self.raw_len..])?;
            if n == 0 {
                self.eof = true;
            } else {
                self.raw_len += n;
            }
        }
        Ok(())
    }
}

fn parse_hex4(bytes: Option<&[u8]>) -> Option<u16> {
    let hex = bytes?;
    if hex.len() != 4 || !hex.iter().all(u8::is_ascii_hexdigit) {
        return None;
    }
    u16::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()
}

fn is_low_surrogate(unit: u16) -> bool {
    (0xdc00..0xe000).contains(&unit)
}

impl<R: Read> Read for JsonSurrogateSanitizingReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        let mut written = 0usize;
        while written < buf.len() {
            if self.pending_pos < self.pending_len {
                let take = (self.pending_len - self.pending_pos).min(buf.len() - written);
                buf[written..written + take]
                    .copy_from_slice(&self.pending[self.pending_pos..self.pending_pos + take]);
                self.pending_pos += take;
                written += take;
                continue;
            }
            if self.raw_pos == self.raw_len {
                if self.eof || written > 0 {
                    break;
                }
                self.fill_at_least(1)?;
                if self.raw_pos == self.raw_len {
                    break;
                }
            }
            let slice = &self.raw[self.raw_pos..self.raw_len];
            if !self.in_string {
                match memchr::memchr(b'"', slice) {
                    Some(0) => {
                        self.in_string = true;
                        buf[written] = b'"';
                        self.raw_pos += 1;
                        written += 1;
                    }
                    Some(idx) => {
                        let take = idx.min(buf.len() - written);
                        buf[written..written + take].copy_from_slice(&slice[..take]);
                        self.raw_pos += take;
                        written += take;
                    }
                    None => {
                        let take = slice.len().min(buf.len() - written);
                        buf[written..written + take].copy_from_slice(&slice[..take]);
                        self.raw_pos += take;
                        written += take;
                    }
                }
                continue;
            }
            match memchr::memchr2(b'"', b'\\', slice) {
                Some(0) if slice[0] == b'"' => {
                    self.in_string = false;
                    buf[written] = b'"';
                    self.raw_pos += 1;
                    written += 1;
                }
                Some(0) => {
                    if self.raw_len - self.raw_pos < 12 && !self.eof {
                        if written > 0 {
                            break;
                        }
                        self.fill_at_least(12)?;
                    }
                    let avail = &self.raw[self.raw_pos..self.raw_len];
                    if avail.len() == 1 {
                        let byte = avail[0];
                        self.queue_pending(&[byte]);
                        self.raw_pos += 1;
                    } else if avail[1] != b'u' {
                        let pair = [avail[0], avail[1]];
                        self.queue_pending(&pair);
                        self.raw_pos += 2;
                    } else if let Some(unit) = parse_hex4(avail.get(2..6)) {
                        let high = (0xd800..0xdc00).contains(&unit);
                        let paired = high
                            && avail.get(6..8) == Some(b"\\u")
                            && parse_hex4(avail.get(8..12)).is_some_and(is_low_surrogate);
                        if paired {
                            let mut pair = [0u8; 12];
                            pair.copy_from_slice(&avail[..12]);
                            self.queue_pending(&pair);
                            self.raw_pos += 12;
                        } else if high || is_low_surrogate(unit) {
                            self.queue_pending(ESCAPED_REPLACEMENT);
                            self.raw_pos += 6;
                        } else {
                            let mut esc = [0u8; 6];
                            esc.copy_from_slice(&avail[..6]);
                            self.queue_pending(&esc);
                            self.raw_pos += 6;
                        }
                    } else {
                        let pair = [avail[0], avail[1]];
                        self.queue_pending(&pair);
                        self.raw_pos += 2;
                    }
                }
                Some(idx) => {
                    let take = idx.min(buf.len() - written);
                    buf[written..written + take].copy_from_slice(&slice[..take]);
                    self.raw_pos += take;
                    written += take;
                }
                None => {
                    let take = slice.len().min(buf.len() - written);
                    buf[written..written + take].copy_from_slice(&slice[..take]);
                    self.raw_pos += take;
                    written += take;
                }
            }
        }
        Ok(written)
    }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    struct TrickleReader<'a> {
        data: &'a [u8],
        pos: usize,
        chunk: usize,
    }

    impl Read for TrickleReader<'_> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let take = self.chunk.min(buf.len()).min(self.data.len() - self.pos);
            buf[..take].copy_from_slice(&self.data[self.pos..self.pos + take]);
            self.pos += take;
            Ok(take)
        }
    }

    #[test]
    fn lossy_utf8_matches_std_across_chunk_boundaries() {
        let mut raw = Vec::new();
        raw.extend_from_slice(b"Caf\xe9 ");
        raw.extend_from_slice("€🚀".as_bytes());
        raw.extend_from_slice(&[0xff, 0xfe, 0xe2, 0x82, 0x41, 0xf0, 0x9f, 0x98]);
        let expected = String::from_utf8_lossy(&raw).into_owned();

        for chunk in [1, 2, 3, 5, 17, 4096] {
            let mut reader = LossyUtf8Reader::new(TrickleReader {
                data: &raw,
                pos: 0,
                chunk,
            });
            let mut out = Vec::new();
            let mut buf = vec![0u8; chunk];
            loop {
                let n = reader.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                out.extend_from_slice(&buf[..n]);
            }
            assert_eq!(String::from_utf8(out).unwrap(), expected, "chunk={chunk}");
        }
    }

    #[test]
    fn surrogate_sanitizer_preserves_pairs_and_escaped_backslashes_across_chunks() {
        let input = concat!(
            r#"{"lone_hi":"\ud83d","lone_lo":"\udc00","#,
            r#""pair":"\ud83d\ude00","double_hi":"\ud83d\ud83d\ude00","#,
            r#""escaped":"\\ud83d","escaped_before_lone":"\\\ud83d","#,
            r#""bmp":"\u00e9","quote":"a\"b\ud83d"}"#,
        );
        let expected = concat!(
            r#"{"lone_hi":"\ufffd","lone_lo":"\ufffd","#,
            r#""pair":"\ud83d\ude00","double_hi":"\ufffd\ud83d\ude00","#,
            r#""escaped":"\\ud83d","escaped_before_lone":"\\\ufffd","#,
            r#""bmp":"\u00e9","quote":"a\"b\ufffd"}"#,
        );
        for chunk in [1, 2, 3, 7, 13, 4096] {
            let mut reader = JsonSurrogateSanitizingReader::new(TrickleReader {
                data: input.as_bytes(),
                pos: 0,
                chunk,
            });
            let mut out = String::new();
            let mut buf = vec![0u8; chunk];
            loop {
                let n = reader.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                out.push_str(std::str::from_utf8(&buf[..n]).unwrap());
            }
            assert_eq!(out, expected, "chunk={chunk}");
        }
        // Round-trips cleanly through serde_json.
        let mut reader = JsonSurrogateSanitizingReader::new(Cursor::new(input.as_bytes()));
        let val: serde_json::Value = serde_json::from_reader(&mut reader).unwrap();
        assert_eq!(val["lone_hi"], "\u{fffd}");
        assert_eq!(val["lone_lo"], "\u{fffd}");
        assert_eq!(val["pair"], "😀");
        assert_eq!(val["double_hi"], "\u{fffd}😀");
        assert_eq!(val["escaped"], r"\ud83d");
        assert_eq!(val["escaped_before_lone"], "\\\u{fffd}");
        assert_eq!(val["bmp"], "é");
        assert_eq!(val["quote"], "a\"b\u{fffd}");
    }
}
