//! Calendar providers on the native app (#3546): the shell side of each provider, which owns the
//! helper processes, HTTP and the keychain while the core owns the calendar model.
//!
//! 29d: the per-provider credentials ([`credentials`]), the subscribed-feed fetch
//! ([`ics_fetch`]) and its service over the open vault ([`feeds`]), and the session-owned runner
//! that refreshes due feeds ([`runner`]). The core parses, expands and mirrors
//! (`VaultCalendar::feed_*`); this module owns HTTP, the keychain and scheduling, as the core's
//! provider API asks of a shell.
//!
//! 29e: the CalDAV connect flow ([`caldav_accounts`] over discovery, the transport and the writer
//! check), with the provider status every mutation answers ([`provider_status`]).
//!
//! 29f: Google Calendar's OAuth connect and API client ([`google`]), and the connect flow over
//! them ([`google_accounts`]).

pub mod caldav_accounts;
mod caldav_conflict;
pub mod caldav_dav;
pub mod caldav_digest;
pub mod caldav_discover;
pub mod caldav_push;
pub mod caldav_sync;
pub mod caldav_transport;
mod caldav_xml;
pub mod calendar_change;
pub mod capabilities;
pub mod credentials;
pub mod eventkit;
pub mod feeds;
pub mod google;
pub mod google_accounts;
mod google_arrival;
mod google_pull;
pub mod google_push;
pub mod google_sync;
pub mod ics_fetch;
pub mod provider_auth;
pub mod provider_calendars;
pub mod provider_status;
pub mod pulled_push;
pub mod runner;
pub mod writer_compat;
pub(crate) mod zones;
