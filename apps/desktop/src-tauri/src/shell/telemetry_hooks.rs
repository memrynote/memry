//! Shell-level telemetry helpers: 5-minute entity throttling, per-note save failure/recovery
//! tracking, and product-journey event emitters (`note_updated`, `journal_updated`,
//! `task_updated`, `voice_recording_completed`, `transcription_completed`, `canvas_*`,
//! `agent_chat_*`, `tag_created`, `device_pairing_*`, and failed `search_performed`).

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::Instant;

use memry_desktop::telemetry::Service;
use memry_desktop::telemetry::events::{Metrics, to_safe_token};
use memry_desktop::telemetry::time::now_ms;
use tauri::{AppHandle, Manager, Runtime};

/// 5-minute per-entity throttle window (matching the prior desktop telemetry cadence).
pub const ENTITY_THROTTLE_MS: u64 = 5 * 60 * 1000;
const MAX_THROTTLE_KEYS: usize = 1000;
const MAX_FAILED_SAVES: usize = 500;
const MAX_PAIRING_TIMINGS: usize = 128;

/// Bounded per-key throttle for high-frequency edit events (`note_updated:<id>`,
/// `journal_updated:<date>`). Identifiers stay in memory only and never leave the device.
#[derive(Default)]
pub struct Throttler {
    keys: HashMap<String, (u64, u64)>,
    next_insert: u64,
}

impl Throttler {
    pub fn should_emit(&mut self, key: &str, now: u64, window_ms: u64) -> bool {
        if let Some((last_ms, _)) = self.keys.get_mut(key) {
            if now.saturating_sub(*last_ms) < window_ms {
                return false;
            }
            *last_ms = now;
            return true;
        }
        self.keys.insert(key.to_owned(), (now, self.next_insert));
        self.next_insert += 1;
        if self.keys.len() > MAX_THROTTLE_KEYS {
            self.keys
                .retain(|_, (last_ms, _)| now.saturating_sub(*last_ms) < window_ms);
            while self.keys.len() > MAX_THROTTLE_KEYS {
                let Some(oldest) = self
                    .keys
                    .iter()
                    .min_by_key(|(_, (_, order))| *order)
                    .map(|(k, _)| k.clone())
                else {
                    break;
                };
                self.keys.remove(&oldest);
            }
        }
        true
    }
}

/// Tracks notes with an unresolved save failure so the next successful save emits
/// `note_save_recovered` (`recovery_state = "recovered_after_retry"`).
#[derive(Default)]
pub struct SaveHealthTracker {
    failing: HashMap<(String, String), u32>,
}

impl SaveHealthTracker {
    pub fn mark_failed(&mut self, note_id: &str, stage: &str) -> u32 {
        if self.failing.len() >= MAX_FAILED_SAVES {
            self.failing.clear();
        }
        *self
            .failing
            .entry((note_id.to_owned(), stage.to_owned()))
            .or_insert_with(Service::next_save_episode)
    }

    /// Only the matching local write can close an episode.
    pub fn mark_succeeded(&mut self, note_id: &str, stage: &str) -> Option<u32> {
        self.failing.remove(&(note_id.to_owned(), stage.to_owned()))
    }
}

static ENTITY_THROTTLE: LazyLock<Mutex<Throttler>> = LazyLock::new(Mutex::default);
static SAVE_HEALTH: LazyLock<Mutex<SaveHealthTracker>> = LazyLock::new(Mutex::default);
static PAIRING_TIMINGS: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Mutex::default);

fn telemetry<R: Runtime>(app: &AppHandle<R>) -> Option<Arc<Service>> {
    app.try_state::<Arc<Service>>()
        .map(|state| state.inner().clone())
}

pub fn elapsed_ms(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1000.0
}

pub fn should_emit_entity(key: &str) -> bool {
    ENTITY_THROTTLE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .should_emit(key, now_ms(), ENTITY_THROTTLE_MS)
}

pub fn track_note_opened<R: Runtime>(app: &AppHandle<R>, duration_ms: f64) {
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event("note_opened", "notes", "opened");
    event.object_type = Some("note".to_owned());
    event.result = Some("success".to_owned());
    event.metrics = Some(Metrics {
        duration_ms: Some(duration_ms),
        ..Metrics::default()
    });
    service.track_main_event(event);
}

pub fn track_note_updated<R: Runtime>(
    app: &AppHandle<R>,
    note_id: &str,
    action: &str,
    source: Option<&str>,
    duration_ms: f64,
    throttled: bool,
) {
    if throttled && !should_emit_entity(&format!("note_updated:{note_id}")) {
        return;
    }
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event("note_updated", "notes", action);
    event.object_type = Some("note".to_owned());
    event.source = source.map(str::to_owned);
    event.result = Some("success".to_owned());
    event.metrics = Some(Metrics {
        duration_ms: Some(duration_ms),
        ..Metrics::default()
    });
    service.track_main_event(event);
}

