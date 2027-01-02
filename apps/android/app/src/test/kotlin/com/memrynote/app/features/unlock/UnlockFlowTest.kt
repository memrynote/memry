package com.memrynote.app.features.unlock

import com.memrynote.app.core.CoreExecutor
import com.memrynote.core.BillingStatus
import com.memrynote.core.DeviceLinkInterface
import com.memrynote.core.EncryptionKeyState
import com.memrynote.core.LinkingPoll
import com.memrynote.core.LinkingScan
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class UnlockFlowTest {
    private val executor = CoreExecutor(threadName = "test-unlock-flow")
    private val crypto = FakeRecoveryCrypto()

    private class ReadyLink : DeviceLinkInterface {
        var cancelled = 0

        override suspend fun scan(qrPayload: String): LinkingScan = LinkingScan("s", "123456", 4_102_444_800L)

        override suspend fun pollOnce(): LinkingPoll = LinkingPoll.Linked(emptyList())

        override suspend fun finalizeRecovery(sessionId: String): Nothing = error("unexpected finalizeRecovery")

        override fun cancel() {
            cancelled += 1
        }

        override fun isPending(): Boolean = false
    }

    @Test
    fun routesSetupDismissalResumeUnlockByPhraseAndClosesCleanly() = runTest {
        val dispatcher = UnconfinedTestDispatcher(testScheduler)
        val flowScope = CoroutineScope(SupervisorJob(coroutineContext[Job]) + dispatcher)
        val (flow, gate) = buildFlow(flowScope, dispatcher)

        flow.start()
        testScheduler.runCurrent()
        assertTrue(flow.phase.value is UnlockPhase.Setup)

        gate.dismissSetupForSession()
        testScheduler.runCurrent()
        assertEquals(
            UnlockPhase.Vaults(allowsSync = false, gateState = EncryptionGateState.SetupNeeded("Pro")),
            flow.phase.value
        )

        gate.requestGate()
        testScheduler.runCurrent()
        assertTrue(flow.phase.value is UnlockPhase.Setup)

        gate.markAlreadyConfigured()
        testScheduler.runCurrent()
        val unlockPhase = flow.phase.value as UnlockPhase.Unlock
        assertTrue(unlockPhase.canDismiss)
        unlockPhase.phrase.phrase = "valid phrase"
        unlockPhase.phrase.unlock()
        testScheduler.runCurrent()
        assertEquals(
            UnlockPhase.Vaults(allowsSync = true, gateState = EncryptionGateState.Ready),
            flow.phase.value
        )

        flow.close()
        assertFalse(flowScope.coroutineContext[Job]?.isActive == true)
    }

    private fun buildFlow(
        flowScope: CoroutineScope,
        dispatcher: kotlinx.coroutines.CoroutineDispatcher
    ): Pair<UnlockFlow, EncryptionGateCoordinator> {
        val confirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto)
        val secureStore = RecordingSecureStore()
        val billing =
            UnlockTestFixtures.billing(
                plan = "pro",
                status = "active",
                encryptionKeyState = EncryptionKeyState.UNCONFIGURED
            )
        val gate =
            EncryptionGateCoordinator(
                fetchBilling = { billing },
                fetchKeyMaterial = { null },
                secureStore = secureStore,
                keyConfirmation = confirmation,
                executor = executor,
                mapping = UnlockTestFixtures.mapping(),
                scope = flowScope,
                crypto = crypto,
                clock = { Instant.ofEpochSecond(1_000) },
                ioDispatcher = dispatcher,
                authLog = UnlockTestFixtures.silentLog,
                secureStoreLog = UnlockTestFixtures.silentLog
            )
        val salt = ByteArray(16) { 3 }
        val expectedVerifier = crypto.verifier(crypto.derive("valid phrase", salt))
        val flow =
            UnlockFlow(
                gate = gate,
                createSetupStore = { planName ->
                    makeSetupStore(planName, flowScope, secureStore, confirmation, dispatcher)
                },
                createPhraseStore = {
                    makePhraseStore(salt, expectedVerifier, flowScope, secureStore, confirmation, dispatcher)
                },
                createLinkStore = { scope -> makeLinkStore(scope, secureStore, confirmation, dispatcher) },
                flowScope = flowScope
            )
        return flow to gate
    }

    private fun makeSetupStore(
        planName: String?,
        scope: CoroutineScope,
        secureStore: RecordingSecureStore,
        confirmation: AccountKeyConfirmationStore,
        dispatcher: kotlinx.coroutines.CoroutineDispatcher
    ) = AccountSetupStore(
        account =
            object : AccountSetting {
                override suspend fun keyMaterialIfConfigured(): AccountKeyMaterial? = null

                override suspend fun completeSetup(kdfSaltBase64: String, keyVerifier: String) = Unit
            },
        secureStore = secureStore,
        keyConfirmation = confirmation,
        executor = executor,
        mapping = UnlockTestFixtures.mapping(),
        scope = scope,
        planName = planName,
        crypto = crypto,
        ioDispatcher = dispatcher,
        authLog = UnlockTestFixtures.silentLog,
        secureStoreLog = UnlockTestFixtures.silentLog
    )

    @Suppress("LongParameterList")
    private fun makePhraseStore(
        salt: ByteArray,
        expectedVerifier: String,
        scope: CoroutineScope,
        secureStore: RecordingSecureStore,
        confirmation: AccountKeyConfirmationStore,
        dispatcher: kotlinx.coroutines.CoroutineDispatcher
    ) = RecoveryPhraseStore(
        executor = executor,
        source = { AccountKeyMaterial(salt, expectedVerifier) },
        secureStore = secureStore,
        keyConfirmation = confirmation,
        mapping = UnlockTestFixtures.mapping(),
        scope = scope,
        crypto = crypto,
        ioDispatcher = dispatcher,
        log = UnlockTestFixtures.silentLog
    )

    private fun makeLinkStore(
        scope: CoroutineScope,
        secureStore: RecordingSecureStore,
        confirmation: AccountKeyConfirmationStore,
        dispatcher: kotlinx.coroutines.CoroutineDispatcher
    ) = DeviceLinkingStore(
        link = ReadyLink(),
        capture = FakeQrScanner(),
        secureStore = secureStore,
        keyConfirmation = confirmation,
        executor = executor,
        mapping = UnlockTestFixtures.mapping(),
        scope = scope,
        crypto = crypto,
        ioDispatcher = dispatcher,
        authLog = UnlockTestFixtures.silentLog,
        secureStoreLog = UnlockTestFixtures.silentLog
    )
}
