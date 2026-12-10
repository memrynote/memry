//! #6319: the server's linking refusals as the codes the renderer has copy for.

use memry_core::api::errors::ApiError;
use memry_core::protocol::linking::LinkingError;

use super::AccountError;
use crate::error::FailureKind;

/// #6319: the server's §3.12 refusals of a scan or a completion, each with the copy that names
/// its next step. Without this they all read as "server returned 403", and a user retried the
/// same dead code.
pub(super) fn code(error: &ApiError) -> Option<(FailureKind, &'static str)> {
    let ApiError::Status {
        code: Some(code), ..
    } = error
    else {
        return None;
    };
    Some(match code.as_str() {
        "LINKING_ACCOUNT_MISMATCH" => (FailureKind::Auth, "linking_account_mismatch"),
        "LINKING_SESSION_EXPIRED" => (FailureKind::Auth, "linking_session_expired"),
        "LINKING_SECRET_INVALID" => (FailureKind::Invalid, "linking_secret_invalid"),
        "LINKING_CONCURRENT_ATTEMPT" => (FailureKind::Invalid, "linking_code_taken"),
        "LINKING_SESSION_NOT_FOUND" | "LINKING_INVALID_TRANSITION" => {
            (FailureKind::Invalid, "linking_code_inactive")
        }
        _ => return None,
    })
}

/// A refusal on the device that showed the code stays a plain API error: [`code`]'s copy tells
/// the scanning device to show a new code on its other device, which points the wrong way here.
pub(super) fn on_approver(error: LinkingError) -> AccountError {
    match error {
        LinkingError::Api { source } => AccountError::Api(source),
        other => AccountError::Linking(other),
    }
}
