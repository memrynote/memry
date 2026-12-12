//! `readwiseImporter.run` (`import/readwise/readwise-importer.ts:76-175`): the Import dialog's
//! Readwise run. It is the open vault's run ([`ReadwiseRuns::import`]), the one the scheduler
//! and Sync now take, with the dialog's progress and per-book summary. The dialog's preview goes
//! through `import_readwise_preview`, which needs no import runner.

use std::cell::{Cell, RefCell};
use std::sync::Arc;

use super::claim::Claim;
use super::connection::{Sentence, sync_now_sentence};
use super::run_types::{BookEvent, BookResult, RunObserver};
use super::scheduler::{ReadwiseRuns, SyncNowError};
use super::writer::SkipReason;
use crate::import::messages::{codes, importing_item, status};
use crate::import::{
    FileSpec, ImportContext, ImportError, ImportInput, ImportMessage, ImportPhase, ImportSink,
    Importer, ImporterMeta,
};

/// The open vault's runs, `None` with no vault open.
pub type RunsLookup = Arc<dyn Fn() -> Option<Arc<ReadwiseRuns>> + Send + Sync>;
/// The app's locale, for the sentence a refused run answers.
pub type LocaleLookup = Arc<dyn Fn() -> &'static str + Send + Sync>;

pub struct ReadwiseImporter {
    runs: RunsLookup,
    locale: LocaleLookup,
}

impl ReadwiseImporter {
    pub fn new(runs: RunsLookup, locale: LocaleLookup) -> Self {
        Self { runs, locale }
    }

    fn refused(&self, sentence: Sentence) -> ImportError {
        ImportError::Refused(sentence.render((self.locale)()))
    }

    /// Another device pulls (D8): its name, as `ReadwisePullGateError('elsewhere')` says it.
    fn elsewhere(&self, runs: &ReadwiseRuns) -> ImportError {
        let name = Claim::read(&runs.library().store())
            .ok()
            .and_then(|claim| claim.device_name);
        self.refused(Sentence::SyncsOnDevice(name))
    }
}

/// `readwiseImporter`'s fields: an account to connect, no files.
pub fn readwise_meta() -> ImporterMeta {
    ImporterMeta {
        id: "readwise".to_owned(),
        name: "Readwise".to_owned(),
        description_key: "import.sources.readwise".to_owned(),
        file_spec: FileSpec {
            label: "Readwise".to_owned(),
            ..FileSpec::default()
        },
        supports_preview: true,
        account_based: true,
    }
}

impl Importer for ReadwiseImporter {
    fn meta(&self) -> ImporterMeta {
        readwise_meta()
    }

    fn run(
        &self,
        _input: &ImportInput,
        ctx: &mut ImportContext,
        _sink: &dyn ImportSink,
    ) -> Result<(), ImportError> {
        let runs =
            (self.runs)().ok_or_else(|| self.refused(Sentence::Key("errors:ipc.noVaultOpen")))?;
        ctx.set_phase(ImportPhase::Scanning);
        ctx.status(status("readwiseFetching"));
        let cancel = ctx.cancel_token();
        let progress = Progress {
            ctx: RefCell::new(ctx),
            total: Cell::new(0),
            completed: Cell::new(0),
        };
        let outcome = runs.import(&progress, &cancel);
        let heard = progress.completed.get() > 0;
        match outcome {
            // Another device took Readwise over mid-run: the dialog says so instead of a
            // summary that looks like a finished import.
            Ok(result) if result.claim_lost => Err(self.elsewhere(&runs)),
            // A joined run reported to its own caller: its counts stand in for the books.
            Ok(result) if !heard => {
                let ctx = progress.ctx.into_inner();
                let counts = result.counts;
                let written = counts.added + counts.updated + counts.appended + result.documents;
                for _ in 0..written {
                    ctx.report_imported();
                }
                Ok(())
            }
            Ok(_) => Ok(()),
            Err(SyncNowError::OtherDevice) => Err(self.elsewhere(&runs)),
            Err(error) => Err(self.refused(sync_now_sentence(&error))),
        }
    }
}

/// The run's hooks onto the dialog's context.
struct Progress<'a> {
    ctx: RefCell<&'a mut ImportContext>,
    total: Cell<usize>,
    completed: Cell<usize>,
}

impl RunObserver for Progress<'_> {
    fn planned(&self, total: usize) {
        self.total.set(total);
        let mut ctx = self.ctx.borrow_mut();
        ctx.set_phase(ImportPhase::Importing);
        ctx.report_progress(0, total);
    }

    fn more(&self, count: usize) {
        self.total.set(self.total.get() + count);
        (self.ctx.borrow_mut()).report_progress(self.completed.get(), self.total.get());
    }

    fn writing(&self, title: &str) {
        self.ctx.borrow_mut().status(importing_item(title));
    }

    fn book(&self, event: &BookEvent) {
        let mut ctx = self.ctx.borrow_mut();
        let title = event.title.as_str();
        match &event.result {
            BookResult::Created | BookResult::Updated | BookResult::Appended => {
                ctx.report_imported();
            }
            BookResult::Failed(reason) => ctx.report_failed(title, reason),
            BookResult::Unchanged => ctx.report_skipped(title, Some(unchanged().into())),
            BookResult::CategoryOff => ctx.report_skipped(title, Some(category_off().into())),
            BookResult::Skipped(reason) => {
                ctx.report_skipped(title, skip_reason(reason).map(Into::into));
            }
        }
        self.completed.set(self.completed.get() + 1);
        ctx.report_progress(self.completed.get(), self.total.get());
    }

    /// The import runner writes the run's activity line.
    fn log_activity(&self) -> bool {
        false
    }
}

fn unchanged() -> ImportMessage {
    ImportMessage::coded(codes::READWISE_UNCHANGED, "Already up to date")
}

fn category_off() -> ImportMessage {
    ImportMessage::coded(codes::READWISE_CATEGORY_OFF, "In a category you turned off")
}

/// `SKIP_REASONS`. A link state only a newer build knows has no reason in Electron.
fn skip_reason(reason: &SkipReason) -> Option<ImportMessage> {
    Some(match reason {
        SkipReason::CategoryOff => category_off(),
        SkipReason::SourceDeleted => ImportMessage::coded(
            codes::READWISE_SOURCE_DELETED,
            "Deleted in Readwise; the note stays",
        ),
        SkipReason::NoteDeleted => ImportMessage::coded(
            codes::READWISE_NOTE_DELETED,
            "You deleted the note; it stays deleted",
        ),
        SkipReason::Busy => ImportMessage::coded(
            codes::READWISE_BUSY,
            "Open in an editor; written on the next run",
        ),
        SkipReason::HasBook => unchanged(),
        SkipReason::UnknownLink => return None,
    })
}
