//! The converter as the rest of the core uses it: [`Converter`] over a
//! [`Document`]. Every entry runs under `catch_unwind` and answers `None` (or
//! [`ReplaceOutcome::Failed`]) instead of panicking across the API, the
//! fail-closed answer of the TypeScript's `null`: the caller keeps the file.
//!
//! Serialization reads the live fragment and never writes it; only the writing
//! tools' `prepare`, which edits what it reads, gets a detached copy.

use std::panic::{AssertUnwindSafe, catch_unwind};

use serde_json::Value as Json;
use yrs::{Transact as _, TransactionMut, XmlFragmentRef};

use super::apply::{self, CriticMarks, ReplaceOutcome};
use super::canonical::{self, BODY_FRAGMENT, rehearsal_copy};
use super::note_body::{NoteBody, serialize_note_body_with_stats};
use super::restore::{SerializeOptions, SerializedBody, doc_to_markdown_with_stats};
use super::seed::{PreparedSeed, SeedEnv, prepare_fragment_seed};
use super::serialize::BlockNoteSerializer;
use super::{EmbedResolver, Env, NoEmbeds};
use crate::crdt::registry::Document;
use crate::markdown::bn::block_to_node::{IdSource, UuidIds};
use crate::markdown::bn::node_to_block::canonical_blocks;
use crate::markdown::schema::callout_types::CalloutTypes;
use crate::markdown::shared::writing_tools::WritingFrontmatter;

/// What `replace_body` needs besides the markdown.
#[derive(Default)]
pub struct ReplaceOptions<'a> {
    pub note_path: Option<&'a str>,
    /// The file's `writing` frontmatter, when the caller read the whole file.
    pub writing: Option<WritingFrontmatter>,
    /// The fragment's [`apply::fragment_snapshot`] when the caller read the
    /// body: the replace happens only if the fragment still holds exactly that.
    pub unless_changed_from: Option<&'a str>,
    pub embeds: Option<&'a dyn EmbedResolver>,
    pub critic_marks: CriticMarks,
}

/// Stateless and `Send + Sync`: callers run it inside `spawn_blocking`.
pub struct Converter {
    callout_types: CalloutTypes,
    ids: Box<dyn IdSource>,
    project_table_order: bool,
}

fn guard<T>(f: impl FnOnce() -> Option<T>) -> Option<T> {
    catch_unwind(AssertUnwindSafe(f)).ok().flatten()
}

impl Converter {
    /// `callout_types` come from the synced setting `editor.calloutTypes`: a
    /// name is claimed only while defined (protocol 12.6.2).
    pub fn new(callout_types: CalloutTypes) -> Self {
        Self::with_ids(callout_types, Box::new(UuidIds))
    }

    /// A converter with its own block id source (tests inject a counter).
    pub fn with_ids(callout_types: CalloutTypes, ids: Box<dyn IdSource>) -> Self {
        Self {
            callout_types,
            ids,
            project_table_order: false,
        }
    }

    /// Read and serialize tables in logical order. The opened vault must
    /// authorize this mode independently of any order metadata in the body.
    pub fn with_logical_table_order(mut self) -> Self {
        self.project_table_order = true;
        self
    }

    fn env<'a>(&'a self, embeds: Option<&'a dyn EmbedResolver>) -> Env<'a> {
        Env {
            callout_types: &self.callout_types,
            embeds: embeds.unwrap_or(&NoEmbeds),
            ids: self.ids.as_ref(),
            project_table_order: self.project_table_order,
        }
    }

    /// `prepareFragmentSeed`.
    pub fn prepare_seed(
        &self,
        markdown: &str,
        note_path: Option<&str>,
        writing: Option<WritingFrontmatter>,
        embeds: &dyn EmbedResolver,
    ) -> Option<PreparedSeed> {
        guard(|| {
            let env = SeedEnv {
                callout_types: &self.callout_types,
                embeds,
                serializer: &BlockNoteSerializer,
                html_comments: true,
                lossless_blocks: true,
                literal_html: true,
            };
            prepare_fragment_seed(&env, markdown, note_path, writing).ok()
        })
    }

