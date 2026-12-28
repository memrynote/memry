//! The CRDT tier: note and journal **bodies**, chapter 07 and chapter 12 §12.5.
//!
//! Three pieces, and the boundaries between them are the point:
//!
//! - [`registry`] owns the in-memory `yrs::Doc` for every document the process
//!   has open, one `Arc<Doc>` each, and is the only place a transaction is
//!   opened;
//! - [`update_log`] owns the durable two-namespace log in `yjs_updates` and
//!   `yjs_snapshots`, and knows nothing about yrs beyond "these are bytes";
//! - [`lifecycle`] owns the state machine of data-model §C.4 and knows about
//!   neither, so it can be driven and asserted without a document or a database;
//! - [`snapshots`] owns chapter 07 §7.13's client obligation: when a snapshot
//!   may be pushed at all, and the local prune that follows one.
//!
//! **The core never serialises markdown, and parses it only in
//! [`markdown_seed`]**, for the writes of chapter 12 §12.1.0. Desktop owns
//! every other conversion. The one document-to-text operation this tier owns
//! is [`text_extract::extract_text`], a plain-text walk of the `prosemirror`
//! fragment that keeps heading and list markers and claims no markdown
//! fidelity.
//!
//! **The wire carries no item type** (chapter 07 §7.1): a journal body is a
//! document in the same feed as a note, keyed by the journal record's own id,
//! and every route here treats the document id as an opaque string. Nothing in
//! this module branches on whether an id looks like `abc123def456` or
//! `j2026-04-16`.

pub mod blocks;
pub mod body_edit;
pub mod body_writes;
pub mod canonical;
pub mod comments;
pub mod compact;
pub mod editor_resident;
pub mod epoch;
pub mod errors;
pub mod inline_tokens;
pub mod lifecycle;
pub mod markdown_seed;
pub mod node_shapes;
pub mod registry;
pub(crate) mod resident;
pub mod snapshot_batch;
pub mod snapshot_cadence;
pub mod snapshots;
#[cfg(feature = "markdown")]
pub(crate) mod table_order;
pub mod text_extract;
pub mod update_log;
pub(crate) mod utf16;

pub use canonical::canonical_fragment;
pub use errors::CrdtError;
pub use lifecycle::{DocumentLifecycle, DocumentState, LifecycleConfig};
pub use registry::{Document, DocumentRegistry, NOTE_DOC_ROOTS, client_id_from_device_id};
#[doc(hidden)]
pub use resident::read_replays;
pub use snapshots::{Refusal, SnapshotGate, SnapshotOutcome, SnapshotPusher, SnapshotSealer};
pub use text_extract::{BODY_FRAGMENT, extract_text};
pub use update_log::{Namespace, SnapshotRow, UpdateRow};
