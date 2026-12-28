package com.memrynote.app.features.sync

import com.memrynote.app.core.UserFacingError
import com.memrynote.app.features.settings.AttachmentDownload
import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.Reachable
import com.memrynote.core.SyncException
import com.memrynote.core.TransportException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class VaultSyncSchedulerTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun nullFillerIsNoOpAndNeverMovesPasses() = runTest(mainDispatcherRule.dispatcher) {
        val scheduler =
            VaultSyncScheduler(
                filler = null,
                redriver = null,
                signals = VaultSignals(),
                mapping = ::testErrorMapping,
                scope = this,
                syncLog = silentLog(),
                coreLog = silentLog()
            )
        scheduler.start()
        scheduler.request()
        scheduler.syncNow()
        scheduler.drain()
        advanceUntilIdle()
        assertEquals(0, scheduler.passes.value)
        assertFalse(scheduler.isSyncing.value)
        scheduler.close()
    }

    @Test
    fun requestBeforeStartWaitsForStartAndDebouncesWrites() = runTest(mainDispatcherRule.dispatcher) {
        val filler = FakeVaultFilling()
        val signals = VaultSignals()
        var passCount = 0
        filler.syncNowFn = {
            passCount += 1
            emptySyncPassSummary(pulled = 1u, bodies = 2u)
        }
        var indexSignals = 0
        val indexJob =
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                signals.indexRequested.collect { indexSignals += 1 }
            }
        val scheduler =
            VaultSyncScheduler(
                filler = filler,
                redriver = null,
                signals = signals,
                mapping = ::testErrorMapping,
                scope = this,
                syncLog = silentLog(),
                coreLog = silentLog()
            )

        scheduler.request()
        advanceTimeBy(1_000L)
        runCurrent()
        assertEquals(0, passCount)

        scheduler.start()
        advanceUntilIdle()
        assertEquals(1, passCount)
        assertEquals(1, scheduler.passes.value)
        assertEquals(1, indexSignals)

        scheduler.request()
        advanceTimeBy(300L)
        runCurrent()
        assertEquals(1, passCount)
        scheduler.request()
        advanceTimeBy(300L)
        runCurrent()
        assertEquals(1, passCount)
        advanceTimeBy(100L)
        advanceUntilIdle()
        assertEquals(2, passCount)
        assertEquals(2, scheduler.passes.value)

        scheduler.close()
        indexJob.cancel()
    }

    @Test
    fun requestDuringInFlightPassCoalescesIntoOneFollowUpPass() = runTest(mainDispatcherRule.dispatcher) {
        val filler = FakeVaultFilling()
        val signals = VaultSignals()
        var passCount = 0
        val holdPass = CompletableDeferred<Unit>()
        filler.syncNowFn = {
            passCount += 1
            if (passCount == 1) holdPass.await()
            emptySyncPassSummary(pulled = 1u, bodies = 1u)
        }
        val scheduler =
            VaultSyncScheduler(
                filler = filler,
                redriver = null,
                signals = signals,
                mapping = ::testErrorMapping,
                scope = this,
                syncLog = silentLog(),
                coreLog = silentLog()
            )

        val runningJob = launch { scheduler.syncNow() }
        runCurrent()
        assertTrue(scheduler.isSyncing.value)
        assertEquals(1, passCount)

        scheduler.request()
        scheduler.request()
        holdPass.complete(Unit)
        runningJob.join()
        advanceTimeBy(400L)
        advanceUntilIdle()

        assertEquals(2, passCount)
        assertEquals(2, scheduler.passes.value)
        assertFalse(scheduler.isSyncing.value)
        scheduler.close()
    }

    @Test
    fun syncNowWaitsForPassStartedAfterCallAndDrainFlushesPendingDebounce() = runTest(mainDispatcherRule.dispatcher) {
        val filler = FakeVaultFilling()
        val firstGate = CompletableDeferred<Unit>()
        val secondGate = CompletableDeferred<Unit>()
        var passIndex = 0
        filler.syncNowFn = {
            passIndex += 1
            when (passIndex) {
                1 -> firstGate.await()
                2 -> secondGate.await()
                else -> Unit
            }
            emptySyncPassSummary(bodies = 1u)
        }

        val scheduler =
            VaultSyncScheduler(
                filler = filler,
                redriver = null,
                signals = VaultSignals(),
                mapping = ::testErrorMapping,
                scope = this,
                syncLog = silentLog(),
                coreLog = silentLog()
            )

        val first = launch { scheduler.syncNow() }
        runCurrent()
        assertEquals(1, passIndex)

        // Second syncNow during pass 1 must wait for pass 2, not return when pass 1 ends.
        var secondReturned = false
        val second =
            launch {
                scheduler.syncNow()
                secondReturned = true
            }
        runCurrent()

        firstGate.complete(Unit)
        first.join()
        runCurrent()
        assertFalse("syncNow must wait for its own follow-up pass", secondReturned)
        assertEquals(2, passIndex)

        secondGate.complete(Unit)
        second.join()
        assertTrue(secondReturned)
        assertEquals(2, scheduler.passes.value)

        // drain() runs a debounced ask immediately without waiting 400ms.
        scheduler.request()
        assertTrue(scheduler.hasPendingWork())
        scheduler.drain()
        assertEquals(3, passIndex)
        assertFalse(scheduler.hasPendingWork())

        scheduler.close()
    }

    @Test
    fun redriveRunsOnlyAfterReachedPassAndFailuresEmitOnlyUserVisibleErrors() = runTest(mainDispatcherRule.dispatcher) {
        val filler = FakeVaultFilling()
        val signals = VaultSignals()
        var redriveCalls = 0
        filler.redriveAttachmentsFn = {
            redriveCalls += 1
            com.memrynote.core.AttachmentRedriveSummary(0u, 0u, 0u, 0u)
        }
        val finished = mutableListOf<Boolean>()
        val failures = mutableListOf<UserFacingError>()
        val redriver =
            AttachmentRedriver(
                filler = filler,
                reachability = { Reachable.WIFI },
                downloadSetting = { AttachmentDownload.WIFI },
                requestSync = {},
                signals = signals,
                mapping = testErrorMapping(),
                log = silentLog()
            )
        val scheduler =
            VaultSyncScheduler(
                filler,
                redriver,
                signals,
                ::testErrorMapping,
                this,
                syncLog = silentLog(),
                coreLog = silentLog()
            )
        val j1 = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            scheduler.finished.collect(finished::add)
        }
        val j2 = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            scheduler.failures.collect(failures::add)
        }

        scheduler.syncNow()
        advanceUntilIdle()
        assertEquals(listOf(true), finished)
        assertEquals(1, redriveCalls)
        assertTrue(failures.isEmpty())

        filler.syncNowFn =
            { throw SyncException.Api(com.memrynote.core.ApiException.Transport(TransportException.Cancelled())) }
        scheduler.syncNow()
        advanceUntilIdle()
        assertEquals(listOf(true, false), finished)
        assertEquals(1, redriveCalls)
        assertTrue(failures.isEmpty())

        filler.syncNowFn = { throw SyncException.Locked() }
        scheduler.syncNow()
        advanceUntilIdle()
        assertEquals(listOf(true, false, false), finished)
        assertEquals(1, redriveCalls)
        assertEquals(1, failures.size)
        assertEquals("sync.locked", failures.single().code.text)

        scheduler.close()
        j1.cancel()
        j2.cancel()
    }
}