pub fn note_ipc_updated<R: Runtime>(app: &AppHandle<R>, id: &str, started: Instant) {
    let ms = elapsed_ms(started);
    record_note_save_succeeded(app, "notes", id, "ipc_update", ms);
    track_note_updated(app, id, "updated", Some("ipc_update"), ms, true);
}

pub fn note_ipc_failed<R: Runtime>(app: &AppHandle<R>, id: &str, code: &str) {
    record_note_save_failed(app, "notes", id, "ipc_update", "pending_local", code);
}

pub fn note_action_since<R: Runtime>(app: &AppHandle<R>, id: &str, action: &str, started: Instant) {
    track_note_updated(app, id, action, None, elapsed_ms(started), false);
}

pub fn record_note_save_failed<R: Runtime>(
    app: &AppHandle<R>,
    surface: &str,
    note_id: &str,
    stage: &str,
    recovery_state: &str,
    error_code: &str,
) {
    let Some(service) = telemetry(app).filter(|s| s.enabled()) else {
        return;
    };
    let episode = SAVE_HEALTH
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .mark_failed(note_id, stage);
    emit_note_save_failed(
        &service,
        surface,
        stage,
        recovery_state,
        error_code,
        episode,
    );
}

pub fn emit_note_save_failed(
    service: &Service,
    surface: &str,
    stage: &str,
    recovery_state: &str,
    error_code: &str,
    episode: u32,
) {
    let mut event = Service::event("note_save_failed", surface, "save_failed");
    event.metrics = Some(Metrics {
        value: Some(episode.into()),
        ..Metrics::default()
    });
    event.object_type = Some(if surface == "journal" {
        "journal".to_owned()
    } else {
        "note".to_owned()
    });
    event.source = Some(to_safe_token(stage, "ipc_update"));
    event.result = Some("failed".to_owned());
    event.error_code = Some(to_safe_token(error_code, "save_failed"));
    event.dimensions = Some(BTreeMap::from([
        ("save_stage".to_owned(), stage.to_owned()),
        ("recovery_state".to_owned(), recovery_state.to_owned()),
    ]));
    service.track_main_event(event);
}

pub fn record_note_save_succeeded<R: Runtime>(
    app: &AppHandle<R>,
    surface: &str,
    note_id: &str,
    stage: &str,
    duration_ms: f64,
) {
    let recovered = SAVE_HEALTH
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .mark_succeeded(note_id, stage);
    let Some(service) = telemetry(app) else {
        return;
    };
    if let Some(episode) = recovered {
        emit_note_save_recovered(&service, surface, stage, duration_ms, episode);
    } else {
        let mut event = Service::event("note_save_outcome", surface, "persisted");
        event.source = Some(stage.into());
        event.result = Some("success".into());
        event.dimensions = Some(BTreeMap::from([("save_stage".into(), stage.into())]));
        event.metrics = Some(Metrics {
            duration_ms: Some(duration_ms),
            ..Metrics::default()
        });
        service.track_main_event(event);
    }
}

pub fn emit_note_save_recovered(
    service: &Service,
    surface: &str,
    stage: &str,
    duration_ms: f64,
    episode: u32,
) {
    let mut event = Service::event("note_save_recovered", surface, "save_recovered");
    event.object_type = Some(if surface == "journal" {
        "journal".to_owned()
    } else {
        "note".to_owned()
    });
    event.source = Some(to_safe_token(stage, "ipc_update"));
    event.result = Some("success".to_owned());
    event.dimensions = Some(BTreeMap::from([
        ("save_stage".to_owned(), stage.to_owned()),
        (
            "recovery_state".to_owned(),
            "recovered_after_retry".to_owned(),
        ),
    ]));
    event.metrics = Some(Metrics {
        value: Some(episode.into()),
        duration_ms: Some(duration_ms),
        ..Metrics::default()
    });
    service.track_main_event(event);
}

pub fn track_journal_updated<R: Runtime>(app: &AppHandle<R>, date: &str, duration_ms: f64) {
    if !should_emit_entity(&format!("journal_updated:{date}")) {
        return;
    }
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event("journal_updated", "journal", "updated");
    event.object_type = Some("journal".to_owned());
    event.result = Some("success".to_owned());
    event.metrics = Some(Metrics {
        duration_ms: Some(duration_ms),
        ..Metrics::default()
    });
    service.track_main_event(event);
}

