//! Data-model §C.1: the session's states, the events that move it, and the
//! table of drawn edges. `AuthSession` applies them.

/// Data-model §C.1, one variant per drawn state.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum AuthState {
    SignedOut,
    /// A code was requested. The email is carried so the shell can render
    /// "we sent a code to …" without holding its own copy.
    AwaitingOtp {
        email: String,
    },
    AwaitingProviderToken {
        provider: String,
    },
    /// A setup token is held and no device is registered yet.
    SetupPending,
    /// The setup token aged out. Recoverable **only** when a
    /// `devicePublicKey` was committed at sign-in (chapter 02 §2.5).
    SetupExpired,
    Registered,
    Refreshing,
    SessionExpired,
    /// Terminal until the user acts. Local vault content is removed **before**
    /// this is shown, not after (data-model §C.1).
    Revoked,
}

/// The events that drive it. One per labelled edge.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum AuthEvent {
    OtpRequested {
        email: String,
    },
    ProviderSheetOpened {
        provider: String,
    },
    SetupTokenIssued,
    /// Cancelled, expired, or rejected: §C.1 draws one edge for all three.
    SignInFailed,
    DeviceRegistered,
    SetupTokenExpired,
    SetupTokenRenewed,
    SetupNotRenewable,
    RefreshStarted,
    RefreshSucceeded,
    RefreshRefused,
    DeviceRevoked,
    SignedOutByUser,
    /// The process restarted and the secure store still holds a refresh token
    /// (spec-defect 121). **Appended last**, so every variant that existed
    /// before keeps its discriminant and its meaning: nothing that used to be
    /// `SignedOutByUser` is now this, and a shell built against the previous
    /// binding still lifts every value it could lift before.
    SessionRestored,
}

/// The transition table. `None` is "not an edge", which the caller reports
/// rather than swallows.
pub fn transition(state: &AuthState, event: &AuthEvent) -> Option<AuthState> {
    use AuthEvent as E;
    use AuthState as S;
    Some(match (state, event) {
        (S::SignedOut | S::SessionExpired, E::OtpRequested { email }) => S::AwaitingOtp {
            email: email.clone(),
        },
        (S::SignedOut | S::SessionExpired, E::ProviderSheetOpened { provider }) => {
            S::AwaitingProviderToken {
                provider: provider.clone(),
            }
        }
        // spec-defect 121. The third and last edge out of `SignedOut`, and the
        // only one that is not a user action: the other two need an OTP or a
        // consent sheet, so before this a registered user who quit the app was
        // shown the sign-in screen with a working session in their keychain.
        //
        // It lands in `Registered` rather than in a tenth "maybe signed in"
        // state because `Registered` is a *claim* the server adjudicates, not
        // an assertion that the token is good: `SessionExpired` and `Revoked`
        // are both edges **out of** `Registered`, so restoring here is what
        // makes them reachable at all. Restoring into `SignedOut` — today's
        // behaviour — is what collapses the three.
        (S::SignedOut, E::SessionRestored) => S::Registered,

        (S::AwaitingOtp { .. } | S::AwaitingProviderToken { .. }, E::SetupTokenIssued) => {
            S::SetupPending
        }
        (S::AwaitingOtp { .. } | S::AwaitingProviderToken { .. }, E::SignInFailed) => S::SignedOut,

        (S::SetupPending, E::DeviceRegistered) => S::Registered,
        (S::SetupPending, E::SetupTokenExpired) => S::SetupExpired,

        (S::SetupExpired, E::SetupTokenRenewed) => S::SetupPending,
        (S::SetupExpired, E::SetupNotRenewable) => S::SignedOut,

        (S::Registered, E::RefreshStarted) => S::Refreshing,
        (S::Registered, E::RefreshRefused) => S::SessionExpired,
        (S::Registered, E::DeviceRevoked) => S::Revoked,
        (S::Registered, E::SignedOutByUser) => S::SignedOut,

        (S::Refreshing, E::RefreshSucceeded) => S::Registered,
        (S::Refreshing, E::RefreshRefused) => S::SessionExpired,
        (S::Refreshing, E::DeviceRevoked) => S::Revoked,

        (S::SessionExpired, E::RefreshSucceeded) => S::Registered,
        (S::SessionExpired, E::SignedOutByUser) => S::SignedOut,

        (S::Revoked, E::SignedOutByUser) => S::SignedOut,

        _ => return None,
    })
}

pub(super) fn state_name(state: &AuthState) -> String {
    match state {
        AuthState::SignedOut => "SignedOut",
        AuthState::AwaitingOtp { .. } => "AwaitingOtp",
        AuthState::AwaitingProviderToken { .. } => "AwaitingProviderToken",
        AuthState::SetupPending => "SetupPending",
        AuthState::SetupExpired => "SetupExpired",
        AuthState::Registered => "Registered",
        AuthState::Refreshing => "Refreshing",
        AuthState::SessionExpired => "SessionExpired",
        AuthState::Revoked => "Revoked",
    }
    .to_string()
}
