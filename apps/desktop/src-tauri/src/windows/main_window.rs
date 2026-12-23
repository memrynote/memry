use std::sync::Arc;

use memry_desktop::launch_timeline::LaunchPhase;
use memry_desktop::paths::AppPaths;
use memry_desktop::registry::AppConfig;
use memry_desktop::session::Session;
use memry_desktop::shell::bounds::{
    DEFAULT_MAIN_SIZE, PICKER_SIZE, PickerTransition, Rect, ResolvedBounds, picker_transition,
    resolve_startup_bounds,
};
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, LogicalSize, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry,
};

use super::reveal::{self, StartupMode};
use super::scripts::{self, ShellGlobals};
use super::{MAIN_LABEL, bounds_store, chrome, load_failure, nav_input, zoom};
use crate::shell::services::mark_phase;
use crate::shell::{navigation_guard, permissions};
use crate::startup::{self, StartupState};

/// Builds the main window, hidden: `windows::reveal` shows it at the renderer's first paint.
/// The webview profile lives under the instance's data dir, so two instances never share
/// localStorage. Sizes are logical (DIP), as Electron stored them. Chrome per OS belongs to
/// the next stage.
pub fn create_main(
    app: &AppHandle<Wry>,
    state: &StartupState,
) -> tauri::Result<WebviewWindow<Wry>> {
    let resolved = startup_bounds(app, state);
    let origins = navigation_guard::app_origins(app);
    let off_app = navigation_guard::OffApp::default();
    let commit_off_app = off_app.clone();
    let mut builder =
        WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::App("index.html".into()))
            .title("MemryNote")
            .visible(false)
            .inner_size(f64::from(resolved.width), f64::from(resolved.height))
            // Fixes the Windows origin to https://tauri.localhost for good; macOS and Linux
            // keep tauri://localhost.
            .use_https_scheme(true)
            // OS file drops arrive as DOM `File` objects.
            .disable_drag_drop_handler()
            .on_page_load(move |window, payload| {
                navigation_guard::check_commit(
                    &window,
                    payload.event(),
                    payload.url(),
                    &commit_off_app,
                );
                if matches!(payload.event(), PageLoadEvent::Finished) {
                    mark_phase(window.app_handle(), LaunchPhase::WindowDidFinishLoad);
                    #[cfg(windows)]
                    super::win32_caption::raise(window.app_handle());
                }
            })
            .on_navigation(navigation_guard::on_navigation(
                app.clone(),
                off_app.clone(),
            ))
            .on_new_window(navigation_guard::on_new_window(app.clone(), off_app))
            .initialization_script(scripts::app_page_only(&origins, &startup::script(state)))
            .initialization_script(scripts::app_page_only(
                &origins,
                &scripts::init_script(shell_globals(app)),
            ));
    // The Electron app's localStorage, until the page reports it applied (Step 37, #3554).
    if let Some(paths) = app.try_state::<AppPaths>()
        && let Some(script) = crate::migration::local_storage::pending_script(&paths.data_dir)
    {
        builder = builder.initialization_script(scripts::app_page_only(&origins, &script));
    }
    builder = chrome::apply(builder);
    #[cfg(target_os = "macos")]
    {
        builder = builder.on_permission_request(permissions::on_request);
    }
    builder = match resolved.position {
        Some((x, y)) => builder.position(f64::from(x), f64::from(y)),
        None => builder.center(),
    };
    let window = webview_profile(builder, app).build()?;
    #[cfg(target_os = "linux")]
    crate::shell::webview_locale::install(&window);
    navigation_guard::install(app, &window);
    load_failure::install(app, &window);
    zoom::apply_to(&window, state.zoom);
    permissions::install(&window, permissions::dev_origin(app));
    crate::shell::drop_stage::watch_os_drags(&window);
    #[cfg(windows)]
    {
        super::win32_caption::install(app, &window);
        chrome::disable_browser_accelerators(&window);
    }
    nav_input::install(app);
    reveal::arm(
        app,
        StartupMode {
            maximize: resolved.maximize,
            full_screen: resolved.full_screen,
        },
    );
    Ok(window)
}

/// A second app window over the same page and startup state as the main one, for the e2e specs
/// that need two windows of one app (`e2e_create_secondary_window`). `label` is a
/// [`super::registry::WindowKind::TestSecondary`] label.
#[cfg(feature = "e2e")]
pub fn create_test_secondary(
    app: &AppHandle<Wry>,
    label: &str,
) -> tauri::Result<WebviewWindow<Wry>> {
    let state = crate::shell::services::startup_state(app);
    let origins = navigation_guard::app_origins(app);
    let off_app = navigation_guard::OffApp::default();
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("MemryNote")
        .inner_size(1200.0, 900.0)
        .position(40.0, 40.0)
        .use_https_scheme(true)
        .disable_drag_drop_handler()
        .on_navigation(navigation_guard::on_navigation(
            app.clone(),
            off_app.clone(),
        ))
        .on_new_window(navigation_guard::on_new_window(app.clone(), off_app))
        .initialization_script(scripts::app_page_only(&origins, &startup::script(&state)))
        .initialization_script(scripts::app_page_only(
            &origins,
            &scripts::init_script(shell_globals(app)),
        ));
    let window = webview_profile(builder, app).build()?;
    navigation_guard::install(app, &window);
    Ok(window)
}