pub fn track_task_updated<R: Runtime>(app: &AppHandle<R>) {
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event("task_updated", "tasks", "updated");
    event.object_type = Some("task".to_owned());
    event.result = Some("success".to_owned());
    service.track_main_event(event);
}

pub fn track_voice_recording_completed<R: Runtime>(
    app: &AppHandle<R>,
    duration_ms: Option<f64>,
    byte_count: usize,
) {
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event("voice_recording_completed", "voice", "recorded");
    event.object_type = Some("voice".to_owned());
    event.source = Some("inbox".to_owned());
    event.result = Some("success".to_owned());
    event.metrics = Some(Metrics {
        duration_ms,
        byte_count: Some(byte_count as f64),
        ..Metrics::default()
    });
    service.track_main_event(event);
}

pub fn track_transcription_completed<R: Runtime>(
    app: &AppHandle<R>,
    source: &str,
    duration_ms: Option<f64>,
    error_code: Option<&str>,
) {
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event("transcription_completed", "voice", "transcribed");
    event.object_type = Some("voice".to_owned());
    event.source = Some(to_safe_token(source, "voice"));
    event.result = Some(if error_code.is_some() {
        "failed".to_owned()
    } else {
        "success".to_owned()
    });
    event.error_code = error_code.map(|code| to_safe_token(code, "transcription_failed"));
    if let Some(ms) = duration_ms {
        event.metrics = Some(Metrics {
            duration_ms: Some(ms),
            ..Metrics::default()
        });
    }
    service.track_main_event(event);
}

pub fn track_canvas_lifecycle<R: Runtime>(app: &AppHandle<R>, name: &str, action: &str) {
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event(name, "canvas", action);
    event.object_type = Some("canvas".to_owned());
    event.result = Some("success".to_owned());
    service.track_main_event(event);
}

pub fn track_agent_chat<R: Runtime>(app: &AppHandle<R>, name: &str, action: &str, backend: &str) {
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event(name, "ai", action);
    event.object_type = Some("conversation".to_owned());
    event.source = Some(to_safe_token(backend, "agent"));
    event.result = Some("success".to_owned());
    service.track_main_event(event);
}

pub fn track_tag_created<R: Runtime>(app: &AppHandle<R>) {
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event("tag_created", "tags", "created");
    event.object_type = Some("tag".to_owned());
    event.result = Some("success".to_owned());
    service.track_main_event(event);
}

pub fn track_search_failed<R: Runtime>(app: &AppHandle<R>, source: &str, error_code: &str) {
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event("search_performed", "search", "queried");
    event.source = Some(to_safe_token(source, "global"));
    event.result = Some("failed".to_owned());
    event.error_code = Some(to_safe_token(error_code, "search_failed"));
    service.track_main_event(event);
}

pub fn track_pairing_started<R: Runtime>(app: &AppHandle<R>, session_id: &str, step: &str) {
    {
        let mut map = PAIRING_TIMINGS
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if map.len() >= MAX_PAIRING_TIMINGS {
            map.clear();
        }
        map.insert(session_id.to_owned(), Instant::now());
    }
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event("device_pairing_started", "sync", "started");
    event.object_type = Some("device".to_owned());
    event.dimensions = Some(BTreeMap::from([(
        "pairing_step".to_owned(),
        step.to_owned(),
    )]));
    service.track_main_event(event);
}

pub fn track_pairing_completed<R: Runtime>(app: &AppHandle<R>, session_id: &str, step: &str) {
    let duration_ms = PAIRING_TIMINGS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(session_id)
        .map(elapsed_ms);
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event("device_pairing_completed", "sync", "completed");
    event.object_type = Some("device".to_owned());
    event.result = Some("success".to_owned());
    event.dimensions = Some(BTreeMap::from([(
        "pairing_step".to_owned(),
        step.to_owned(),
    )]));
    if let Some(ms) = duration_ms {
        event.metrics = Some(Metrics {
            duration_ms: Some(ms),
            ..Metrics::default()
        });
    }
    service.track_main_event(event);
}

pub fn track_pairing_failed<R: Runtime>(
    app: &AppHandle<R>,
    session_id: Option<&str>,
    step: &str,
    error_code: &str,
) {
    if let Some(id) = session_id {
        PAIRING_TIMINGS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(id);
    }
    let Some(service) = telemetry(app) else {
        return;
    };
    let mut event = Service::event("device_pairing_failed", "sync", "failed");
    event.object_type = Some("device".to_owned());
    event.result = Some("failed".to_owned());
    event.error_code = Some(to_safe_token(error_code, "pairing_failed"));
    event.dimensions = Some(BTreeMap::from([(
        "pairing_step".to_owned(),
        step.to_owned(),
    )]));
    service.track_main_event(event);
}
