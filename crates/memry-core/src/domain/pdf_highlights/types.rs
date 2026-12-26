//! Domain types and canonical URI helpers for `pdf_highlight` (#1726, #8040).

use serde::{Deserialize, Serialize};

use crate::api::errors::StorageError;

pub const ITEM_TYPE: &str = "pdf_highlight";
pub const URI_PREFIX: &str = "memry://pdf-highlight/";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, uniffi::Enum)]
#[serde(rename_all = "snake_case")]
pub enum HighlightKind {
    Text,
    Area,
}

impl HighlightKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Area => "area",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, StorageError> {
        match raw {
            "text" => Ok(Self::Text),
            "area" => Ok(Self::Area),
            other => Err(StorageError::Invalid {
                what: format!("invalid pdf highlight kind `{other}`"),
            }),
        }
    }
}

/// The five highlight colors from Paper `H0`/`H2`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, uniffi::Enum)]
#[serde(rename_all = "snake_case")]
pub enum HighlightColor {
    Yellow,
    Green,
    Blue,
    Rose,
    Lavender,
}

impl HighlightColor {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Yellow => "yellow",
            Self::Green => "green",
            Self::Blue => "blue",
            Self::Rose => "rose",
            Self::Lavender => "lavender",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, StorageError> {
        match raw {
            "yellow" => Ok(Self::Yellow),
            "green" => Ok(Self::Green),
            "blue" => Ok(Self::Blue),
            "rose" => Ok(Self::Rose),
            "lavender" => Ok(Self::Lavender),
            other => Err(StorageError::Invalid {
                what: format!("invalid pdf highlight color `{other}`"),
            }),
        }
    }
}

/// Whether the highlight targets a vault PDF file-note or a managed `/pdf` attachment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, uniffi::Enum)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    FileNote,
    Attachment,
}

impl SourceKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::FileNote => "file_note",
            Self::Attachment => "attachment",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, StorageError> {
        match raw {
            "file_note" => Ok(Self::FileNote),
            "attachment" => Ok(Self::Attachment),
            other => Err(StorageError::Invalid {
                what: format!("invalid pdf highlight source kind `{other}`"),
            }),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, uniffi::Enum)]
#[serde(rename_all = "snake_case")]
pub enum AnchorState {
    Anchored,
    Ambiguous,
    Unplaced,
}

impl AnchorState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Anchored => "anchored",
            Self::Ambiguous => "ambiguous",
            Self::Unplaced => "unplaced",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, StorageError> {
        match raw {
            "anchored" => Ok(Self::Anchored),
            "ambiguous" => Ok(Self::Ambiguous),
            "unplaced" => Ok(Self::Unplaced),
            other => Err(StorageError::Invalid {
                what: format!("invalid pdf highlight anchor state `{other}`"),
            }),
        }
    }
}

/// Normalized visual top-left page rectangle in `[0.0, 1.0]` coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct NormalizedRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl NormalizedRect {
    pub fn validate(&self) -> Result<(), StorageError> {
        let ok = self.x.is_finite()
            && self.y.is_finite()
            && self.width.is_finite()
            && self.height.is_finite()
            && (0.0..=1.0).contains(&self.x)
            && (0.0..=1.0).contains(&self.y)
            && (0.0..=1.0).contains(&self.width)
            && (0.0..=1.0).contains(&self.height);
        if !ok {
            return Err(StorageError::Invalid {
                what: format!("normalized rect out of [0, 1] range: {self:?}"),
            });
        }
        Ok(())
    }
}

/// Canonical PDF highlight record.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PdfHighlight {
    pub id: String,
    pub kind: HighlightKind,
    pub color: HighlightColor,
    pub source_kind: SourceKind,
    pub source_id: String,
    pub owner_note_id: Option<String>,
    pub source_hash: Option<String>,
    pub source_filename: String,
    pub page: u32,
    pub quote: Option<String>,
    pub prefix: Option<String>,
    pub suffix: Option<String>,
    pub rects: Vec<NormalizedRect>,
    pub anchor_state: AnchorState,
    pub comment: Option<String>,
    pub comment_updated_at: Option<i64>,
    pub deleted_at: Option<i64>,
    pub created_at: i64,
    pub modified_at: i64,
}

/// Input to create a new canonical PDF highlight.
#[derive(Debug, Clone, PartialEq)]
pub struct NewHighlight {
    pub id: Option<String>,
    pub kind: HighlightKind,
    pub color: HighlightColor,
    pub source_kind: SourceKind,
    pub source_id: String,
    pub owner_note_id: Option<String>,
    pub source_hash: Option<String>,
    pub source_filename: String,
    pub page: u32,
    pub quote: Option<String>,
    pub prefix: Option<String>,
    pub suffix: Option<String>,
    pub rects: Vec<NormalizedRect>,
    pub anchor_state: AnchorState,
    pub comment: Option<String>,
}

/// Target location when relocating a highlight to a moved/updated PDF or confirmed candidate.
#[derive(Debug, Clone, PartialEq)]
pub struct RelocateTarget {
    pub source_kind: Option<SourceKind>,
    pub source_id: Option<String>,
    pub owner_note_id: Option<Option<String>>,
    pub source_hash: Option<Option<String>>,
    pub source_filename: Option<String>,
    pub page: u32,
    pub rects: Vec<NormalizedRect>,
    pub anchor_state: AnchorState,
}

pub fn highlight_uri(id: &str) -> String {
    format!("{URI_PREFIX}{id}")
}

pub fn parse_highlight_uri(uri: &str) -> Option<&str> {
    let rest = uri.strip_prefix(URI_PREFIX)?;
    let id = rest.trim();
    if id.is_empty() || id.contains('/') || id.chars().any(char::is_whitespace) {
        return None;
    }
    Some(id)
}

/// Extracts every distinct `memry://pdf-highlight/<id>` reference from arbitrary text.
pub fn extract_highlight_ids_from_text(text: &str) -> Vec<String> {
    let mut ids = Vec::new();
    let mut rest = text;
    while let Some(pos) = rest.find(URI_PREFIX) {
        let after = &rest[pos + URI_PREFIX.len()..];
        let len = after
            .bytes()
            .take_while(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
            .count();
        if len > 0 {
            let id = &after[..len];
            if !ids.iter().any(|existing| existing == id) {
                ids.push(id.to_owned());
            }
        }
        rest = &after[len..];
    }
    ids
}
