package com.memrynote.app.features.sync

import com.memrynote.app.core.LogLevel
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.ApiException
import com.memrynote.core.SyncException
import com.memrynote.core.SyncPhase
import com.memrynote.core.SyncProgress
import com.memrynote.core.TransportException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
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
class VaultFillStoreTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun freshVaultRunsFirstSyncBumpsLandedAndReleasesPending() = runTest(mainDispatcherRule.dispatcher) {
        val filler = FakeVaultFilling()
        val history = mutableListOf<String>()
        val hold = CompletableDeferred<Unit>()
        filler.isFirstSyncCompleteFn = {
            history.add("gate")
            false
        }
        filler.firstSyncFn = { progress ->
            history.add("first")
            progress(SyncProgress(SyncPhase.RECORDS, 0UL, null))
            progress(SyncProgress(SyncPhase.RECORDS, 100UL, 1200UL))
            progress(SyncProgress(SyncPhase.RECORDS, 500UL, 1200UL))
            progress(SyncProgress(SyncPhase.RECORDS, 1200UL, 1200UL))
            progress(SyncProgress(SyncPhase.BODIES, 3UL, 1200UL))
            hold.await()
            emptyFirstSyncSummary(metadataApplied = 40u)
        }
        filler.drainBodiesFn = {
            history.add("drain")
            emptyDrainSummary(documents = 0u, remaining = 0u)
        }