    /// `applyFragmentSeed` into an empty fragment.
    pub fn apply_seed(
        &self,
        prepared: &PreparedSeed,
        txn: &mut TransactionMut,
        fragment: &XmlFragmentRef,
    ) -> bool {
        catch_unwind(AssertUnwindSafe(|| {
            apply::apply_fragment_seed(&self.env(None), prepared, txn, fragment)
        }))
        .unwrap_or(false)
    }

    /// Runs `write` on a copy of `doc` first. A write that fails (or panics)
    /// halfway leaves the copy half written, and the live document untouched.
    fn rehearse(&self, doc: &Document, write: impl Fn(&mut TransactionMut) -> bool) -> bool {
        let Some(copy) = doc.read(|txn| rehearsal_copy(txn)).ok().flatten() else {
            return false;
        };
        let mut txn = copy.transact_mut();
        catch_unwind(AssertUnwindSafe(|| write(&mut txn))).unwrap_or(false)
    }

    /// `markdownToYFragment`: seed an empty document body from markdown and
    /// record the source beside it. On `false` the document is unchanged.
    pub fn seed_body(
        &self,
        doc: &Document,
        markdown: &str,
        note_path: Option<&str>,
        writing: Option<WritingFrontmatter>,
        embeds: &dyn EmbedResolver,
    ) -> bool {
        let env = self.env(Some(embeds));
        let Ok(Some((prepared, pm_doc))) = catch_unwind(AssertUnwindSafe(|| {
            apply::prepare_seed_for_fragment(&env, markdown, note_path, writing)
        })) else {
            return false;
        };
        let rehearse = |txn: &mut TransactionMut| {
            let fragment = yrs::WriteTxn::get_or_insert_xml_fragment(txn, BODY_FRAGMENT);
            apply::apply_built_seed(
                &prepared,
                &pm_doc,
                txn,
                &fragment,
                CriticMarks::FromMarkdown,
            )
        };
        if !self.rehearse(doc, rehearse) {
            return false;
        }
        self.apply_seed_direct(&env, doc, &prepared, &pm_doc, true)
    }

    /// [`Self::seed_body`] without the rehearsal copy, for a locally owned, unshared
    /// [`Document`] that is dropped on failure. Taking `doc` by value enforces at
    /// compile time that no shared document can be passed and no caller can observe
    /// a half-seeded document when `None` is returned. Set `record_source` to `false`
    /// when only the fragment tree is read (e.g. plain-text extraction) and
    /// `markdownSource` is never consulted.
    pub(crate) fn seed_unshared_body(
        &self,
        doc: Document,
        markdown: &str,
        note_path: Option<&str>,
        writing: Option<WritingFrontmatter>,
        embeds: &dyn EmbedResolver,
        record_source: bool,
    ) -> Option<Document> {
        let env = self.env(Some(embeds));
        let Ok(Some((prepared, pm_doc))) = catch_unwind(AssertUnwindSafe(|| {
            apply::prepare_seed_for_fragment(&env, markdown, note_path, writing)
        })) else {
            return None;
        };
        self.apply_seed_direct(&env, &doc, &prepared, &pm_doc, record_source)
            .then_some(doc)
    }

    fn apply_seed_direct(
        &self,
        env: &Env<'_>,
        doc: &Document,
        prepared: &PreparedSeed,
        pm_doc: &crate::markdown::pm::Node,
        record_source: bool,
    ) -> bool {
        let seeded = doc.write(|txn| {
            catch_unwind(AssertUnwindSafe(|| {
                let fragment = yrs::WriteTxn::get_or_insert_xml_fragment(txn, BODY_FRAGMENT);
                if !apply::apply_built_seed(
                    prepared,
                    pm_doc,
                    txn,
                    &fragment,
                    CriticMarks::FromMarkdown,
                ) {
                    return false;
                }
                if record_source {
                    apply::record_markdown_source(env, txn, &prepared.plain_text, BODY_FRAGMENT);
                }
                true
            }))
            .unwrap_or(false)
        });
        seeded.unwrap_or(false)
    }

