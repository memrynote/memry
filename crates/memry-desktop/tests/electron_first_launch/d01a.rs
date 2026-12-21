//! D01a: discover siblings under appData, then import from that same parent, never a pinned leaf.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use memry_desktop::electron_import::orchestrator::MigrationEventName::{Completed, Started};
use memry_desktop::electron_import::profile::locate_profile;
use memry_desktop::electron_import::report::VerificationReport;
use memry_desktop::electron_import::secrets::FixedKeySource;
use memry_desktop::electron_import::{HostOs, ProfileEnv};
use serde_json::{Value, json};

use super::{
    AppConfig, DEADLINE, DeviceIdentityStore, FirstLaunch, FirstLaunchInput, ImportContext,
    KeyringStore, Marker, Mock, NoKeytar, ProgressRecorder, REPORT_FILE, SecretsMode, Telemetry,
    Volume, run_first_launch,
};

#[derive(Clone, Copy)]
struct Leaf {
    dir: &'static str,
    key: &'static str,
    locale: &'static str,
}

const NEW: Leaf = Leaf {
    dir: "memrynote",
    key: "d01aNew",
    locale: "fr",
};
const LEGACY: Leaf = Leaf {
    dir: "@memry/desktop",
    key: "d01aLegacy",
    locale: "tr",
};
const CHROMIUM: Leaf = Leaf {
    dir: "Chromium",
    key: "d01aChromium",
    locale: "de",
};
const OLDER: Option<u64> = Some(1_700_000_000);
const NEWER: Option<u64> = Some(1_700_086_400);
const CONFIG: &str = "memry-config.json";

#[test]
fn both_real() {
    check(&[(NEW, OLDER), (LEGACY, NEWER)], Some(NEW), &[LEGACY]);
}

#[test]
fn chromium_newer() {
    check(&[(NEW, OLDER), (CHROMIUM, NEWER)], Some(CHROMIUM), &[NEW]);
}

#[test]
fn memrynote_newer() {
    check(&[(NEW, NEWER), (CHROMIUM, OLDER)], Some(NEW), &[CHROMIUM]);
}

#[test]
fn three_way() {
    check(
        &[(NEW, OLDER), (LEGACY, OLDER), (CHROMIUM, NEWER)],
        Some(CHROMIUM),
        &[NEW, LEGACY],
    );
}

#[test]
fn three_way_equal_timestamp() {
    check(
        &[(NEW, OLDER), (LEGACY, OLDER), (CHROMIUM, OLDER)],
        Some(NEW),
        &[LEGACY, CHROMIUM],
    );
}

#[test]
fn legacy_only() {
    check(&[(LEGACY, OLDER)], Some(LEGACY), &[]);
}

#[test]
fn empty() {
    check(&[(NEW, None), (LEGACY, None), (CHROMIUM, None)], None, &[]);
}

#[test]
fn no_profile() {
    check(&[], None, &[]);
}

fn snapshot(root: &Path) -> BTreeMap<PathBuf, (SystemTime, Option<Vec<u8>>)> {
    let mut tree = BTreeMap::new();
    for entry in fs::read_dir(root).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        // Query MFT metadata directly; Windows FindNextFile caches stale child dir mtimes.
        let meta = fs::metadata(&path).unwrap();
        let bytes = if meta.is_dir() {
            tree.extend(snapshot(&path));
            None
        } else {
            assert!(meta.is_file());
            Some(fs::read(&path).unwrap())
        };
        tree.insert(path, (meta.modified().unwrap(), bytes));
    }
    tree
}

fn seed(parent: &Path, inputs: &[(Leaf, Option<u64>)]) {
    for &(leaf, modified) in inputs {
        let dir = parent.join(leaf.dir);
        fs::create_dir_all(&dir).unwrap();
        if let Some(seconds) = modified {
            let config = json!({
                (leaf.key): leaf.dir, "locale": leaf.locale, "vaults": [],
                "updater": {"autoCheck": false, "autoDownload": false}
            });
            let path = dir.join(CONFIG);
            fs::write(&path, config.to_string()).unwrap();
            let time = UNIX_EPOCH + Duration::from_secs(seconds);
            fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(time)
                .unwrap();
            assert_eq!(fs::metadata(path).unwrap().modified().unwrap(), time);
        }
    }
}

