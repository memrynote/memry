//! The Electron key material of a first-launch run, and the e2e hook that replaces it:
//! `MEMRY_TEST_ELECTRON_SAFE_STORAGE` (e2e/HOOKS.md). The hook is compiled only into e2e
//! builds: a release build links none of it, so no launch environment selects a test key.

#[cfg(feature = "e2e")]
use memry_desktop::e2e::E2eGate;
#[cfg(feature = "e2e")]
use memry_desktop::electron_import::profile::{LEGACY_APP_NAME, MEMRYNOTE_APP_NAME};
use memry_desktop::electron_import::secrets::{
    ChromiumKeySource, Guarded, KeytarSource, OsKeySource, OsKeytar,
};
#[cfg(feature = "e2e")]
use memry_desktop::electron_import::secrets::{FixedKeySource, NoKeytar};
use memry_desktop::launch_env::LaunchEnv;

/// The Chromium Safe Storage password an e2e run decrypts the profile's `secure-secrets.json`
/// with, in place of the host's key stores. Read only under an open `E2eGate`.
#[cfg(feature = "e2e")]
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
    #[cfg(feature = "e2e")]
    Test(FixedKeySource),
}

impl KeySources {
    /// A build without the `e2e` feature reads the host's stores whatever the launch environment
    /// says.
    pub(super) fn for_launch(launch: &LaunchEnv) -> Self {
        #[cfg(feature = "e2e")]
        if E2eGate::from_env(launch).is_open() {
            let mut keys = FixedKeySource::default();
            if let Some(password) = test_safe_storage(launch) {
                for name in [MEMRYNOTE_APP_NAME, LEGACY_APP_NAME] {
                    keys.passwords
                        .insert(name.to_owned(), password.as_bytes().to_vec());
                }
            }
            return Self::Test(keys);
        }
        #[cfg(not(feature = "e2e"))]
        let _ = launch;
        Self::Os {
            key_source: Guarded::new(OsKeySource),
            keytar: Guarded::new(OsKeytar),
        }
    }

    pub(super) fn key_source(&self) -> &dyn ChromiumKeySource {
        match self {
            Self::Os { key_source, .. } => key_source,
            #[cfg(feature = "e2e")]
            Self::Test(keys) => keys,
        }
    }

    pub(super) fn keytar(&self) -> &dyn KeytarSource {
        match self {
            Self::Os { keytar, .. } => keytar,
            #[cfg(feature = "e2e")]
            Self::Test(_) => &NoKeytar,
        }
    }
}

#[cfg(feature = "e2e")]
pub(super) fn test_safe_storage(launch: &LaunchEnv) -> Option<&str> {
    if !E2eGate::from_env(launch).is_open() {
        return None;
    }
    launch.get(TEST_SAFE_STORAGE_VAR).filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use memry_desktop::e2e::E2E_VAR;
    use memry_desktop::electron_import::HostOs;
    use memry_desktop::electron_import::profile::PROFILE_DIR_VAR;
    use memry_desktop::launch_env::LaunchEnv;

    use super::KeySources;
    use crate::migration::electron::profile_env;

    /// `TEST_SAFE_STORAGE_VAR` spelled out: a build without the `e2e` feature has no such
    /// constant. The e2e-build tests read the fixture key through it, so a rename fails them.
    const HOOK_VAR: &str = "MEMRY_TEST_ELECTRON_SAFE_STORAGE";
    const APP_DIR: &str = "/checkout/apps/desktop";

    fn launch(vars: &[(&str, &str)]) -> LaunchEnv {
        let mut env = LaunchEnv::default();
        for (key, value) in vars {
            env.set(key, value);
        }
        env
    }

    #[cfg(not(feature = "e2e"))]
    #[test]
    fn a_build_without_the_e2e_feature_never_selects_the_test_key() {
        let home = tempfile::tempdir().unwrap();
        let profile = home.path().join("profile");
        let all = launch(&[
            (E2E_VAR, "1"),
            (HOOK_VAR, "pw"),
            (PROFILE_DIR_VAR, &profile.to_string_lossy()),
        ]);
        assert!(matches!(
            KeySources::for_launch(&all),
            KeySources::Os { .. }
        ));
        let env = profile_env(&all, true, APP_DIR).unwrap();
        assert_eq!(env.host, HostOs::current());
    }

    #[test]
    fn a_closed_gate_reads_the_host_key_stores() {
        let home = tempfile::tempdir().unwrap();
        let profile = home.path().join("profile");
        let closed = launch(&[
            (HOOK_VAR, "pw"),
            (PROFILE_DIR_VAR, &profile.to_string_lossy()),
        ]);
        assert!(matches!(
            KeySources::for_launch(&closed),
            KeySources::Os { .. }
        ));
        let env = profile_env(&closed, true, APP_DIR).unwrap();
        assert_eq!(env.host, HostOs::current());
    }

    /// The test-key path itself, compiled only into e2e builds.
    #[cfg(feature = "e2e")]
    mod e2e_build {
        use std::fs;
        use std::path::Path;

        use memry_desktop::electron_import::profile::locate_profile;
        use memry_desktop::electron_import::secrets::read_all_secrets;
        use serde_json::Value;

        use super::{
            APP_DIR, E2E_VAR, HOOK_VAR, HostOs, KeySources, PROFILE_DIR_VAR, launch, profile_env,
        };

        /// The Step 37 fixture profile's files the secrets phase reads. Its
        /// `secure-secrets.json` holds macOS `v10` ciphertexts under Chromium's mock keychain
        /// password.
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

        #[test]
        fn an_e2e_run_never_builds_the_host_key_stores() {
            for vars in [
                vec![(E2E_VAR, "1")],
                vec![(E2E_VAR, "1"), (HOOK_VAR, "")],
                vec![(E2E_VAR, "1"), (HOOK_VAR, "pw")],
            ] {
                let keys = KeySources::for_launch(&launch(&vars));
                let KeySources::Test(fixed) = &keys else {
                    panic!("{vars:?} built the host's key stores");
                };
                assert!(fixed.windows_key.is_none() && !fixed.denied, "{vars:?}");
                assert!(keys.keytar().list().unwrap().is_empty(), "{vars:?}");
            }
            let keys = KeySources::for_launch(&launch(&[(E2E_VAR, "1"), (HOOK_VAR, "pw")]));
            for name in ["memrynote", "@memry/desktop"] {
                let password = keys.key_source().password(name).unwrap().unwrap();
                assert_eq!(password.as_slice(), b"pw", "{name}");
            }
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
                (HOOK_VAR, password),
                (PROFILE_DIR_VAR, &dir.to_string_lossy()),
            ]);
            let keys = KeySources::for_launch(&launch);
            let mut env = profile_env(&launch, true, APP_DIR).unwrap();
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

            // The host override carries the decryption: read as a Linux or Windows profile, the
            // same ciphertexts and key read nothing.
            for host in [HostOs::Linux, HostOs::Windows] {
                env.host = host;
                let profile = locate_profile(&env).unwrap().unwrap();
                let report = read_all_secrets(&profile, keys.key_source(), keys.keytar()).unwrap();
                assert!(report.entries.is_empty(), "{host:?}");
            }
        }
    }
}
