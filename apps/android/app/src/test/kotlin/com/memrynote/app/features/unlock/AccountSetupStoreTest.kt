package com.memrynote.app.features.unlock

import com.memrynote.app.core.CoreExecutor
import com.memrynote.core.AccountDevice
import com.memrynote.core.ApiException
import com.memrynote.core.AuthProvider
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.BillingStatus
import com.memrynote.core.CheckoutToken
import com.memrynote.core.DeviceApprover
import com.memrynote.core.EncryptionKeyState
import com.memrynote.core.KeyMaterial
import com.memrynote.core.ProviderSignInOutcome
import com.memrynote.core.SecureStoreException
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.StorageUsage
import com.memrynote.core.TelemetryDelivery
import com.memrynote.core.TransportException
import com.memrynote.core.VaultSummary
import java.util.Base64
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class AccountSetupStoreTest {
    private val executor = CoreExecutor(threadName = "test-setup")
    private val crypto = FakeRecoveryCrypto()

    private class ScriptedAccount(
        var keyMaterialAnswer: suspend () -> AccountKeyMaterial?,
        var completeSetupAnswer: suspend (String, String) -> Unit = { _, _ -> }
    ) : AccountSetting {
        var asked = 0
        val published = mutableListOf<Pair<String, String>>()

        override suspend fun keyMaterialIfConfigured(): AccountKeyMaterial? {
            asked += 1
            return keyMaterialAnswer()
        }

        override suspend fun completeSetup(kdfSaltBase64: String, keyVerifier: String) {
            published.add(kdfSaltBase64 to keyVerifier)
            completeSetupAnswer(kdfSaltBase64, keyVerifier)
        }
    }

    @Test
    fun newAccountIntroPhraseConfirmKeepsAnswersOnBackAndPublishesBeforeStore() = runTest {
        val staleKey = ByteArray(32) { 0xAA.toByte() }
        val secureStore = RecordingSecureStore(seed = mapOf(SecureStoreKey.MASTER_KEY to staleKey))
        val confirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto)
        val account = ScriptedAccount(keyMaterialAnswer = { null })
        val picks = ArrayDeque(listOf(2, 5, 7))
        val store =
            AccountSetupStore(
                account = account,
                secureStore = secureStore,
                keyConfirmation = confirmation,
                executor = executor,
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                planName = "Pro",
                accountEmail = { "user@example.com" },
                crypto = crypto,
                random = { picks.removeFirst() },
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                authLog = UnlockTestFixtures.silentLog,
                secureStoreLog = UnlockTestFixtures.silentLog
            )

        store.begin()
        assertEquals(1, account.asked)
        assertEquals(SetupPhase.Intro, store.phase.value)
        assertTrue(store.canDismiss)

        store.createRecoveryKey()
        val phrasePhase = store.phase.value as SetupPhase.Phrase
        assertEquals(24, phrasePhase.words.size)
        val expectedIndices = listOf(2, 13, 23)
        assertEquals(expectedIndices, store.confirmationIndices.value)

        store.continueToConfirmation()
        assertTrue(store.phase.value is SetupPhase.Confirming)
        assertFalse(store.canFinishConfirmation)

        // Case & whitespace insensitive, empty never correct.
        assertFalse(store.isCorrect("", 2))
        assertTrue(store.isCorrect("  WORD3 ", 2))
        store.updateAnswer(2, "  WORD3 ")
        store.updateAnswer(13, "word14")
        store.updateAnswer(23, "word24")
        assertTrue(store.canFinishConfirmation)

        // "Show the words again" keeps the same phrase, indices, and typed answers.
        store.showPhraseAgain()
        assertEquals(phrasePhase, store.phase.value)
        assertEquals(expectedIndices, store.confirmationIndices.value)
        assertEquals("  WORD3 ", store.answers[2])

        store.continueToConfirmation()
        store.establish()
        assertEquals(SetupPhase.Established, store.phase.value)
        assertEquals(1, account.published.size)
        assertEquals(16, Base64.getDecoder().decode(account.published[0].first).size)
        assertEquals(listOf(SecureStoreKey.MASTER_KEY), secureStore.written)
        val newKey = requireNotNull(secureStore.current(SecureStoreKey.MASTER_KEY))
        assertFalse(newKey.contentEquals(staleKey))
        assertTrue(confirmation.isConfirmed(newKey, "user@example.com"))
    }

    @Test
    fun unreachableServerNeverMintsPhraseAndPublishStoreFailureRestartsAtServerCheck() = runTest {
        val offlineAccount =
            ScriptedAccount(
                keyMaterialAnswer = { throw ApiException.Transport(TransportException.Offline()) }
            )
        val offlineStore =
            AccountSetupStore(
                account = offlineAccount,
                secureStore = RecordingSecureStore(),
                keyConfirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto),
                executor = executor,
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                crypto = crypto,
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                authLog = UnlockTestFixtures.silentLog,
                secureStoreLog = UnlockTestFixtures.silentLog
            )
        offlineStore.begin()
        assertTrue(offlineStore.phase.value is SetupPhase.Failed)
        assertNull(offlineStore.currentWords)

        // Publish succeeds, then secureStore.set fails -> Failed, and startOver asks server again.
        val failingStore = RecordingSecureStore(failSet = SecureStoreException.Failed("disk full"))
        var configuredAfterPublish = false
        val account =
            ScriptedAccount(
                keyMaterialAnswer = {
                    if (configuredAfterPublish) {
                        AccountKeyMaterial(ByteArray(16) { 1 }, "published-verifier")
                    } else {
                        null
                    }
                },
                completeSetupAnswer = { _, _ -> configuredAfterPublish = true }
            )
        val store =
            AccountSetupStore(
                account = account,
                secureStore = failingStore,
                keyConfirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto),
                executor = executor,
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                crypto = crypto,
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                authLog = UnlockTestFixtures.silentLog,
                secureStoreLog = UnlockTestFixtures.silentLog
            )
        store.begin()
        store.createRecoveryKey()
        store.continueToConfirmation()
        store.establish()
        assertTrue(store.phase.value is SetupPhase.Failed)
        assertEquals(1, account.published.size)

        store.startOver()
        assertEquals(2, account.asked)
        assertEquals(SetupPhase.AlreadyConfigured, store.phase.value)
    }

    @Test
    fun conflictDeletesStaleKeyAndBeginDeletesMismatchedStaleKey() = runTest {
        val staleKey = ByteArray(32) { 0xAB.toByte() }
        val secureStore = RecordingSecureStore(seed = mapOf(SecureStoreKey.MASTER_KEY to staleKey))
        val confirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto)
        confirmation.markConfirmed("stale-v", "user@example.com")
        val conflictAccount =
            ScriptedAccount(
                keyMaterialAnswer = { null },
                completeSetupAnswer = { _, _ ->
                    throw ApiException.Status(409u, "VALIDATION_ERROR", "already configured")
                }
            )
        val conflictStore =
            AccountSetupStore(
                account = conflictAccount,
                secureStore = secureStore,
                keyConfirmation = confirmation,
                executor = executor,
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                crypto = crypto,
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                authLog = UnlockTestFixtures.silentLog,
                secureStoreLog = UnlockTestFixtures.silentLog
            )
        conflictStore.begin()
        conflictStore.createRecoveryKey()
        conflictStore.continueToConfirmation()
        conflictStore.establish()

        assertEquals(SetupPhase.AlreadyConfigured, conflictStore.phase.value)
        assertEquals(listOf(SecureStoreKey.MASTER_KEY), secureStore.deleted)
        assertNull(secureStore.current(SecureStoreKey.MASTER_KEY))
        assertFalse(confirmation.isConfirmed)

        // begin() finding a different server verifier deletes stale local master key.
        val staleStore2 = RecordingSecureStore(seed = mapOf(SecureStoreKey.MASTER_KEY to staleKey))
        val confirm2 = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto)
        confirm2.markConfirmed(crypto.verifier(staleKey))
        val configuredAccount =
            ScriptedAccount(
                keyMaterialAnswer = { AccountKeyMaterial(ByteArray(16) { 7 }, "other-verifier") }
            )
        val beginStore =
            AccountSetupStore(
                account = configuredAccount,
                secureStore = staleStore2,
                keyConfirmation = confirm2,
                executor = executor,
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                crypto = crypto,
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                authLog = UnlockTestFixtures.silentLog,
                secureStoreLog = UnlockTestFixtures.silentLog
            )
        beginStore.begin()
        assertEquals(SetupPhase.AlreadyConfigured, beginStore.phase.value)
        assertEquals(listOf(SecureStoreKey.MASTER_KEY), staleStore2.deleted)
        assertFalse(confirm2.isConfirmed)
    }

    @Test
    fun establishSurvivesUiScopeCancellationAndStoresMasterKey() = runTest {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val secureStore = RecordingSecureStore()
        val confirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto)
        val account =
            ScriptedAccount(
                keyMaterialAnswer = { null },
                completeSetupAnswer = { _, _ ->
                    executor.await {
                        started.complete(Unit)
                        release.await()
                    }
                }
            )
        val store =
            AccountSetupStore(
                account = account,
                secureStore = secureStore,
                keyConfirmation = confirmation,
                executor = executor,
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                planName = "Pro",
                accountEmail = { "user@example.com" },
                crypto = crypto,
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                authLog = UnlockTestFixtures.silentLog,
                secureStoreLog = UnlockTestFixtures.silentLog
            )

        store.start().join()
        store.requestCreateRecoveryKey().join()
        store.continueToConfirmation()

        // Launch establish from a short-lived UI scope and cancel it mid-flight (simulating rotation).
        val uiScope = CoroutineScope(SupervisorJob() + UnconfinedTestDispatcher(testScheduler))
        var establishJob: kotlinx.coroutines.Job? = null
        uiScope.launch {
            establishJob = store.requestEstablish()
        }
        started.await()
        uiScope.cancel()

        // Re-running start() from a recreated composition must be a no-op while Establishing.
        store.start()
        assertEquals(SetupPhase.Establishing, store.phase.value)

        release.complete(Unit)
        requireNotNull(establishJob).join()

        assertEquals(SetupPhase.Established, store.phase.value)
        assertEquals(1, account.published.size)
        assertEquals(listOf(SecureStoreKey.MASTER_KEY), secureStore.written)
        val storedKey = requireNotNull(secureStore.current(SecureStoreKey.MASTER_KEY))
        assertTrue(confirmation.isConfirmed(storedKey, "user@example.com"))
    }

    @Test
    fun coreAccountSettingTreatsUnconfiguredLegacyKeyAsNull() = runTest {
        val salt = Base64.getEncoder().encodeToString(ByteArray(16) { 9 })
        val unconfigured =
            CoreAccountSetting(
                SetupStubSession(KeyMaterial(salt, "legacy", EncryptionKeyState.UNCONFIGURED)),
                executor
            )
        assertNull(unconfigured.keyMaterialIfConfigured())

        val configured =
            CoreAccountSetting(
                SetupStubSession(KeyMaterial(salt, "real", EncryptionKeyState.CONFIGURED)),
                executor
            )
        assertEquals("real", configured.keyMaterialIfConfigured()?.keyVerifier)

        val olderServer =
            CoreAccountSetting(
                SetupStubSession(KeyMaterial(salt, "older", null)),
                executor
            )
        assertNotNull(olderServer.keyMaterialIfConfigured())
    }

    private class SetupStubSession(private val answer: KeyMaterial?) : AuthSessionInterface {
        override suspend fun keyMaterialIfConfigured(): KeyMaterial? = answer

        override suspend fun createFreshVault(): Nothing = error("unexpected createFreshVault")

        override suspend fun mobileVaults(history: String?): Nothing = error("unexpected mobileVaults")

        override suspend fun cloudResetStatus(): Nothing = error("unexpected cloudResetStatus")

        override suspend fun requestCloudResetCode(): Nothing = error("unexpected requestCloudResetCode")

        override suspend fun scheduleCloudReset(challengeId: String, code: String, confirmation: String): Nothing =
            error("unexpected scheduleCloudReset")

        override suspend fun recoverPendingReset(masterKey: ByteArray, requestId: String): Nothing =
            error("unexpected recoverPendingReset")

        override suspend fun retryPendingRecovery(): Nothing = error("unexpected retryPendingRecovery")

        override suspend fun cancelCloudReset(requestId: String): Nothing = error("unexpected cancelCloudReset")

        override suspend fun completeAccountSetup(kdfSaltBase64: String, keyVerifier: String) = Unit

        override fun state(): AuthState = AuthState.Registered

        override fun restore(): AuthState = AuthState.Registered

        override fun markRevoked(): AuthState = AuthState.Revoked

        override fun beginProviderSignIn(provider: AuthProvider): AuthState = error("unused")

        override fun abandonProviderSignIn(): AuthState = error("unused")

        override fun abandonEmailSignIn(): AuthState = error("unused")

        override fun abandonSetup(): AuthState = error("unused")

        override suspend fun requestEmailCode(email: String): AuthState = error("unused")

        override suspend fun resendEmailCode() = error("unused")

        override suspend fun verifyEmailCode(code: String): AuthState = error("unused")

        override suspend fun registerDevice(): AuthState = error("unused")

        override suspend fun renewSetupToken(): AuthState = error("unused")

        override suspend fun signOut(): AuthState = error("unused")

        override suspend fun refresh(): AuthState = error("unused")

        override suspend fun completeProviderSignIn(idToken: String): ProviderSignInOutcome = error("unused")

        override suspend fun billing(): BillingStatus = error("unused")

        override suspend fun deleteVault(vaultId: String) = error("unused")

        override suspend fun devices(): List<AccountDevice> = error("unused")

        override suspend fun keyMaterial(): KeyMaterial = error("unused")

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

        override suspend fun sendTelemetry(batchJson: ByteArray): TelemetryDelivery = error("unused")
    }
}
