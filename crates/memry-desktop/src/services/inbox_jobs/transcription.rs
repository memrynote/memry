//! A voice memo's transcription job (`processTranscriptionJob`, `jobs.ts:363-392`). The work is
//! the shell's [`Transcribe`] (`VoiceService::on_voice_captured` and its renderer events); this
//! processor runs it and records the job's outcome.
//!
//! A quit or close mid-run drops the run and leaves the job `running`, so the next open resumes
//! it. The quit also kills the transcription worker, so a run that comes back failed while the
//! runner is stopping is left the same way. The memo's audio file is never touched.

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

use memry_core::api::inbox::Inbox;
use memry_core::domain::inbox::jobs::{InboxJob, InboxJobStatus, InboxJobType};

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
/// spinner that never ends. That is a memo whose job failed without writing it (the
/// missing-attachment branch of [`run`]), and a memo with no job that this device wrote: captured
/// by Electron, whose job table does not carry over, or by a build that transcribed inline. A
/// memo with no job that only peers wrote is theirs to finish, so it is left as it is.
pub(super) fn fail_stalled(inbox: &Inbox) {
    let unfinished: Vec<String> = match inbox.list(true) {
        Ok(items) => items
            .into_iter()
            .filter(|item| {
                item.item_type == "voice"
                    && matches!(
                        item.transcription_status.as_deref(),
                        Some("pending" | "processing")
                    )
            })
            .map(|item| item.id)
            .collect(),
        Err(error) => {
            tracing::warn!(scope = "Inbox:Jobs", %error, "unfinished voice memos were not read");
            return;
        }
    };
    if unfinished.is_empty() {
        return;
    }
    let jobs: HashMap<String, InboxJobStatus> = match inbox.jobs(unfinished.clone(), Vec::new()) {
        Ok(jobs) => jobs
            .into_iter()
            .filter(|job| job.job_type == InboxJobType::Transcription)
            .map(|job| (job.item_id, job.status))
            .collect(),
        Err(error) => {
            tracing::warn!(scope = "Inbox:Jobs", %error, "voice memo jobs were not read");
            return;
        }
    };
    let jobless: Vec<String> = unfinished
        .iter()
        .filter(|id| !jobs.contains_key(*id))
        .cloned()
        .collect();
    let written_here = match inbox.written_here(jobless) {
        Ok(ids) => ids,
        Err(error) => {
            tracing::warn!(scope = "Inbox:Jobs", %error, "voice memo writers were not read");
            return;
        }
    };
    for item_id in unfinished {
        let stalled = match jobs.get(&item_id) {
            Some(status) => *status == InboxJobStatus::Failed,
            None => written_here.contains(&item_id),
        };
        if !stalled {
            continue;
        }
        match inbox.fail_unfinished_transcription(item_id.clone(), INTERRUPTED.to_owned()) {
            Ok(Some(_)) => {
                tracing::info!(scope = "Inbox:Jobs", %item_id, "a stalled voice memo is failed");
            }
            Ok(None) => {}
            Err(error) => tracing::warn!(
                scope = "Inbox:Jobs",
                %item_id,
                %error,
                "a stalled voice memo was not failed"
            ),
        }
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
