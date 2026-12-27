use super::*;

#[test]
fn consecutive_failures_degrade_concurrency_then_trip_breaker() {
    let mut guard = FoldGuard::default();
    assert_eq!(guard.effective_concurrency(4), 4);
    assert!(
        guard
            .on_failure("invalid json", "claude_cli:default", Some("n1".into()), 1)
            .is_none()
    );
    assert_eq!(guard.effective_concurrency(4), 1);
    assert!(
        guard
            .on_failure(
                "schema mismatch",
                "claude_cli:default",
                Some("n1".into()),
                2
            )
            .is_none()
    );
    let paused = guard
        .on_failure(
            "schema mismatch",
            "claude_cli:default",
            Some("n1".into()),
            3,
        )
        .expect("trips on third consecutive failure");
    assert_eq!(paused.reason, PauseReason::Failures);
    assert_eq!(paused.detail, None);
    assert_eq!(guard.effective_concurrency(4), 0);
    assert_eq!(
        guard.paused_for("claude_cli:default").map(|p| p.reason),
        Some(PauseReason::Failures)
    );
    assert_eq!(guard.paused_for("codex_cli:default"), None);
}

#[test]
fn quota_and_auth_errors_trip_immediately_and_sanitize_detail() {
    assert_eq!(
        classify_failure("model reply is not JSON: expected value at line 1 column 429"),
        FailureKind::Other
    );
    assert_eq!(
        sanitize_limit_detail("claude_cli failed: You've hit your limit · resets 5am\nignored"),
        Some("You've hit your limit · resets 5am".into())
    );
    assert_eq!(
        sanitize_limit_detail("claude_cli failed:\nYou've hit your limit · resets 5am"),
        Some("You've hit your limit · resets 5am".into())
    );
    assert_eq!(
        sanitize_limit_detail(
            "claude_cli failed: warning: deprecated option\n\x1b[31mHTTP 429 Too Many Requests\x1b[0m"
        ),
        Some("HTTP 429 Too Many Requests".into())
    );
    assert_eq!(sanitize_limit_detail("claude_cli failed: \x07 \x07"), None);
    assert_eq!(
        sanitize_limit_detail("\x07 rate limit \x07"),
        Some("rate limit".into())
    );
    let long = format!("codex_cli failed: {}", "é".repeat(250));
    let truncated = sanitize_limit_detail(&long).unwrap();
    assert_eq!(truncated.chars().count(), MAX_PAUSE_DETAIL_CHARS);
    assert!(truncated.ends_with('…'));
    // Persisted JSON from an earlier build without `detail` still deserializes cleanly.
    let legacy: PauseState =
        serde_json::from_str(r#"{"modelId":"m","reason":"rate_limit","noteId":"n1","pausedAt":1}"#)
            .unwrap();
    assert_eq!(legacy.detail, None);
    for msg in [
        "claude_cli failed: You've hit your limit · resets 5am",
        "codex_cli failed: HTTP 429 Too Many Requests",
        "antigravity_cli failed: quota exhausted",
        "local_openai_compatible failed: 401 Unauthorized",
        "local_openai_compatible failed: Forbidden",
        "local_openai_compatible failed: Payment Required",
        "codex_cli failed: usage limit reached",
    ] {
        let mut guard = FoldGuard::default();
        let paused = guard
            .on_failure(msg, "m", None, 10)
            .unwrap_or_else(|| panic!("expected immediate pause for: {msg}"));
        assert_eq!(paused.reason, PauseReason::RateLimit, "{msg}");
        assert!(paused.detail.is_some(), "{msg}");
    }
}

#[test]
fn probing_after_failure_pause_resets_budget_repauses_on_failure_and_recovers_on_success() {
    let mut guard = FoldGuard::new(FoldLimits {
        consecutive_failure_limit: 3,
        window_chunk_limit: 2,
        budget_window: Duration::from_secs(60),
    });
    assert!(guard.try_consume_budget(1_000, "m", None).is_ok());
    assert!(guard.try_consume_budget(2_000, "m", None).is_ok());
    guard.restore_pause(PauseState {
        model_id: "m".into(),
        reason: PauseReason::Failures,
        note_id: Some("n1".into()),
        paused_at: 3_000,
        detail: None,
    });
    assert!(!guard.resume());
    assert!(guard.has_persisted_pause());
    assert_eq!(guard.effective_concurrency(4), 1);
    assert!(guard.try_consume_budget(3_100, "m", None).is_ok());

    let repaused = guard
        .on_failure("still invalid", "m", Some("n1".into()), 3_200)
        .expect("repauses immediately on probe failure");
    assert_eq!(repaused.reason, PauseReason::Failures);

    assert!(!guard.resume());
    assert!(guard.on_success(), "probe success clears persistence");
    assert!(!guard.has_persisted_pause());
    assert_eq!(guard.effective_concurrency(4), 4);
}

#[test]
fn budget_window_caps_unattended_starts_and_expires_after_window() {
    let mut guard = FoldGuard::new(FoldLimits {
        consecutive_failure_limit: 3,
        window_chunk_limit: 2,
        budget_window: Duration::from_secs(60),
    });
    assert!(
        guard
            .try_consume_budget(1_000, "m", Some("n1".into()))
            .is_ok()
    );
    assert!(
        guard
            .try_consume_budget(2_000, "m", Some("n1".into()))
            .is_ok()
    );
    let paused = guard
        .try_consume_budget(3_000, "m", Some("n1".into()))
        .expect_err("third start in window pauses");
    assert_eq!(paused.reason, PauseReason::Budget);
    assert_eq!(paused.detail, None);
    // In-flight success after budget pause must not silently unpause.
    assert!(!guard.on_success());
    assert!(guard.is_paused());
    // Explicit resume clears budget window immediately.
    assert!(guard.resume());
    assert!(
        guard
            .try_consume_budget(4_000, "m", Some("n1".into()))
            .is_ok()
    );
    // Window expiration frees slots without tripping.
    assert!(
        guard
            .try_consume_budget(65_000, "m", Some("n1".into()))
            .is_ok()
    );
    assert!(
        guard
            .try_consume_budget(66_000, "m", Some("n1".into()))
            .is_ok()
    );
}
