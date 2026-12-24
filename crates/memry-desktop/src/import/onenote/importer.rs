//! The OneNote importer (`onenote-importer.ts`): reads the account's notebooks, section groups,
//! sections and pages through [`GraphClient`], and writes one note per page under
//! `OneNote/<notebook>/<section group…>/<section>` ([`map_tree`]), its images, files and ink
//! saved as attachments ([`page`]).
//!
//! Options (`ImportInput.options`, [`OneNoteImportOptions::parse`]): `sectionIds` limits the run
//! to the sections picked, `skipPreviouslyImported` (on unless `false`) skips the pages the
//! vault's [`ImportState`] records, and `includeIncompatibleAttachments` also saves the file
//! types of [`EXTRA_EXTENSIONS`]. The sign-in is looked up when a run starts, so a run sees an
//! account connected after the registry was built.

mod page;

use std::future::Future;
use std::io;
use std::sync::Arc;

use chrono::{SecondsFormat, Utc};
use serde_json::{Map, Value};
use tokio::runtime::Handle;
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

use super::auth::OneNoteAuth;
use super::error::OneNoteError;
use super::graph::GraphClient;
use super::map_tree::{OneNoteNotebook, OneNotePage, map_tree};
use super::state::ImportState;
use crate::import::context::{ImportContext, ImportPhase};
use crate::import::messages::{self, ImportText};
use crate::import::{FileSpec, ImportError, ImportInput, ImportSink, Importer, ImporterMeta};

/// Stop the run after this many pages fail in a row (`MAX_CONSECUTIVE_FAILURES`).
pub const MAX_CONSECUTIVE_FAILURES: usize = 5;
const SCOPE: &str = "OneNoteImport";
/// `runImport`'s failed item when the build has no sign-in.
const NOT_CONFIGURED: &str =
    "OneNote import is not yet configured (Azure app registration required).";

/// `ONENOTE_EXTRA_EXTENSIONS`: what "include incompatible attachments" also saves. They import
/// as file blocks, not embeds. Curated: executables and scripts stay out with the option on.
pub const EXTRA_EXTENSIONS: &[&str] = &[
    "ppt", "pptx", "odt", "ods", "odp", "rtf", "csv", "json", "xml", "log", "epub", "mp3", "m4a",
    "wav", "ogg", "mp4", "mov", "m4v", "webm", "mkv", "3gp", "zip",
    // Image formats the editor cannot show inline (OneNote serves pasted clipboard art as
    // EMF/WMF/TIFF).
    "bmp", "tif", "tiff", "emf", "wmf", "heic",
];

/// The sign-in a run uses, looked up when it starts; `None` when there is none to use.
pub type SignIn = Arc<dyn Fn() -> Option<Arc<OneNoteAuth>> + Send + Sync>;

/// `OneNoteImportOptions`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OneNoteImportOptions {
    /// The sections to import; `None` imports every section.
    pub section_ids: Option<Vec<String>>,
    pub include_incompatible_attachments: bool,
    pub skip_previously_imported: bool,
}

impl OneNoteImportOptions {
    /// `parseOneNoteImportOptions`: a list, even an empty one, means those sections (an empty
    /// pick must not import the whole account); only an absent one means every section.
    pub fn parse(raw: Option<&Map<String, Value>>) -> Self {
        let get = |key: &str| raw.and_then(|raw| raw.get(key));
        let section_ids = match get("sectionIds") {
            Some(Value::Array(ids)) => Some(
                ids.iter()
                    .filter_map(Value::as_str)
                    .filter(|id| !id.is_empty())
                    .map(str::to_owned)
                    .collect(),
            ),
            _ => None,
        };
        Self {
            section_ids,
            include_incompatible_attachments: get("includeIncompatibleAttachments")
                == Some(&Value::Bool(true)),
            skip_previously_imported: get("skipPreviouslyImported") != Some(&Value::Bool(false)),
        }
    }
}

/// `onenoteImporter`, listed only in a build with a OneNote client id ([`crate::import::Registry`]).
pub struct OneNoteImporter {
    sign_in: SignIn,
}

impl OneNoteImporter {
    pub fn new(sign_in: SignIn) -> Self {
        Self { sign_in }
    }
}

impl Importer for OneNoteImporter {
    fn meta(&self) -> ImporterMeta {
        ImporterMeta {
            id: "onenote".to_owned(),
            name: "OneNote".to_owned(),
            description_key: "import.sources.onenote".to_owned(),
            file_spec: FileSpec {
                label: "Microsoft OneNote".to_owned(),
                ..FileSpec::default()
            },
            supports_preview: false,
            account_based: true,
        }
    }

    fn run(
        &self,
        input: &ImportInput,
        ctx: &mut ImportContext,
        sink: &dyn ImportSink,
    ) -> Result<(), ImportError> {
        let Some(auth) = (self.sign_in)() else {
            ctx.report_failed("OneNote", NOT_CONFIGURED);
            return Ok(());
        };
        let runtime = Handle::try_current()
            .map_err(|_| io::Error::other("the OneNote import has no async runtime"))?;
        let (notice, notices) = unbounded_channel();
        let graph = GraphClient::new(auth, ctx.cancel_token()).with_rate_limit_notice(notice);
        let mut run = Run {
            runtime,
            ctx,
            notices,
            graph,
            sink,
            options: OneNoteImportOptions::parse(input.options.as_ref()),
        };
        run.all()
    }
}

