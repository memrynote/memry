//! Regression tests for NoteFold empty/mixed paragraph results and bounded retries of unchanged
//! invalid chunk output across restarts (#8082).

use std::time::Duration;

use memry_desktop::fold::FoldStatus;
use memry_desktop::fold::engine::prepare;
use memry_desktop::fold::model::chunk_ai;
use memry_desktop::fold::tokens::Zone;
use serde_json::{Value, json};

use crate::note_fold_service::{Reply, chunk_keys, sectioned, world};

const IDLE: Duration = Duration::from_secs(30);

fn paragraph_reply(brief: Value, label: &str) -> Value {
    json!({
        "brief": brief,
        "key": { "takeaway": format!("Claim {label}."), "reason": format!("Reason {label}.") },
        "takeaway": format!("Takeaway {label}."),
        "topic": format!("Topic {label}"),
        "evidence": [0],
    })
}

/// Empty `brief: []` arrays under `paragraphs` (both all-empty and mixed valid/empty within one
/// chunk) must fall back to the deterministic local brief sentence instead of failing the chunk,
/// preserving original note text and all valid model output, and caching rows that still pass
/// strict `chunk_ai` validation.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn empty_and_mixed_brief_results_preserve_valid_output_without_failures() {
    let text = sectioned(3, "empty-brief");
    let mut w = world(&[("a.md", &text)], IDLE);
    let id = w.id_of("a.md");
    w.summarize(true);

    // All paragraphs have empty `brief: []` (Zod's array min-length error under paragraphs).
    let all_empty_brief = json!({
        "sectionTakeaway": "All empty brief section.",
        "paragraphs": [
            paragraph_reply(json!([]), "all-0"),
            paragraph_reply(json!([]), "all-1"),
        ],
    });
    // Mixed valid/empty `brief` within the same chunk.
    let mixed_brief = json!({
        "sectionTakeaway": "Mixed brief section.",
        "paragraphs": [
            paragraph_reply(json!([1]), "mix-0"),
            paragraph_reply(json!([]), "mix-1"),
        ],
    });

    w.fake.reply([
        Reply::Raw(all_empty_brief),
        Reply::Raw(mixed_brief),
        Reply::Valid,
    ]);

    assert_eq!(w.get(&id).await.status, FoldStatus::Writing);
    let last = w.settled_last_run().await;
    let ready = w.get(&id).await;
    assert_eq!(
        ready.status,
        FoldStatus::Ready,
        "empty/mixed brief should not fail chunk (last_run={last:?})"
    );
    assert_eq!(w.fake.runs(), 3);

    // Original note content is untouched and preserved in every paragraph.
    let prepared = prepare(&text, Zone::Local);
    assert_eq!(ready.sections.len(), 3);
    for (got_sec, src_sec) in ready.sections.iter().zip(&prepared.sections) {
        let src_paragraphs: Vec<_> = src_sec.chunks.iter().flat_map(|c| &c.paragraphs).collect();
        assert_eq!(got_sec.paragraphs.len(), src_paragraphs.len());
        for (got_p, src_p) in got_sec.paragraphs.iter().zip(src_paragraphs) {
            assert_eq!(got_p.text, src_p.text);
            assert_eq!(got_p.sentences, src_p.sentences);
            assert!(
                !got_p.brief_idx.is_empty(),
                "every paragraph must have a non-empty brief"
            );
            assert!(
                got_p
                    .brief_idx
                    .iter()
                    .all(|&idx| (idx as usize) < got_p.sentences.len()),
                "brief indices must stay in range"
            );
            assert!(
                got_p.key.is_some(),
                "valid model key output must be preserved"
            );
        }
    }

    // The sibling paragraph that returned valid `brief: [1]` must keep `[1]` rather than being
    // overwritten by the local fallback `[0]`.
    let mixed_section = ready
        .sections
        .iter()
        .find(|s| s.takeaway.as_deref() == Some("Mixed brief section."))
        .expect("mixed section preserved");
    assert_eq!(mixed_section.paragraphs[0].brief_idx, vec![1]);
    assert_eq!(mixed_section.paragraphs[0].takeaway, "Takeaway mix-0.");
    assert_eq!(mixed_section.paragraphs[1].brief_idx, vec![0]);
    assert_eq!(mixed_section.paragraphs[1].takeaway, "Takeaway mix-1.");

    let empty_section = ready
        .sections
        .iter()
        .find(|s| s.takeaway.as_deref() == Some("All empty brief section."))
        .expect("all-empty section preserved");
    assert_eq!(empty_section.paragraphs[0].brief_idx, vec![0]);
    assert_eq!(empty_section.paragraphs[0].takeaway, "Takeaway all-0.");
    assert_eq!(empty_section.paragraphs[1].brief_idx, vec![0]);
    assert_eq!(empty_section.paragraphs[1].takeaway, "Takeaway all-1.");

    // Cached rows in `note_fold_chunks` must remain strictly valid for `chunk_ai` (compat with
    // older builds and cache reads) and survive vault reopen with zero extra model runs.
    let search = w.search();
    let chunks: Vec<_> = prepared.sections.iter().flat_map(|s| &s.chunks).collect();
    for (key, chunk) in chunk_keys(&text).iter().zip(chunks) {
        let raw = search
            .fold_chunk(key)
            .expect("read")
            .expect("chunk must be cached");
        let parsed: Value = serde_json::from_str(&raw).expect("valid json");
        chunk_ai(&parsed, chunk).expect("cached row must pass strict chunk_ai");
    }
    drop(search);

    w.e.close();
    w.e.open();
    assert_eq!(w.get(&id).await.status, FoldStatus::Ready);
    assert_eq!(
        w.fake.runs(),
        3,
        "cached chunks must not re-run after reopen"
    );
}

