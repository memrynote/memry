//! The providers this build ships and what each can do (`calendar/provider/capabilities.ts`
//! `PROVIDER_CAPABILITIES`, registered in `builtin-providers.ts` order). A provider whose
//! `platforms` exclude this OS does not exist here (`registry.ts` `getProvider`, `listProviders`).

use serde::Serialize;

/// `CalendarProviderScope`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Synced,
    Device,
}

/// `CalendarProviderPlatform`: the `process.platform` values the app ships on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Darwin,
    Win32,
    Linux,
}

impl Platform {
    /// The OS this build runs on.
    pub fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::Darwin
        } else if cfg!(windows) {
            Self::Win32
        } else {
            Self::Linux
        }
    }
}

/// `CalendarProviderIncrementalMode`, the modes a shipped provider uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum IncrementalMode {
    SyncToken,
    SyncCollection,
    ConditionalGet,
    Full,
}

/// `CalendarProviderAuthFlow`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum AuthFlow {
    Oauth2,
    Basic,
    Url,
    OsPermission,
}

/// `CalendarProviderCapabilities`, its fields in the table's order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub supports_write: bool,
    pub supports_create_calendar: bool,
    pub supports_push: bool,
    pub supports_multi_account: bool,
    pub requires_memry_account: bool,
    pub mirror_scope: Scope,
    pub source_scope: Scope,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub platforms: Option<Vec<Platform>>,
    pub incremental_mode: IncrementalMode,
    pub auth_flow: AuthFlow,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub poll_interval_ms: Option<u32>,
}

/// `CalendarProviderDescriptor`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ProviderDescriptor {
    pub id: String,
    pub capabilities: Capabilities,
}

/// Every provider this build ships, in registration order.
const SHIPPED: [&str; 4] = ["google", "ics", "caldav", "apple-eventkit"];

/// `PROVIDER_CAPABILITIES[provider]`, `None` for a provider this build does not ship.
fn declared(provider: &str) -> Option<Capabilities> {
    let base = Capabilities {
        supports_write: false,
        supports_create_calendar: false,
        supports_push: false,
        supports_multi_account: false,
        requires_memry_account: false,
        mirror_scope: Scope::Synced,
        source_scope: Scope::Synced,
        platforms: None,
        incremental_mode: IncrementalMode::Full,
        auth_flow: AuthFlow::Url,
        poll_interval_ms: None,
    };
    Some(match provider {
        "google" => Capabilities {
            supports_write: true,
            supports_create_calendar: true,
            supports_push: true,
            supports_multi_account: true,
            incremental_mode: IncrementalMode::SyncToken,
            auth_flow: AuthFlow::Oauth2,
            ..base
        },
        "ics" => Capabilities {
            mirror_scope: Scope::Device,
            incremental_mode: IncrementalMode::ConditionalGet,
            ..base
        },
        "caldav" => Capabilities {
            supports_write: true,
            supports_multi_account: true,
            incremental_mode: IncrementalMode::SyncCollection,
            auth_flow: AuthFlow::Basic,
            poll_interval_ms: Some(15 * 60 * 1000),
            ..base
        },
        "apple-eventkit" => Capabilities {
            supports_push: true,
            mirror_scope: Scope::Device,
            source_scope: Scope::Device,
            platforms: Some(vec![Platform::Darwin]),
            auth_flow: AuthFlow::OsPermission,
            ..base
        },
        _ => return None,
    })
}

/// `getProvider(provider, platform)?.capabilities`: `None` for a provider this build does not
/// ship or this OS does not offer.
pub fn available(provider: &str, platform: Platform) -> Option<Capabilities> {
    declared(provider).filter(|capabilities| {
        capabilities
            .platforms
            .as_ref()
            .is_none_or(|platforms| platforms.contains(&platform))
    })
}

/// `listProviders(platform)` as `calendar:list-providers` answers it.
pub fn listed(platform: Platform) -> Vec<ProviderDescriptor> {
    SHIPPED
        .iter()
        .filter_map(|id| {
            available(id, platform).map(|capabilities| ProviderDescriptor {
                id: (*id).to_owned(),
                capabilities,
            })
        })
        .collect()
}
