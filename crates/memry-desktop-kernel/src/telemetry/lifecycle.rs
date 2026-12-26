//! The events of the app's own life: start, update, crash, launch phases, heartbeat, and a
//! changed setting (`runtime.ts`, `crash-marker.ts`, `diagnostics.ts`, `settings-handlers.ts`).

use std::collections::BTreeMap;

use super::crash::{CrashKind, CrashReport};
use super::events::Metrics;
use super::service::Service;
use crate::redact::is_safe_dimension_value;

/// Classifies a launch from `telemetry.json`'s `lastRunVersion` before `version_check` updates it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LaunchKind {
    FreshInstall,
    Upgrade,
    Routine,
}

impl LaunchKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::FreshInstall => "fresh_install",
            Self::Upgrade => "upgrade",
            Self::Routine => "routine",
        }
    }
}

/// Determines whether this launch is a fresh install, an upgrade, or a routine relaunch.
pub fn launch_kind(service: &Service, current: &str) -> LaunchKind {
    match service.config().last_run_version() {
        None => LaunchKind::FreshInstall,
        Some(last) if last != current => LaunchKind::Upgrade,
        Some(_) => LaunchKind::Routine,
    }
}

/// `app_started`, once per launch, carrying an explicit `launch_kind` dimension.
pub fn app_started_with_kind(service: &Service, kind: LaunchKind) {
    let mut event = Service::event("app_started", "app", "started");
    event.result = Some("success".to_owned());
    event.dimensions = Some([("launch_kind".to_owned(), kind.as_str().to_owned())].into());
    service.track(event);
}

/// `app_started`, once per launch. Resolves `launch_kind` from `lastRunVersion` vs `app_version`.
pub fn app_started(service: &Service) {
    let kind = launch_kind(service, &service.context().app_version);
    app_started_with_kind(service, kind);
}

/// `app_update_installed` when the version differs from the last launch's, then stores the
/// current version. Only an enabled install reports; the stored version moves either way.
pub fn version_check(service: &Service, current: &str) {
    let last = service.config().last_run_version();
    if service.enabled()
        && let Some(last) = last.as_deref().filter(|last| *last != current)
    {
        let mut event = Service::event("app_update_installed", "updater", "installed");
        event.result = Some("success".to_owned());
        event.dimensions = Some(
            [
                ("from_version".to_owned(), last.to_owned()),
                ("prior_app_version".to_owned(), last.to_owned()),
            ]
            .into(),
        );
        service.track(event);
    }
    if last.as_deref() != Some(current) {
        service.config().set_last_run_version(current);
    }
}

/// `app_crashed` for the previous session's unclean shutdown or confirmed crash dump.
pub fn crashed(service: &Service, report: &CrashReport) {
    let action = if report.crash_kind == CrashKind::ConfirmedDump {
        "confirmed_dump"
    } else {
        "unclean_shutdown"
    };
    let mut event = Service::event("app_crashed", "app", action);
    event.source = Some("main_process".to_owned());
    event.result = Some("failed".to_owned());
    event.error_code = Some(report.error_code.clone());
    event.error = Some(super::events::ErrorDetail {
        message: Some(report.message.clone()),
        ..Default::default()
    });
    event.metrics = report.duration_ms.map(|ms| Metrics {
        duration_ms: Some(ms as f64),
        ..Metrics::default()
    });
    let mut dims = BTreeMap::from([(
        "crash_kind".to_owned(),
        report.crash_kind.as_str().to_owned(),
    )]);
    if let Some(version) = &report.prior_app_version {
        dims.insert("prior_app_version".to_owned(), version.clone());
    }
    event.dimensions = Some(dims);
    service.track(event);
}

/// `app_launch_phase_completed` for one launch-timeline mark.
pub fn launch_phase(service: &Service, phase: &str, elapsed_ms: u64) {
    let mut event = Service::event(
        "app_launch_phase_completed",
        "app",
        &super::events::to_safe_token(phase, "phase"),
    );
    event.source = Some("main_process".to_owned());
    event.result = Some("success".to_owned());
    event.metrics = Some(Metrics {
        duration_ms: Some(elapsed_ms as f64),
        ..Metrics::default()
    });
    service.track(event);
}

pub const HEARTBEAT_SECONDS: u64 = 5 * 60;

pub fn heartbeat(service: &Service) {
    let mut event = Service::event("app_active_heartbeat", "app", "heartbeat");
    event.metrics = Some(Metrics {
        active_seconds: Some(HEARTBEAT_SECONDS as f64),
        ..Metrics::default()
    });
    service.track(event);
}

pub fn backgrounded(service: &Service) {
    service.track(Service::event("app_backgrounded", "app", "backgrounded"));
}

