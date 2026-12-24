//! The browser extension's capture server in the app (Step 27, #3544). It starts once the
//! launch's vault open has resolved (Electron's `autoOpenLastVault().then(startCaptureServer)`,
//! `index.ts:1761`), survives vault switches, and stops in the `stop-capture-server` shutdown
//! step. The `pair` deep link opens the claim window only after Step 11's confirm dialog
//! (`deep_link::DeepLinkRouter::confirm_pair`). Routes and checks are
//! `memry_desktop::services::capture`.

use std::sync::{Arc, Mutex, PoisonError};

use memry_desktop::i18n::{self, Args};
use memry_desktop::locale::LocaleService;
use memry_desktop::registry::AppConfig;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore};
use memry_desktop::services::capture::ingest::Ingested;
use memry_desktop::services::capture::pairing::Pairing;
use memry_desktop::services::capture::{
    self, Announce, CaptureDeps, CaptureFiler, CaptureServer, Consent, HeroDownload,
};
use memry_desktop::services::inbox_items::{FileTarget, InboxItems, InboxListItemView};
use memry_desktop::services::web_fetch::WebFetch;
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::telemetry::diagnostics::Failure;
use tauri::{AppHandle, Manager, Runtime, Wry};

use crate::commands::error::{CommandError, ErrorKind};
use crate::commands::inbox_crud::{calendar_effects, publish};
use crate::commands::notes;
use crate::deep_link::DeepLinkRouter;
use crate::events::{InboxCapturedEvent, InboxItemChanges, InboxUpdatedEvent, broadcast};
use crate::shutdown::ShutdownService;
use crate::startup::{self, Stage};
use crate::windows::registry::WindowRegistry;

/// The running server, taken by `stop-capture-server`.
#[derive(Default)]
struct Running(Mutex<Option<CaptureServer>>);

pub fn register_stages() {
    // After `VaultOpen`, which manages the `Session`.
    startup::register(Stage::Schedulers, "start the capture server", start);
}

fn start(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let pairing = Arc::new(Pairing::new(
        app.state::<Arc<KeyringStore>>().inner().clone(),
        app.state::<Arc<AppConfig>>().inner().clone(),
    ));
    let opener = pairing.clone();
    app.state::<DeepLinkRouter>()
        .on("pair", Arc::new(move |_, _| opener.open_window()));

    app.manage(Running::default());
    let stopping = app.clone();
    app.state::<ShutdownService>()
        .register(
            "stop-capture-server",
            Arc::new(move |_, _| {
                let running = stopping.state::<Running>();
                drop(
                    running
                        .0
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .take(),
                );
                Box::pin(async { Ok(()) })
            }),
        )
        .map_err(|error| {
            CommandError::new(ErrorKind::Internal, "shutdown_step", error.to_string())
        })?;

    let telemetry = crate::shell::services::telemetry(app);
    let deps = CaptureDeps {
        session: app.state::<Session>().inner().clone(),
        store: app.state::<Arc<DeviceIdentityStore>>().inner().clone(),
        pairing,
        consent: consent(app),
        version: app.package_info().version.to_string(),
        hero: hero(app),
        filer: Some(filer(app)),
        announce: Some(announcer(app)),
        telemetry: telemetry.clone(),
    };
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        match capture::start(deps).await {
            Ok(server) => {
                *handle
                    .state::<Running>()
                    .0
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner) = Some(server);
            }
            // The clipper is off for this launch; the app runs on.
            Err(error) => {
                tracing::error!(scope = "Capture", "capture server failed to start: {error}");
                if let Some(telemetry) = telemetry {
                    let failure = Failure {
                        code: Some(format!("{:?}", error.kind())),
                        message: error.to_string(),
                        expected_condition: false,
                        expected_warning: false,
                    };
                    telemetry.track_main_error("capture_server", "capture_server_start", &failure);
                }
            }
        }
    });
    Ok(())
}

