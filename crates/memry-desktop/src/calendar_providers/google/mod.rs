//! Google Calendar on the native app (`apps/desktop/src/main/calendar/google/`, #3546 29f): the
//! OAuth connect ([`oauth`]), this device's tokens and their refresh ([`auth`]) and the Calendar
//! API client ([`client`]), and the push channels a pass keeps on each calendar ([`channels`]). The core owns the calendar rows and maps events
//! (`VaultCalendar::google_*`); this module owns HTTP, the browser and the keychain.

pub mod auth;
pub mod channels;
pub mod client;
pub mod errors;
pub mod oauth;
mod shape;
