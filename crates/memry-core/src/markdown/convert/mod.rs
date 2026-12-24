//! The markdown-to-seed pipeline of the Electron converter
//! (`blocknote-converter.ts`: `prepareFragmentSeed`, `markdownToBlocks` and the
//! parse half of `parseContentWithMarkers`) and, in later stages, the
//! serializer, source restore and the Y.Doc write.

pub mod api;
pub mod apply;
pub mod body;
pub mod canonical;
mod canonical_cache;
pub mod note_body;
pub mod preserve;
pub mod restore;
pub mod roots;
pub mod seed;
pub mod serialize;
pub mod writing;
pub mod writing_roots;
pub mod writing_seed;

use serde_json::Value as Json;

use crate::markdown::bn::block_to_node::IdSource;
use crate::markdown::bn::dom_parser::ParseError;
use crate::markdown::schema::callout_types::CalloutTypes;

/// A conversion step the TypeScript would have thrown out of. `prepareFragmentSeed`
/// answers `null` to every one of them, and the caller keeps the file.
#[derive(Debug, thiserror::Error)]
pub enum ConvertError {
    #[error(transparent)]
    Parse(#[from] ParseError),
    #[error("block serializer failed: {0}")]
    Serialize(String),
}

/// Vault embed lookup (`resolveVaultEmbeds`): the `memry-file://` URL a
/// `![[target]]` image embed resolves to for the note at `note_path`, or `None`
/// to leave the embed as written. A closed vault or an unreadable index
/// resolves nothing.
pub trait EmbedResolver: Send + Sync {
    fn resolve(&self, target: &str, note_path: Option<&str>) -> Option<String>;
}

/// An [`EmbedResolver`] that resolves nothing.
pub struct NoEmbeds;

impl EmbedResolver for NoEmbeds {
    fn resolve(&self, _target: &str, _note_path: Option<&str>) -> Option<String> {
        None
    }
}

/// The blocks-to-markdown serializer the claim proofs of callouts and
/// structured quotes run through (`serializeBlocks` of the converter: inline
/// colours, plain-checkbox markers, HTML comment tokens, BlockNote's own
/// serializer, `normalizeSerializedMarkdown`): [`serialize::BlockNoteSerializer`].
pub trait BlockSerializer {
    fn serialize_blocks(
        &self,
        blocks: &[Json],
        callout_types: &CalloutTypes,
    ) -> Result<String, ConvertError>;
}

/// The collaborators every Y.Doc-level conversion reads: the callout types the
/// note's settings define, the vault embed lookup and the block id source.
#[derive(Clone, Copy)]
pub struct Env<'a> {
    pub callout_types: &'a CalloutTypes,
    pub embeds: &'a dyn EmbedResolver,
    pub ids: &'a dyn IdSource,
    pub(crate) project_table_order: bool,
}