/// A mixed valid/empty-paragraphs multi-chunk result preserves the valid chunks' cached output,
/// rejects the empty `paragraphs: []` chunk without caching it, does not retry that unchanged
/// invalid chunk across repeated reads or vault reopens, allows explicit `retry()` once, and
/// automatically re-runs once the chunk text changes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mixed_valid_and_empty_paragraphs_chunks_preserve_valid_output_and_avoid_restart_loops() {
    let text = sectioned(3, "mixed-empty-chunks");
    let mut w = world(&[("a.md", &text)], IDLE);
    let id = w.id_of("a.md");
    w.summarize(true);

    let empty_paragraphs = json!({ "sectionTakeaway": "Summary.", "paragraphs": [] });
    w.fake.reply([
        Reply::Valid,
        Reply::Raw(empty_paragraphs.clone()),
        Reply::Valid,
    ]);

    let failed = w.until_status(&id, FoldStatus::Failed).await;
    assert_eq!(w.fake.runs(), 3);

    // Valid chunks' output is cached and preserved; empty-paragraphs chunk is rejected and not cached.
    let keys = chunk_keys(&text);
    let search = w.search();
    let cached_count = keys
        .iter()
        .filter(|k| search.fold_chunk(k).expect("read").is_some())
        .count();
    assert_eq!(
        cached_count, 2,
        "exactly the two valid chunks must be cached"
    );
    drop(search);

    let ready_sections = failed
        .sections
        .iter()
        .filter(|s| s.paragraphs.iter().all(|p| p.key.is_some()))
        .count();
    assert_eq!(ready_sections, 2, "valid chunks' output must be preserved");
    // Original note content of every section is preserved.
    let prepared = prepare(&text, Zone::Local);
    for (got_sec, src_sec) in failed.sections.iter().zip(&prepared.sections) {
        let src_texts: Vec<&str> = src_sec
            .chunks
            .iter()
            .flat_map(|c| c.paragraphs.iter().map(|p| p.text.as_str()))
            .collect();
        let got_texts: Vec<&str> = got_sec.paragraphs.iter().map(|p| p.text.as_str()).collect();
        assert_eq!(got_texts, src_texts);
    }

    // Re-fetching in the same session does not retry the unchanged invalid chunk.
    assert_eq!(w.get(&id).await.status, FoldStatus::Failed);
    assert_eq!(w.fake.runs(), 3);

    // Closing and reopening the vault (app restart) must NOT re-dispatch the unchanged invalid
    // chunk even though fewer than CONSECUTIVE_FAILURE_LIMIT chunks failed.
    w.e.close();
    w.e.open();
    let after_restart = w.get(&id).await;
    assert_eq!(after_restart.status, FoldStatus::Failed);
    assert_eq!(
        w.fake.runs(),
        3,
        "unchanged invalid chunk must not re-run across vault reopen"
    );
    let preserved_after_restart = after_restart
        .sections
        .iter()
        .filter(|s| s.paragraphs.iter().all(|p| p.key.is_some()))
        .count();
    assert_eq!(
        preserved_after_restart, 2,
        "valid chunks' output must remain preserved across restart"
    );

    // Explicit user retry runs the invalid chunk once; if it still returns `paragraphs: []`, it
    // stays Failed and still does not loop on a subsequent restart.
    w.fake.reply([Reply::Raw(empty_paragraphs)]);
    let retried = w
        .fold
        .retry(Some(id.clone()))
        .await
        .expect("retry")
        .expect("layers");
    assert_eq!(retried.status, FoldStatus::Writing);
    assert_eq!(
        w.until_status(&id, FoldStatus::Failed).await.status,
        FoldStatus::Failed
    );
    assert_eq!(w.fake.runs(), 4);

    w.e.close();
    w.e.open();
    assert_eq!(w.get(&id).await.status, FoldStatus::Failed);
    assert_eq!(
        w.fake.runs(),
        4,
        "unchanged invalid chunk must stay suppressed after failed retry and reopen"
    );

    // Editing only the failing section changes its chunk hash while leaving valid chunks cached,
    // allowing the edited chunk to fold and reach Ready in a single run.
    let failed_heading = failed
        .sections
        .iter()
        .find(|s| s.paragraphs.iter().all(|p| p.key.is_none()))
        .and_then(|s| s.heading.as_deref())
        .expect("one failed section");
    let edited = text.replace(failed_heading, &format!("{failed_heading} revised"));
    w.e.write("a.md", &edited);
    w.e.close();
    w.e.open();
    let ready = w.until_status(&id, FoldStatus::Ready).await;
    assert_eq!(ready.sections.len(), 3);
    assert_eq!(w.fake.runs(), 5, "only the edited chunk should run");
    assert!(
        ready
            .sections
            .iter()
            .flat_map(|s| &s.paragraphs)
            .all(|p| p.key.is_some()),
        "edited note must fold cleanly once chunk content changes"
    );
}

