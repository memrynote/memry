//! The Electron key material of a first-launch run, and the e2e hook that replaces it:
//! `MEMRY_TEST_ELECTRON_SAFE_STORAGE` (e2e/HOOKS.md).

use memry_desktop::e2e::E2eGate;
use memry_desktop::electron_import::profile::{LEGACY_APP_NAME, MEMRYNOTE_APP_NAME};
use memry_desktop::electron_import::secrets::{
    ChromiumKeySource, FixedKeySource, Guarded, KeytarSource, NoKeytar, OsKeySource, OsKeytar,
};
use memry_desktop::launch_env::LaunchEnv;

/// The Chromium Safe Storage password an e2e run decrypts the profile's `secure-secrets.json`
/// with, in place of the host's key stores. Read only by an e2e build under an open `E2eGate`.
pub(crate) const TEST_SAFE_STORAGE_VAR: &str = "MEMRY_TEST_ELECTRON_SAFE_STORAGE";

/// Where a run's Electron key material comes from. An e2e run of an e2e build never builds the
/// host's readers, so it cannot read, or copy into this app, the secrets of a real Electron
/// install on the machine that runs the suite.
pub(super) enum KeySources {
    /// The host's Keychain, DPAPI or Secret Service, and its legacy keytar items. One `Guarded`
    /// per kind of source for the process, so a stuck prompt never stacks another on a Try
    /// again (`secrets::timeout`).
    Os {
        key_source: Guarded<OsKeySource>,
        keytar: Guarded<OsKeytar>,
    },
    /// An e2e run: the `TEST_SAFE_STORAGE_VAR` password under both app names (none without it)
    /// and no keytar items.
    Test(FixedKeySource),
}

impl KeySources {
    /// `e2e_build` is `cfg!(feature = "e2e")` at the call site: a release build reads the host's
    /// stores whatever the launch environment says.
    pub(super) fn for_launch(launch: &LaunchEnv, e2e_build: bool) -> Self {
        if !e2e_run(launch, e2e_build) {
            return Self::Os {
                key_source: Guarded::new(OsKeySource),
                keytar: Guarded::new(OsKeytar),
            };
        }
        let mut keys = FixedKeySource::default();
        if let Some(password) = test_safe_storage(launch, e2e_build) {
            for name in [MEMRYNOTE_APP_NAME, LEGACY_APP_NAME] {
                keys.passwords
                    .insert(name.to_owned(), password.as_bytes().to_vec());
            }
        }
        Self::Test(keys)
    }

    pub(super) fn key_source(&self) -> &dyn ChromiumKeySource {
        match self {
            Self::Os { key_source, .. } => key_source,
            Self::Test(keys) => keys,
        }
    }

    pub(super) fn keytar(&self) -> &dyn KeytarSource {
        match self {
            Self::Os { keytar, .. } => keytar,
            Self::Test(_) => &NoKeytar,
        }
    }
}

fn e2e_run(launch: &LaunchEnv, e2e_build: bool) -> bool {
    e2e_build && E2eGate::from_env(launch).is_open()
}

