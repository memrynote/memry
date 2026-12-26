//! The checkout page the browser opens (`getCheckoutPageUrl` in Electron's `paddle-billing.ts`).

use crate::ai::local_provider::is_loopback;
use crate::config::MemryEnv;
use crate::launch_env::LaunchEnv;

/// The account-area plan picker; it takes the checkout token in the fragment, so the user lands
/// signed in without a web login.
pub const DEFAULT_CHECKOUT_PAGE_URL: &str = "https://memrynote.com/account/sync";
/// Replaces [`DEFAULT_CHECKOUT_PAGE_URL`] when set to an `https:` URL, or, in a development or
/// staging build, to an `http:` loopback URL (the local landing of `.env.staging`).
pub const CHECKOUT_PAGE_URL_ENV: &str = "CHECKOUT_PAGE_URL";

/// A checkout page URL that parsed and passed [`CheckoutPage::resolve`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckoutPage(String);

impl CheckoutPage {
    /// `CHECKOUT_PAGE_URL` when the build accepts it, else the default. A production build
    /// accepts only `https:`, so its checkout token never travels over plain http.
    pub fn resolve(env: &LaunchEnv, build: MemryEnv) -> Self {
        match env.get(CHECKOUT_PAGE_URL_ENV).map(str::trim) {
            None | Some("") => Self::default(),
            Some(page) if accepted(page, build) => Self(page.to_owned()),
            Some(_) => {
                tracing::warn!(
                    scope = "Billing",
                    "{CHECKOUT_PAGE_URL_ENV} is not an https URL (or, outside production, an http loopback URL); the default checkout page is used"
                );
                Self::default()
            }
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl Default for CheckoutPage {
    fn default() -> Self {
        Self(DEFAULT_CHECKOUT_PAGE_URL.to_owned())
    }
}

fn accepted(page: &str, build: MemryEnv) -> bool {
    url::Url::parse(page).is_ok_and(|url| match url.scheme() {
        "https" => true,
        "http" => build != MemryEnv::Production && is_loopback(&url),
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [MemryEnv; 3] = [
        MemryEnv::Development,
        MemryEnv::Staging,
        MemryEnv::Production,
    ];

    fn resolve(value: Option<&str>, build: MemryEnv) -> String {
        let mut env = LaunchEnv::default();
        if let Some(value) = value {
            env.set(CHECKOUT_PAGE_URL_ENV, value);
        }
        CheckoutPage::resolve(&env, build).as_str().to_owned()
    }

    #[test]
    fn the_checkout_page_is_the_default_unless_an_https_override_is_set() {
        for build in ALL {
            assert_eq!(resolve(None, build), DEFAULT_CHECKOUT_PAGE_URL);
            assert_eq!(resolve(Some("  "), build), DEFAULT_CHECKOUT_PAGE_URL);
            assert_eq!(
                resolve(Some(" https://staging.memrynote.com/account/sync "), build),
                "https://staging.memrynote.com/account/sync"
            );
            for refused in [
                "http://memrynote.com/account/sync",
                "http://192.168.1.20:5173/account/sync",
                "http://localhost.evil.test/account/sync",
                "http://localhost@evil.test/account/sync",
                "javascript:alert(1)",
                "nope",
            ] {
                assert_eq!(
                    resolve(Some(refused), build),
                    DEFAULT_CHECKOUT_PAGE_URL,
                    "{build:?} {refused}"
                );
            }
        }
    }

    /// `.env.staging` points at the local landing, as Electron's does (#3537 LIVE-BILLING-SANDBOX).
    #[test]
    fn a_loopback_http_page_is_used_only_outside_production() {
        for local in [
            "http://localhost:5173/account/sync",
            "http://127.0.0.1:5173/account/sync",
            "http://[::1]:5173/account/sync",
        ] {
            for build in [MemryEnv::Development, MemryEnv::Staging] {
                assert_eq!(resolve(Some(local), build), local, "{build:?}");
            }
            assert_eq!(
                resolve(Some(local), MemryEnv::Production),
                DEFAULT_CHECKOUT_PAGE_URL
            );
        }
    }
}
