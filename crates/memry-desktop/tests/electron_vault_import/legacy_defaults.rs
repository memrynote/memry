use std::fs;
use std::sync::Arc;

use memry_core::domain::settings;
use memry_desktop::registry::AppConfig;
use memry_desktop::session::OpenVault;
use memry_desktop::settings::SettingsService;
use memry_desktop::vault::config;
use serde_json::json;

use super::{Opened, import_and_open, seed};

const TAB: &str = "general.openPagesInNewTab";
const CANVAS: &str = "features.spatialCanvas";
const FLIPPED: &str = "general.openPagesInNewTabDefaultFlipped";
const PROMOTED: &str = "features.spatialCanvasPromoted";

fn settings_service(o: &Opened) -> SettingsService {
    SettingsService::new(
        o.store.clone(),
        Arc::new(AppConfig::load(o.e._dir.path().join("settings.json"))),
    )
}

#[test]
fn electron_defaults_run_before_seeding_and_only_once() {
    for (markers, tab, canvas) in [
        (&[][..], false, true),
        (&[FLIPPED, PROMOTED][..], true, false),
        (&[PROMOTED][..], false, false),
        (&[FLIPPED][..], true, true),
    ] {
        let o = import_and_open(&[], |conn, path| {
            std::fs::write(
                config::config_path(path),
                r#"{"preferences":{"openPagesInNewTab":true,"future":42}}"#,
            )
            .unwrap();
            seed(conn, "general", r#"{"openPagesInNewTab":true}"#);
            seed(conn, "features", r#"{"spatialCanvas":false,"graph":false}"#);
            for key in markers {
                seed(conn, key, "1");
            }
        });
        let service = settings_service(&o);
        let vault = o.e.session.current().unwrap();
        let db = vault.vault.db_handle();
        let clock = |path: &str| {
            db.read_blocking(|conn| settings::field_clock(conn, path))
                .unwrap()
        };
        let read = |path: &str| service.get_path(&vault, path).unwrap().unwrap();
        service.on_open(&vault).unwrap();
        assert_eq!(
            (read(TAB), read(CANVAS)),
            (json!(tab), json!(canvas)),
            "{markers:?}"
        );
        assert_eq!(read("features.graph"), false);
        let config = config::read_map(&vault.path).unwrap();
        assert_eq!(config["preferences"]["openPagesInNewTab"], tab);
        assert_eq!(config["preferences"]["future"], 42);
        // Only the ordinary seed of a marked non-default may create a clock.
        assert_eq!(
            (clock(TAB).is_some(), clock(CANVAS).is_some()),
            (tab, !canvas)
        );
        for key in [FLIPPED, PROMOTED] {
            assert_eq!(
                service
                    .get_local_text(Some(&vault), key)
                    .unwrap()
                    .as_deref(),
                Some("1")
            );
        }
        service.write_path(Some(&vault), TAB, json!(true)).unwrap();
        service
            .write_path(Some(&vault), CANVAS, json!(false))
            .unwrap();
        let chosen = (clock(TAB), clock(CANVAS));
        service.on_open(&vault).unwrap();
        assert_eq!((read(TAB), read(CANVAS)), (json!(true), json!(false)));
        assert_eq!((clock(TAB), clock(CANVAS)), chosen);
    }
}

#[test]
fn failed_tab_flip_retries_after_restart_without_seeding_or_undoing_canvas() {
    const OLD: &str = r#"{"preferences":{"openPagesInNewTab":true,"fontSizePx":20,"future":42}}"#;
    for unreadable in [false, true] {
        let o = import_and_open(&[], |conn, _| {
            seed(conn, "features", r#"{"spatialCanvas":false}"#);
        });
        let file = config::config_path(&o.e.vault);
        let original = if unreadable { "{" } else { OLD };
        fs::write(&file, original).unwrap();
        let lock = (!unreadable).then(|| {
            let held = fs::File::options()
                .create(true)
                .truncate(false)
                .write(true)
                .open(file.with_extension("json.lock"))
                .unwrap();
            held.lock().unwrap();
            held
        });
        let service = settings_service(&o);
        let check = |vault: &OpenVault, done: bool| {
            service.on_open(vault).unwrap();
            if !unreadable || done {
                assert_eq!(
                    service.get_path(vault, "general.fontSizePx").unwrap(),
                    Some(json!(20))
                );
            }
            assert_eq!(
                service
                    .get_local_text(Some(vault), PROMOTED)
                    .unwrap()
                    .as_deref(),
                Some("1")
            );
            assert_eq!(service.get_path(vault, CANVAS).unwrap(), Some(json!(true)));
            assert_eq!(
                service
                    .get_local_text(Some(vault), FLIPPED)
                    .unwrap()
                    .as_deref(),
                done.then_some("1")
            );
            vault
                .vault
                .db_handle()
                .read_blocking(|conn| {
                    for path in [TAB, CANVAS] {
                        assert_eq!(settings::field_clock(conn, path)?, None);
                        assert_eq!(settings::read(conn, path)?, None);
                    }
                    Ok(())
                })
                .unwrap();
        };
        check(&o.e.session.current().unwrap(), false);
        assert_eq!(fs::read_to_string(&file).unwrap(), original);
        drop(lock);
        if unreadable {
            fs::write(&file, OLD).unwrap();
        }
        let mut restarted = o.e.restart(|_| None);
        restarted.open();
        check(&restarted.session.current().unwrap(), true);
        assert_eq!(
            config::read_map(&restarted.vault).unwrap()["preferences"],
            json!({"openPagesInNewTab": false, "fontSizePx": 20, "future": 42})
        );
    }
}

#[test]
fn malformed_features_warn_once_without_logging_or_discarding_the_blob() {
    const BAD: &str = r#"{"spatialCanvas":false,"private-canary":"#;
    let o = import_and_open(&[], |conn, _| seed(conn, "features", BAD));
    let service = settings_service(&o);
    let vault = o.e.session.current().unwrap();
    let log = o.e._dir.path().join("warnings.log");
    let subscriber = tracing_subscriber::fmt()
        .with_writer(fs::File::create(&log).unwrap())
        .with_max_level(tracing::Level::WARN)
        .with_ansi(false)
        .finish();
    tracing::subscriber::with_default(subscriber, || {
        for _ in 0..2 {
            service.on_open(&vault).unwrap();
            let features = service.read_group(Some(&vault), "features").unwrap();
            assert_eq!(features.value["spatialCanvas"], true);
            assert!(!features.corrupt_reset);
            assert_eq!(
                service
                    .get_local_text(Some(&vault), PROMOTED)
                    .unwrap()
                    .as_deref(),
                Some("1")
            );
            vault
                .vault
                .db_handle()
                .read_blocking(|conn| {
                    let raw: String = conn
                        .query_row(
                            "SELECT value FROM local_settings WHERE key='features'",
                            [],
                            |row| row.get(0),
                        )
                        .unwrap();
                    assert!(raw == BAD);
                    assert_eq!(settings::field_clock(conn, CANVAS)?, None);
                    Ok(())
                })
                .unwrap();
        }
    });
    let warnings = fs::read_to_string(log).unwrap();
    assert_eq!(warnings.matches("unreadable Electron features").count(), 1);
    assert!(!warnings.contains("private-canary"));
}

#[test]
fn peer_choices_and_clocked_removals_beat_stale_electron_defaults() {
    // A stored default without a clock is still a value, not an invitation to seed.
    for (tab, clocked) in [(Some(true), true), (None, true), (Some(false), false)] {
        let o = import_and_open(&[], |conn, path| {
            std::fs::write(
                config::config_path(path),
                r#"{"preferences":{"openPagesInNewTab":true}}"#,
            )
            .unwrap();
            seed(conn, "features", r#"{"spatialCanvas":false}"#);
            if let Some(value) = tab {
                seed(
                    conn,
                    "synced_settings",
                    &json!({
                        "general": {"openPagesInNewTab": value},
                        "features": {"spatialCanvas": !value}
                    })
                    .to_string(),
                );
            }
            if clocked {
                seed(
                    conn,
                    "synced_settings_clocks",
                    r#"{"general.openPagesInNewTab":{"peer":7},"features.spatialCanvas":{"peer":8}}"#,
                );
            }
        });
        let service = settings_service(&o);
        let vault = o.e.session.current().unwrap();
        for _ in 0..2 {
            service.on_open(&vault).unwrap();
            for key in [FLIPPED, PROMOTED] {
                assert_eq!(
                    service
                        .get_local_text(Some(&vault), key)
                        .unwrap()
                        .as_deref(),
                    Some("1")
                );
            }
            assert_eq!(
                config::read_map(&vault.path).unwrap()["preferences"]["openPagesInNewTab"],
                true
            );
            vault
                .vault
                .db_handle()
                .read_blocking(|conn| {
                    for (path, value, tick) in [(TAB, tab, 7), (CANVAS, tab.map(|v| !v), 8)] {
                        assert_eq!(
                            settings::read(conn, path)?,
                            value.map(serde_json::Value::Bool)
                        );
                        assert_eq!(
                            json!(settings::field_clock(conn, path)?),
                            if clocked {
                                json!({"peer":tick})
                            } else {
                                json!(null)
                            }
                        );
                    }
                    Ok(())
                })
                .unwrap();
        }
    }
}
