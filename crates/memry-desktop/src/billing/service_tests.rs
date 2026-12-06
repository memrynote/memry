//! The checkout URL and checkout page tests of `service.rs`.

use super::*;
use crate::billing::dto::{CheckoutCadence, CheckoutPlan};

fn env(value: Option<&str>) -> LaunchEnv {
    let mut env = LaunchEnv::default();
    if let Some(value) = value {
        env.set(CHECKOUT_PAGE_URL_ENV, value);
    }
    env
}

#[test]
fn the_checkout_page_is_the_default_unless_an_https_override_is_set() {
    assert_eq!(checkout_page_url(&env(None)), DEFAULT_CHECKOUT_PAGE_URL);
    assert_eq!(
        checkout_page_url(&env(Some("  "))),
        DEFAULT_CHECKOUT_PAGE_URL
    );
    assert_eq!(
        checkout_page_url(&env(Some(" https://staging.memrynote.com/account/sync "))),
        "https://staging.memrynote.com/account/sync"
    );
    for refused in [
        "http://memrynote.com/account/sync",
        "javascript:alert(1)",
        "nope",
    ] {
        assert_eq!(
            checkout_page_url(&env(Some(refused))),
            DEFAULT_CHECKOUT_PAGE_URL,
            "{refused}"
        );
    }
}

/// `paddle-billing.portal.test.ts`: "opens the checkout page with the token in the hash".
#[test]
fn opens_the_checkout_page_with_the_token_in_the_hash() {
    assert_eq!(
        build_checkout_url(DEFAULT_CHECKOUT_PAGE_URL, "abc.def", None),
        "https://memrynote.com/account/sync?utm_source=app&utm_medium=desktop&utm_campaign=checkout#token=abc.def"
    );
    assert_eq!(
        build_checkout_url(DEFAULT_CHECKOUT_PAGE_URL, "a+b/c=d &e", None),
        "https://memrynote.com/account/sync?utm_source=app&utm_medium=desktop&utm_campaign=checkout#token=a%2Bb%2Fc%3Dd+%26e",
        "the fragment is form-encoded"
    );
}

/// "preselects the plan picked during onboarding".
#[test]
fn preselects_the_plan_picked_during_onboarding() {
    let preselect = StartCheckoutInput {
        plan: CheckoutPlan::Pro,
        cadence: CheckoutCadence::Annual,
    };
    assert_eq!(
        build_checkout_url(DEFAULT_CHECKOUT_PAGE_URL, "t", Some(preselect)),
        "https://memrynote.com/account/sync?plan=pro&cadence=annual&utm_source=app&utm_medium=desktop&utm_campaign=checkout#token=t"
    );
    assert_eq!(
        build_checkout_url(
            "https://example.test/sync?ref=app&plan=plus&utm_source=x",
            "t",
            Some(preselect)
        ),
        "https://example.test/sync?ref=app&plan=pro&cadence=annual&utm_source=app&utm_medium=desktop&utm_campaign=checkout#token=t",
        "set, not appended twice"
    );
}
