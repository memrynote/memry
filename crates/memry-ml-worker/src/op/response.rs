//! Worker responses and their frame encoding/decoding.

use super::wire::{Reader, cut, put_str, put_u32s};
use super::{
    EMBEDDING_DIMENSION, MAX_AUDIO_WINDOWS, MAX_EMBED_BATCH_ITEMS, MAX_FAILED_MESSAGE,
    MAX_MANIFEST_FILES, MAX_MANIFEST_STRING, Manifest, ManifestFile, OpError,
};
use crate::frame::Frame;

const READY: u8 = 0x80;
const PDF_OPENED: u8 = 0x81;
const TEXT: u8 = 0x82;
const RENDERED: u8 = 0x83;
const DONE: u8 = 0x84;
const EMBEDDED: u8 = 0x85;
const MANIFEST: u8 = 0x86;
const AUDIO_OPENED: u8 = 0x87;
const PAGE_SIZE: u8 = 0x88;
const EMBEDDED_BATCH: u8 = 0x89;
const REJECTED: u8 = 0xfe;
const FAILED: u8 = 0xff;

#[derive(Debug, Clone, PartialEq)]
pub enum Response {
    /// Sent once, with id 0, when the worker is ready for requests.
    Ready,
    PdfOpened {
        doc: u32,
        page_count: u32,
    },
    Text(String),
    /// A PNG, its long edge at most the requested edge and never past 300 DPI.
    Rendered {
        width: u32,
        height: u32,
        png: Vec<u8>,
    },
    Done,
    /// A page's width and height in points, finite and above zero.
    PageSize {
        width: f32,
        height: f32,
    },
    /// The open recording and its window count, at most [`MAX_AUDIO_WINDOWS`]: none for a
    /// recording under one second.
    AudioOpened {
        recording: u32,
        windows: u32,
    },
    /// [`EMBEDDING_DIMENSION`] values.
    Embedded(Vec<f32>),
    /// Up to [`MAX_EMBED_BATCH_ITEMS`] embeddings of [`EMBEDDING_DIMENSION`] values each.
    EmbeddedBatch(Vec<Vec<f32>>),
    Manifest(Manifest),
    /// The op ran in a healthy worker and the input is the fault: an image it cannot decode.
    /// Nothing about the model or the worker is wrong, so the app counts it toward no breaker.
    Rejected(String),
    Failed(String),
}

