//! The sync tier: the clock algebra, field merge, the pull loop and the
//! engine that serialises them.
//!
//! | Module            | Chapter                | What it owns                                     |
//! | ----------------- | ---------------------- | ------------------------------------------------ |
//! | [`clock`]         | 06 §6.1, §6.2, §6.6    | the vector-clock algebra and `_offline` rebinding |
//! | [`field_merge`]   | 06 §6.3 – §6.8         | the winner rule, the conflict set, the field lists |
//! | [`store`]         | 05 §5.11, §5.12        | the per-scope cursor and the tombstone            |
//! | [`pull`]          | 05                     | one page: refs, bodies, apply, advance            |
//! | `feed_restart`    | 05 §5.11, #2382        | when the record feed is read again from the start |
//! | `pull_report`     | 05 §5.14               | what one pull did, in counts, or failed with      |
//! | `pull_decode`     | 05 §5.12, §5.14        | one pulled envelope read into a pending item      |
//! | `changes_page`    | 05 §5.11.2, §5.12      | one changes page read, and its ids left to pull   |
//! | [`apply`]         | 06 §6.8, 05 §5.12      | the apply step, and the one dispatch on item type |
//! | [`settings_merge`] | 06 §6.9, 13 §13.7.13  | `settings` inbound: the dotted-path field clocks  |
//! | [`state`]         | data-model §C.3        | the states and the edges drawn between them       |
//! | [`engine`]        | data-model §C.3        | when each edge is taken, one pass at a time       |
//! | [`outbox`]        | data-model §A.2, §C.4  | the durable write queue, one transaction at a time |
//! | [`push`]          | 05 §5.6, 07 §7.2       | one wave: order, seal, send, ack                  |
//! | [`policy`]        | 11                     | the write gate and the entitlement, three states  |
//! | [`body_pull`]     | 07 §7.8 – §7.11        | the downward CRDT feed: bodies into `yjs_updates` |
//! | [`body_step`]     | 07 §7.17.4             | a pass's per-note pulls, within a budget          |
//! | [`body_debt`]     | 05 §5.11, 07 §7.13.2   | the documents owed a whole-body pull              |
//! | [`journal_day_merge`] | 01 §1.9, #2939     | foreign journal ids merged into `j<date>`         |
//! | [`crdt_wire`]     | 07 §7.11               | that feed's wire shapes, read tolerantly          |
//! | [`note_body_feed`] | 07 §7.17, 05 §5.11.1   | bodies from `noteBodies`, landed with the cursor  |
//! | [`bootstrap`]     | 10                     | the elevated window, and the silent fallback      |
//! | [`socket`]        | 09                     | the hint channel, which is never a data path      |
//! | `socket_frame`    | 09 §9.5, §9.12         | one socket message parsed into one hint           |
//! | [`diagnostics`]   | #5215                  | a run's request statistics, told to the shell's log |
//! | [`first_sync`]    | §C.3, FR-028           | refs, then metadata, then bodies for the window   |
//! | [`first_sync_store`] | §A.2                | that run's two work lists and its two `meta` keys |
//! | [`driver`]        | #3534                  | the one composition a long-lived shell runs        |
//! | [`server_vault`]  | 05 §5.2, #3534 K1      | the server's id for this vault, one `meta` key     |
//! | [`attachments`]   | 14 §14.7, §14.8        | which uploads, drops and releases a change needs   |
//!
//! **The core owns no networking.** Every call here goes out through
//! [`crate::protocol::http`], which goes out through the `Transport` seam
//! (Constitution I). There is no HTTP crate in this crate's dependency graph
//! and a reviewer should treat one appearing as a constitution violation
//! rather than a convenience.

pub mod account_binding;
pub mod admission;
pub mod apply;
pub mod attachments;
pub mod body_debt;
pub mod body_drain;
pub mod body_heal;
pub mod body_pull;
pub mod body_step;
pub mod bootstrap;
pub(crate) mod calendar_push;
mod changes_page;
pub mod clock;
pub mod crdt_wire;
mod crypto_batch;
pub(crate) mod day_picture_refs;
pub mod delete_keep;
mod delete_wins;
pub mod diagnostics;
pub mod driver;
pub mod engine;
mod feed_restart;
pub mod field_merge;
pub mod first_sync;
pub mod first_sync_store;
pub(crate) mod fresh_body;
pub mod hardening;
pub mod journal_day_merge;
pub mod journal_merge;
pub mod note_body_feed;
pub mod note_refs_heal;
pub mod outbox;
pub mod pack_bootstrap;
pub mod pause;
pub mod policy;
pub mod pull;
mod pull_decode;
mod pull_report;
mod purged_markers;
pub mod push;
pub mod refused_items;
pub mod revive_heal;
pub mod self_pushed;
pub mod server_vault;
pub mod settings_merge;
pub mod socket;
mod socket_frame;
pub mod socket_run;
pub mod state;
pub mod store;
pub(crate) mod unknown_signer;
mod unopened;
pub mod versioned;
pub(crate) mod versioned_apply;
