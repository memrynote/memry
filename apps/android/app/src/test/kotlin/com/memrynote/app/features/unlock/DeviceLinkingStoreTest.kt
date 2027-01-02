package com.memrynote.app.features.unlock

import com.memrynote.app.core.CoreExecutor
import com.memrynote.app.core.ErrorCode
import com.memrynote.core.ApiException
import com.memrynote.core.CaptureException
import com.memrynote.core.CapturePermission
import com.memrynote.core.DeviceLinkInterface
import com.memrynote.core.LinkingException
import com.memrynote.core.LinkingPoll
import com.memrynote.core.LinkingScan
import com.memrynote.core.SecureStoreKey
import com.memrynote.core.TransportException
import com.memrynote.core.VaultSummary
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class DeviceLinkingStoreTest {
    private val executor = CoreExecutor(threadName = "test-linking")
    private val crypto = FakeRecoveryCrypto()

    private class ScriptedDeviceLink(
        var scanAnswer: suspend (String) -> LinkingScan = {
            LinkingScan(sessionId = "s", sasCode = "246801", expiresAt = 4_102_444_800L)
        },
        polls: List<Result<LinkingPoll>> = listOf(Result.success(LinkingPoll.AwaitingApproval))
    ) : DeviceLinkInterface {
        val scanned = mutableListOf<String>()
        var cancels = 0
        private val queue = ArrayDeque(polls)

        override suspend fun scan(qrPayload: String): LinkingScan {
            scanned.add(qrPayload)
            return scanAnswer(qrPayload)
        }

        override suspend fun pollOnce(): LinkingPoll {
            val next = if (queue.size > 1) queue.removeFirst() else queue.first()
            return next.getOrThrow()
        }

        var finalize: suspend (String) -> Unit = { error("unexpected finalizeRecovery") }

        override suspend fun finalizeRecovery(sessionId: String) = finalize(sessionId)

        override fun cancel() {
            cancels += 1
        }

        override fun isPending(): Boolean = true
    }

    @Test
    fun revokedScanEndsTheSessionBeforePolling() = runTest {
        val revoked = ApiException.DeviceRevoked("phone")
        val link = ScriptedDeviceLink(scanAnswer = { throw LinkingException.Api(revoked) })
        var observed: Throwable? = null
        val store = makeStore(link, RecordingSecureStore(), newConfirmation(), this, reconcileFailure = {
            observed = it
            true
        })
        store.submit("payload")
        assertEquals(revoked, observed)
        assertFalse(store.isLinked.value)
    }

    @Test
    fun revokedVerifierReachesTheSessionBeforeLinkingCanContinue() = runTest {
        val revoked = ApiException.DeviceRevoked("phone")
        val link = ScriptedDeviceLink(polls = listOf(Result.failure(LinkingException.Api(revoked))))
        var observed: Throwable? = null
        val store = makeStore(link, RecordingSecureStore(), newConfirmation(), this, reconcileFailure = {
            observed = it
            true
        })
        store.submit("payload")
        store.pollTick()
        assertEquals(revoked, observed)
        assertFalse(store.isLinked.value)
    }

    @Test
    fun stopCannotAbandonAnAcceptedRecoveryWhileCancellationIsInFlight() = runTest {
        val link = ScriptedDeviceLink(polls = listOf(Result.success(LinkingPoll.RecoveryReady("s", emptyList()))))
        val started = CompletableDeferred<String>()
        val finish = CompletableDeferred<Unit>()
        val keys = RecordingSecureStore()
        link.finalize = {
            started.complete(it)
            finish.await()
            keys.set(SecureStoreKey.MASTER_KEY, ByteArray(32) { 7 })
        }
        val store = makeStore(link, keys, newConfirmation(), this)
        store.submit("payload")
        assertEquals("s", started.await())
        store.stop()
        assertEquals(0, link.cancels)
        assertFalse(store.isLinked.value)
        finish.complete(Unit)
        store.phase.first { it == LinkPhase.LINKED }
        assertTrue(store.isLinked.value)
    }

    @Test
    fun minutesRemainingRoundsUpAtBoundariesAndReturnsNullAtZero() {
        val deadline = 1_000L
        assertEquals(6, DeviceLinkingRules.minutesRemaining(deadline + 301L, Instant.ofEpochSecond(deadline)))
        assertEquals(2, DeviceLinkingRules.minutesRemaining(deadline + 61L, Instant.ofEpochSecond(deadline)))
        assertEquals(1, DeviceLinkingRules.minutesRemaining(deadline + 60L, Instant.ofEpochSecond(deadline)))
        assertEquals(1, DeviceLinkingRules.minutesRemaining(deadline + 1L, Instant.ofEpochSecond(deadline)))
        assertNull(DeviceLinkingRules.minutesRemaining(deadline, Instant.ofEpochSecond(deadline)))
        assertNull(DeviceLinkingRules.minutesRemaining(null, Instant.ofEpochSecond(deadline)))
    }

    @Test
    fun typedPayloadSubmitsVerbatimAndStopCancelsSession() = runTest {
        val masterKey = ByteArray(32) { 0x33 }
        val secureStore = RecordingSecureStore(seed = mapOf(SecureStoreKey.MASTER_KEY to masterKey))
        val confirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto)
        val link = ScriptedDeviceLink()
        val store = makeStore(link, secureStore, confirmation, this)
        store.begin()
        assertEquals(LinkPhase.IDLE, store.phase.value)

        val verbatim = "  {\"sessionId\":\"s\"}\n"
        store.typedPayload = verbatim
        store.submitTypedPayload()
        assertEquals(listOf(verbatim), link.scanned)
        assertEquals("", store.typedPayload)
        assertEquals(LinkPhase.CONFIRMING, store.phase.value)
        assertEquals("246801", store.sasCode.value)

        store.stop()
        assertEquals(LinkPhase.IDLE, store.phase.value)
        assertEquals(1, link.cancels)
    }

    @Test
    fun pollTickHandlesAwaitingBudgetTransientErrorsExpiredAndLinked() = runTest {
        val masterKey = ByteArray(32) { 0x33 }
        val secureStore = RecordingSecureStore(seed = mapOf(SecureStoreKey.MASTER_KEY to masterKey))
        val confirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto)
        val vault = VaultSummary(id = "v1", name = "Work")

        suspend fun tickOnce(poll: Result<LinkingPoll>): Pair<DeviceLinkingStore, Long?> {
            val created = makeStore(ScriptedDeviceLink(polls = listOf(poll)), secureStore, confirmation, this)
            created.typedPayload = "payload"
            created.submitTypedPayload()
            val wait = created.pollTick()
            created.close()
            return created to wait
        }

        val (awaiting, awaitingWait) = tickOnce(Result.success(LinkingPoll.AwaitingApproval))
        assertEquals(DeviceLinkingStore.POLL_INTERVAL_MS, awaitingWait)
        assertEquals(LinkPhase.CONFIRMING, awaiting.phase.value)

        val (budget, budgetWait) = tickOnce(Result.failure(LinkingException.PollBudgetExhausted(4500UL)))
        assertEquals(4500L, budgetWait)
        assertNull(budget.error.value)

        val (offline, offlineWait) =
            tickOnce(Result.failure(LinkingException.Api(ApiException.Transport(TransportException.Offline()))))
        assertEquals(DeviceLinkingStore.POLL_INTERVAL_MS, offlineWait)
        assertNull(offline.error.value)

        val (limited, limitedWait) =
            tickOnce(Result.failure(LinkingException.Api(ApiException.RateLimited(2UL, ""))))
        assertEquals(DeviceLinkingStore.POLL_INTERVAL_MS, limitedWait)
        assertNull(limited.error.value)

        val (expired, expiredWait) = tickOnce(Result.failure(LinkingException.SessionExpired()))
        assertNull(expiredWait)
        assertEquals(LinkPhase.EXPIRED, expired.phase.value)

        val (linked, linkedWait) = tickOnce(Result.success(LinkingPoll.Linked(listOf(vault))))
        assertNull(linkedWait)
        assertEquals(LinkPhase.LINKED, linked.phase.value)
        assertTrue(linked.isLinked.value)
        assertEquals(listOf("v1"), linked.vaults.value.map { it.id })
        assertTrue(confirmation.isConfirmed(masterKey, "user@example.com"))
    }

    @Test
    fun confirmedMasterKeySkipsLinkingAndRefusalsRouteToDistinctPhases() = runTest {
        val masterKey = ByteArray(32) { 7 }
        val secureStore = RecordingSecureStore(seed = mapOf(SecureStoreKey.MASTER_KEY to masterKey))
        val confirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto)
        confirmation.markConfirmed(crypto.verifier(masterKey), "user@example.com")
        val link = ScriptedDeviceLink()
        val scanner = FakeQrScanner()
        val alreadyLinked =
            DeviceLinkingStore(
                link = link,
                capture = scanner,
                secureStore = secureStore,
                keyConfirmation = confirmation,
                executor = executor,
                mapping = UnlockTestFixtures.mapping(),
                scope = backgroundScope,
                accountEmail = { "user@example.com" },
                crypto = crypto,
                waitForAnswerTimeout = { awaitCancellation() },
                ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                authLog = UnlockTestFixtures.silentLog,
                secureStoreLog = UnlockTestFixtures.silentLog
            )
        alreadyLinked.begin()
        assertEquals(LinkPhase.ALREADY_LINKED, alreadyLinked.phase.value)
        alreadyLinked.typedPayload = "payload"
        alreadyLinked.submitTypedPayload()
        alreadyLinked.scanWithCamera()
        assertTrue(link.scanned.isEmpty())
        assertEquals(0, scanner.scanCalls)

        // Four scan failure classes: malformed -> IDLE, wrong account -> FAILED, expired -> EXPIRED.
        suspend fun runFailure(error: LinkingException): Pair<LinkPhase, ErrorCode?> {
            val failingLink = ScriptedDeviceLink(scanAnswer = { throw error })
            val store =
                DeviceLinkingStore(
                    link = failingLink,
                    capture = FakeQrScanner(),
                    secureStore = RecordingSecureStore(),
                    keyConfirmation = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto),
                    executor = executor,
                    mapping = UnlockTestFixtures.mapping(),
                    scope = backgroundScope,
                    crypto = crypto,
                    waitForAnswerTimeout = { awaitCancellation() },
                    ioDispatcher = UnconfinedTestDispatcher(testScheduler),
                    authLog = UnlockTestFixtures.silentLog,
                    secureStoreLog = UnlockTestFixtures.silentLog
                )
            store.typedPayload = "code"
            store.submitTypedPayload()
            return store.phase.value to store.error.value?.code
        }

        assertEquals(
            LinkPhase.IDLE to ErrorCode("linking.invalidQrPayload"),
            runFailure(LinkingException.InvalidQrPayload("bad"))
        )
        assertEquals(
            LinkPhase.EXPIRED to ErrorCode("linking.sessionExpired"),
            runFailure(LinkingException.SessionExpired())
        )
        assertEquals(
            LinkPhase.EXPIRED to ErrorCode("linking.sessionExpired"),
            runFailure(LinkingException.Api(ApiException.Status(410u, "LINKING_SESSION_EXPIRED", "")))
        )
        assertEquals(
            LinkPhase.FAILED to ErrorCode("linking.accountMismatch"),
            runFailure(LinkingException.Api(ApiException.Status(403u, "LINKING_ACCOUNT_MISMATCH", "")))
        )
    }

    @Test
    fun cameraDeniedRestrictedAndCancelledBehaveCorrectly() = runTest {
        val deniedScanner = FakeQrScanner(permissionAnswer = CapturePermission.DENIED)
        val deniedStore =
            makeStore(ScriptedDeviceLink(), RecordingSecureStore(), newConfirmation(), this, deniedScanner)
        deniedStore.scanWithCamera()
        assertEquals(ErrorCode("capture.notPermitted"), deniedStore.error.value?.code)
        assertEquals(0, deniedScanner.scanCalls)

        val restrictedScanner = FakeQrScanner(permissionAnswer = CapturePermission.RESTRICTED)
        val restrictedStore =
            makeStore(ScriptedDeviceLink(), RecordingSecureStore(), newConfirmation(), this, restrictedScanner)
        restrictedStore.scanWithCamera()
        assertEquals(ErrorCode("capture.restricted"), restrictedStore.error.value?.code)
        assertEquals(0, restrictedScanner.scanCalls)

        val cancelledScanner = FakeQrScanner(scanAnswer = { throw CaptureException.Cancelled() })
        val cancelledStore =
            makeStore(ScriptedDeviceLink(), RecordingSecureStore(), newConfirmation(), this, cancelledScanner)
        cancelledStore.scanWithCamera()
        assertNull(cancelledStore.error.value)
        assertEquals(LinkPhase.IDLE, cancelledStore.phase.value)
    }

    @Test
    fun stalledScanTimesOutAndDropsLateAnswer() = runTest {
        val releaseScan = CompletableDeferred<Unit>()
        val stalledLink =
            ScriptedDeviceLink(
                scanAnswer = {
                    releaseScan.await()
                    LinkingScan("late", "135790", 4_102_444_800L)
                }
            )
        val stalledStore =
            makeStore(
                link = stalledLink,
                secureStore = RecordingSecureStore(),
                confirmation = newConfirmation(),
                scope = this,
                waitForAnswerTimeout = { /* immediate timeout */ }
            )
        stalledStore.typedPayload = "payload"
        val job = launch { stalledStore.submitTypedPayload() }
        testScheduler.runCurrent()
        assertEquals(ErrorCode("linking.noAnswer"), stalledStore.error.value?.code)
        assertEquals(LinkPhase.IDLE, stalledStore.phase.value)

        releaseScan.complete(Unit)
        job.join()
        assertEquals(LinkPhase.IDLE, stalledStore.phase.value)
        assertNull(stalledStore.sasCode.value)
        assertEquals(1, stalledLink.cancels)
    }

    @Test
    fun submitTypedPayloadSurvivesUiScopeCancellationAndEntersConfirming() = runTest {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val link =
            ScriptedDeviceLink(
                scanAnswer = {
                    started.complete(Unit)
                    release.await()
                    LinkingScan(sessionId = "s-live", sasCode = "246801", expiresAt = 4_102_444_800L)
                }
            )
        val store = makeStore(link, RecordingSecureStore(), newConfirmation(), this)
        store.typedPayload = "payload-from-qr"

        // Simulate QrLinkRoute firing submit and then being disposed by Back or rotation.
        val uiScope = CoroutineScope(SupervisorJob() + UnconfinedTestDispatcher(testScheduler))
        var submitJob: Job? = null
        uiScope.launch {
            submitJob = store.startSubmitTypedPayload()
        }
        started.await()
        uiScope.cancel()
        store.stopScanning()

        assertEquals(LinkPhase.SUBMITTING, store.phase.value)
        release.complete(Unit)
        requireNotNull(submitJob).join()

        assertEquals(LinkPhase.CONFIRMING, store.phase.value)
        assertFalse(store.isWorking)
        assertEquals("246801", store.sasCode.value)
        assertEquals("", store.typedPayload)
        store.close()
    }

    @Test
    fun submitWatchdogStillFiresAfterUiScopeCancellationAndCloseCancelsPendingLink() = runTest {
        val release = CompletableDeferred<Unit>()
        val timeoutGate = CompletableDeferred<Unit>()
        val stalledLink =
            ScriptedDeviceLink(
                scanAnswer = {
                    release.await()
                    LinkingScan("late", "999999", 4_102_444_800L)
                }
            )
        val stalledStore =
            makeStore(
                link = stalledLink,
                secureStore = RecordingSecureStore(),
                confirmation = newConfirmation(),
                scope = this,
                waitForAnswerTimeout = { timeoutGate.await() }
            )
        stalledStore.typedPayload = "payload"

        val uiScope = CoroutineScope(SupervisorJob() + UnconfinedTestDispatcher(testScheduler))
        var submitJob: Job? = null
        uiScope.launch { submitJob = stalledStore.startSubmitTypedPayload() }
        testScheduler.runCurrent()
        uiScope.cancel()

        timeoutGate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(LinkPhase.IDLE, stalledStore.phase.value)
        assertEquals(ErrorCode("linking.noAnswer"), stalledStore.error.value?.code)

        release.complete(Unit)
        requireNotNull(submitJob).join()

        // close() mid-CONFIRMING schedules link.cancel() on CoreExecutor.
        val cancelGate = CompletableDeferred<Unit>()
        val pendingLink =
            object : DeviceLinkInterface {
                override suspend fun scan(qrPayload: String): LinkingScan = LinkingScan("s", "246801", 4_102_444_800L)

                override suspend fun pollOnce(): LinkingPoll = LinkingPoll.AwaitingApproval

                override suspend fun finalizeRecovery(sessionId: String): Nothing = error("unexpected finalize")

                override fun cancel() {
                    cancelGate.complete(Unit)
                }

                override fun isPending(): Boolean = true
            }
        val confirmingStore = makeStore(pendingLink, RecordingSecureStore(), newConfirmation(), this)
        confirmingStore.typedPayload = "code"
        confirmingStore.submitTypedPayload()
        assertEquals(LinkPhase.CONFIRMING, confirmingStore.phase.value)
        confirmingStore.close()
        cancelGate.await()
    }

    @Test
    fun retryAfterGiveUpSubmitsNewPayloadWhileStalledScanIsStillInFlight() = runTest {
        val stalledStarted = CompletableDeferred<Unit>()
        val stalledRelease = CompletableDeferred<Unit>()
        val timeoutGate = CompletableDeferred<Unit>()
        val link =
            ScriptedDeviceLink(
                scanAnswer = { payload ->
                    if (payload == "stalled-payload") {
                        stalledStarted.complete(Unit)
                        stalledRelease.await()
                        LinkingScan("stale", "111111", 4_102_444_800L)
                    } else {
                        LinkingScan("fresh", "654321", 4_102_444_800L)
                    }
                }
            )
        var timeoutCalls = 0
        val store =
            makeStore(
                link = link,
                secureStore = RecordingSecureStore(),
                confirmation = newConfirmation(),
                scope = this,
                waitForAnswerTimeout = {
                    timeoutCalls += 1
                    if (timeoutCalls == 1) timeoutGate.await() else awaitCancellation()
                }
            )

        store.typedPayload = "stalled-payload"
        val firstJob = store.startSubmitTypedPayload()
        stalledStarted.await()

        // Watchdog fires giveUp while first scan is still suspended under CoreExecutor.await.
        timeoutGate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(LinkPhase.IDLE, store.phase.value)
        assertEquals(ErrorCode("linking.noAnswer"), store.error.value?.code)

        // Retrying immediately via pasteAndSubmit must launch a new scan, not return the stalled job.
        val retryJob = store.pasteAndSubmit("fresh-payload")
        retryJob.join()
        assertEquals(listOf("stalled-payload", "fresh-payload"), link.scanned)
        assertEquals(LinkPhase.CONFIRMING, store.phase.value)
        assertEquals("654321", store.sasCode.value)

        // Late completion of the first stalled scan must not clobber the active confirming session.
        stalledRelease.complete(Unit)
        firstJob.join()
        assertEquals(LinkPhase.CONFIRMING, store.phase.value)
        assertEquals("654321", store.sasCode.value)
        assertEquals(0, link.cancels)
        store.close()
    }

    @Test
    fun closeMidSubmittingCancelsLateScanCompletion() = runTest {
        val scanStarted = CompletableDeferred<Unit>()
        val scanRelease = CompletableDeferred<Unit>()
        val cancelAfterScan = CompletableDeferred<Unit>()
        var scanFinished = false
        val link =
            object : DeviceLinkInterface {
                override suspend fun scan(qrPayload: String): LinkingScan {
                    scanStarted.complete(Unit)
                    scanRelease.await()
                    scanFinished = true
                    return LinkingScan("late", "246801", 4_102_444_800L)
                }

                override suspend fun pollOnce(): LinkingPoll = LinkingPoll.AwaitingApproval

                override suspend fun finalizeRecovery(sessionId: String): Nothing = error("unexpected finalize")

                override fun cancel() {
                    if (scanFinished) {
                        cancelAfterScan.complete(Unit)
                    }
                }

                override fun isPending(): Boolean = true
            }
        val store = makeStore(link, RecordingSecureStore(), newConfirmation(), this)
        store.typedPayload = "payload"
        val submitJob = store.startSubmitTypedPayload()
        scanStarted.await()

        // Close mid-SUBMITTING while link.scan is still in flight under NonCancellable.
        store.close()
        scanRelease.complete(Unit)
        submitJob.join()
        cancelAfterScan.await()
    }

    private fun newConfirmation() = AccountKeyConfirmationStore(FakeKeyConfirmationStorage(), crypto)

    @Suppress("LongParameterList")
    private fun makeStore(
        link: DeviceLinkInterface,
        secureStore: RecordingSecureStore,
        confirmation: AccountKeyConfirmationStore,
        scope: kotlinx.coroutines.test.TestScope,
        capture: FakeQrScanner = FakeQrScanner(),
        reconcileFailure: suspend (Throwable) -> Boolean = { false },
        waitForAnswerTimeout: suspend () -> Unit = { awaitCancellation() }
    ): DeviceLinkingStore = DeviceLinkingStore(
        link = link,
        capture = capture,
        reconcileFailure = reconcileFailure,
        secureStore = secureStore,
        keyConfirmation = confirmation,
        executor = executor,
        mapping = UnlockTestFixtures.mapping(),
        scope = scope.backgroundScope,
        accountEmail = { "user@example.com" },
        crypto = crypto,
        clock = { Instant.ofEpochSecond(4_102_444_500L) },
        waitForAnswerTimeout = waitForAnswerTimeout,
        ioDispatcher = UnconfinedTestDispatcher(scope.testScheduler),
        authLog = UnlockTestFixtures.silentLog,
        secureStoreLog = UnlockTestFixtures.silentLog
    )
}
