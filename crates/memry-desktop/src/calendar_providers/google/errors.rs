//! What a Google failure tells the user (`calendar/google/oauth-errors.ts`) and the error every
//! Google call returns. The user text is the `errors:googleCalendar.*` string of
//! `packages/i18n`, so the renderer and Electron show the same words.

use crate::calendar_providers::credentials::CredentialError;
use crate::i18n;

/// One `errors:googleCalendar.*` string.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GoogleMessage {
    ConnectFailed,
    ReconnectNeeded,
    Misconfigured,
    ScopeMissing,
    /// A write to a calendar the account can only read (#7367).
    CalendarReadOnly,
    AccessDenied,
    TemporarilyUnavailable,
    RequestRejected,
    /// `errors:calendar.googleNotConnected`: a refresh with no account connected here.
    NotConnectedHere,
}

impl GoogleMessage {
    pub fn key(self) -> &'static str {
        match self {
            Self::ConnectFailed => "errors:googleCalendar.connectFailed",
            Self::ReconnectNeeded => "errors:googleCalendar.reconnectNeeded",
            Self::Misconfigured => "errors:googleCalendar.misconfigured",
            Self::ScopeMissing => "errors:googleCalendar.scopeMissing",
            Self::CalendarReadOnly => "errors:googleCalendar.calendarReadOnly",
            Self::AccessDenied => "errors:googleCalendar.accessDenied",
            Self::TemporarilyUnavailable => "errors:googleCalendar.temporarilyUnavailable",
            Self::RequestRejected => "errors:googleCalendar.requestRejected",
            Self::NotConnectedHere => "errors:calendar.googleNotConnected",
        }
    }

    /// The string in `locale`, else English.
    pub fn text(self, locale: &str) -> String {
        i18n::t(locale, self.key(), &i18n::Args::default())
    }

    /// `userMessageForTokenEndpointError`.
    pub fn for_token_endpoint(status: u16, code: Option<&str>, description: Option<&str>) -> Self {
        let description = description.unwrap_or_default().to_lowercase();
        match code {
            Some("invalid_grant") => return Self::ReconnectNeeded,
            Some("access_denied") => return Self::AccessDenied,
            Some("invalid_client" | "unauthorized_client" | "unsupported_grant_type") => {
                return Self::Misconfigured;
            }
            Some("invalid_request") => {
                return if description.contains("client_secret")
                    || description.contains("code_verifier")
                {
                    Self::Misconfigured
                } else {
                    Self::ConnectFailed
                };
            }
            _ => {}
        }
        if status >= 500 {
            Self::TemporarilyUnavailable
        } else {
            Self::ConnectFailed
        }
    }

    /// `userMessageForCalendarApiError`. Google names a write to a calendar the account can only
    /// read with these 403 reasons; a missing scope names `insufficientPermissions`.
    pub fn for_api(status: u16, api_status: Option<&str>, api_reason: Option<&str>) -> Self {
        match status {
            401 => Self::ReconnectNeeded,
            403 if matches!(
                api_reason,
                Some("requiredAccessLevel" | "virtualCalendarManipulation")
            ) =>
            {
                Self::CalendarReadOnly
            }
            403 => Self::ScopeMissing,
            _ if api_status == Some("PERMISSION_DENIED") => Self::ScopeMissing,
            400 => Self::RequestRejected,
            500.. => Self::TemporarilyUnavailable,
            _ => Self::ConnectFailed,
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum GoogleError {
    #[error("Missing GOOGLE_CALENDAR_CLIENT_ID")]
    MissingClientId,
    /// A refused token or Calendar API call, with the string the user sees.
    #[error("{}", .0.text(i18n::FALLBACK))]
    User(GoogleMessage),
    /// A refused Calendar API call (`throwCalendarApiFailure`).
    #[error("{}", .message.text(i18n::FALLBACK))]
    Api {
        message: GoogleMessage,
        status: u16,
        api_status: Option<String>,
        api_reason: Option<String>,
    },
    #[error("Failed to bind Google Calendar OAuth callback server")]
    Loopback,
    #[error("Google Calendar OAuth timed out")]
    TimedOut,
    #[error("Google Calendar OAuth failed: the consent was declined")]
    Denied,
    /// A newer connect ended this one.
    #[error("Google Calendar OAuth was replaced by a newer attempt")]
    Superseded,
    #[error("Google Calendar OAuth did not return a refresh token")]
    NoRefreshToken,
    /// No refresh token on this device: never connected, disconnected, or revoked.
    #[error("Google Calendar is not connected for this account")]
    NotConnected,
    #[error("could not reach Google: {0}")]
    Network(#[source] reqwest::Error),
    #[error("Google answered with a body this client does not understand")]
    InvalidResponse,
    #[error(transparent)]
    Credential(#[from] CredentialError),
    #[error("a keychain task failed: {0}")]
    Task(String),
}

impl GoogleError {
    /// The HTTP status of a refused API call.
    pub fn status(&self) -> Option<u16> {
        match self {
            Self::Api { status, .. } => Some(*status),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::GoogleMessage::{self, *};

    #[test]
    fn token_endpoint_errors_map_as_electron() {
        let cases: [(u16, Option<&str>, Option<&str>, GoogleMessage); 11] = [
            (400, Some("invalid_grant"), None, ReconnectNeeded),
            (400, Some("access_denied"), None, AccessDenied),
            (401, Some("invalid_client"), None, Misconfigured),
            (400, Some("unauthorized_client"), None, Misconfigured),
            (400, Some("unsupported_grant_type"), None, Misconfigured),
            (
                400,
                Some("invalid_request"),
                Some("Missing client_secret."),
                Misconfigured,
            ),
            (
                400,
                Some("invalid_request"),
                Some("Bad CODE_VERIFIER"),
                Misconfigured,
            ),
            (
                400,
                Some("invalid_request"),
                Some("Missing code"),
                ConnectFailed,
            ),
            (503, None, None, TemporarilyUnavailable),
            (503, Some("invalid_request"), None, ConnectFailed),
            (418, Some("something_else"), None, ConnectFailed),
        ];
        for (status, code, description, want) in cases {
            assert_eq!(
                GoogleMessage::for_token_endpoint(status, code, description),
                want,
                "{status} {code:?} {description:?}"
            );
        }
    }

    #[test]
    fn api_errors_map_as_electron() {
        assert_eq!(GoogleMessage::for_api(401, None, None), ReconnectNeeded);
        assert_eq!(GoogleMessage::for_api(403, None, None), ScopeMissing);
        assert_eq!(
            GoogleMessage::for_api(400, Some("PERMISSION_DENIED"), None),
            ScopeMissing
        );
        assert_eq!(GoogleMessage::for_api(400, None, None), RequestRejected);
        assert_eq!(
            GoogleMessage::for_api(502, None, None),
            TemporarilyUnavailable
        );
        assert_eq!(GoogleMessage::for_api(404, None, None), ConnectFailed);
    }

    /// #7367: a write to a calendar the account can only read says so, and a missing scope still
    /// asks for the consent again.
    #[test]
    fn a_403_on_a_read_only_calendar_says_the_calendar_is_read_only() {
        for reason in ["requiredAccessLevel", "virtualCalendarManipulation"] {
            assert_eq!(
                GoogleMessage::for_api(403, None, Some(reason)),
                CalendarReadOnly,
                "{reason}"
            );
        }
        assert_eq!(
            GoogleMessage::for_api(403, None, Some("insufficientPermissions")),
            ScopeMissing
        );
    }

    #[test]
    fn the_text_is_the_shared_locale_string() {
        assert_eq!(
            ReconnectNeeded.text("en"),
            "Your Google Calendar connection has expired. Please disconnect and connect again."
        );
        assert_ne!(ReconnectNeeded.text("tr"), ReconnectNeeded.text("en"));
        for message in [
            ConnectFailed,
            Misconfigured,
            ScopeMissing,
            CalendarReadOnly,
            AccessDenied,
            TemporarilyUnavailable,
            RequestRejected,
            NotConnectedHere,
        ] {
            assert!(!message.text("en").starts_with("errors:"), "{message:?}");
        }
    }
}
