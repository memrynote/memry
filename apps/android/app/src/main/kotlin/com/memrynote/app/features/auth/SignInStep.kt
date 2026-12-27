package com.memrynote.app.features.auth

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.core.AuthState

data class UiText(@param:StringRes val resId: Int, val arg: String? = null) {
    @Composable
    fun asString(): String = if (arg == null) {
        stringResource(resId)
    } else {
        stringResource(resId, arg)
    }
}

enum class SignInAction(@param:StringRes val labelRes: Int) {
    SEND_CODE(R.string.auth_action_send_code),
    VERIFY(R.string.auth_action_verify),
    RESEND(R.string.auth_action_resend),
    REGISTER_DEVICE(R.string.auth_action_register_device),
    RENEW_SETUP(R.string.auth_action_renew_setup),
    START_OVER(R.string.auth_action_start_over),
    CANCEL_RECONNECT(R.string.auth_action_cancel_reconnect),
    SIGN_IN_WITH_GOOGLE(R.string.auth_action_google),
    ABANDON_PROVIDER_SIGN_IN(R.string.auth_action_abandon_provider);

    fun progressText(deviceNoun: String): UiText = when (this) {
        SEND_CODE -> UiText(R.string.auth_progress_send_code)
        VERIFY -> UiText(R.string.auth_progress_verify)
        RESEND -> UiText(R.string.auth_progress_resend)
        REGISTER_DEVICE -> UiText(R.string.auth_progress_register_device, deviceNoun)
        RENEW_SETUP -> UiText(R.string.auth_progress_renew_setup)
        START_OVER -> UiText(R.string.auth_progress_start_over)
        SIGN_IN_WITH_GOOGLE -> UiText(R.string.auth_progress_google)
        CANCEL_RECONNECT, ABANDON_PROVIDER_SIGN_IN -> UiText(R.string.auth_progress_going_back)
    }
}

enum class SignInField {
    EMAIL,
    CODE,
    ABSENT
}

data class SignInStep(
    val title: UiText,
    val detail: UiText,
    val field: SignInField,
    val primary: SignInAction?,
    val secondary: SignInAction?
) {
    companion object {
        private const val GOOGLE_SLUG = "google"
        private const val GOOGLE_DISPLAY_NAME = "Google"

        // Exhaustive 9-state AuthState mapping; splitting or adding an else violates the contract.
        @Suppress("LongMethod")
        fun of(state: AuthState, deviceNoun: String = "device"): SignInStep = when (state) {
            is AuthState.SignedOut ->
                SignInStep(
                    title = UiText(R.string.auth_step_signed_out_title),
                    detail = UiText(R.string.auth_step_email_detail),
                    field = SignInField.EMAIL,
                    primary = SignInAction.SEND_CODE,
                    secondary = SignInAction.SIGN_IN_WITH_GOOGLE
                )

            is AuthState.SessionExpired ->
                SignInStep(
                    title = UiText(R.string.auth_step_session_expired_title),
                    detail = UiText(R.string.auth_step_email_detail),
                    field = SignInField.EMAIL,
                    primary = SignInAction.SEND_CODE,
                    secondary = SignInAction.SIGN_IN_WITH_GOOGLE
                )

            is AuthState.AwaitingOtp ->
                SignInStep(
                    title = UiText(R.string.auth_step_awaiting_otp_title),
                    detail = UiText(R.string.auth_step_awaiting_otp_detail, state.email),
                    field = SignInField.CODE,
                    primary = SignInAction.VERIFY,
                    secondary = SignInAction.RESEND
                )

            is AuthState.AwaitingProviderToken ->
                SignInStep(
                    title = UiText(R.string.auth_step_provider_title, providerDisplayName(state.provider)),
                    detail = UiText(R.string.auth_step_provider_detail),
                    field = SignInField.ABSENT,
                    primary = SignInAction.ABANDON_PROVIDER_SIGN_IN,
                    secondary = null
                )

            is AuthState.SetupPending ->
                SignInStep(
                    title = UiText(R.string.auth_step_setup_pending_title, deviceNoun),
                    detail = UiText(R.string.auth_step_setup_pending_detail, deviceNoun),
                    field = SignInField.ABSENT,
                    primary = SignInAction.REGISTER_DEVICE,
                    secondary = null
                )

            is AuthState.SetupExpired ->
                SignInStep(
                    title = UiText(R.string.auth_step_setup_expired_title),
                    detail = UiText(R.string.auth_step_setup_expired_detail),
                    field = SignInField.ABSENT,
                    primary = SignInAction.RENEW_SETUP,
                    secondary = null
                )

            is AuthState.Registered ->
                SignInStep(
                    title = UiText(R.string.auth_step_registered_title),
                    detail = UiText(R.string.auth_step_registered_detail, deviceNoun),
                    field = SignInField.ABSENT,
                    primary = null,
                    secondary = null
                )

            is AuthState.Refreshing ->
                SignInStep(
                    title = UiText(R.string.auth_step_refreshing_title),
                    detail = UiText(R.string.auth_step_refreshing_detail, deviceNoun),
                    field = SignInField.ABSENT,
                    primary = null,
                    secondary = null
                )

            is AuthState.Revoked ->
                SignInStep(
                    title = UiText(R.string.auth_step_revoked_title, deviceNoun),
                    detail = UiText(R.string.auth_step_revoked_detail, deviceNoun),
                    field = SignInField.ABSENT,
                    primary = SignInAction.START_OVER,
                    secondary = null
                )
        }

        private fun providerDisplayName(slug: String): String = if (slug == GOOGLE_SLUG) GOOGLE_DISPLAY_NAME else slug
    }
}
