package com.memrynote.app.features.auth

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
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
import com.memrynote.app.features.unlock.AccountKeyConfirmationStore
import com.memrynote.app.features.unlock.CloudResetStore
import com.memrynote.app.features.unlock.CoreRecoveryCrypto
import com.memrynote.app.features.unlock.EncryptionGateCoordinator
import com.memrynote.app.features.unlock.KeyConfirmationStorage
import com.memrynote.app.features.unlock.UnlockFlow
import com.memrynote.app.features.unlock.UnlockGate
import com.memrynote.app.testing.MemorySecureStore
import com.memrynote.core.AccountDevice
import com.memrynote.core.ApiException
import com.memrynote.core.AuthProvider
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.BillingStatus
import com.memrynote.core.CheckoutToken
import com.memrynote.core.CloudResetStatus
import com.memrynote.core.DeviceApprover
import com.memrynote.core.EncryptionKeyState
import com.memrynote.core.KeyMaterial
import com.memrynote.core.ProviderSignInOutcome
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.StorageUsage
import com.memrynote.core.TelemetryDelivery
import com.memrynote.core.TransportException
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AuthGateTest {
    @get:Rule
    val compose = createComposeRule()

    internal class NoopSession(private val plan: BillingStatus? = null) : AuthSessionInterface {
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

        override suspend fun billing(): BillingStatus = checkNotNull(plan)

        override suspend fun completeAccountSetup(kdfSaltBase64: String, keyVerifier: String) = error("unused")

        override suspend fun deleteVault(vaultId: String) = error("unused")

        override suspend fun devices(): List<AccountDevice> = error("unused")

        override suspend fun keyMaterial(): KeyMaterial = error("unused")

        override suspend fun keyMaterialIfConfigured(): KeyMaterial? = error("unused")

        override suspend fun createFreshVault(): Nothing = error("unexpected createFreshVault")

        override suspend fun mobileVaults(history: String?): Nothing = error("unexpected mobileVaults")

        override suspend fun cloudResetStatus(): CloudResetStatus = CloudResetStatus.Scheduled("pending", 1L)

        override suspend fun requestCloudResetCode(): Nothing = error("unexpected requestCloudResetCode")

        override suspend fun scheduleCloudReset(challengeId: String, code: String, confirmation: String): Nothing =
            error("unexpected scheduleCloudReset")

        override suspend fun recoverPendingReset(masterKey: ByteArray, requestId: String): Nothing =
            error("unexpected recoverPendingReset")

        override suspend fun retryPendingRecovery(): Nothing = error("unexpected retryPendingRecovery")

        override suspend fun cancelCloudReset(requestId: String): CloudResetStatus {
            check(requestId == "pending")
            return CloudResetStatus.None
        }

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

    private class Confirmation : KeyConfirmationStorage {
        override var isConfirmed = false
        override var confirmedVerifier: String? = null
        override var confirmedAccountEmail: String? = null
        override var requiresLiveCheck = false
    }

    @Test
    fun legacyConfirmationRequiresLiveVerificationBeforeOpeningVaults() = verificationRetry(false)

    @Test
    fun pendingDeletionBlocksVaultsUntilCancellationSucceeds() = verificationRetry(true)

    private fun verificationRetry(recovering: Boolean) {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val executor = CoreExecutor(threadName = "ui-test-legacy-key")
        val key = ByteArray(32) { 7 }
        val keys = MemorySecureStore().apply { set(SecureStoreKey.MASTER_KEY, key) }
        if (recovering) keys.set(SecureStoreKey.PENDING_RECOVERY, byteArrayOf(1))
        val confirmation = AccountKeyConfirmationStore(Confirmation()).apply { markConfirmed() }
        var offline = true
        val gate = EncryptionGateCoordinator(
            retryRecovery = { keys.delete(SecureStoreKey.PENDING_RECOVERY) },
            fetchBilling = {
                BillingStatus(
                    "test@example.com", "pro", "active", null, 0L, 0L, 0L, 0L, 0L,
                    null, null, null, null, null, null, EncryptionKeyState.CONFIGURED
                )
            },
            fetchKeyMaterial = {
                if (offline) throw ApiException.Transport(TransportException.Offline())
                KeyMaterial("salt", executor.run { CoreRecoveryCrypto.verifier(key) }, EncryptionKeyState.CONFIGURED)
            },
            secureStore = keys,
            keyConfirmation = confirmation,
            executor = executor,
            mapping = ErrorMapping(AndroidErrorStrings(context)),
            scope = scope
        )
        val flow = UnlockFlow(gate, { error("no setup") }, { error("no recovery") }, { null }, scope)
        try {
            compose.runOnIdle { flow.start() }
            compose.setContent {
                MemryTheme {
                    UnlockGate(flow, unlocked = { sync, _, _ -> check(sync) })
                }
            }
            val title = if (recovering) "Check status" else "Connect to the internet to load your vaults"
            compose.waitUntil { compose.onAllNodesWithText(title).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(title).assertIsDisplayed()
            assertFalse(gate.allowsSync)
            if (recovering) {
                compose.onNodeWithText("Checking cloud deletion").assertDoesNotExist()
                val detail = "Could not cancel the reset. Check the status and try again."
                compose.onNodeWithText(detail).assertIsDisplayed()
            }
            compose.runOnIdle { offline = false }
            compose.onNodeWithText("Try again").assertIsDisplayed().performClick()
            compose.waitUntil { gate.allowsSync }
            compose.onNodeWithText(title).assertDoesNotExist()
        } finally {
            compose.runOnIdle { flow.close() }
        }
    }

    @Test
    fun freePlanCanCancelAfterTheLocalCountdownEndsWithoutEnablingSync() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val executor = CoreExecutor(threadName = "ui-test-free-reset")
        val confirmation = Confirmation()
        val gate = EncryptionGateCoordinator(
            fetchBilling = {
                BillingStatus(
                    "free@example.com", "free", "active", null, 0L, 0L, 0L, 0L, 0L,
                    null, null, null, null, null, null, EncryptionKeyState.UNCONFIGURED
                )
            },
            fetchKeyMaterial = { null },
            secureStore = MemorySecureStore(),
            keyConfirmation = AccountKeyConfirmationStore(confirmation),
            executor = executor,
            mapping = ErrorMapping(AndroidErrorStrings(context)),
            scope = scope
        )
        val flow = UnlockFlow(
            gate = gate,
            createSetupStore = { error("unexpected setup") },
            createPhraseStore = { error("unexpected recovery") },
            createLinkStore = { null },
            flowScope = scope,
            resetNotice = CloudResetStore(NoopSession(), executor, scope) { error("unexpected expiry") }
        )
        try {
            compose.runOnIdle { flow.start() }
            compose.setContent {
                MemryTheme {
                    UnlockGate(flow, unlocked = { sync, _, _ -> assertFalse(sync) })
                }
            }
            compose.waitUntil { compose.onAllNodesWithText("Cancel reset").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("00:00:00").assertIsDisplayed()
            compose.onNodeWithText("Check status").assertExists()
            compose.onNodeWithText("Cancel reset").performClick()
            compose.waitUntil { compose.onAllNodesWithText("Reset canceled").fetchSemanticsNodes().isNotEmpty() }
            assertFalse(gate.allowsSync)
        } finally {
            compose.runOnIdle { flow.close() }
        }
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