fn check(inputs: &[(Leaf, Option<u64>)], expected: Option<Leaf>, alternatives: &[Leaf]) {
    let source = tempfile::tempdir().unwrap();
    let parent = source.path();
    seed(parent, inputs);
    let before = snapshot(parent);
    let env = ProfileEnv {
        app_data: parent.to_owned(),
        override_dir: None,
        host: HostOs::MacOs,
    };
    let found = locate_profile(&env).unwrap();
    assert_eq!(
        found.as_ref().map(|p| &p.dir),
        expected.map(|leaf| parent.join(leaf.dir)).as_ref()
    );
    if let Some(profile) = found {
        let mut actual = profile.other_candidates;
        let mut wanted: Vec<_> = alternatives
            .iter()
            .map(|leaf| parent.join(leaf.dir))
            .collect();
        actual.sort();
        wanted.sort();
        assert_eq!(actual, wanted);
    }

    let destination = tempfile::tempdir().unwrap();
    let data = destination.path();
    let keyring = Arc::new(KeyringStore::with_factory(
        Mock(keyring_core::mock::Store::new().unwrap()),
        None,
        DEADLINE,
    ));
    let telemetry = Telemetry::default();
    let result = run_first_launch(
        &ImportContext {
            env,
            tauri_data_dir: data.to_owned(),
            progress: &ProgressRecorder::default(),
            telemetry: &telemetry,
            crash_after: None,
            now_ms: || 1_800_000_000_000,
            volume_of: |_| {
                Ok(Volume {
                    id: None,
                    available: u64::MAX,
                })
            },
            keychain: None,
        },
        &FirstLaunchInput {
            app_config: &AppConfig::load(data.join(CONFIG)),
            keyring: &keyring,
            identity: &DeviceIdentityStore::with_probe(&keyring, data, || false),
            key_source: &FixedKeySource::default(),
            keytar: &NoKeytar,
            secrets_mode: SecretsMode::Full,
        },
    );
    assert_eq!(snapshot(parent), before, "Electron sources changed");
    let events = telemetry.0.lock().unwrap();
    let Some(winner) = expected else {
        assert!(matches!(result.unwrap(), FirstLaunch::NoProfile));
        assert!(events.is_empty());
        assert!(Marker::read(data).unwrap().is_none());
        assert!(!data.join(REPORT_FILE).try_exists().unwrap());
        assert!(!data.join(CONFIG).try_exists().unwrap());
        return;
    };
    let FirstLaunch::Migrated(report) = result.unwrap() else {
        panic!("expected migration of {}", winner.dir);
    };
    assert_eq!(
        events.iter().map(|event| event.name).collect::<Vec<_>>(),
        [Started, Completed]
    );
    let marker = Marker::read(data).unwrap().unwrap();
    assert_eq!(
        PathBuf::from(&marker.electron_profile),
        parent.join(winner.dir)
    );
    assert!(marker.vaults.is_empty());
    let saved = VerificationReport::parse(&fs::read(data.join(REPORT_FILE)).unwrap()).unwrap();
    assert_eq!(saved, *report);
    assert!(saved.failure.is_none());
    assert!(saved.secrets.is_some());
    assert!(saved.vaults.is_empty());
    let carried = saved.app_state.unwrap().config.unwrap().carried_keys;
    let config: Value = serde_json::from_slice(&fs::read(data.join(CONFIG)).unwrap()).unwrap();
    assert_eq!(config["locale"], winner.locale);
    assert_eq!(config[winner.key], winner.dir);
    for leaf in [NEW, LEGACY, CHROMIUM] {
        let selected = leaf.key == winner.key;
        assert_eq!(
            config.get(leaf.key).is_some(),
            selected,
            "{} on disk",
            leaf.key
        );
        assert_eq!(
            carried.iter().any(|key| key == leaf.key),
            selected,
            "{} in report",
            leaf.key
        );
    }
}