/// `setting_changed` with the setting name only, never a value, and only when the name passes
/// the dimension gate.
pub fn setting_changed(service: &Service, setting: &str) {
    if !is_safe_dimension_value(setting) {
        return;
    }
    let mut event = Service::event("setting_changed", "settings", "changed");
    event.dimensions = Some([("setting".to_owned(), setting.to_owned())].into());
    service.track(event);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telemetry::service::{Context, Sender};

    fn service(dir: &tempfile::TempDir, enabled: bool) -> Service {
        let context = Context {
            install_id: "i".into(),
            session_id: "s".into(),
            app_version: "2.0.0".into(),
            build_channel: "production".into(),
            platform: "linux".into(),
            arch: "x64".into(),
            locale: "en".into(),
            timezone_offset_minutes: 0,
        };
        Service::start(
            dir.path(),
            context,
            Sender::new(
                "http://127.0.0.1:1/x",
                crate::seams::transport::NativeTransport::loopback(),
            ),
            enabled,
        )
    }

    #[test]
    fn an_upgrade_reports_once_with_the_previous_version_and_stores_the_new_one() {
        let dir = tempfile::tempdir().expect("tmp");
        let s = service(&dir, true);
        assert_eq!(launch_kind(&s, "1.0.0"), LaunchKind::FreshInstall);
        version_check(&s, "1.0.0");
        assert!(s.queued().is_empty(), "a first launch is not an update");
        assert_eq!(launch_kind(&s, "2.0.0"), LaunchKind::Upgrade);
        app_started(&s);
        version_check(&s, "2.0.0");
        assert_eq!(launch_kind(&s, "2.0.0"), LaunchKind::Routine);
        let queued = s.queued();
        assert_eq!(queued.len(), 2);
        assert_eq!(queued[0].name, "app_started");
        assert_eq!(
            queued[0].dimensions.as_ref().expect("dim")["launch_kind"],
            "upgrade"
        );
        assert_eq!(queued[1].name, "app_update_installed");
        let dims = queued[1].dimensions.as_ref().expect("dim");
        assert_eq!(dims["from_version"], "1.0.0");
        assert_eq!(dims["prior_app_version"], "1.0.0");
        version_check(&s, "2.0.0");
        assert_eq!(s.queued().len(), 2);
        assert_eq!(s.config().last_run_version().as_deref(), Some("2.0.0"));
    }

    #[test]
    fn app_started_classifies_fresh_install_upgrade_and_routine_launches() {
        let dir = tempfile::tempdir().expect("tmp");
        let s = service(&dir, true);
        app_started(&s);
        s.config().set_last_run_version("1.9.0");
        app_started(&s);
        s.config().set_last_run_version("2.0.0");
        app_started(&s);
        let kinds: Vec<_> = s
            .queued()
            .into_iter()
            .map(|e| e.dimensions.expect("dims")["launch_kind"].clone())
            .collect();
        assert_eq!(kinds, ["fresh_install", "upgrade", "routine"]);
    }

    #[test]
    fn a_disabled_install_reports_nothing_but_still_moves_the_stored_version() {
        let dir = tempfile::tempdir().expect("tmp");
        let s = service(&dir, false);
        s.config().set_last_run_version("1.0.0");
        version_check(&s, "2.0.0");
        app_started(&s);
        assert!(s.queued().is_empty());
        assert_eq!(s.config().last_run_version().as_deref(), Some("2.0.0"));
    }

    #[test]
    fn a_crash_report_becomes_an_app_crashed_event_and_a_setting_name_is_gated() {
        let dir = tempfile::tempdir().expect("tmp");
        let s = service(&dir, true);
        crashed(
            &s,
            &CrashReport {
                error_code: "UNCLEAN_SHUTDOWN".into(),
                message: "m".into(),
                duration_ms: Some(42),
                prior_app_version: Some("1.9.0".into()),
                crash_kind: CrashKind::UncleanShutdown,
            },
        );
        launch_phase(&s, "vault_open_ready", 120);
        setting_changed(&s, "general.theme");
        setting_changed(&s, "has/slash");
        let queued = s.queued();
        assert_eq!(
            queued.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(),
            [
                "app_crashed",
                "app_launch_phase_completed",
                "setting_changed"
            ]
        );
        assert_eq!(queued[0].error_code.as_deref(), Some("UNCLEAN_SHUTDOWN"));
        let crash_dims = queued[0].dimensions.as_ref().expect("crash dims");
        assert_eq!(crash_dims["crash_kind"], "unclean_shutdown");
        assert_eq!(crash_dims["prior_app_version"], "1.9.0");
        assert_eq!(
            queued[0].metrics.as_ref().expect("m").duration_ms,
            Some(42.0)
        );
        assert_eq!(queued[1].action, "vault_open_ready");
    }
}
