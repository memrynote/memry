package com.memrynote.app.features.unlock

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorCode
import com.memrynote.core.ApiException
import com.memrynote.core.BillingStatus
import com.memrynote.core.EncryptionKeyState
import com.memrynote.core.KeyMaterial
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.TransportException
import java.time.Instant
import java.util.Base64
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class EncryptionGateTest {
    private val crypto = FakeRecoveryCrypto()
    private val executor = CoreExecutor(threadName = "test-gate")

    private fun confirmation() = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto)

    @Test
    fun resolveCoversFreeInactiveExpiredAndLegacyUnconfigured() {
        val now = Instant.ofEpochSecond(10_000)

        val free = UnlockTestFixtures.billing(plan = "free", status = "inactive")
        assertEquals(
            EncryptionGateState.NotRequired,
            EncryptionGateState.resolve(free, hasMasterKey = true, isMasterKeyConfirmed = true, now = now)
        )
        assertFalse(EncryptionGateState.NotRequired.allowsSync)

        val canceled = UnlockTestFixtures.billing(plan = "pro", status = "canceled")
        assertEquals(
            EncryptionGateState.NotRequired,
            EncryptionGateState.resolve(canceled, hasMasterKey = false, isMasterKeyConfirmed = false, now = now)
        )

        val pastDue =
            UnlockTestFixtures.billing(
                plan = "plus",
                status = "past_due",
                encryptionKeyState = EncryptionKeyState.CONFIGURED
            )
        assertEquals(
            EncryptionGateState.NotRequired,
            EncryptionGateState.resolve(pastDue, hasMasterKey = true, isMasterKeyConfirmed = true, now = now)
        )

        val expired =
            UnlockTestFixtures.billing(
                plan = "pro",
                status = "active",
                expiresAt = now.epochSecond - 60,
                encryptionKeyState = EncryptionKeyState.UNCONFIGURED
            )
        assertEquals(
            EncryptionGateState.NotRequired,
            EncryptionGateState.resolve(expired, hasMasterKey = false, isMasterKeyConfirmed = false, now = now)
        )

        // Millisecond epoch timestamps (> 10_000_000_000) normalize to seconds; <= 0 is absent.
        val futureMillis =
            UnlockTestFixtures.billing(
                plan = "pro",
                status = "active",
                expiresAt = 1_800_000_000_000L,
                encryptionKeyState = EncryptionKeyState.UNCONFIGURED
            )
        assertTrue(EncryptionGateState.isPaidActive(futureMillis, Instant.ofEpochSecond(1_700_000_000L)))
        val pastMillis = futureMillis.copy(expiresAt = 1_600_000_000_000L)
        assertFalse(EncryptionGateState.isPaidActive(pastMillis, Instant.ofEpochSecond(1_700_000_000L)))
        val nonPositiveExpiry = futureMillis.copy(expiresAt = 0L)
        assertTrue(EncryptionGateState.isPaidActive(nonPositiveExpiry, now))

        val paidUnconfigured =
            UnlockTestFixtures.billing(
                plan = "plus",
                status = "active",
                encryptionKeyState = EncryptionKeyState.UNCONFIGURED
            )
        val legacyWithKey =
            EncryptionGateState.resolve(paidUnconfigured, hasMasterKey = true, isMasterKeyConfirmed = true, now = now)
        assertEquals(EncryptionGateState.SetupNeeded(planName = "Plus"), legacyWithKey)
        assertFalse(legacyWithKey.allowsSync)
        assertTrue(legacyWithKey.isPending)
    }

    @Test
    fun resolveCoversConfiguredPaidAndOfflineConfirmation() {
        val now = Instant.ofEpochSecond(10_000)
        for (keyState in listOf(EncryptionKeyState.CONFIGURED, null)) {
            val paid = UnlockTestFixtures.billing(plan = "pro", status = "active", encryptionKeyState = keyState)
            assertEquals(
                EncryptionGateState.UnlockNeeded,
                EncryptionGateState.resolve(paid, hasMasterKey = false, isMasterKeyConfirmed = false, now = now)
            )
            assertEquals(
                EncryptionGateState.NotRequired,
                EncryptionGateState.resolve(paid, hasMasterKey = true, isMasterKeyConfirmed = false, now = now)
            )
            assertEquals(
                EncryptionGateState.Ready,
                EncryptionGateState.resolve(paid, hasMasterKey = true, isMasterKeyConfirmed = true, now = now)
            )
        }

        assertEquals(
            EncryptionGateState.OfflineConfirmed,
            EncryptionGateState.resolve(null, hasMasterKey = true, isMasterKeyConfirmed = true, now = now)
        )
        assertEquals(
            EncryptionGateState.NotRequired,
            EncryptionGateState.resolve(null, hasMasterKey = true, isMasterKeyConfirmed = false, now = now)
        )
        assertEquals(
            EncryptionGateState.NotRequired,
            EncryptionGateState.resolve(null, hasMasterKey = false, isMasterKeyConfirmed = false, now = now)
        )
    }

    @Test
    fun confirmationStoreValidatesKeyBytesAndAccountEmail() {
        val store = confirmation()
        val keyA = ByteArray(32) { 0x11 }
        val keyB = ByteArray(32) { 0x22 }
        val verifierA = crypto.verifier(keyA)

        assertFalse(store.isConfirmed)
        assertFalse(store.isConfirmed(keyA, "alice@example.com"))

        store.markConfirmed(keyVerifier = verifierA, accountEmail = "alice@example.com")
        assertTrue(store.isConfirmed)
        assertEquals(verifierA, store.confirmedVerifier)
        assertTrue(store.isConfirmed(keyA, "ALICE@example.com"))
        assertFalse(store.isConfirmed(keyB, "alice@example.com"))
        assertFalse(store.isConfirmed(keyA, "bob@example.com"))
        assertFalse(store.awaitingVerification)

        val legacy = confirmation()
        legacy.markConfirmed(keyVerifier = verifierA)
        assertTrue(legacy.awaitingVerification)
        assertFalse(legacy.isConfirmed(keyA))
        legacy.markConfirmed(accountEmail = "alice@example.com")
        assertFalse(legacy.isConfirmed(keyA))

        store.clear()
        assertFalse(store.isConfirmed)
        assertNull(store.confirmedVerifier)
        assertNull(store.confirmedAccountEmail)
    }

    @Test
    fun freeToPaidUpgradeNotNowDismissalForegroundThrottleAndCompletion() = runTest {
        var billingFetches = 0
        var nextBilling: Result<BillingStatus> =
            Result.success(UnlockTestFixtures.billing(plan = "free", status = "inactive"))
        var clock = Instant.ofEpochSecond(1_000)
        val coordinator =
            makeCoordinator(
                scope = this,
                fetchBilling = {
                    billingFetches += 1
                    nextBilling.getOrThrow()
                },
                clock = { clock }
            )

        assertEquals(GatePresentation.Checking, coordinator.presentation.value)
        coordinator.checkInitial()
        assertEquals(EncryptionGateState.NotRequired, coordinator.state)

        val proUnconfigured =
            UnlockTestFixtures.billing(
                plan = "pro",
                status = "active",
                encryptionKeyState = EncryptionKeyState.UNCONFIGURED
            )
        nextBilling = Result.success(proUnconfigured)
        coordinator.applyBilling(proUnconfigured)
        assertEquals(GatePresentation.Setup("Pro"), coordinator.presentation.value)

        coordinator.dismissSetupForSession()
        assertTrue(coordinator.setupDismissedForSession.value)
        assertEquals(
            GatePresentation.Vaults(allowsSync = false, gateState = EncryptionGateState.SetupNeeded("Pro")),
            coordinator.presentation.value
        )

        clock = clock.plusSeconds(10)
        coordinator.refreshIfNeeded()
        assertEquals(1, billingFetches)

        clock = clock.plusSeconds(35)
        coordinator.refreshIfNeeded()
        assertEquals(2, billingFetches)
        assertTrue(coordinator.setupDismissedForSession.value)

        coordinator.requestGate()
        assertEquals(GatePresentation.Setup("Pro"), coordinator.presentation.value)
        coordinator.markSetupCompleted()
        assertTrue(coordinator.allowsSync)

        clock = clock.plusSeconds(120)
        coordinator.refreshIfNeeded()
        assertEquals(2, billingFetches)
    }

    @Test
    fun liveVerificationConfirmsMatchingDeletesMismatchAndKeepsLocalOnNetworkFailure() = runTest {
        val salt = Base64.getEncoder().encodeToString(ByteArray(16) { 2 })
        val realKey = ByteArray(32) { 0x42 }
        val staleKey = ByteArray(32) { 0xAA.toByte() }
        val paidConfigured =
            UnlockTestFixtures.billing(
                plan = "pro",
                status = "active",
                encryptionKeyState = EncryptionKeyState.CONFIGURED
            )

        var keyFetches = 0
        val confirmStore = confirmation()
        val matchingGate =
            makeCoordinator(
                scope = this,
                fetchBilling = { paidConfigured },
                fetchKeyMaterial = {
                    keyFetches += 1
                    KeyMaterial(salt, crypto.verifier(realKey), EncryptionKeyState.CONFIGURED)
                },
                secureStore = RecordingSecureStore(seed = mapOf(SecureStoreKey.MASTER_KEY to realKey)),
                keyConfirmation = confirmStore
            )
        matchingGate.checkInitial()
        assertEquals(1, keyFetches)
        assertEquals(EncryptionGateState.Ready, matchingGate.state)
        assertTrue(confirmStore.isConfirmed(realKey, paidConfigured.email))
        matchingGate.applyBilling(paidConfigured)
        assertEquals(1, keyFetches)

        val mismatchStore = RecordingSecureStore(seed = mapOf(SecureStoreKey.MASTER_KEY to staleKey))
        val mismatchConfirm = confirmation()
        mismatchConfirm.markConfirmed(crypto.verifier(staleKey), paidConfigured.email)
        val mismatchGate =
            makeCoordinator(
                scope = this,
                fetchBilling = { paidConfigured },
                fetchKeyMaterial = { KeyMaterial(salt, crypto.verifier(realKey), EncryptionKeyState.CONFIGURED) },
                secureStore = mismatchStore,
                keyConfirmation = mismatchConfirm
            )
        mismatchGate.checkInitial()
        assertEquals(listOf(SecureStoreKey.MASTER_KEY), mismatchStore.deleted)
        assertFalse(mismatchConfirm.isConfirmed)
        assertEquals(EncryptionGateState.UnlockNeeded, mismatchGate.state)

        val offlineStore = RecordingSecureStore(seed = mapOf(SecureStoreKey.MASTER_KEY to staleKey))
        val offlineGate =
            makeCoordinator(
                scope = this,
                fetchBilling = { paidConfigured },
                fetchKeyMaterial = { throw ApiException.Transport(TransportException.Offline()) },
                secureStore = offlineStore
            )
        offlineGate.checkInitial()
        assertTrue(offlineStore.deleted.isEmpty())
        assertEquals(EncryptionGateState.NotRequired, offlineGate.state)
    }

    @Test
    fun coldBillingOutageNeverEnablesSyncAndHoldsLegacyConfirmations() = runTest {
        val key = ByteArray(32) { 7 }
        for (email in listOf("alice@example.com", null)) {
            val confirmed = confirmation()
            confirmed.markConfirmed(crypto.verifier(key), email)
            val gate =
                makeCoordinator(
                    scope = this,
                    fetchBilling = { throw ApiException.Transport(TransportException.Offline()) },
                    secureStore = RecordingSecureStore(seed = mapOf(SecureStoreKey.MASTER_KEY to key)),
                    keyConfirmation = confirmed
                )
            gate.checkInitial()
            val expected =
                if (email == null) EncryptionGateState.VerificationRequired else EncryptionGateState.OfflineConfirmed
            assertEquals(expected, gate.state)
            assertFalse(gate.allowsSync)
            assertTrue(confirmed.requiresLiveCheck)
        }
    }

    @Test
    fun offlineUnconfirmedBlocksUntilReconnectAndOlderServerProbesKeyMaterial() = runTest {
        val staleKey = ByteArray(32) { 0xEE.toByte() }
        var clock = Instant.ofEpochSecond(2_000)
        var nextBilling: Result<BillingStatus> = Result.failure(ApiException.Transport(TransportException.Offline()))
        val offlineGate =
            makeCoordinator(
                scope = this,
                fetchBilling = { nextBilling.getOrThrow() },
                secureStore = RecordingSecureStore(seed = mapOf(SecureStoreKey.MASTER_KEY to staleKey)),
                clock = { clock }
            )
        offlineGate.checkInitial()
        assertEquals(EncryptionGateState.NotRequired, offlineGate.state)
        assertNull(offlineGate.lastBilling.value)

        nextBilling =
            Result.success(
                UnlockTestFixtures.billing(
                    plan = "plus",
                    status = "active",
                    encryptionKeyState = EncryptionKeyState.UNCONFIGURED
                )
            )
        clock = clock.plusSeconds(40)
        offlineGate.refreshIfNeeded()
        assertEquals(EncryptionGateState.SetupNeeded("Plus"), offlineGate.state)

        val olderPaid = UnlockTestFixtures.billing(plan = "pro", status = "active", encryptionKeyState = null)
        val setupProbe = makeCoordinator(scope = this, fetchBilling = { olderPaid }, fetchKeyMaterial = { null })
        setupProbe.checkInitial()
        assertEquals(EncryptionGateState.SetupNeeded("Pro"), setupProbe.state)

        val salt = Base64.getEncoder().encodeToString(ByteArray(16) { 4 })
        val unlockProbe =
            makeCoordinator(
                scope = this,
                fetchBilling = { olderPaid },
                fetchKeyMaterial = { KeyMaterial(salt, "server-v", null) }
            )
        unlockProbe.checkInitial()
        assertEquals(EncryptionGateState.UnlockNeeded, unlockProbe.state)
    }

    @Suppress("LongParameterList")
    private fun makeCoordinator(
        scope: kotlinx.coroutines.test.TestScope,
        fetchBilling: suspend () -> BillingStatus,
        fetchKeyMaterial: suspend () -> KeyMaterial? = { null },
        secureStore: RecordingSecureStore = RecordingSecureStore(),
        keyConfirmation: AccountKeyConfirmationStore = confirmation(),
        clock: () -> Instant = { Instant.ofEpochSecond(1_000) }
    ): EncryptionGateCoordinator = EncryptionGateCoordinator(
        fetchBilling = fetchBilling,
        fetchKeyMaterial = fetchKeyMaterial,
        secureStore = secureStore,
        keyConfirmation = keyConfirmation,
        executor = executor,
        mapping = UnlockTestFixtures.mapping(),
        scope = scope.backgroundScope,
        crypto = crypto,
        clock = clock,
        ioDispatcher = UnconfinedTestDispatcher(scope.testScheduler),
        authLog = UnlockTestFixtures.silentLog,
        secureStoreLog = UnlockTestFixtures.silentLog
    )

    @Test
    fun directUnlockDismissal409ConflictWebCheckoutAndBillingUpdateWork() = runTest {
        var clock = Instant.ofEpochSecond(3_000)
        var nextBilling = UnlockTestFixtures.billing(plan = "free", status = "inactive")
        val coordinator =
            EncryptionGateCoordinator(
                fetchBilling = { nextBilling },
                fetchKeyMaterial = { null },
                secureStore = RecordingSecureStore(),
                keyConfirmation = confirmation(),
                executor = executor,
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                crypto = crypto,
                clock = { clock },
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                authLog = UnlockTestFixtures.silentLog,
                secureStoreLog = UnlockTestFixtures.silentLog
            )
        coordinator.checkInitial()
        assertEquals(EncryptionGateState.NotRequired, coordinator.state)

        // prepareForWebCheckout clears the 30 s throttle immediately.
        coordinator.prepareForWebCheckout()
        nextBilling =
            UnlockTestFixtures.billing(
                plan = "pro",
                status = "active",
                encryptionKeyState = EncryptionKeyState.CONFIGURED
            )
        clock = clock.plusSeconds(5)
        coordinator.refreshIfNeeded()
        assertEquals(EncryptionGateState.UnlockNeeded, coordinator.state)
        assertEquals(GatePresentation.Unlock, coordinator.presentation.value)

        // Direct UnlockNeeded dismissal -> local-only, then requestGate reopens, markUnlocked resolves Ready.
        coordinator.dismissSetupForSession()
        assertEquals(
            GatePresentation.Vaults(allowsSync = false, gateState = EncryptionGateState.UnlockNeeded),
            coordinator.presentation.value
        )
        coordinator.requestGate()
        assertEquals(GatePresentation.Unlock, coordinator.presentation.value)

        // 409 conflict also routes to UnlockNeeded and supports dismissal.
        coordinator.markAlreadyConfigured()
        assertEquals(EncryptionGateState.UnlockNeeded, coordinator.state)
        assertEquals(GatePresentation.Unlock, coordinator.presentation.value)
        coordinator.markUnlocked()
        assertEquals(EncryptionGateState.Ready, coordinator.state)

        // receiveBillingUpdate increments revision on entitlement change.
        val beforeRev = coordinator.entitlementRevision.value
        coordinator.receiveBillingUpdate(
            UnlockTestFixtures.billing(
                plan = "plus",
                status = "active",
                encryptionKeyState = EncryptionKeyState.UNCONFIGURED
            )
        )
        coordinator.waitForVerification()
        assertEquals(beforeRev + 1, coordinator.entitlementRevision.value)
        assertEquals(EncryptionGateState.SetupNeeded("Plus"), coordinator.state)
        assertEquals(ErrorCode("linking.noAnswer"), UnlockTestFixtures.mapping().linkingNoAnswer.code)
    }
}
