//! The inbox review nudge under test: Electron's `forceInboxReviewTickForE2E`
//! (`electron-final:src/main/test-hooks.ts:922`) runs one review tick at a given local wall clock.
//! Here it runs the scheduler's own [`InboxReview::tick`], so the nudge fires with the
//! notification, the `inbox:review-due` event and the once-per-day guard of a real minute tick.
//! `e2e/specs/inbox/inbox-review-reminder.e2e.ts` drives it.

use std::sync::Arc;

use memry_desktop::shell::inbox_review::{InboxReview, LocalMinute};
use serde::Serialize;
use tauri::{AppHandle, Manager, Wry};

use crate::commands::blocking;
use crate::commands::error::{CommandError, ErrorKind};

const COMMAND: &str = "e2e_force_inbox_review_tick";

/// What `runReviewTick` answers: whether the nudge fired, and for how many captures.
#[derive(Serialize)]
pub struct ReviewTickResult {
    notified: bool,
    count: i64,
}

/// One review tick at `now_iso`, a local date and time without an offset
/// (`2026-07-17T18:00:00`), as Electron's `new Date(nowIso)` reads it.
#[tauri::command]
pub async fn e2e_force_inbox_review_tick(
    app: AppHandle<Wry>,
    now_iso: String,
) -> Result<ReviewTickResult, CommandError> {
    let at = local_minute(&now_iso).ok_or_else(|| {
        CommandError::new(
            ErrorKind::Invalid,
            COMMAND,
            format!("nowIso `{now_iso}` is not YYYY-MM-DDTHH:MM[:SS]"),
        )
    })?;
    let review = app
        .try_state::<Arc<InboxReview>>()
        .map(|state| state.inner().clone())
        .ok_or_else(|| {
            CommandError::new(
                ErrorKind::Internal,
                COMMAND,
                "the inbox review scheduler has not started",
            )
        })?;
    let fired = blocking(COMMAND, move || Ok(review.tick(&at))).await?;
    Ok(ReviewTickResult {
        notified: fired.is_some(),
        count: fired.unwrap_or(0),
    })
}

/// The local minute of `YYYY-MM-DDTHH:MM[:SS]`. The core refuses a date that is not a calendar
/// day (`Inbox::review_due`).
fn local_minute(iso: &str) -> Option<LocalMinute> {
    let (date, time) = iso.split_once('T')?;
    let mut parts = time.split(':');
    let hours: u32 = parts.next()?.parse().ok()?;
    let minutes: u32 = parts.next()?.parse().ok()?;
    (hours < 24 && minutes < 60).then(|| LocalMinute {
        date: date.to_owned(),
        minutes: hours * 60 + minutes,
    })
}