/// Unsafe model outputs (empty `paragraphs`, wrong paragraph count, non-array `brief`,
/// out-of-range sentence indices, blank required fields) are still rejected without caching.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unsafe_model_replies_are_rejected_and_not_cached() {
    let cases: [(&str, Value); 6] = [
        (
            "empty-paragraphs",
            json!({ "sectionTakeaway": "Summary.", "paragraphs": [] }),
        ),
        (
            "short-paragraphs",
            json!({
                "sectionTakeaway": "Summary.",
                "paragraphs": [paragraph_reply(json!([0]), "only-one")],
            }),
        ),
        (
            "null-brief",
            json!({
                "sectionTakeaway": "Summary.",
                "paragraphs": [
                    paragraph_reply(Value::Null, "p0"),
                    paragraph_reply(json!([0]), "p1"),
                ],
            }),
        ),
        (
            "brief-out-of-range",
            json!({
                "sectionTakeaway": "Summary.",
                "paragraphs": [
                    paragraph_reply(json!([99]), "p0"),
                    paragraph_reply(json!([0]), "p1"),
                ],
            }),
        ),
        (
            "evidence-out-of-range",
            json!({
                "sectionTakeaway": "Summary.",
                "paragraphs": [
                    {
                        "brief": [0],
                        "key": { "takeaway": "Claim.", "reason": "Reason." },
                        "takeaway": "Takeaway.",
                        "topic": "Topic",
                        "evidence": [99],
                    },
                    paragraph_reply(json!([0]), "p1"),
                ],
            }),
        ),
        (
            "blank-takeaway",
            json!({
                "sectionTakeaway": "Summary.",
                "paragraphs": [
                    {
                        "brief": [0],
                        "key": { "takeaway": "Claim.", "reason": "Reason." },
                        "takeaway": "   ",
                        "topic": "Topic",
                        "evidence": [0],
                    },
                    paragraph_reply(json!([0]), "p1"),
                ],
            }),
        ),
    ];

    for (name, bad_reply) in cases {
        let text = sectioned(3, name);
        let mut w = world(&[("a.md", &text)], IDLE);
        let id = w.id_of("a.md");
        w.summarize(true);
        w.fake
            .reply([Reply::Valid, Reply::Raw(bad_reply), Reply::Valid]);

        let settled = w.until_status(&id, FoldStatus::Failed).await;
        let search = w.search();
        let cached = chunk_keys(&text)
            .iter()
            .filter(|key| search.fold_chunk(key).expect("read").is_some())
            .count();
        assert_eq!(
            cached, 2,
            "unsafe reply `{name}` must not be cached while valid siblings stay cached"
        );
        let failed_sections = settled
            .sections
            .iter()
            .filter(|s| s.paragraphs.iter().all(|p| p.key.is_none()))
            .count();
        assert_eq!(
            failed_sections, 1,
            "unsafe reply `{name}` must stay on local fallback"
        );
    }
}