    /// `yDocToMarkdown`.
    pub fn doc_to_markdown(
        &self,
        doc: &Document,
        fragment: &str,
        options: &SerializeOptions,
    ) -> Option<SerializedBody> {
        guard(|| {
            doc.read(|txn| {
                let (mut body, summary) =
                    doc_to_markdown_with_stats(&self.env(options.embeds), txn, fragment, options)?;
                match summary {
                    Some(stats) => {
                        body.unrepresentable = stats.unrepresentable;
                        body.dropped_elements = stats.dropped_elements;
                    }
                    None => {
                        let (unrepresentable, dropped_elements, _) =
                            canonical::fallback_read_stats(txn, fragment, usize::MAX);
                        body.unrepresentable = unrepresentable;
                        body.dropped_elements = dropped_elements;
                    }
                }
                Some(body)
            })
            .ok()
            .flatten()
        })
    }

    /// `yDocToCanonicalMarkdown`: house style, nothing of the source kept.
    pub fn doc_to_canonical_markdown(&self, doc: &Document, fragment: &str) -> Option<String> {
        guard(|| {
            doc.read(|txn| canonical::serialize_canonical(txn, fragment, &self.env(None), None))
                .ok()
                .flatten()
        })
    }

    /// `serializeNoteBody`.
    pub fn serialize_note_body(
        &self,
        doc: &Document,
        fragment: &str,
        options: &SerializeOptions,
    ) -> Option<NoteBody> {
        self.serialize_note_body_checked(doc, fragment, options, usize::MAX)
            .map(|(body, _)| body)
    }

    /// Like [`Self::serialize_note_body`], also reporting whether the fragment read
    /// kept every element, text run, mark and attribute with at most `max_roots` roots,
    /// reusing the single fragment walk instead of re-reading the document.
    pub(crate) fn serialize_note_body_checked(
        &self,
        doc: &Document,
        fragment: &str,
        options: &SerializeOptions,
        max_roots: usize,
    ) -> Option<(NoteBody, bool)> {
        guard(|| {
            doc.read(|txn| {
                let (mut body, summary) = serialize_note_body_with_stats(
                    &self.env(options.embeds),
                    txn,
                    fragment,
                    options,
                )?;
                let lossless = match summary {
                    Some(stats) => {
                        body.unrepresentable = stats.unrepresentable;
                        body.dropped_elements = stats.dropped_elements;
                        stats.dropped_elements == 0 && stats.lost == 0 && stats.roots <= max_roots
                    }
                    None => {
                        let (unrepresentable, dropped_elements, lossless) =
                            canonical::fallback_read_stats(txn, fragment, max_roots);
                        body.unrepresentable = unrepresentable;
                        body.dropped_elements = dropped_elements;
                        lossless
                    }
                };
                Some((body, lossless))
            })
            .ok()
            .flatten()
        })
    }

    /// Whether a replace of this body would delete nothing a newer build wrote
    /// ([`canonical::read_is_lossless`]). `false` when the read panics.
    pub fn reads_losslessly(&self, doc: &Document, fragment: &str) -> bool {
        guard(|| {
            doc.read(|txn| canonical::read_is_lossless(txn, fragment))
                .ok()
        })
        .unwrap_or(false)
    }

    /// [`Converter::reads_losslessly`] with any number of roots
    /// ([`canonical::read_is_lossless_in_roots`]). `false` when the read panics.
    pub fn reads_losslessly_in_roots(&self, doc: &Document, fragment: &str) -> bool {
        guard(|| {
            doc.read(|txn| canonical::read_is_lossless_in_roots(txn, fragment))
                .ok()
        })
        .unwrap_or(false)
    }

    /// `findUnrepresentableNodes`.
    pub fn find_unrepresentable_nodes(&self, doc: &Document, fragment: &str) -> Vec<String> {
        guard(|| {
            doc.read(|txn| canonical::find_unrepresentable_nodes(txn, fragment))
                .ok()
        })
        .unwrap_or_default()
    }