/// What `ingestArticleCapture` sends for an extension capture: a new one is `inbox:captured`
/// with the item as the inbox list shows it, then `syncInboxCreate`'s `calendar:changed` and
/// Google push request (`inbox/domain.ts:222-224`, `runtime-effects.ts:14-15`); a repeat URL
/// that enriched a live capture is `inbox:updated` with its new body (`ingest.ts:30-32,72`).
pub fn announcer<R: Runtime>(app: &AppHandle<R>) -> Announce {
    let app = app.clone();
    Arc::new(
        move |open: &OpenVault, ingested: &Ingested| match ingested {
            Ingested::Created { id } => {
                let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
                match listed(open, store, id) {
                    Ok(Some(item)) => broadcast(&app, InboxCapturedEvent { item }),
                    Ok(None) => {}
                    Err(error) => tracing::warn!(
                        scope = "Capture",
                        %error,
                        "a capture landed but its event was not sent"
                    ),
                }
                calendar_effects(&app, std::slice::from_ref(id));
            }
            Ingested::Enriched { id, content } => broadcast(
                &app,
                InboxUpdatedEvent {
                    id: id.clone(),
                    changes: InboxItemChanges {
                        content: Some(content.clone()),
                        ..InboxItemChanges::default()
                    },
                },
            ),
        },
    )
}

/// The hero download through the Inbox's web client, which the `Handlers` stage manages
/// (`commands::project_capture::init`); without one a capture gets no thumbnail.
pub fn hero<R: Runtime>(app: &AppHandle<R>) -> Option<Arc<dyn HeroDownload>> {
    let web = app.try_state::<WebFetch>()?;
    Some(Arc::new(web.inner().clone()))
}

/// `routeCaptureToFolder`'s `fileToFolder(itemId, folder)` (`capture/folders.ts:46`): the
/// inbox filing `inbox:file` runs, with no extra tags and checklists kept, announced as it is.
pub fn filer<R: Runtime>(app: &AppHandle<R>) -> Arc<dyn CaptureFiler> {
    Arc::new(Filer(app.clone()))
}

struct Filer<R: Runtime>(AppHandle<R>);

impl<R: Runtime> CaptureFiler for Filer<R> {
    fn file(&self, open: &OpenVault, item_id: &str, folder: &str) -> Result<(), String> {
        let notes = notes::service(&self.0).map_err(|error| error.to_string())?;
        let store = self.0.state::<Arc<DeviceIdentityStore>>().inner().clone();
        let items = InboxItems::open(open, store).map_err(|error| error.to_string())?;
        let target = FileTarget::Folder {
            path: folder.to_owned(),
            tags: Vec::new(),
        };
        let written = items.file(&notes, open, item_id.to_owned(), target, false);
        publish(&self.0, written.wrote);
        if written.response.success {
            Ok(())
        } else {
            Err(written.response.error.unwrap_or_default())
        }
    }
}

fn listed(
    open: &OpenVault,
    store: Arc<DeviceIdentityStore>,
    id: &str,
) -> Result<Option<InboxListItemView>, String> {
    let items = InboxItems::open(open, store).map_err(|error| error.to_string())?;
    items
        .list_item(id.to_owned())
        .map_err(|error| error.to_string())
}

/// `showPairConsentDialog` (`consent-dialog.ts`): the main window comes forward first, since
/// the browser stays frontmost and a hidden window would hide the prompt; no main window
/// answers Deny. The origin is the dialog's detail line.
fn consent(app: &AppHandle<Wry>) -> Consent {
    let app = app.clone();
    Arc::new(move |origin: &str| {
        if WindowRegistry::main_window(&app).is_none() {
            return false;
        }
        crate::tray::show_main_window(&app);
        let locale = app.state::<Arc<LocaleService>>().get();
        let t = |key: &str| i18n::t(locale, key, &Args::new());
        crate::shell::dialogs::confirm(
            &app,
            &t("system:dialog.pair.title"),
            &t("system:dialog.pair.message"),
            origin,
            &t("system:dialog.pair.buttonAllow"),
            &t("system:dialog.pair.buttonDeny"),
        )
    })
}
