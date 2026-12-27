package com.memrynote.app.features.auth

import com.memrynote.app.R
import com.memrynote.core.AuthState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SignInStepTest {
    @Test
    fun mapsAllNineAuthStatesToExpectedFieldsAndActions() {
        val signedOut = SignInStep.of(AuthState.SignedOut)
        assertEquals(UiText(R.string.auth_step_signed_out_title), signedOut.title)
        assertEquals(SignInField.EMAIL, signedOut.field)
        assertEquals(SignInAction.SEND_CODE, signedOut.primary)
        assertEquals(SignInAction.SIGN_IN_WITH_GOOGLE, signedOut.secondary)

        val expired = SignInStep.of(AuthState.SessionExpired)
        assertEquals(UiText(R.string.auth_step_session_expired_title), expired.title)
        assertEquals(UiText(R.string.auth_step_email_detail), expired.detail)
        assertEquals(SignInField.EMAIL, expired.field)
        assertEquals(SignInAction.SEND_CODE, expired.primary)
        assertEquals(SignInAction.SIGN_IN_WITH_GOOGLE, expired.secondary)

        val awaitingOtp = SignInStep.of(AuthState.AwaitingOtp("user@example.com"))
        assertEquals(UiText(R.string.auth_step_awaiting_otp_title), awaitingOtp.title)
        assertEquals(UiText(R.string.auth_step_awaiting_otp_detail, "user@example.com"), awaitingOtp.detail)
        assertEquals(SignInField.CODE, awaitingOtp.field)
        assertEquals(SignInAction.VERIFY, awaitingOtp.primary)
        assertEquals(SignInAction.RESEND, awaitingOtp.secondary)

        val awaitingGoogle = SignInStep.of(AuthState.AwaitingProviderToken("google"))
        assertEquals(UiText(R.string.auth_step_provider_title, "Google"), awaitingGoogle.title)
        assertEquals(SignInField.ABSENT, awaitingGoogle.field)
        assertEquals(SignInAction.ABANDON_PROVIDER_SIGN_IN, awaitingGoogle.primary)
        assertNull(awaitingGoogle.secondary)

        val awaitingOther = SignInStep.of(AuthState.AwaitingProviderToken("custom"))
        assertEquals(UiText(R.string.auth_step_provider_title, "custom"), awaitingOther.title)

        val setupPending = SignInStep.of(AuthState.SetupPending, deviceNoun = "device")
        assertEquals(UiText(R.string.auth_step_setup_pending_title, "device"), setupPending.title)
        assertEquals(SignInField.ABSENT, setupPending.field)
        assertEquals(SignInAction.REGISTER_DEVICE, setupPending.primary)
        assertNull(setupPending.secondary)

        val setupExpired = SignInStep.of(AuthState.SetupExpired)
        assertEquals(UiText(R.string.auth_step_setup_expired_title), setupExpired.title)
        assertEquals(SignInField.ABSENT, setupExpired.field)
        assertEquals(SignInAction.RENEW_SETUP, setupExpired.primary)
        assertNull(setupExpired.secondary)

        val registered = SignInStep.of(AuthState.Registered, deviceNoun = "device")
        assertEquals(UiText(R.string.auth_step_registered_title), registered.title)
        assertEquals(SignInField.ABSENT, registered.field)
        assertNull(registered.primary)
        assertNull(registered.secondary)

        val refreshing = SignInStep.of(AuthState.Refreshing, deviceNoun = "device")
        assertEquals(UiText(R.string.auth_step_refreshing_title), refreshing.title)
        assertEquals(SignInField.ABSENT, refreshing.field)
        assertNull(refreshing.primary)
        assertNull(refreshing.secondary)

        val revoked = SignInStep.of(AuthState.Revoked, deviceNoun = "device")
        assertEquals(UiText(R.string.auth_step_revoked_title, "device"), revoked.title)
        assertEquals(SignInField.ABSENT, revoked.field)
        assertEquals(SignInAction.START_OVER, revoked.primary)
        assertNull(revoked.secondary)
    }

    @Test
    fun mapsEveryActionProgressLabel() {
        assertEquals(UiText(R.string.auth_progress_send_code), SignInAction.SEND_CODE.progressText("device"))
        assertEquals(UiText(R.string.auth_progress_verify), SignInAction.VERIFY.progressText("device"))
        assertEquals(UiText(R.string.auth_progress_resend), SignInAction.RESEND.progressText("device"))
        assertEquals(
            UiText(R.string.auth_progress_register_device, "device"),
            SignInAction.REGISTER_DEVICE.progressText("device")
        )
        assertEquals(UiText(R.string.auth_progress_renew_setup), SignInAction.RENEW_SETUP.progressText("device"))
        assertEquals(UiText(R.string.auth_progress_start_over), SignInAction.START_OVER.progressText("device"))
        assertEquals(UiText(R.string.auth_progress_google), SignInAction.SIGN_IN_WITH_GOOGLE.progressText("device"))
        assertEquals(UiText(R.string.auth_progress_going_back), SignInAction.CANCEL_RECONNECT.progressText("device"))
        assertEquals(
            UiText(R.string.auth_progress_going_back),
            SignInAction.ABANDON_PROVIDER_SIGN_IN.progressText("device")
        )
    }
}
