package com.memrynote.app.features.sync

import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.ApiException
import com.memrynote.core.BodyDrainSummary
import com.memrynote.core.SyncException
import com.memrynote.core.SyncPhase
import com.memrynote.core.SyncProgress
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class VaultFillDrainAndQuietTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun drainRoundsContinueUntilRemainingZeroAndDoNotRestartOnForeground() = runTest(mainDispatcherRule.dispatcher) {
        val rounds =
            ArrayDeque(
                listOf(
                    SyncProgress(SyncPhase.BODIES, 400UL, 900UL) to emptyDrainSummary(400u, 500u),
                    SyncProgress(SyncPhase.BODIES, 800UL, 900UL) to emptyDrainSummary(400u, 100u),
                    SyncProgress(SyncPhase.BODIES, 900UL, 900UL) to emptyDrainSummary(100u, 0u)
                )
            )
        var drainCalls = 0
        val filler =
            FakeVaultFilling().apply {
                isFirstSyncCompleteFn = { false }
                firstSyncFn = { emptyFirstSyncSummary(metadataApplied = 3u) }
                drainBodiesFn = { progress ->
                    drainCalls += 1
                    val (tick, summary) = rounds.removeFirst()
                    progress(tick)
                    summary
                }
            }
        val waits = mutableListOf<Long>()
        val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
        val store =
            VaultFillStore(
                filler = filler,
                telemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = silentLog()),
                mapping = testErrorMapping(),
                scope = this,
                pause = { ms -> if (ms != VaultFillStore.QUIET_AFTER_MS) waits.add(ms) },
                elapsedMs = { 0L },
                log = silentLog()
            )

        store.runBegin()
        assertEquals(3, drainCalls)
        assertTrue(waits.isEmpty())
        assertEquals(FillPhase.Filled, store.phase.value)
        assertNull(store.strip.value)

        store.applyForeground(true)
        assertEquals(3, drainCalls)
        store.close()
    }

    @Test
    fun emptyRoundsBackOffUpToLongestHoldPauseAndResumeOnNextForeground() = runTest(mainDispatcherRule.dispatcher) {
        var drainCalls = 0
        val filler =
            FakeVaultFilling().apply {
                isFirstSyncCompleteFn = { true }
                drainBodiesFn = {
                    drainCalls += 1
                    emptyDrainSummary(documents = 0u, remaining = 7u)
                }
            }
        val drainWaits = mutableListOf<Long>()
        val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
        val store =
            VaultFillStore(
                filler = filler,
                telemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = silentLog()),
                mapping = testErrorMapping(),
                scope = this,
                pause = { ms -> if (ms != VaultFillStore.QUIET_AFTER_MS) drainWaits.add(ms) },
                elapsedMs = { 0L },
                log = silentLog()
            )

        store.runBegin()
        val totalWaited = drainWaits.sum()
        assertTrue(totalWaited > VaultFillStore.LONGEST_HOLD_MS)
        assertTrue(totalWaited <= VaultFillStore.LONGEST_HOLD_MS + VaultFillStore.LONGEST_RETRY_MS)
        assertTrue(drainWaits.all { it in VaultFillStore.FIRST_RETRY_MS..VaultFillStore.LONGEST_RETRY_MS })
        assertEquals(drainWaits.sorted(), drainWaits)
        val pausedCalls = drainCalls
        assertEquals(drainWaits.size + 1, pausedCalls)

        // Next foreground resumes the drain.
        store.applyForeground(false)
        store.applyForeground(true)
        assertTrue(drainCalls > pausedCalls)
        store.close()
    }

    @Test
    fun backgroundCancelsWaitAndQuickForegroundResumesDrain() = runTest(mainDispatcherRule.dispatcher) {
        val roundGate = CompletableDeferred<Unit>()
        var drainCalls = 0
        val filler =
            FakeVaultFilling().apply {
                isFirstSyncCompleteFn = { true }
                drainBodiesFn = { progress ->
                    drainCalls += 1
                    if (drainCalls == 1) {
                        progress(SyncProgress(SyncPhase.BODIES, 3UL, 9UL))
                        roundGate.await()
                        emptyDrainSummary(documents = 4u, remaining = 5u)
                    } else {
                        emptyDrainSummary(documents = 5u, remaining = 0u)
                    }
                }
            }
        val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
        val store =
            VaultFillStore(
                filler = filler,
                telemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = silentLog()),
                mapping = testErrorMapping(),
                scope = this,
                elapsedMs = { 0L },
                log = silentLog()
            )

        val beginJob = launch { store.runBegin() }
        runCurrent()
        assertEquals(1, drainCalls)
        assertFalse("drain must not hold isPending", store.isPending.value)
        assertEquals(SyncProgress(SyncPhase.BODIES, 3UL, 9UL), store.strip.value)

        store.applyForeground(false)
        val resumeJob = launch { store.applyForeground(true) }
        runCurrent()
        roundGate.complete(Unit)
        beginJob.join()
        resumeJob.join()
        assertEquals(2, drainCalls)
        assertEquals(FillPhase.Filled, store.phase.value)
        store.close()
    }

    @Test
    fun failedDrainRoundEndsQuietlyWithoutBanner() = runTest(mainDispatcherRule.dispatcher) {
        val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
        val failingFiller =
            FakeVaultFilling().apply {
                isFirstSyncCompleteFn = { true }
                drainBodiesFn = {
                    throw SyncException.Api(ApiException.Status(503u, null, "unavailable"))
                }
            }
        val failingStore =
            VaultFillStore(
                filler = failingFiller,
                telemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = silentLog()),
                mapping = testErrorMapping(),
                scope = this,
                elapsedMs = { 0L },
                log = silentLog()
            )
        failingStore.runBegin()
        assertEquals(FillPhase.Filled, failingStore.phase.value)
        assertEquals(FillBanner.None, failingStore.banner.value)
        assertNull(failingStore.strip.value)
        failingStore.close()
    }

    @Test
    fun stripCarriesIntoDrainAndFlipsQuietAfterQuietAfterWithoutTick() = runTest(mainDispatcherRule.dispatcher) {
        val holdFirst = CompletableDeferred<Unit>()
        val holdDrain = CompletableDeferred<BodyDrainSummary>()
        var sendTick: ((SyncProgress) -> Unit)? = null
        val filler =
            FakeVaultFilling().apply {
                isFirstSyncCompleteFn = { false }
                firstSyncFn = { progress ->
                    sendTick = progress
                    progress(SyncProgress(SyncPhase.BODIES, 500UL, 900UL))
                    progress(SyncProgress(SyncPhase.DONE, 900UL, 900UL))
                    holdFirst.await()
                    emptyFirstSyncSummary(metadataApplied = 10u)
                }
                drainBodiesFn = { holdDrain.await() }
            }
        val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
        val store =
            VaultFillStore(
                filler = filler,
                telemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = silentLog()),
                mapping = testErrorMapping(),
                scope = this,
                elapsedMs = { 0L },
                log = silentLog()
            )

        val runJob = launch { store.runBegin() }
        runCurrent()
        assertEquals(SyncProgress(SyncPhase.BODIES, 500UL, 900UL), store.strip.value)
        assertFalse(store.isQuiet.value)

        advanceTimeBy(VaultFillStore.QUIET_AFTER_MS)
        runCurrent()
        assertTrue("strip enters quiet state after quietAfter", store.isQuiet.value)

        sendTick?.invoke(SyncProgress(SyncPhase.BODIES, 600UL, 900UL))
        assertFalse("new tick clears quiet state", store.isQuiet.value)

        // Finishing first sync carries strip into draining with no gap.
        holdFirst.complete(Unit)
        runCurrent()
        assertEquals(SyncProgress(SyncPhase.BODIES, 600UL, 900UL), store.strip.value)

        holdDrain.complete(emptyDrainSummary(documents = 300u, remaining = 0u))
        runJob.join()
        advanceUntilIdle()
        assertNull(store.strip.value)
        assertFalse(store.isQuiet.value)
        store.close()
    }
}