        val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
        val store =
            VaultFillStore(
                filler = filler,
                telemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = silentLog()),
                mapping = testErrorMapping(),
                scope = this,
                elapsedMs = { 100L },
                log = silentLog()
            )
        assertTrue(store.isPending.value)
        assertEquals(FillBanner.None, store.banner.value)

        store.begin()
        runCurrent()

        assertTrue(store.isPending.value)
        assertEquals(FillBanner.None, store.banner.value)
        assertEquals(SyncProgress(SyncPhase.BODIES, 3UL, 1200UL), store.strip.value)
        assertEquals(4, store.landed.value)

        hold.complete(Unit)
        advanceUntilIdle()

        assertEquals(FillPhase.Filled, store.phase.value)
        assertFalse(store.isPending.value)
        assertNull(store.strip.value)
        assertEquals(5, store.landed.value)
        assertEquals(listOf("gate", "first", "drain"), history)

        // begin() is idempotent.
        store.begin()
        advanceUntilIdle()
        assertEquals(listOf("gate", "first", "drain"), history)
        store.close()
    }

    @Test
    fun alreadyCompleteSkipsFirstSyncAndCouldNotTellIsFailureNotSilentFilled() =
        runTest(mainDispatcherRule.dispatcher) {
            val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
            val syncTelemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = silentLog())

            val doneHistory = mutableListOf<String>()
            val doneFiller =
                FakeVaultFilling().apply {
                    isFirstSyncCompleteFn = {
                        doneHistory.add("gate")
                        true
                    }
                    firstSyncFn = {
                        doneHistory.add("first")
                        emptyFirstSyncSummary()
                    }
                    drainBodiesFn = {
                        doneHistory.add("drain")
                        emptyDrainSummary()
                    }
                }
            val doneStore =
                VaultFillStore(
                    doneFiller,
                    syncTelemetry,
                    testErrorMapping(),
                    this,
                    elapsedMs = { 0L },
                    log = silentLog()
                )
            doneStore.begin()
            advanceUntilIdle()
            assertEquals(FillPhase.Filled, doneStore.phase.value)
            assertEquals(listOf("gate", "drain"), doneHistory)
            doneStore.close()

            val brokenFiller =
                FakeVaultFilling().apply {
                    isFirstSyncCompleteFn = { throw SyncException.Locked() }
                }
            val brokenStore =
                VaultFillStore(
                    brokenFiller,
                    syncTelemetry,
                    testErrorMapping(),
                    this,
                    elapsedMs = { 0L },
                    log = silentLog()
                )
            brokenStore.begin()
            advanceUntilIdle()
            val failed = brokenStore.phase.value as FillPhase.Failed
            assertEquals("sync.locked", failed.error.code.text)
            assertEquals(FillBanner.Failure(failed.error), brokenStore.banner.value)
            assertFalse(brokenStore.isPending.value)
            brokenStore.close()
        }

    @Test
    fun partialFailureIgnoresLateTickAndRetriesOnlyFromFailed() = runTest(mainDispatcherRule.dispatcher) {
        var escapedProgress: ((SyncProgress) -> Unit)? = null
        var attempts = 0
        val filler =
            FakeVaultFilling().apply {
                isFirstSyncCompleteFn = { false }
                firstSyncFn = { progress ->
                    attempts += 1
                    escapedProgress = progress
                    throw SyncException.Api(ApiException.Transport(TransportException.Timeout(10_000UL)))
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

        store.begin()
        advanceUntilIdle()

        val failed = store.phase.value as FillPhase.Failed
        assertEquals(UserFacingError.Recourse.RETRY, failed.error.recourse)
        assertEquals(FillBanner.Failure(failed.error), store.banner.value)

        // Late progress tick cannot replace the failure banner.
        escapedProgress?.invoke(SyncProgress(SyncPhase.RECORDS, 1UL, 2UL))
        assertTrue(store.phase.value is FillPhase.Failed)

        store.retry()
        advanceUntilIdle()
        assertEquals(2, attempts)
        store.close()
    }

    @Test
    fun unopenedRowsLogSanitizedDiagnosticsWithoutFailureBanner() = runTest(mainDispatcherRule.dispatcher) {
        val logs = mutableListOf<Pair<LogLevel, String>>()
        val filler =
            FakeVaultFilling().apply {
                isFirstSyncCompleteFn = { false }
                firstSyncFn = { emptyFirstSyncSummary(metadataApplied = 2u, metadataCorrupt = 1u, bodiesStopped = 1u) }
            }
        val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
        val store =
            VaultFillStore(
                filler = filler,
                telemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = capturingLog(logs)),
                mapping = testErrorMapping(),
                scope = this,
                elapsedMs = { 0L },
                log = silentLog()
            )

        store.begin()
        advanceUntilIdle()

        assertEquals(FillPhase.Filled, store.phase.value)
        assertEquals(FillBanner.None, store.banner.value)
        assertTrue(logs.any { it.second.startsWith("first sync partial [") })
        store.close()
    }

    @Test
    fun registryOutageSuppressesDuplicateBannerAndAutoRetriesWhenCleared() = runTest(mainDispatcherRule.dispatcher) {
        var attempts = 0
        val holdFirst = CompletableDeferred<Unit>()
        val filler =
            FakeVaultFilling().apply {
                isFirstSyncCompleteFn = { false }
                firstSyncFn = {
                    attempts += 1
                    if (attempts == 1) {
                        holdFirst.await()
                        throw SyncException.Api(ApiException.Transport(TransportException.Offline()))
                    }
                    emptyFirstSyncSummary(metadataApplied = 3u)
                }
            }
        val telemetry = startedTestTelemetry(this, mainDispatcherRule.dispatcher)
        val store =
            VaultFillStore(
                filler = filler,
                telemetry = SyncTelemetry(telemetry, testErrorMapping(), this, log = silentLog()),
                mapping = testErrorMapping(),
                scope = this,
                initialRegistryOutage = true,
                elapsedMs = { 0L },
                log = silentLog()
            )

        val runJob = launch { store.runBegin() }
        runCurrent()
        // Clearing outage mid-fill marks retryOnTransientFailure so stale offline failure retries once.
        store.applyRegistryOutage(false)
        holdFirst.complete(Unit)
        runJob.join()
        advanceUntilIdle()

        assertEquals(2, attempts)
        assertEquals(FillPhase.Filled, store.phase.value)
        assertEquals(FillBanner.None, store.banner.value)
        store.close()
    }
}
