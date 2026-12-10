//! What a OneNote sign-in or Graph call can fail with, each with the sentence Electron's error
//! carried (`onenote-auth.ts`, `onenote-graph.ts`, `onenote-import-handlers.ts`), which the
//! import dialog shows. No variant holds a token, a code or a URL with a query.

use memry_core::api::errors::SecureStoreError;

#[derive(Debug, thiserror::Error)]
pub enum OneNoteError {
    #[error("OneNote import is not configured (missing ONENOTE_CLIENT_ID).")]
    NotConfigured,
    #[error("OneNote is not connected (no refresh token). Sign in first.")]
    NotConnected,
    #[error("Failed to bind Microsoft OAuth callback server")]
    Loopback,
    #[error("Could not open the Microsoft sign-in page")]
    Browser,
    #[error("Microsoft sign-in was restarted")]
    Superseded,
    #[error("Microsoft sign-in timed out")]
    TimedOut,
    /// The consent page sent the user back with `error`.
    #[error("Microsoft sign-in failed")]
    Denied,
    /// The token endpoint refused: its `error_description`, else its `error`, else the status.
    #[error("{0}")]
    TokenRefused(String),
    #[error("Microsoft sign-in failed")]
    InvalidTokenResponse,
    #[error("Microsoft sign-in did not return a refresh token")]
    NoRefreshToken,
    #[error("Could not reach Microsoft: {0}")]
    Network(#[source] reqwest::Error),
    /// A Graph answer that is not a success (`requireOk`): what failed, the status and the first
    /// 200 characters of the body.
    #[error("{what} failed ({status}): {body}")]
    Http {
        what: &'static str,
        status: u16,
        body: String,
    },
    #[error("Unexpected Microsoft Graph response")]
    InvalidResponse,
    #[error("The Microsoft Graph response is larger than {cap} bytes")]
    TooLarge { cap: usize },
    #[error("OneNote kept rate-limiting; giving up")]
    RateLimited,
    #[error("cancelled")]
    Cancelled,
    #[error("OneNote took too long to list your notebooks. Please try again.")]
    NotebooksTimedOut,
    #[error("the keychain did not answer: {0}")]
    Keychain(#[from] SecureStoreError),
}

impl OneNoteError {
    /// The command error code.
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotConfigured => "onenote_not_configured",
            Self::NotConnected => "onenote_not_connected",
            Self::Loopback | Self::Browser | Self::Superseded | Self::Denied => {
                "onenote_sign_in_failed"
            }
            Self::TimedOut => "onenote_sign_in_timed_out",
            Self::TokenRefused(_) | Self::InvalidTokenResponse | Self::NoRefreshToken => {
                "onenote_token_failed"
            }
            Self::Network(_) => "onenote_network",
            Self::Http { .. } | Self::InvalidResponse | Self::TooLarge { .. } => {
                "onenote_graph_failed"
            }
            Self::RateLimited => "onenote_rate_limited",
            Self::Cancelled => "onenote_cancelled",
            Self::NotebooksTimedOut => "onenote_notebooks_timed_out",
            Self::Keychain(_) => "onenote_keychain",
        }
    }
}
