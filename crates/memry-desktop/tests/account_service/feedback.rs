use super::{Keychain, MASTER, Ordering, access_token, fixture, json, known};
use memry_desktop::account::feedback::FeedbackMode::{SignedIn, SignedOut};
use memry_desktop::telemetry::report::FeedbackSubmit;

#[tokio::test]
async fn feedback_does_not_send_with_a_different_account_mode() {
    const URL: &str = "https://sync.test/feedback";
    let report = || FeedbackSubmit {
        message: "synthetic report".into(),
        email: Some("guest@example.com".into()),
        app_version: None,
        platform: None,
    };
    let f = fixture(Keychain::holding_keys(Some(MASTER)));

    let stale = f
        .service
        .submit_feedback(&*f.script, URL, report(), SignedIn)
        .await;
    assert!(!stale.success);
    assert_eq!(stale.mode, None);
    assert!(!f.script.called("/feedback"));

    f.script.answer(200, json!({ "success": true }));
    let guest = f
        .service
        .submit_feedback(&*f.script, URL, report(), SignedOut)
        .await;
    assert!(guest.success);
    assert_eq!(guest.mode, Some(SignedOut));
    assert_eq!(
        f.script.requests().last().unwrap().2["email"],
        "guest@example.com"
    );
    assert_eq!(f.script.bearers.lock().unwrap().last().unwrap().1, None);

    f.answer_recovery_info(MASTER);
    f.answer_registration("server-device-1");
    f.verify(known()).await.unwrap();
    f.config
        .update(|config| {
            config["sync"]["recoveryPhraseConfirmed"] = json!(false);
            Ok::<_, memry_desktop::registry::config::ConfigError>(())
        })
        .unwrap();
    assert!(f.service.info().needs_recovery_confirmation);
    for mode in [SignedOut, SignedIn] {
        let blocked = f
            .service
            .submit_feedback(&*f.script, URL, report(), mode)
            .await;
        assert!(!blocked.success);
        assert_eq!(blocked.mode, None);
    }
    assert_eq!(f.script.count("/feedback"), 1);

    f.service.confirm_recovery_phrase(true).unwrap();
    let stale = f
        .service
        .submit_feedback(&*f.script, URL, report(), SignedOut)
        .await;
    assert!(!stale.success);
    assert_eq!(stale.mode, None);
    f.keychain.access_locked.store(true, Ordering::SeqCst);
    let locked = f
        .service
        .submit_feedback(&*f.script, URL, report(), SignedIn)
        .await;
    assert!(!locked.success);
    assert_eq!(locked.mode, None);
    assert_eq!(f.script.count("/feedback"), 1);

    f.keychain.access_locked.store(false, Ordering::SeqCst);
    f.script.answer(200, json!({ "success": true }));
    let account = f
        .service
        .submit_feedback(&*f.script, URL, report(), SignedIn)
        .await;
    assert!(account.success);
    assert_eq!(account.mode, Some(SignedIn));
    assert_eq!(
        f.script.requests().last().unwrap().2["email"],
        "kaan@example.com"
    );
    assert_eq!(
        f.script.bearers.lock().unwrap().last().unwrap().1,
        Some(format!("Bearer {}", access_token("server-device-1")))
    );
}
