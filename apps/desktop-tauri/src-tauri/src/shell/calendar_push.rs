//! Google push channels on the pull runner (`push-runtime.ts` `getOrInitGooglePushRuntime`): the
//! runner `calendar_google::register` builds gets channels registered with the Memry session on
//! the sync server this build talks to. With no `https` webhook (a local dev server) or with
//! `CALENDAR_PUSH_ENABLED=0` the runner only polls.

use std::sync::Arc;

use memry_desktop::account::AccountService;
use memry_desktop::calendar_providers::google::channels::{self, ChannelServer, GoogleChannels};
use memry_desktop::calendar_providers::google_sync::GoogleRunner;
use memry_desktop::config::RuntimeConfig;
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::seams::transport::SyncTransport;
use memry_desktop::session::Session;
use tauri::{AppHandle, Manager, Wry};

/// `calendar_google::register`, then push on its runner.
pub fn register(app: &AppHandle<Wry>, session: &Session) {
    crate::commands::calendar_google::register(app, session);
    let (Some(runner), Some(config), Some(account), Some(transport)) = (
        app.try_state::<Arc<GoogleRunner>>(),
        app.try_state::<RuntimeConfig>(),
        app.try_state::<Arc<AccountService>>(),
        app.try_state::<SyncTransport>(),
    ) else {
        tracing::warn!(scope = "calendar_providers", "Google push channels are off");
        return;
    };
    let Some(webhook) = channels::webhook_url(&config, &app.state::<LaunchEnv>()) else {
        return;
    };
    let server = ChannelServer::new(
        transport.inner().clone(),
        &config.sync_server_url,
        account.inner().clone(),
    );
    runner
        .sync()
        .enable_push(GoogleChannels::new(server, webhook));
}
