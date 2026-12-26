//! Google push channels on the pull runner (`push-runtime.ts` `getOrInitGooglePushRuntime`): the
//! runner `calendar_google::register` builds gets channels registered with the Memry session on
//! the sync server this build talks to. With no `https` webhook (a local dev server) or with
//! `CALENDAR_PUSH_ENABLED=0` the runner only polls.

use std::sync::Arc;
use std::time::Duration;

use memry_desktop::account::AccountService;
use memry_desktop::calendar_providers::google::channels::{self, ChannelServer, GoogleChannels};
use memry_desktop::calendar_providers::google_sync::GoogleRunner;
use memry_desktop::config::RuntimeConfig;
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::seams::transport::SyncTransport;
use memry_desktop::session::Session;
use tauri::{AppHandle, Manager, Wry};

/// The e2e switch that shortens a channel's lifetime to this many seconds (HOOKS.md), so the
/// calendar-push-channels spec sees a renewal: at or below [`channels::ROTATION_MARGIN`] every
/// channel check replaces the channel.
pub const TEST_CHANNEL_TTL_VAR: &str = "MEMRY_TEST_GOOGLE_CHANNEL_TTL_SECONDS";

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
    let env = app.state::<LaunchEnv>();
    let Some(webhook) = channels::webhook_url(&config, &env) else {
        return;
    };
    let server = ChannelServer::new(
        transport.inner().clone(),
        &config.sync_server_url,
        account.inner().clone(),
    );
    let push = match test_channel_ttl(&env) {
        Some(ttl) => GoogleChannels::with_ttl(server, webhook, ttl, channels::ROTATION_MARGIN),
        None => GoogleChannels::new(server, webhook),
    };
    runner.sync().enable_push(push);
}

/// The channel lifetime [`TEST_CHANNEL_TTL_VAR`] names, read only by an e2e build under an open
/// e2e gate. `None` everywhere else, so channels live Google's week. A release build has no such
/// switch.
pub fn test_channel_ttl(env: &LaunchEnv) -> Option<Duration> {
    #[cfg(feature = "e2e")]
    if memry_desktop::e2e::E2eGate::from_env(env).is_open()
        && let Some(seconds) = env.get(TEST_CHANNEL_TTL_VAR)
    {
        match seconds.trim().parse::<u64>() {
            Ok(seconds) if seconds > 0 => return Some(Duration::from_secs(seconds)),
            _ => tracing::error!(
                scope = "E2e",
                "{TEST_CHANNEL_TTL_VAR} is not a positive number of seconds"
            ),
        }
    }
    #[cfg(not(feature = "e2e"))]
    let _ = env;
    None
}
