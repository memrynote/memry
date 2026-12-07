//! A voice memo's transcription job (`processTranscriptionJob`, `jobs.ts:363-392`). The work is
//! the shell's [`Transcribe`] (`VoiceService::on_voice_captured` and its renderer events); this
//! processor runs it and records the job's outcome.
//!
//! A quit or close mid-run drops the run and leaves the job `running`, so the next open resumes
//! it. The quit also kills the transcription worker, so a run that comes back failed while the
//! runner is stopping is left the same way. The memo's audio file is never touched.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

use memry_core::api::inbox::Inbox;
use memry_core::domain::inbox::jobs::InboxJob;

use super::run::{Ctx, Halt};
use crate::services::voice::service::TranscriptionResult;

/// The memo a [`Transcribe`] run transcribes: its inbox, the vault root its file is under, and
/// its id.
pub struct TranscribeMemo {
    pub inbox: Arc<Inbox>,
    pub vault: PathBuf,
    pub item_id: String,
}

/// `transcribeAudio`: transcribes the memo and writes the outcome onto it.
pub type Transcribe = Arc<
    dyn Fn(TranscribeMemo) -> Pin<Box<dyn Future<Output = TranscriptionResult> + Send>>
        + Send
        + Sync,
>;

/// The reason a memo [`fail_stalled`] marks failed shows.
const INTERRUPTED: &str = "Interrupted before it finished.";

/// At open, after interrupted jobs are pending again: voice memos still `pending` or
/// `processing` that nothing will finish are marked failed, so they offer Retry instead of a
/// spinner that never ends ([`Inbox::fail_stalled_transcriptions`] decides which). That is a memo
/// only this device wrote whose job ended without writing it (the missing-attachment branch of
/// [`run`]), or that has no job: its Electron job was dropped or never existed (imported jobs
/// carry over), or a build transcribed it inline.
pub(super) fn fail_stalled(inbox: &Inbox) {
    let sweep = match inbox.fail_stalled_transcriptions(INTERRUPTED.to_owned()) {
        Ok(sweep) => sweep,
        Err(error) => {
            tracing::warn!(scope = "Inbox:Jobs", %error, "stalled voice memos were not swept");
            return;
        }
    };
    for (item_id, error) in &sweep.errors {
        tracing::warn!(scope = "Inbox:Jobs", %item_id, %error, "a stalled voice memo was not failed");
    }
    if !sweep.failed.is_empty() || !sweep.left.is_empty() {
        tracing::info!(
            scope = "Inbox:Jobs",
            failed = ?sweep.failed,
            left = ?sweep.left,
            "unfinished voice memos swept"
        );
    }
}

pub(super) fn run(ctx: &Ctx<'_>, job: &InboxJob, transcribe: &Transcribe) {
    let attached = match ctx.inbox.get(job.item_id.clone()) {
        Ok(item) => item.is_some_and(|item| item.attachment_path.is_some()),
        Err(error) => {
            tracing::warn!(scope = "Inbox:Jobs", %error, "the voice memo could not be read");
            false
        }
    };
    if !attached {
        ctx.fail(job, "Voice item not found or missing attachment path.");
        return;
    }
    let inbox = match ctx.open.vault.inbox(ctx.jobs.store.clone()) {
        Ok(inbox) => inbox,
        Err(error) => {
            ctx.fail(job, &error.to_string());
            return;
        }
    };
    let memo = TranscribeMemo {
        inbox,
        vault: ctx.open.path.clone(),
        item_id: job.item_id.clone(),
    };
    match ctx.block(transcribe(memo)) {
        Ok(result) if result.success => ctx.finish(job),
        Ok(_) | Err(Halt::Stopped) if ctx.stopping() => {}
        Ok(result) => ctx.fail(
            job,
            result
                .error
                .as_deref()
                .unwrap_or("Unknown transcription error"),
        ),
        Err(Halt::Stopped) => {}
        Err(Halt::Failed(error)) => ctx.fail(job, &error),
    }
}
