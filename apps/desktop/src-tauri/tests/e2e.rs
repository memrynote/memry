use memry_desktop::e2e::E2eGate;
use memry_desktop::launch_env::LaunchEnv;
use memry_tauri::e2e::{self, commands};
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
use tauri::test::{
    INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
};
use tauri::webview::InvokeRequest;
use tauri::{WebviewUrl, WebviewWindowBuilder};

#[cfg(windows)]
const LOCAL_ORIGIN: &str = "http://tauri.localhost";
#[cfg(not(windows))]
const LOCAL_ORIGIN: &str = "tauri://localhost";

#[tauri::command]
fn e2e_ping() -> String {
    "e2e".to_owned()
}

#[tauri::command]
fn typed_ping() -> String {
    "typed".to_owned()
}

fn gate(value: &str) -> E2eGate {
    let mut env = LaunchEnv::default();
    env.set("MEMRY_E2E", value);
    E2eGate::from_env(&env)
}

fn webview(gate: E2eGate) -> tauri::WebviewWindow<MockRuntime> {
    let app = mock_builder()
        .invoke_handler(e2e::dispatcher(
            gate,
            tauri::generate_handler![e2e_ping],
            tauri::generate_handler![typed_ping],
        ))
        .build(mock_context(noop_assets()))
        .expect("mock app");
    let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
        .build()
        .expect("window");
    std::mem::forget(app);
    window
}

fn call(
    webview: &tauri::WebviewWindow<MockRuntime>,
    cmd: &str,
) -> Result<InvokeResponseBody, serde_json::Value> {
    get_ipc_response(
        webview,
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: LOCAL_ORIGIN.parse().expect("url"),
            body: InvokeBody::Json(serde_json::json!({})),
            headers: tauri::http::HeaderMap::new(),
            invoke_key: INVOKE_KEY.to_string(),
        },
    )
}

fn json(response: InvokeResponseBody) -> String {
    let InvokeResponseBody::Json(json) = response else {
        panic!("expected a JSON response");
    };
    json
}

#[test]
fn closed_gate_rejects_every_e2e_command_with_e2e_disabled() {
    let window = webview(gate("0"));

    let error = call(&window, "e2e_ping").expect_err("gate is closed");

    assert_eq!(error["code"], "e2e_disabled");
    assert_eq!(error["kind"], "invalid");
}

#[test]
fn closed_gate_still_routes_other_commands() {
    let window = webview(gate(""));

    assert_eq!(json(call(&window, "typed_ping").unwrap()), "\"typed\"");
}

#[test]
fn open_gate_routes_by_prefix() {
    let window = webview(gate("1"));

    assert_eq!(json(call(&window, "e2e_ping").unwrap()), "\"e2e\"");
    assert_eq!(json(call(&window, "typed_ping").unwrap()), "\"typed\"");
}

#[test]
fn e2e_commands_use_prefix() {
    assert!(!commands::NAMES.is_empty());
    for name in commands::NAMES {
        assert!(
            name.starts_with(e2e::PREFIX),
            "{name} would be routed to the specta handler; name it e2e_<verb>_<noun>"
        );
    }
    let mut sorted = commands::NAMES.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(
        sorted.len(),
        commands::NAMES.len(),
        "duplicate command name"
    );
}

#[test]
fn the_controller_registers_every_command_it_names() {
    // `handler()` is built from the same tokens as `NAMES`; building it must not panic.
    let _handler = commands::handler();
}

mod perf_echo {
    use memry_tauri::e2e;
    use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
    use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets};
    use tauri::webview::InvokeRequest;
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    use super::{LOCAL_ORIGIN, gate};

    /// What `ui-probe.js` sends: 64 bytes.
    const PAYLOAD: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn echo(gate_value: &str) -> Result<InvokeResponseBody, serde_json::Value> {
        let app = mock_builder()
            .invoke_handler(e2e::dispatcher(
                gate(gate_value),
                tauri::generate_handler![memry_tauri::e2e::perf::e2e_perf_echo],
                |_invoke| false,
            ))
            .build(mock_context(noop_assets()))
            .expect("mock app");
        let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
            .build()
            .expect("window");
        let response = get_ipc_response(
            &window,
            InvokeRequest {
                cmd: "e2e_perf_echo".into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: LOCAL_ORIGIN.parse().expect("url"),
                body: InvokeBody::Json(serde_json::json!({ "payload": PAYLOAD })),
                headers: tauri::http::HeaderMap::new(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        );
        std::mem::forget(app);
        response
    }

    #[test]
    fn the_echo_answers_its_64_byte_argument() {
        assert_eq!(PAYLOAD.len(), 64);
        let InvokeResponseBody::Json(json) = echo("1").expect("open gate") else {
            panic!("expected a JSON response");
        };
        assert_eq!(json, format!("\"{PAYLOAD}\""));
    }

    #[test]
    fn the_echo_is_refused_with_a_closed_gate() {
        let error = echo("0").expect_err("closed gate");
        assert_eq!(error["code"], "e2e_disabled");
    }

    #[test]
    fn the_echo_is_a_registered_e2e_command() {
        assert!(e2e::commands::NAMES.contains(&"e2e_perf_echo"));
    }
}

mod sticky_open_times {
    use std::time::{Duration, Instant};

    use memry_tauri::e2e::sticky::{OpenTimes, StickyWindowState, e2e_sticky_window_state};
    use tauri::Manager;
    use tauri::test::{mock_builder, mock_context, noop_assets};

    fn at(base: Instant, ms: u64) -> Instant {
        base + Duration::from_millis(ms)
    }

    fn state(requested: Option<f64>, shown: Option<f64>) -> StickyWindowState {
        StickyWindowState {
            requested_ms: requested,
            shown_ms: shown,
        }
    }

    #[test]
    fn the_first_show_after_a_request_is_the_open() {
        let base = Instant::now();
        let times = OpenTimes::new(base);
        times.requested(at(base, 10));
        times.shown(at(base, 50));
        times.shown(at(base, 90));

        assert_eq!(times.state(), state(Some(10.0), Some(50.0)));
    }

    #[test]
    fn a_show_without_a_request_is_not_an_open() {
        let base = Instant::now();
        let times = OpenTimes::new(base);
        times.shown(at(base, 5));

        assert_eq!(times.state(), state(None, None));
    }

    #[test]
    fn a_new_request_starts_a_new_measurement() {
        let base = Instant::now();
        let times = OpenTimes::new(base);
        times.requested(at(base, 10));
        times.shown(at(base, 20));
        times.requested(at(base, 30));
        assert_eq!(times.state(), state(Some(30.0), None));

        times.shown(at(base, 45));
        assert_eq!(times.state(), state(Some(30.0), Some(45.0)));
    }

    #[test]
    fn the_hook_answers_only_with_an_open_gate() {
        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("mock app");

        // A closed gate manages no `OpenTimes` (`e2e::manage_dialog_queue`).
        let refused = e2e_sticky_window_state(app.handle().clone()).expect_err("closed gate");
        assert_eq!(refused.code, "e2e_disabled");

        app.manage(OpenTimes::new(Instant::now()));
        let answered = e2e_sticky_window_state(app.handle().clone()).expect("open gate");
        assert_eq!(answered, state(None, None));
    }
}