fn shell_globals(app: &AppHandle<Wry>) -> ShellGlobals {
    let (loopback_origin, loopback_token) =
        crate::shell::loopback::address(app).unwrap_or_default();
    ShellGlobals {
        maximizable: true,
        loopback_origin,
        loopback_token,
    }
}

/// The picker keeps its compact size and never restores geometry; the app window restores the
/// saved rectangle when it still lands on a display.
fn startup_bounds(app: &AppHandle<Wry>, state: &StartupState) -> ResolvedBounds {
    if state.startup_vault.is_none() {
        return ResolvedBounds {
            width: PICKER_SIZE.width,
            height: PICKER_SIZE.height,
            position: None,
            maximize: false,
            full_screen: false,
        };
    }
    let saved = app
        .try_state::<Arc<AppConfig>>()
        .and_then(|config| bounds_store::saved(&config));
    resolve_startup_bounds(saved.as_ref(), &work_areas(app), DEFAULT_MAIN_SIZE)
}

fn work_areas(app: &AppHandle<Wry>) -> Vec<Rect> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| {
            let scale = monitor.scale_factor();
            let area = monitor.work_area();
            let position = area.position.to_logical::<f64>(scale);
            let size = area.size.to_logical::<f64>(scale);
            Rect {
                x: position.x.round() as i32,
                y: position.y.round() as i32,
                width: size.width.round() as i32,
                height: size.height.round() as i32,
            }
        })
        .collect()
}

/// Grows the picker window to the app window when a vault opens and shrinks it back when the
/// vault closes (`electron-final:src/main/index.ts:845-875`).
pub fn on_vault_status(app: &AppHandle<Wry>, is_open: bool) {
    let Some(window) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    let Some(state) = bounds_store::window_state(&window) else {
        return;
    };
    let switching = app
        .try_state::<Session>()
        .is_some_and(|session| session.is_switching());
    let saved = app
        .try_state::<Arc<AppConfig>>()
        .and_then(|config| bounds_store::saved(&config));
    let transition = picker_transition(
        is_open,
        switching,
        state.maximized,
        (state.bounds.width, state.bounds.height),
        saved.as_ref(),
        &work_areas(app),
    );
    let (size, maximize) = match transition {
        PickerTransition::None => return,
        PickerTransition::Grow { size, maximize } => (size, maximize),
        PickerTransition::ShrinkToPicker => (PICKER_SIZE, false),
    };
    let size = LogicalSize::new(f64::from(size.width), f64::from(size.height));
    if let Err(error) = window.set_size(size) {
        tracing::warn!(scope = "Window", "the window was not resized: {error}");
    }
    if maximize && let Err(error) = window.maximize() {
        tracing::warn!(scope = "Window", "the window was not maximized: {error}");
    }
}

/// The webview profile every window of the instance shares. WebView2 refuses a second webview
/// in the process whose data folder or browser arguments differ from the first one's, so the
/// startup-error window shown beside a live main window must take the same ones. Startup may
/// have failed before the paths existed; no main window exists then.
pub(super) fn webview_profile<'a>(
    #[cfg_attr(not(windows), allow(unused_mut))] mut builder: WebviewWindowBuilder<
        'a,
        Wry,
        AppHandle<Wry>,
    >,
    app: &AppHandle<Wry>,
) -> WebviewWindowBuilder<'a, Wry, AppHandle<Wry>> {
    #[cfg(windows)]
    if let Some(args) = crate::guards::gpu::browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    match app.try_state::<AppPaths>() {
        Some(paths) => isolate_webview_profile(builder, &paths),
        None => builder,
    }
}

#[cfg(any(windows, target_os = "linux"))]
fn isolate_webview_profile<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    paths: &AppPaths,
) -> WebviewWindowBuilder<'a, R, M> {
    builder.data_directory(paths.webview_dir())
}

// macOS 14 and later. Earlier systems ignore the identifier and share one store, which is why
// the e2e harness refuses to start two instances on macOS 13.
#[cfg(target_os = "macos")]
fn isolate_webview_profile<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    paths: &AppPaths,
) -> WebviewWindowBuilder<'a, R, M> {
    builder.data_store_identifier(paths.webview_store_id())
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn isolate_webview_profile<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    _paths: &AppPaths,
) -> WebviewWindowBuilder<'a, R, M> {
    builder
}

/// The macOS Dock icon was clicked with no window showing: shows the main window, or builds it
/// again when it was closed.
#[cfg(target_os = "macos")]
pub fn reopen(app: &AppHandle<Wry>) {
    super::close::activate(app, reopen_on_main_thread);
}

#[cfg(target_os = "macos")]
fn reopen_on_main_thread(app: &AppHandle<Wry>) {
    if let Some(window) = super::registry::WindowRegistry::main_window(app) {
        let shown = window
            .unminimize()
            .and_then(|()| window.show())
            .and_then(|()| window.set_focus());
        if let Err(error) = shown {
            tracing::warn!("could not show the main window on reopen: {error}");
        }
        return;
    }
    let state = crate::shell::services::startup_state(app);
    if let Err(error) = create_main(app, &state) {
        tracing::error!("could not rebuild the main window on reopen: {error}");
    }
}