    /// `yFragmentToBlocks`, as the vectors' block JSON (ids dropped).
    pub fn blocks(&self, doc: &Document, fragment: &str) -> Option<Vec<Json>> {
        guard(|| {
            doc.read(|txn| {
                let fragment = yrs::ReadTxn::get_xml_fragment(txn, fragment)?;
                let blocks =
                    canonical::blocks_for_markdown(txn, &fragment, self.project_table_order)?;
                match canonical_blocks(&blocks) {
                    Json::Array(items) => Some(items),
                    _ => None,
                }
            })
            .ok()
            .flatten()
        })
    }

    /// `replaceDocBody`: swap a note's body for new markdown in one transaction.
    /// Anything but `Replaced` leaves the document unchanged: the replace runs
    /// on a copy first, and only a copy that succeeded is repeated on the live one.
    pub fn replace_body(
        &self,
        doc: &Document,
        markdown: &str,
        options: ReplaceOptions,
    ) -> ReplaceOutcome {
        // The copy writes unguarded: the guard compares the fragment's XML string,
        // whose attribute order differs between two documents holding the same
        // content, so only the live document can answer it.
        let replace = |txn: &mut TransactionMut| {
            apply::replace_doc_body(
                &self.env(options.embeds),
                txn,
                markdown,
                options.note_path,
                options.writing.clone(),
                None,
                options.critic_marks,
            )
        };
        let rehearsed = doc.read(|txn| rehearsal_copy(txn)).ok().flatten();
        let Some(copy) = rehearsed else {
            return ReplaceOutcome::Failed;
        };
        let rehearsal = {
            let mut txn = copy.transact_mut();
            catch_unwind(AssertUnwindSafe(|| replace(&mut txn))).unwrap_or(ReplaceOutcome::Failed)
        };
        if rehearsal != ReplaceOutcome::Replaced {
            return rehearsal;
        }
        self.replace_body_direct(doc, markdown, options)
    }

    /// [`Self::replace_body`] without the rehearsal copy, for a locally owned, unshared
    /// [`Document`] whose updates are only committed when the answer is `Replaced`.
    ///
    /// Taking `doc` by value enforces at compile time that no shared document can be
    /// passed and that `doc` is dropped before returning, so no caller can observe a
    /// half-written document on `Failed`, `RefusedLargeFile`, or `Changed`.
    pub(crate) fn replace_unshared_body(
        &self,
        doc: Document,
        markdown: &str,
        options: ReplaceOptions,
    ) -> ReplaceOutcome {
        self.replace_body_direct(&doc, markdown, options)
    }

    fn replace_body_direct(
        &self,
        doc: &Document,
        markdown: &str,
        options: ReplaceOptions,
    ) -> ReplaceOutcome {
        let outcome = doc.write(|txn| {
            catch_unwind(AssertUnwindSafe(|| {
                apply::replace_doc_body(
                    &self.env(options.embeds),
                    txn,
                    markdown,
                    options.note_path,
                    options.writing,
                    options.unless_changed_from,
                    options.critic_marks,
                )
            }))
            .unwrap_or(ReplaceOutcome::Failed)
        });
        outcome.unwrap_or(ReplaceOutcome::Failed)
    }

    /// `recordMarkdownSourceInYDoc`.
    pub fn record_markdown_source(&self, doc: &Document, source: &str, fragment: &str) {
        let _ = doc.write(|txn| {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                apply::record_markdown_source(&self.env(None), txn, source, fragment);
            }));
        });
    }

    /// `repairEmptyBlockIds`: returns how many blocks got a fresh id.
    pub fn repair_empty_block_ids(&self, doc: &Document, fragment: &str) -> usize {
        doc.write(|txn| {
            let frag = yrs::WriteTxn::get_or_insert_xml_fragment(txn, fragment);
            catch_unwind(AssertUnwindSafe(|| {
                apply::repair_empty_block_ids(&self.env(None), txn, &frag)
            }))
            .unwrap_or(0)
        })
        .unwrap_or(0)
    }
}
