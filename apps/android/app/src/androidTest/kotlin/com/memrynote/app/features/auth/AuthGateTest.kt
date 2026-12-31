package com.memrynote.app.features.auth

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.core.AndroidErrorStrings
import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.core.telemetry.Telemetry
import com.memrynote.app.core.telemetry.TelemetryEvent
import com.memrynote.app.core.telemetry.TelemetryQueueStorage
import com.memrynote.app.design.MemryTheme
import com.memrynote.core.AccountDevice
import com.memrynote.core.AuthProvider
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.BillingStatus
import com.memrynote.core.CheckoutToken
import com.memrynote.core.DeviceApprover
import com.memrynote.core.KeyMaterial
import com.memrynote.core.ProviderSignInOutcome
import com.memrynote.core.StorageUsage
import com.memrynote.core.TelemetryDelivery
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AuthGateTest {
    @get:Rule
    val compose = createComposeRule()

    private class NoopSession : AuthSessionInterface {
        override fun state(): AuthState = AuthState.SignedOut

        override fun restore(): AuthState = AuthState.SignedOut

        override fun markRevoked(): AuthState = AuthState.Revoked

        override fun beginProviderSignIn(provider: AuthProvider): AuthState = AuthState.AwaitingProviderToken("google")

        override fun abandonProviderSignIn(): AuthState = AuthState.SignedOut

        override fun abandonEmailSignIn(): AuthState = AuthState.SignedOut

        override fun abandonSetup(): AuthState = AuthState.SignedOut

        override suspend fun requestEmailCode(email: String): AuthState = AuthState.AwaitingOtp(email)

        override suspend fun resendEmailCode() = Unit

        override suspend fun verifyEmailCode(code: String): AuthState = AuthState.SetupPending

        override suspend fun registerDevice(): AuthState = AuthState.Registered

        override suspend fun renewSetupToken(): AuthState = AuthState.SetupPending

        override suspend fun signOut(): AuthState = AuthState.SignedOut

        override suspend fun refresh(): AuthState = AuthState.Registered

        override suspend fun completeProviderSignIn(idToken: String): ProviderSignInOutcome = error("unused")

        override suspend fun billing(): BillingStatus = error("unused")

        override suspend fun completeAccountSetup(kdfSaltBase64: String, keyVerifier: String) = error("unused")

        override suspend fun deleteVault(vaultId: String) = error("unused")

        override suspend fun devices(): List<AccountDevice> = error("unused")

        override suspend fun keyMaterial(): KeyMaterial = error("unused")

        override suspend fun keyMaterialIfConfigured(): KeyMaterial? = error("unused")

        override suspend fun createFreshVault(): Nothing = error("unexpected createFreshVault")

        override suspend fun mobileVaults(history: String?): Nothing = error("unexpected mobileVaults")

        override suspend fun cloudResetStatus(): Nothing = error("unexpected cloudResetStatus")

        override suspend fun requestCloudResetCode(): Nothing = error("unexpected requestCloudResetCode")

        override suspend fun scheduleCloudReset(challengeId: String, code: String, confirmation: String): Nothing =
            error("unexpected scheduleCloudReset")

        override suspend fun cancelCloudReset(requestId: String): Nothing = error("unexpected cancelCloudReset")

        override suspend fun renameDevice(id: String, name: String) = error("unused")

        override suspend fun revokeDevice(id: String) = error("unused")

        override suspend fun storage(): StorageUsage = error("unused")

        override suspend fun vaults(): List<VaultSummary> = error("unused")

        override suspend fun billingPortalUrl(): String = error("unused")

        override suspend fun checkoutToken(): CheckoutToken = error("unused")

        override suspend fun refreshBilling(): BillingStatus = error("unused")

        override suspend fun registerMobileVault(vaultId: String, name: String, history: String?) = error("unused")

        override suspend fun submitAppStoreTransaction(signedTransactionInfo: String): BillingStatus = error("unused")

        override suspend fun sendFeedback(payloadJson: ByteArray) = error("unused")

        override fun deviceApprover(): DeviceApprover = error("unused")

        override suspend fun sendTelemetry(batchJson: ByteArray): TelemetryDelivery = TelemetryDelivery.ACCEPTED
    }

    private class MemoryQueue : TelemetryQueueStorage {
        override fun load(): List<TelemetryEvent> = emptyList()

        override fun save(events: List<TelemetryEvent>) = Unit
    }

    @Test
    fun rendersStartingUnavailableAndReadyPhases() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val strings = AndroidErrorStrings(context)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val store =
            SignInStore(
                session = NoopSession(),
                executor = CoreExecutor(threadName = "ui-test-auth-gate"),
                mapping = ErrorMapping(strings),
                errors = ShellErrors(strings),
                initial = AuthState.SignedOut,
                google = null,
                telemetry = Telemetry(store = MemoryQueue(), scope = scope),
                scope = scope
            )
        var phase by mutableStateOf<AuthPhase>(AuthPhase.Starting)

        try {
            compose.setContent {
                MemryTheme {
                    AuthPhaseContent(phase = phase)
                }
            }

            compose.onNodeWithTag("auth.launch").assertIsDisplayed()
            compose.onNodeWithText("Restoring your session").assertIsDisplayed()

            compose.runOnIdle {
                phase =
                    AuthPhase.Unavailable(
                        UserFacingError(
                            code = ErrorCode("shell.syncEnvironmentProductionRefused"),
                            title = "This build of Memry may not use the live server.",
                            guidance = null,
                            recourse = UserFacingError.Recourse.BLOCKED,
                            isUserVisible = true
                        )
                    )
            }
            compose.waitForIdle()
            compose.onNodeWithTag("auth.unavailable").assertIsDisplayed()
            compose.onNodeWithText("This build of Memry may not use the live server.").assertIsDisplayed()
            compose.onNodeWithText("Nothing on this device was changed. Open Memry again later.").assertIsDisplayed()

            compose.runOnIdle { phase = AuthPhase.Ready(store) }
            compose.waitForIdle()
            compose.onNodeWithTag("auth.signIn").assertIsDisplayed()
            compose.onNodeWithText("Sign in to Memry").assertIsDisplayed()
        } finally {
            scope.cancel()
        }
    }
}
