//! Domain logic: what the product means, above the storage and sync tiers.
//!
//! Every module here writes through the same two calls in one transaction —
//! [`crate::storage::repositories::sync_items::apply_local_edit_in`] to merge
//! the change into the stored payload, and [`crate::sync::outbox::enqueue`] to
//! publish it — because a merged payload without its outbox row is a local
//! edit no peer ever sees (FR-030, data-model §A.2, chapter 13 §13.2 rule 3).
//!
//! Nothing here serialises markdown, and only `crate::crdt::markdown_seed`
//! parses it (chapter 12 §12.1.0). `extract_text` is the core's only
//! document-to-text operation (chapter 12 §12.1).

pub mod agent_conversation;
pub mod agent_message;
pub mod agent_queue;
pub mod agent_records;
pub mod app_settings;
pub(crate) mod attachment_body_names;
pub mod attachment_refs;
pub mod attachment_uploads;
pub mod attachments;
pub mod body_tags;
pub mod body_write;
pub mod bookmarks;
pub mod calendar;
pub mod calendar_items;
pub mod canvas;
pub mod canvas_folder;
pub mod content_hash;
pub mod custom_icons;
pub(crate) mod desktop_records;
pub mod embedding_input;
#[cfg(feature = "markdown")]
pub mod external_feed;
pub mod file_text;
pub mod file_text_attachments;
// Desktop's page and attachment reads of file text.
#[cfg(feature = "markdown")]
pub mod file_text_reads;
// The desktop note fold cache; iOS folds no note.
#[cfg(feature = "markdown")]
pub mod fold_chunks;
// Desktop's folder views and tag tables: they read the note index of files.
pub mod folder_disk_seen;
#[cfg(feature = "markdown")]
pub mod folder_view;
pub mod folders;
pub mod graph;
// Desktop's note edit only: iOS writes no note file, so it links none of it.
#[cfg(feature = "markdown")]
pub mod header_tags;
pub mod home_page;
#[cfg(feature = "vec")]
pub mod image_embeddings;
pub mod inbox;
pub mod journal;
pub mod journal_ops;
pub mod journal_rules;
pub mod link_reads;
pub mod note_bundle;
#[cfg(feature = "vec")]
pub mod note_embeddings;
pub mod note_file;
pub mod note_files;
pub mod note_list;
pub mod note_meta;
pub mod note_positions;
pub mod note_previews;
#[cfg(feature = "markdown")]
pub mod note_properties;
pub mod note_pulled_marks;
pub mod note_snapshots;
#[cfg(feature = "markdown")]
pub mod note_stats;
pub mod note_status;
pub mod note_tasks;
pub mod notes;
pub mod owed_file_aliases;
pub mod owed_file_body;
pub mod projects;
pub mod properties;
pub mod property_admin;
#[cfg(feature = "markdown")]
pub mod property_values;
pub mod reads;
pub(crate) mod reads_tags;
pub mod readwise;
pub mod readwise_highlights;
pub mod recently_opened;
pub(crate) mod recreate;
pub mod recurrence;
pub mod related_items;
pub mod reminders;
pub mod repeat_config;
pub mod saved_filters;
pub mod search;
pub mod settings;
pub mod similarity;
pub mod sticky_draft;
pub mod tag_admin;
pub mod tag_body_rename;
pub(crate) mod tag_carriers;
pub mod tag_categories;
pub(crate) mod tag_definition_merge;
pub mod tag_fields;
pub mod tag_identity;
pub mod tag_mint;
// Desktop's object reads: they read the note index of files.
#[cfg(feature = "markdown")]
pub mod tag_objects;
#[cfg(feature = "markdown")]
pub mod tag_reads;
pub mod tag_rename;
pub mod tag_retag;
pub mod tag_schema;
pub mod tag_schema_refs;
pub mod tag_views;
pub mod tags;
pub mod task_activity;
pub(crate) mod task_field_holders;
pub mod task_filter;
pub mod task_links;
pub mod task_merge;
pub mod task_parse;
pub mod task_records;
pub mod task_settings;
pub mod task_tree;
pub mod task_views;
pub mod tasks;
pub mod template_admin;
#[cfg(feature = "markdown")]
pub mod template_legacy;
pub mod template_store;
pub mod templates;
pub mod unclocked_seed;
pub mod unlinked_mentions;
// Desktop's read-only locks: iOS keeps no vault files to lock.
#[cfg(feature = "markdown")]
pub mod vault_locks;
#[cfg(feature = "vec")]
pub mod voice_embeddings;
pub mod wiki_suggest;
pub mod wiki_suggest_index;
pub mod wiki_target;
#[cfg(feature = "markdown")]
pub mod write_back;