/// One run: the context, and the Graph calls it waits on from the importer's thread.
struct Run<'a> {
    runtime: Handle,
    ctx: &'a mut ImportContext,
    /// A message each time a Graph request waits out a 429 (`onRateLimited`).
    notices: UnboundedReceiver<()>,
    graph: GraphClient,
    sink: &'a dyn ImportSink,
    options: OneNoteImportOptions,
}

impl Run<'_> {
    /// Waits for `call` on this thread, showing the rate-limited status while Graph backs off.
    fn wait<T>(
        ctx: &mut ImportContext,
        notices: &mut UnboundedReceiver<()>,
        runtime: &Handle,
        call: impl Future<Output = T>,
    ) -> T {
        runtime.block_on(async {
            tokio::pin!(call);
            loop {
                tokio::select! {
                    answer = &mut call => return answer,
                    Some(()) = notices.recv() => {
                        ctx.status(messages::status("onenoteRateLimited"));
                    }
                }
            }
        })
    }

    fn all(&mut self) -> Result<(), ImportError> {
        // ---- Phase 1: the notebook, section group, section and page tree ----
        self.ctx.set_phase(ImportPhase::Scanning);
        self.ctx.status(messages::status("onenoteLoadingNotebooks"));
        let trees = match Self::wait(
            self.ctx,
            &mut self.notices,
            &self.runtime,
            self.graph.notebook_trees(),
        ) {
            Ok(trees) => trees,
            Err(OneNoteError::Cancelled) => return Ok(()),
            Err(error) => return Err(io::Error::other(error.to_string()).into()),
        };
        if self.ctx.is_cancelled() {
            return Ok(());
        }
        let notebooks: Vec<OneNoteNotebook> = trees
            .iter()
            .map(|tree| OneNoteNotebook {
                id: tree.id.clone(),
                display_name: tree.display_name.clone(),
            })
            .collect();
        let mut sections: Vec<_> = trees.iter().flat_map(|tree| tree.sections()).collect();
        if let Some(wanted) = &self.options.section_ids {
            sections.retain(|section| wanted.contains(&section.id));
        }
        let mut pages: Vec<OneNotePage> = Vec::new();
        for section in &sections {
            if self.ctx.is_cancelled() {
                return Ok(());
            }
            let listed = Self::wait(
                self.ctx,
                &mut self.notices,
                &self.runtime,
                self.graph.pages(&section.id),
            );
            match listed {
                Ok(listed) => pages.extend(listed),
                Err(OneNoteError::Cancelled) => return Ok(()),
                Err(error) => self
                    .ctx
                    .report_failed(&section.display_name, &error.to_string()),
            }
        }
        let plans = map_tree(&notebooks, &sections, &pages);
        // An unreadable record fails the run before anything is written (`safeRead`).
        let mut state = match self.sink.import_state_dir() {
            Some(dir) => Some(ImportState::load(&dir).map_err(|error| {
                io::Error::new(
                    error.kind(),
                    format!("Could not read the OneNote import record: {error}"),
                )
            })?),
            None => None,
        };

        // ---- Phase 2: each page ----
        self.ctx.set_phase(ImportPhase::Importing);
        let total = plans.len();
        let mut done = 0;
        let mut consecutive_failures = 0;
        self.ctx.report_progress(0, total);
        for (at, plan) in plans.iter().enumerate() {
            if self.ctx.is_cancelled() {
                return Ok(());
            }
            let seen = state
                .as_ref()
                .is_some_and(|s| s.was_imported(&plan.page_id));
            if self.options.skip_previously_imported && seen {
                self.ctx
                    .report_skipped(&plan.title, Some(text("previously imported")));
                done += 1;
                self.ctx.report_progress(done, total);
                continue;
            }
            self.ctx.status(messages::importing_item(&plan.title));
            match self.page(plan) {
                Ok(()) => {
                    if let Some(state) = &mut state {
                        let now = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
                        if let Err(error) = state.record(&plan.page_id, &now) {
                            tracing::warn!(scope = SCOPE, kind = ?error.kind(), "the OneNote import state was not saved");
                        }
                    }
                    self.ctx.report_imported();
                    consecutive_failures = 0;
                }
                Err(page::PageError::Failed(error)) if !self.ctx.is_cancelled() => {
                    tracing::warn!(scope = SCOPE, "page import failed");
                    self.ctx.report_failed(&plan.title, &error);
                    consecutive_failures += 1;
                    if consecutive_failures >= MAX_CONSECUTIVE_FAILURES {
                        // Something systemic (sign-in, content): stop burning the queue.
                        for rest in &plans[at + 1..] {
                            self.ctx.report_skipped(
                                &rest.title,
                                Some(text("skipped after repeated failures")),
                            );
                        }
                        self.ctx.report_progress(total, total);
                        return Ok(());
                    }
                }
                Err(_) => {
                    self.ctx
                        .report_skipped(&plan.title, Some(text("import was cancelled")));
                    return Ok(());
                }
            }
            done += 1;
            self.ctx.report_progress(done, total);
        }
        Ok(())
    }
}

fn text(reason: &str) -> ImportText {
    ImportText::Text(reason.to_owned())
}
