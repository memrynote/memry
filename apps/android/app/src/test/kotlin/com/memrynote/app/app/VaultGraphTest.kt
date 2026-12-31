package com.memrynote.app.app

import android.app.Application
import android.content.Context
import com.memrynote.app.features.settings.AttachmentDownload
import com.memrynote.app.features.sync.FakeVaultFilling
import com.memrynote.app.features.sync.SyncTelemetry
import com.memrynote.app.features.sync.VaultWorkScheduler
import com.memrynote.app.features.sync.emptyDrainSummary
import com.memrynote.app.features.sync.emptyFirstSyncSummary
import com.memrynote.app.features.sync.emptySyncPassSummary
import com.memrynote.app.features.sync.silentLog
import com.memrynote.app.features.sync.startedTestTelemetry
import com.memrynote.app.features.sync.testErrorMapping
import com.memrynote.app.testing.MainDispatcherRule
import com.memrynote.core.ApiException
import com.memrynote.core.AppPhase
import com.memrynote.core.AttachmentRedriveSummary
import com.memrynote.core.InboxAttachmentSyncSummary
import com.memrynote.core.NoHandle
import com.memrynote.core.NoteSummary
import com.memrynote.core.Reachable
import com.memrynote.core.SyncException
import com.memrynote.core.TransportException
import com.memrynote.core.Vault
import com.memrynote.core.VaultSummary
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class VaultGraphTest {
    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    private class FakeApplication : Application() {
        override fun getApplicationContext(): Context = this
    }

    private class TrackedStore : AutoCloseable {
        var closeCount: Int = 0
            private set

        override fun close() {
            closeCount += 1
        }
    }

    @Test
    fun closeCancelsScopeClosesScreenStoresAndVaultHandle() {
        val appGraph = AppGraph(FakeApplication())
        val summary = VaultSummary(id = "vault-1", name = "Personal")
        val vault = Vault(NoHandle)
        val vaultGraph = appGraph.openVaultGraph(summary, vault, File("/tmp/memry-test-vault"))
        val heldStore = vaultGraph.screenStores.get(Any(), "note:1") { TrackedStore() }
        var shellClosed = 0
        vaultGraph.shell.onClose { shellClosed += 1 }

        assertSame(vaultGraph, appGraph.openVault.value)
        assertEquals("vault-1", vaultGraph.vaultId)
        assertEquals(summary, vaultGraph.summary)
        assertTrue(vaultGraph.scope.isActive)
        assertFalse(vault.uniffiIsDestroyed)

        appGraph.closeVaultGraph()

        assertNull(appGraph.openVault.value)
        assertFalse(vaultGraph.scope.isActive)
        assertTrue(vault.uniffiIsDestroyed)
        assertEquals(1, heldStore.closeCount)
        assertEquals(1, shellClosed)

        vaultGraph.close()
        assertEquals(1, heldStore.closeCount)
    }

    @Test
    fun openingSecondVaultClosesPreviousGraphFirst() {
        val appGraph = AppGraph(FakeApplication())
        val firstVault = Vault(NoHandle)
        val secondVault = Vault(NoHandle)

        val firstGraph =
            appGraph.openVaultGraph(
                VaultSummary(id = "vault-1", name = "First"),
                firstVault,
                File("/tmp/memry-test-vault-1")
            )
        val secondGraph =
            appGraph.openVaultGraph(
                VaultSummary(id = "vault-2", name = "Second"),
                secondVault,
                File("/tmp/memry-test-vault-2")
            )

        assertFalse(firstGraph.scope.isActive)
        assertTrue(firstVault.uniffiIsDestroyed)
        assertTrue(secondGraph.scope.isActive)
        assertFalse(secondVault.uniffiIsDestroyed)
        assertSame(secondGraph, appGraph.openVault.value)

        appGraph.closeVaultGraph()
        assertTrue(secondVault.uniffiIsDestroyed)
    }

    private class CountingWorkScheduler : VaultWorkScheduler {
        var periodicEnqueues = 0
        var finishEnqueues = 0
        var cancels = 0

        override fun enqueuePeriodic() {
            periodicEnqueues += 1
        }

        override fun enqueueFinish() {
            finishEnqueues += 1
        }

        override fun cancelAll() {
            cancels += 1
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun syncableVaultWiresLifecycleTriggersWorkSchedulingAndIndexSignals() = runTest(mainDispatcherRule.dispatcher) {
        val scheduler = CountingWorkScheduler()
        val appGraph = AppGraph(FakeApplication(), workSchedulerOverride = scheduler)
        var syncPasses = 0
        var redrives = 0
        val filler =
            FakeVaultFilling().apply {
                isFirstSyncCompleteFn = { true }
                syncNowFn = {
                    syncPasses += 1
                    emptySyncPassSummary()
                }
                redriveAttachmentsFn = {
                    redrives += 1
                    AttachmentRedriveSummary(0u, 0u, 0u, 0u)
                }
            }
        val phase = MutableStateFlow(AppPhase.FOREGROUND)
        val reach = MutableStateFlow(Reachable.WIFI)
        val telemetry = startedTestTelemetry(backgroundScope, mainDispatcherRule.dispatcher)
        val syncTelemetry = SyncTelemetry(telemetry, testErrorMapping(), backgroundScope, log = silentLog())
        val graph =
            VaultGraph(
                app = appGraph,
                summary = VaultSummary(id = "v-sync", name = "Work"),
                vault = Vault(NoHandle),
                directory = File("/tmp/memry-test-sync"),
                filler = filler,
                phaseFlow = phase,
                reachabilityFlow = reach,
                currentReachability = { reach.value },
                downloadSetting = { AttachmentDownload.WIFI },
                errorMappingProvider = ::testErrorMapping,
                syncTelemetryProvider = { syncTelemetry },
                syncLog = silentLog(),
                coreLog = silentLog(),
                wireLifecycleTriggers = true
            )
        assertEquals(1, scheduler.periodicEnqueues)

        graph.fill?.begin()
        advanceUntilIdle()
        assertEquals(1, syncPasses)

        graph.requestSync()
        phase.value = AppPhase.BACKGROUND
        runCurrent()
        assertEquals(1, scheduler.finishEnqueues)

        phase.value = AppPhase.FOREGROUND
        advanceUntilIdle()
        assertTrue(syncPasses >= 2)

        val beforeRedrive = redrives
        reach.value = Reachable.CELLULAR
        advanceUntilIdle()
        assertTrue(redrives > beforeRedrive)

        graph.close()
        assertEquals(1, scheduler.cancels)
        assertTrue(filler.closed)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun localOnlyVaultSignalsIndexOwnerWithoutNetworkWork() = runTest(mainDispatcherRule.dispatcher) {
        val appGraph = AppGraph(FakeApplication())
        val graph = appGraph.openVaultGraph(VaultSummary(id = "local", name = "Phone"), Vault(NoHandle), File("/tmp/l"))
        var indexSignals = 0
        val job = backgroundScope.launch { graph.indexRequested.collect { indexSignals += 1 } }
        runCurrent()

        assertNull(graph.filler)
        assertNull(graph.fill)
        assertNull(graph.realtime)
        assertNull(graph.redriver)
        graph.requestSync()
        runCurrent()
        assertEquals(1, indexSignals)
        assertEquals(0, graph.syncPasses.value)

        appGraph.closeVaultGraph()
        job.cancel()
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun pauseSyncCancelsWiringSoReachabilityAndLifecycleFireNoNetworkCalls() = runTest(mainDispatcherRule.dispatcher) {
        val scheduler = CountingWorkScheduler()
        var syncPasses = 0
        var noteRedrives = 0
        var inboxSyncs = 0
        val filler =
            FakeVaultFilling().apply {
                isFirstSyncCompleteFn = { true }
                syncNowFn = {
                    syncPasses += 1
                    emptySyncPassSummary()
                }
                redriveAttachmentsFn = {
                    noteRedrives += 1
                    AttachmentRedriveSummary(0u, 0u, 0u, 0u)
                }
                syncInboxAttachmentsFn = {
                    inboxSyncs += 1
                    InboxAttachmentSyncSummary(0u, 0u, 0u, 0u, 0u)
                }
            }
        val phase = MutableStateFlow(AppPhase.FOREGROUND)
        val reach = MutableStateFlow(Reachable.WIFI)
        val graph = buildWiredSyncGraph(scheduler, filler, phase, reach, backgroundScope)

        graph.fill?.begin()
        advanceUntilIdle()
        assertEquals(1, syncPasses)

        graph.pauseSync()
        val redrivesAtPause = noteRedrives
        val inboxAtPause = inboxSyncs

        reach.value = Reachable.CELLULAR
        reach.value = Reachable.WIFI
        graph.requestSync()
        phase.value = AppPhase.BACKGROUND
        phase.value = AppPhase.FOREGROUND
        advanceUntilIdle()

        assertEquals(1, syncPasses)
        assertEquals(redrivesAtPause, noteRedrives)
        assertEquals(inboxAtPause, inboxSyncs)
        assertEquals(0, scheduler.finishEnqueues)
        graph.close()
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun retriedFirstSyncTriggersFollowUpPassAfterTrueToFalseTransition() = runTest(mainDispatcherRule.dispatcher) {
        val scheduler = CountingWorkScheduler()
        var firstSyncAttempt = 0
        var syncPasses = 0
        val retryGate = CompletableDeferred<Unit>()
        val filler =
            FakeVaultFilling().apply {
                isFirstSyncCompleteFn = { false }
                firstSyncFn = {
                    firstSyncAttempt += 1
                    if (firstSyncAttempt == 1) {
                        throw SyncException.Api(ApiException.Transport(TransportException.Offline()))
                    }
                    retryGate.await()
                    emptyFirstSyncSummary(metadataApplied = 3u)
                }
                syncNowFn = {
                    syncPasses += 1
                    emptySyncPassSummary()
                }
            }
        val phase = MutableStateFlow(AppPhase.FOREGROUND)
        val reach = MutableStateFlow(Reachable.WIFI)
        val graph = buildWiredSyncGraph(scheduler, filler, phase, reach, backgroundScope)

        // First attempt fails offline -> isFirstSyncPending flips true -> false -> sync.start() runs once.
        graph.fill?.begin()
        advanceUntilIdle()
        assertEquals(1, firstSyncAttempt)
        assertEquals(1, syncPasses)

        // User retries first sync -> isFirstSyncPending flips false -> true; writes during retry wait.
        graph.fill?.retry()
        runCurrent()
        assertTrue(graph.isFirstSyncPending.value)
        graph.requestSync()
        advanceUntilIdle()
        assertEquals(1, syncPasses)

        // Retried first sync completes -> isFirstSyncPending flips true -> false -> follow-up pass runs.
        retryGate.complete(Unit)
        advanceUntilIdle()
        assertEquals(2, firstSyncAttempt)
        assertFalse(graph.isFirstSyncPending.value)
        assertEquals(2, syncPasses)
        graph.close()
    }

    @Test
    fun pauseSyncPreservesVaultLinkIndexWhileCloseClearsIt() {
        val appGraph = AppGraph(FakeApplication())
        val graph =
            appGraph.openVaultGraph(
                VaultSummary(id = "vault-offline", name = "Offline"),
                Vault(NoHandle),
                File("/tmp/memry-test-vault-offline")
            )
        val note =
            NoteSummary(
                id = "n1",
                title = "OfflineNote",
                folderPath = null,
                emoji = null,
                iconColor = null,
                createdAt = null,
                modifiedAt = null,
                aliases = emptyList()
            )
        graph.vaultLinkIndex.seedSynchronously(notes = listOf(note), tags = emptyList())
        assertNotNull(graph.vaultLinkIndex.state.value.titleExists)
        assertTrue(graph.vaultLinkIndex.state.value.titleExists!!.invoke("OfflineNote"))

        graph.pauseSync()
        assertNotNull(graph.vaultLinkIndex.state.value.titleExists)
        assertTrue(graph.vaultLinkIndex.state.value.titleExists!!.invoke("OfflineNote"))

        appGraph.closeVaultGraph()
        assertNull(graph.vaultLinkIndex.current)
        assertNull(graph.vaultLinkIndex.state.value.titleExists)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun promotionAfterForegroundDrainsBodiesWithoutAnotherWake() = runTest(mainDispatcherRule.dispatcher) {
        val phase = MutableStateFlow(AppPhase.BACKGROUND)
        var drains = 0
        val filler = FakeVaultFilling().apply {
            drainBodiesFn = {
                drains++
                emptyDrainSummary()
            }
        }
        val graph = buildWiredSyncGraph(
            CountingWorkScheduler(),
            filler,
            phase,
            MutableStateFlow(Reachable.WIFI),
            backgroundScope,
            headless = true
        )
        try {
            phase.value = AppPhase.FOREGROUND
            graph.startForeground()
            graph.fill?.begin()
            advanceUntilIdle()
            assertEquals(1, drains)
            phase.value = AppPhase.BACKGROUND
            runCurrent()
            phase.value = AppPhase.FOREGROUND
            advanceUntilIdle()
            assertEquals(1, drains)
        } finally {
            graph.close()
        }
    }

    private suspend fun buildWiredSyncGraph(
        scheduler: CountingWorkScheduler,
        filler: FakeVaultFilling,
        phase: MutableStateFlow<AppPhase>,
        reach: MutableStateFlow<Reachable>,
        bgScope: CoroutineScope,
        headless: Boolean = false
    ): VaultGraph {
        val appGraph = AppGraph(FakeApplication(), workSchedulerOverride = scheduler)
        val telemetry = startedTestTelemetry(bgScope, mainDispatcherRule.dispatcher)
        val syncTelemetry = SyncTelemetry(telemetry, testErrorMapping(), bgScope, log = silentLog())
        return VaultGraph(
            app = appGraph,
            summary = VaultSummary(id = "v-sync", name = "Work"),
            vault = Vault(NoHandle),
            directory = File("/tmp/memry-test-sync"),
            filler = filler,
            phaseFlow = phase,
            reachabilityFlow = reach,
            currentReachability = { reach.value },
            downloadSetting = { AttachmentDownload.WIFI },
            errorMappingProvider = ::testErrorMapping,
            syncTelemetryProvider = { syncTelemetry },
            syncLog = silentLog(),
            coreLog = silentLog(),
            wireLifecycleTriggers = true,
            headless = headless
        )
    }
}
