package com.memrynote.app.features.auth

import com.memrynote.app.R
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.ErrorStrings
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.seams.GoogleSignInFailureKind

class ShellErrors(private val strings: ErrorStrings) {
    val codeNotSixDigits: UserFacingError
        get() =
            UserFacingError(
                code = ErrorCode("signIn.codeNotSixDigits"),
                title = strings.get(R.string.error_sign_in_code_not_six_digits_title),
                guidance = strings.get(R.string.error_sign_in_code_not_six_digits_guidance),
                recourse = UserFacingError.Recourse.RETRY,
                isUserVisible = true
            )

    val codeRequestsSpent: UserFacingError
        get() =
            UserFacingError(
                code = ErrorCode("signIn.codeRequestsSpent"),
                title = strings.get(R.string.error_sign_in_code_requests_spent_title),
                guidance = strings.get(R.string.error_sign_in_code_requests_spent_guidance),
                recourse = UserFacingError.Recourse.RETRY_LATER,
                isUserVisible = true
            )

    val googleSignInCancelled: UserFacingError
        get() =
            UserFacingError(
                code = ErrorCode("googleSignIn.cancelled"),
                title = strings.get(R.string.error_google_sign_in_cancelled_title),
                guidance = null,
                recourse = UserFacingError.Recourse.RETRY,
                isUserVisible = false
            )

    fun syncEnvironmentFault(fault: SyncEnvironmentFault): UserFacingError {
        val guidance = strings.get(R.string.error_shell_sync_environment_guidance)
        return when (fault) {
            SyncEnvironmentFault.UNRECOGNISED_NAME ->
                UserFacingError(
                    code = ErrorCode("shell.syncEnvironmentUnrecognised"),
                    title = strings.get(R.string.error_shell_sync_environment_unrecognised_title),
                    guidance = guidance,
                    recourse = UserFacingError.Recourse.BLOCKED,
                    isUserVisible = true
                )

            SyncEnvironmentFault.PRODUCTION_NOT_SELECTABLE ->
                UserFacingError(
                    code = ErrorCode("shell.syncEnvironmentProductionRefused"),
                    title = strings.get(R.string.error_shell_sync_environment_production_refused_title),
                    guidance = guidance,
                    recourse = UserFacingError.Recourse.BLOCKED,
                    isUserVisible = true
                )

            SyncEnvironmentFault.NOT_CONFIGURED ->
                UserFacingError(
                    code = ErrorCode("shell.syncEnvironmentMissing"),
                    title = strings.get(R.string.error_shell_sync_environment_missing_title),
                    guidance = guidance,
                    recourse = UserFacingError.Recourse.BLOCKED,
                    isUserVisible = true
                )
        }
    }

    fun googleSignInFailure(kind: GoogleSignInFailureKind): UserFacingError = when (kind) {
        GoogleSignInFailureKind.NOT_CONFIGURED ->
            UserFacingError(
                code = ErrorCode("googleSignIn.notConfigured"),
                title = strings.get(R.string.error_google_sign_in_not_configured_title),
                guidance = strings.get(R.string.error_google_sign_in_not_configured_guidance),
                recourse = UserFacingError.Recourse.BLOCKED,
                isUserVisible = true
            )

        GoogleSignInFailureKind.NO_ACCOUNT ->
            UserFacingError(
                code = ErrorCode("googleSignIn.noAccount"),
                title = strings.get(R.string.error_google_sign_in_no_account_title),
                guidance = strings.get(R.string.error_google_sign_in_no_account_guidance),
                recourse = UserFacingError.Recourse.BLOCKED,
                isUserVisible = true
            )

        GoogleSignInFailureKind.UNAVAILABLE ->
            UserFacingError(
                code = ErrorCode("googleSignIn.unavailable"),
                title = strings.get(R.string.error_google_sign_in_unavailable_title),
                guidance = strings.get(R.string.error_google_sign_in_unavailable_guidance),
                recourse = UserFacingError.Recourse.BLOCKED,
                isUserVisible = true
            )

        GoogleSignInFailureKind.PROVIDER_REFUSED ->
            UserFacingError(
                code = ErrorCode("googleSignIn.providerRefused"),
                title = strings.get(R.string.error_google_sign_in_provider_refused_title),
                guidance = strings.get(R.string.error_google_sign_in_provider_refused_guidance),
                recourse = UserFacingError.Recourse.RETRY,
                isUserVisible = true
            )

        GoogleSignInFailureKind.TOKEN_UNREADABLE ->
            UserFacingError(
                code = ErrorCode("googleSignIn.tokenUnreadable"),
                title = strings.get(R.string.error_google_sign_in_token_unreadable_title),
                guidance = strings.get(R.string.error_google_sign_in_token_unreadable_guidance),
                recourse = UserFacingError.Recourse.RETRY,
                isUserVisible = true
            )
    }
}
