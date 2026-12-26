//! Pure classification of Electron `(service, account)` pairs into this app's target slots or a
//! skip reason, without inspecting secret values.

use memry_core::seams::secure_store::SecureStoreKey;

use super::{SecretsMode, SkipReason};
use crate::seams::secure_store::{KEYS, SERVICE, account, device_account};

/// Electron's service of the five sync secrets (`KEYCHAIN_ENTRIES`).
const ELECTRON_SYNC: &str = "com.memry.sync";
/// Electron's other services: `com.memry.<x>` and `memry.<x>`.
const ELECTRON_PREFIXES: [&str; 2] = ["com.memry.", "memry."];
/// Electron's local provider key: `api-key`, `api-key:<MEMRY_DEVICE>` in a dev run
/// (`local-provider-keychain.ts:6-9`). Every other account is copied as Electron named it, which
/// in production is the bare name this app reads. In a dev run Electron's Readwise, voice,
/// calendar and OneNote accounts end in the raw `-<MEMRY_DEVICE>`, `-dev-<hash>` for a plain
/// `pnpm dev`, where this app's [`device_account`] names that device `-dev`: such dev secrets
/// land under an account this app does not read.
const LOCAL_PROVIDER: &str = "memry.agent.local-provider";
const LOCAL_PROVIDER_ACCOUNT: &str = "api-key";

pub(super) enum Target {
    Sync(SecureStoreKey),
    Generic { service: String, account: String },
    Skip(SkipReason),
}

/// `com.memry.<x>` / `memry.<x>` to `com.memrynote.memry.<x>`.
fn generic_target(service: &str) -> Option<String> {
    let rest = ELECTRON_PREFIXES
        .iter()
        .find_map(|prefix| service.strip_prefix(prefix))?;
    (!rest.is_empty()).then(|| format!("{SERVICE}.{rest}"))
}

/// This app's account of Electron's generic `account`, `None` for another device's.
fn generic_account(service: &str, account: &str, suffix: Option<&str>) -> Option<String> {
    if service != LOCAL_PROVIDER {
        return Some(account.to_owned());
    }
    let electron = match suffix.map(str::trim).filter(|device| !device.is_empty()) {
        Some(device) => format!("{LOCAL_PROVIDER_ACCOUNT}:{device}"),
        None => LOCAL_PROVIDER_ACCOUNT.to_owned(),
    };
    // `ai/local_provider` names its account `device_account("api-key", MEMRY_DEVICE)`.
    (account == electron).then(|| device_account(LOCAL_PROVIDER_ACCOUNT, suffix))
}

pub(super) fn classify(
    service: &str,
    account_name: &str,
    mode: SecretsMode,
    suffix: Option<&str>,
) -> Target {
    if service == ELECTRON_SYNC {
        if mode == SecretsMode::SignInAgain {
            return Target::Skip(SkipReason::SignInAgain);
        }
        return match KEYS
            .into_iter()
            .find(|key| account(*key, suffix) == account_name)
        {
            Some(key) => Target::Sync(key),
            None => Target::Skip(SkipReason::OtherDevice),
        };
    }
    let Some(target) = generic_target(service) else {
        return Target::Skip(SkipReason::UnknownService);
    };
    let Some(target_account) = generic_account(service, account_name, suffix) else {
        return Target::Skip(SkipReason::OtherDevice);
    };
    Target::Generic {
        service: target,
        account: target_account,
    }
}

/// Whether [`super::import_secrets`] needs the value of `(service, account_name)` under `mode`
/// and `device_suffix`. Passing this to [`crate::electron_import::secrets::read_secrets_filtered`]
/// skips [`crate::electron_import::secrets::KeytarSource::read`] (and OS keychain prompts) for
/// items `plan` discards.
pub fn needs_secret(
    service: &str,
    account_name: &str,
    mode: SecretsMode,
    device_suffix: Option<&str>,
) -> bool {
    !matches!(
        classify(service, account_name, mode, device_suffix),
        Target::Skip(_)
    )
}
