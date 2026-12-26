//! `ImportContext` (`import-context.test.ts`): the summary tally, skip reasons grouped by code or
//! text under the free-text cap, the snapshot each report sends, and cancel through the token.

use std::sync::{Arc, Mutex};

use memry_desktop::import::context::MAX_SKIPPED_REASON_GROUPS;
use memry_desktop::import::{
    FailedItem, ImportContext, ImportMessage, ImportProgress, ImportSummary, ImportText,
    SkippedGroup,
};
use tokio_util::sync::CancellationToken;

/// A context whose snapshots land in the returned list.
fn recorded(cancel: CancellationToken) -> (ImportContext, Arc<Mutex<Vec<ImportProgress>>>) {
    let sent = Arc::new(Mutex::new(Vec::new()));
    let into = Arc::clone(&sent);
    let ctx = ImportContext::new(
        "id1",
        cancel,
        Box::new(move |snapshot| into.lock().unwrap().push(snapshot)),
    );
    (ctx, sent)
}

fn context() -> ImportContext {
    recorded(CancellationToken::new()).0
}

fn locked() -> ImportText {
    ImportMessage::coded("appleNotes.lockedNote", "Locked notes were not imported").into()
}

fn group(reason: impl Into<ImportText>, count: usize) -> SkippedGroup {
    SkippedGroup {
        reason: reason.into(),
        count,
    }
}

#[test]
fn tallies_notes_attachments_skipped_and_failed_into_the_summary() {
    let mut ctx = context();
    ctx.report_imported();
    ctx.report_imported();
    ctx.report_attachment();
    ctx.report_skipped("a.html", Some("empty".into()));
    ctx.report_failed("b.html", "boom");

    assert_eq!(
        ctx.summary(),
        ImportSummary {
            imported: 2,
            attachments: 1,
            skipped: 1,
            failed: vec![FailedItem {
                item: "b.html".to_owned(),
                error: "boom".to_owned(),
            }],
            skipped_reasons: Some(vec![group("empty", 1)]),
        }
    );
}

#[test]
fn groups_skipped_items_by_code_when_there_is_one_and_by_text_otherwise() {
    let mut ctx = context();
    ctx.report_skipped("Passwords", Some(locked()));
    ctx.report_skipped(
        "Bank",
        Some(ImportMessage::coded("appleNotes.lockedNote", "different text, same code").into()),
    );
    ctx.report_skipped("a.png", Some("attachment not found".into()));

    assert_eq!(
        ctx.summary().skipped_reasons,
        Some(vec![group(locked(), 2), group("attachment not found", 1)])
    );
}

#[test]
fn counts_a_reasonless_skip_without_inventing_a_group() {
    let mut ctx = context();
    ctx.report_skipped("a.html", None);

    let summary = ctx.summary();
    assert_eq!(summary.skipped, 1);
    assert_eq!(summary.skipped_reasons, None);
}

#[test]
fn caps_distinct_free_text_reasons_while_still_counting_every_skip() {
    let mut ctx = context();
    // Reasons can embed a varying error string; the payload must stay bounded.
    for i in 0..MAX_SKIPPED_REASON_GROUPS + 5 {
        let reason = ImportText::Text(format!("reason {i}"));
        ctx.report_skipped(&format!("f{i}"), Some(reason));
    }

    let summary = ctx.summary();
    assert_eq!(summary.skipped, MAX_SKIPPED_REASON_GROUPS + 5);
    assert_eq!(
        summary.skipped_reasons.map(|groups| groups.len()),
        Some(MAX_SKIPPED_REASON_GROUPS)
    );
}

#[test]
fn keeps_a_coded_reason_that_arrives_after_the_free_text_cap_is_full() {
    let mut ctx = context();
    // An Apple Notes vault whose early notes carry unsupported attachments emits one distinct
    // free-text reason per extension before the first locked note is reached; the locked-note
    // line still has to appear.
    for i in 0..MAX_SKIPPED_REASON_GROUPS + 5 {
        let reason = ImportText::Text(format!("File type \".x{i}\" is not allowed"));
        ctx.report_skipped(&format!("f{i}.bin"), Some(reason));
    }
    ctx.report_skipped("Passwords", Some(locked()));

    let groups = ctx.summary().skipped_reasons.unwrap_or_default();
    assert!(groups.contains(&group(locked(), 1)), "{groups:?}");
}

#[test]
fn each_report_sends_a_snapshot_keyed_by_import_id() {
    let (mut ctx, sent) = recorded(CancellationToken::new());
    ctx.report_progress(3, 10);

    let sent = sent.lock().unwrap();
    let last = sent.last().expect("a snapshot was sent");
    assert_eq!(
        (last.import_id.as_str(), last.completed, last.total),
        ("id1", 3, 10)
    );
}

#[test]
fn is_cancelled_follows_the_token() {
    let cancel = CancellationToken::new();
    let (ctx, _) = recorded(cancel.clone());
    assert!(!ctx.is_cancelled());
    cancel.cancel();
    assert!(ctx.is_cancelled());
}
