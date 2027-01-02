package com.memrynote.app.features.unlock

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.Log
import com.memrynote.core.AccountDevice
import com.memrynote.core.ApiException
import com.memrynote.core.AuthProvider
import com.memrynote.core.AuthSessionInterface
import com.memrynote.core.AuthState
import com.memrynote.core.BillingStatus
import com.memrynote.core.CheckoutToken
import com.memrynote.core.CryptoException
import com.memrynote.core.DeviceApprover
import com.memrynote.core.KeyMaterial
import com.memrynote.core.ProviderSignInOutcome
import com.memrynote.core.RecoveryException
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.StorageUsage
import com.memrynote.core.TelemetryDelivery
import com.memrynote.core.VaultSummary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class RecoveryPhraseStoreTest {
    private val executor = CoreExecutor(threadName = "test-recovery")

    @Test
    fun mismatchWritesNothingKeepsPhraseAndValidPhraseStoresClearsAndConfirms() = runTest {
        val salt = ByteArray(16) { 5 }
        val crypto = FakeRecoveryCrypto()
        val expectedKey = crypto.derive("good phrase", salt)
        val expectedVerifier = crypto.verifier(expectedKey)
        val secureStore = RecordingSecureStore()
        val confirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto)
        val store =
            RecoveryPhraseStore(
                executor = executor,
                source = { AccountKeyMaterial(salt, expectedVerifier) },
                secureStore = secureStore,
                keyConfirmation = confirmation,
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                accountEmail = { "user@example.com" },
                crypto = crypto,
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                log = UnlockTestFixtures.silentLog
            )

        // Wrong phrase -> verifier mismatch writes nothing and keeps typed phrase.
        store.phrase = "wrong phrase"
        store.unlock()
        assertEquals(ErrorCode("recovery.verifierMismatch"), store.error.value?.code)
        assertEquals("wrong phrase", store.phrase)
        assertTrue(secureStore.written.isEmpty())
        assertFalse(store.isUnlocked.value)
        assertFalse(confirmation.isConfirmed)

        // Correct phrase -> writes key, marks confirmed with verifier & email, clears phrase.
        store.phrase = "  GOOD phrase  "
        store.unlock()
        assertNull(store.error.value)
        assertEquals("", store.phrase)
        assertTrue(store.isUnlocked.value)
        assertEquals(listOf(SecureStoreKey.MASTER_KEY), secureStore.written)
        assertTrue(confirmation.isConfirmed(expectedKey, "user@example.com"))
    }

    @Test
    fun unknownWordMarksIndexWithoutLeakingWordToLogsOrError() = runTest {
        val logged = mutableListOf<String>()
        val crypto =
            FakeRecoveryCrypto(
                validateFn = { throw RecoveryException.UnknownWord("blorp") }
            )
        val store =
            RecoveryPhraseStore(
                executor = executor,
                source = { error("must validate before fetching") },
                secureStore = RecordingSecureStore(),
                keyConfirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto),
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                crypto = crypto,
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                log = Log.capturing { _, line -> logged.add(line) }
            )

        store.phrase = "abandon ability BLORP about"
        store.unlock()

        assertEquals(2, store.highlightedWord.value)
        assertEquals(ErrorCode("recovery.unknownWord"), store.error.value?.code)
        assertFalse(store.error.value?.text?.contains("blorp", ignoreCase = true) == true)
        assertTrue(logged.none { it.contains("blorp", ignoreCase = true) })
    }

    @Test
    fun cancellationIsRethrownNotRecordedAndOutOfMemoryMapsAsCryptoNotWrongPhrase() = runTest {
        val cancelStore =
            RecoveryPhraseStore(
                executor = executor,
                source = { throw CancellationException("cancelled") },
                secureStore = RecordingSecureStore(),
                keyConfirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), FakeRecoveryCrypto()),
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                crypto = FakeRecoveryCrypto(),
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                log = UnlockTestFixtures.silentLog
            )
        cancelStore.phrase = "some words"
        try {
            cancelStore.unlock()
            fail("expected CancellationException")
        } catch (_: CancellationException) {
            // expected
        }
        assertNull(cancelStore.error.value)
        assertFalse(cancelStore.isWorking.value)

        val oomCrypto =
            FakeRecoveryCrypto(
                deriveFn = { _, _ -> throw RecoveryException.Crypto(CryptoException.OutOfMemory(64UL)) }
            )
        val oomStore =
            RecoveryPhraseStore(
                executor = executor,
                source = { AccountKeyMaterial(ByteArray(16) { 1 }, "v") },
                secureStore = RecordingSecureStore(),
                keyConfirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), oomCrypto),
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                crypto = oomCrypto,
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                log = UnlockTestFixtures.silentLog
            )
        oomStore.phrase = "valid phrase"
        oomStore.unlock()
        assertEquals(ErrorCode("crypto.outOfMemory"), oomStore.error.value?.code)
    }

    @Test
    fun submitUnlockSurvivesUiScopeCancellationAndUnlocksVault() = runTest {
        val salt = ByteArray(16) { 9 }
        val crypto = FakeRecoveryCrypto()
        val expectedKey = crypto.derive("good phrase", salt)
        val expectedVerifier = crypto.verifier(expectedKey)
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val secureStore = RecordingSecureStore()
        val confirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto)
        val store =
            RecoveryPhraseStore(
                executor = executor,
                source = {
                    executor.await {
                        started.complete(Unit)
                        release.await()
                        AccountKeyMaterial(salt, expectedVerifier)
                    }
                },
                secureStore = secureStore,
                keyConfirmation = confirmation,
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                accountEmail = { "user@example.com" },
                crypto = crypto,
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                log = UnlockTestFixtures.silentLog
            )

        store.phrase = "good phrase"
        val uiScope = CoroutineScope(SupervisorJob() + UnconfinedTestDispatcher(testScheduler))
        var unlockJob: Job? = null
        uiScope.launch {
            unlockJob = store.submitUnlock()
        }
        started.await()
        uiScope.cancel()

        assertTrue(store.isWorking.value)
        release.complete(Unit)
        requireNotNull(unlockJob).join()

        assertFalse(store.isWorking.value)
        assertTrue(store.isUnlocked.value)
        assertEquals("", store.phrase)
        assertEquals(listOf(SecureStoreKey.MASTER_KEY), secureStore.written)
        assertTrue(confirmation.isConfirmed(expectedKey, "user@example.com"))
    }

    @Test
    fun coreAccountKeyMaterialRejectsMalformedBase64SaltAndKeepsVerifierVerbatim() = runTest {
        val badSession = KeyMaterialStubSession(KeyMaterial("not!base64!", "v=="))
        try {
            CoreAccountKeyMaterial(badSession, executor).accountKeyMaterial()
            fail("expected MalformedResponse")
        } catch (e: ApiException.MalformedResponse) {
            assertEquals("/auth/key-verifier", e.path)
        }

        val goodSession = KeyMaterialStubSession(KeyMaterial("AQIDBA==", "raw-verifier=="))
        val material = CoreAccountKeyMaterial(goodSession, executor).accountKeyMaterial()
        assertTrue(byteArrayOf(1, 2, 3, 4).contentEquals(material.kdfSalt))
        assertEquals("raw-verifier==", material.keyVerifier)
    }

    private class KeyMaterialStubSession(private val answer: KeyMaterial) : AuthSessionInterface {
        override suspend fun keyMaterial(): KeyMaterial = answer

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

        override suspend fun completeAccountSetup(kdfSaltBase64: String, keyVerifier: String) = error("unused")

        override suspend fun deleteVault(vaultId: String) = error("unused")

        override suspend fun devices(): List<AccountDevice> = error("unused")

        override suspend fun keyMaterialIfConfigured(): KeyMaterial? = error("unused")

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