pub(super) fn test_safe_storage(launch: &LaunchEnv, e2e_build: bool) -> Option<&str> {
    if !e2e_run(launch, e2e_build) {
        return None;
    }
    launch.get(TEST_SAFE_STORAGE_VAR).filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    use memry_desktop::e2e::E2E_VAR;
    use memry_desktop::electron_import::HostOs;
    use memry_desktop::electron_import::profile::{PROFILE_DIR_VAR, locate_profile};
    use memry_desktop::electron_import::secrets::read_all_secrets;
    use memry_desktop::launch_env::LaunchEnv;
    use serde_json::Value;

    use super::{KeySources, TEST_SAFE_STORAGE_VAR};
    use crate::migration::electron::profile_env;

    /// The Step 37 fixture profile's files the secrets phase reads. Its `secure-secrets.json`
    /// holds macOS `v10` ciphertexts under Chromium's mock keychain password.
    macro_rules! fixture {
        ($file:literal) => {
            include_bytes!(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../crates/memry-desktop/tests/fixtures/electron-profile/",
                $file
            ))
        };
    }

    fn expected() -> Value {
        serde_json::from_slice(fixture!("expected.json")).unwrap()
    }

    fn write_fixture_profile(dir: &Path) {
        fs::create_dir_all(dir).unwrap();
        for (name, bytes) in [
            (
                "secure-secrets.json",
                &fixture!("profile/secure-secrets.json")[..],
            ),
            (
                "app-identity.json",
                &fixture!("profile/app-identity.json")[..],
            ),
            (
                "memry-config.json",
                &fixture!("profile/memry-config.json")[..],
            ),
        ] {
            fs::write(dir.join(name), bytes).unwrap();
        }
    }

    fn launch(vars: &[(&str, &str)]) -> LaunchEnv {
        let mut env = LaunchEnv::default();
        for (key, value) in vars {
            env.set(key, value);
        }
        env
    }

    #[test]
    fn an_e2e_run_never_builds_the_host_key_stores() {
        for vars in [
            vec![(E2E_VAR, "1")],
            vec![(E2E_VAR, "1"), (TEST_SAFE_STORAGE_VAR, "")],
            vec![(E2E_VAR, "1"), (TEST_SAFE_STORAGE_VAR, "pw")],
        ] {
            let keys = KeySources::for_launch(&launch(&vars), true);
            let KeySources::Test(fixed) = &keys else {
                panic!("{vars:?} built the host's key stores");
            };
            assert!(fixed.windows_key.is_none() && !fixed.denied, "{vars:?}");
            assert!(keys.keytar().list().unwrap().is_empty(), "{vars:?}");
        }
        let keys = KeySources::for_launch(
            &launch(&[(E2E_VAR, "1"), (TEST_SAFE_STORAGE_VAR, "pw")]),
            true,
        );
        for name in ["memrynote", "@memry/desktop"] {
            let password = keys.key_source().password(name).unwrap().unwrap();
            assert_eq!(password.as_slice(), b"pw", "{name}");
        }
    }

    #[test]
    fn a_release_build_or_a_closed_gate_reads_the_host_key_stores() {
        let home = tempfile::tempdir().unwrap();
        let profile = home.path().join("profile");
        let profile = profile.to_string_lossy();
        let all = [
            (E2E_VAR, "1"),
            (TEST_SAFE_STORAGE_VAR, "pw"),
            (PROFILE_DIR_VAR, &*profile),
        ];
        // A release build ignores the hook whatever the environment says.
        assert!(matches!(
            KeySources::for_launch(&launch(&all), false),
            KeySources::Os { .. }
        ));
        let env = profile_env(&launch(&all), true, "/checkout/apps/desktop", false).unwrap();
        assert_eq!(env.host, HostOs::current());
        // An e2e build with a closed gate is a normal run.
        let closed = [(TEST_SAFE_STORAGE_VAR, "pw"), (PROFILE_DIR_VAR, &*profile)];
        assert!(matches!(
            KeySources::for_launch(&launch(&closed), true),
            KeySources::Os { .. }
        ));
        let env = profile_env(&launch(&closed), true, "/checkout/apps/desktop", true).unwrap();
        assert_eq!(env.host, HostOs::current());
    }

    #[test]
    fn the_fixture_secrets_decrypt_with_the_test_key_on_every_host() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("profile");
        write_fixture_profile(&dir);
        let expected = expected();
        let password = expected["macosPassword"].as_str().unwrap();
        let launch = launch(&[
            (E2E_VAR, "1"),
            (TEST_SAFE_STORAGE_VAR, password),
            (PROFILE_DIR_VAR, &dir.to_string_lossy()),
        ]);
        let keys = KeySources::for_launch(&launch, true);
        let mut env = profile_env(&launch, true, "/checkout/apps/desktop", true).unwrap();
        assert_eq!(env.host, HostOs::MacOs);
        let profile = locate_profile(&env).unwrap().unwrap();
        let report = read_all_secrets(&profile, keys.key_source(), keys.keytar()).unwrap();
        assert!(report.unreadable.is_empty(), "{:?}", report.unreadable);
        let mut seen = 0;
        for (service, accounts) in expected["plaintexts"].as_object().unwrap() {
            for (account, value) in accounts.as_object().unwrap() {
                assert_eq!(
                    report.get(service, account),
                    value.as_str(),
                    "{service}/{account}"
                );
                seen += 1;
            }
        }
        assert_eq!(report.entries.len(), seen);

        // The host override carries the decryption: read as a Linux or Windows profile, the same
        // ciphertexts and key read nothing.
        for host in [HostOs::Linux, HostOs::Windows] {
            env.host = host;
            let profile = locate_profile(&env).unwrap().unwrap();
            let report = read_all_secrets(&profile, keys.key_source(), keys.keytar()).unwrap();
            assert!(report.entries.is_empty(), "{host:?}");
        }
    }
}