impl Response {
    /// The answer's name in logs and errors, never its payload, which holds a file's content.
    pub fn name(&self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::PdfOpened { .. } => "pdf-opened",
            Self::Text(_) => "text",
            Self::Rendered { .. } => "rendered",
            Self::Done => "done",
            Self::PageSize { .. } => "page-size",
            Self::AudioOpened { .. } => "audio-opened",
            Self::Embedded(_) => "embedded",
            Self::EmbeddedBatch(_) => "embedded-batch",
            Self::Manifest(_) => "manifest",
            Self::Rejected(_) => "rejected",
            Self::Failed(_) => "failed",
        }
    }

    pub fn to_frame(&self, id: u32) -> Frame {
        let mut out = Vec::new();
        let op = match self {
            Self::Ready => READY,
            Self::PdfOpened { doc, page_count } => {
                put_u32s(&mut out, &[*doc, *page_count]);
                PDF_OPENED
            }
            Self::Text(text) => {
                put_str(&mut out, text);
                TEXT
            }
            Self::Rendered { width, height, png } => {
                put_u32s(&mut out, &[*width, *height]);
                out.extend_from_slice(png);
                RENDERED
            }
            Self::Done => DONE,
            Self::PageSize { width, height } => {
                put_u32s(&mut out, &[width.to_bits(), height.to_bits()]);
                PAGE_SIZE
            }
            Self::AudioOpened { recording, windows } => {
                put_u32s(&mut out, &[*recording, *windows]);
                AUDIO_OPENED
            }
            Self::Embedded(values) => {
                for value in values {
                    out.extend_from_slice(&value.to_be_bytes());
                }
                EMBEDDED
            }
            Self::EmbeddedBatch(vectors) => {
                put_u32s(
                    &mut out,
                    &[u32::try_from(vectors.len()).unwrap_or(u32::MAX)],
                );
                for values in vectors {
                    for value in values {
                        out.extend_from_slice(&value.to_be_bytes());
                    }
                }
                EMBEDDED_BATCH
            }
            Self::Manifest(manifest) => {
                put_str(&mut out, &manifest.repo);
                put_str(&mut out, &manifest.revision);
                put_u32s(
                    &mut out,
                    &[u32::try_from(manifest.files.len()).unwrap_or(u32::MAX)],
                );
                for file in &manifest.files {
                    put_str(&mut out, &file.path);
                    out.extend_from_slice(&file.size.to_be_bytes());
                    put_str(&mut out, &file.sha256);
                }
                MANIFEST
            }
            Self::Rejected(message) => {
                put_str(&mut out, cut(message, MAX_FAILED_MESSAGE));
                REJECTED
            }
            Self::Failed(message) => {
                put_str(&mut out, cut(message, MAX_FAILED_MESSAGE));
                FAILED
            }
        };
        Frame {
            op,
            id,
            payload: out,
        }
    }

    pub fn from_frame(frame: &Frame) -> Result<Self, OpError> {
        let op = frame.op;
        let mut r = Reader::new(&frame.payload, op);
        let response = match op {
            READY => Self::Ready,
            PDF_OPENED => Self::PdfOpened {
                doc: r.u32()?,
                page_count: r.u32()?,
            },
            TEXT => Self::Text(r.string()?),
            RENDERED => Self::Rendered {
                width: r.u32()?,
                height: r.u32()?,
                png: r.rest(),
            },
            DONE => Self::Done,
            PAGE_SIZE => {
                let mut side = || {
                    Some(f32::from_bits(r.u32()?))
                        .filter(|side| side.is_finite() && *side > 0.0)
                        .ok_or(OpError::Malformed(op))
                };
                Self::PageSize {
                    width: side()?,
                    height: side()?,
                }
            }
            AUDIO_OPENED => Self::AudioOpened {
                recording: r.u32()?,
                windows: Some(r.u32()?)
                    .filter(|&windows| windows <= MAX_AUDIO_WINDOWS)
                    .ok_or(OpError::Malformed(op))?,
            },
            EMBEDDED => {
                let mut values = Vec::with_capacity(EMBEDDING_DIMENSION);
                for _ in 0..EMBEDDING_DIMENSION {
                    values.push(f32::from_bits(r.u32()?));
                }
                Self::Embedded(values)
            }
            EMBEDDED_BATCH => {
                let count = r.u32()?;
                if count > MAX_EMBED_BATCH_ITEMS {
                    return Err(OpError::TooLarge(op));
                }
                let mut vectors = Vec::with_capacity(count as usize);
                for _ in 0..count {
                    let mut values = Vec::with_capacity(EMBEDDING_DIMENSION);
                    for _ in 0..EMBEDDING_DIMENSION {
                        values.push(f32::from_bits(r.u32()?));
                    }
                    vectors.push(values);
                }
                Self::EmbeddedBatch(vectors)
            }
            MANIFEST => {
                let repo = r.string_within(MAX_MANIFEST_STRING)?;
                let revision = r.string_within(MAX_MANIFEST_STRING)?;
                let count = r.u32()?;
                if count > MAX_MANIFEST_FILES {
                    return Err(OpError::Malformed(op));
                }
                let mut files = Vec::new();
                for _ in 0..count {
                    files.push(ManifestFile {
                        path: r.string_within(MAX_MANIFEST_STRING)?,
                        size: r.u64()?,
                        sha256: r.string_within(MAX_MANIFEST_STRING)?,
                    });
                }
                Self::Manifest(Manifest {
                    repo,
                    revision,
                    files,
                })
            }
            REJECTED => Self::Rejected(r.string_within(MAX_FAILED_MESSAGE)?),
            FAILED => Self::Failed(r.string_within(MAX_FAILED_MESSAGE)?),
            other => return Err(OpError::UnknownOp(other)),
        };
        r.end()?;
        Ok(response)
    }
}
